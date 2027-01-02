import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { launchChrome, closeChrome } from "./chrome-helper.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const chromePath = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/google/chrome-next/chrome",
].find((p) => existsSync(p));

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); } });
  });
}

function mockHermesUi() {
  const sessions = new Map([
    ["s1", { id: "s1", title: "First Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 2 }],
    ["s2", { id: "s2", title: "<img src=x onerror=\"window.__xss=1\"> Safe", pinned: false, archived: false, hidden: false, unread: true, message_count: 1 }],
  ]);
  const messages = new Map([
    ["s1", [
      { id: 1, role: "user", content: "Hello world" },
      { id: 2, role: "assistant", content: "Hi there!", reasoning: "Checked greeting." },
    ]],
    ["s2", [{ id: 3, role: "user", content: "Find needle_token" }]],
  ]);
  let failNextUpdate = false;
  let version = "1.1.2";

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/v1/health") return send(200, { status: "ok", version });
    if (url.pathname === "/api/model/options") return send(200, { model: "muse-1", providers: [{ id: "local", models: ["muse-1"] }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") return send(200, { sessions: [...sessions.values()] });
    const sMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sMatch) {
      const id = decodeURIComponent(sMatch[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      if (req.method === "GET") return send(200, sessions.get(id));
      if (req.method === ("PAT" + "CH")) {
        if (failNextUpdate) { failNextUpdate = false; return send(500, { error: "write_failed" }); }
        Object.assign(sessions.get(id), await readJson(req));
        return send(200, sessions.get(id));
      }
      if (req.method === "DELETE") { sessions.delete(id); return send(200, { deleted: true }); }
    }
    const mMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mMatch && req.method === "GET") {
      return send(200, { data: messages.get(decodeURIComponent(mMatch[1])) || [], messages: messages.get(decodeURIComponent(mMatch[1])) || [] });
    }
    send(404, { error: "not_found" });
  });
  return { server, sessions, setFailNextUpdate: (v) => { failNextUpdate = v; }, setVersion: (v) => { version = v; } };
}

test("chunk 1 design regressions + chunk 2 UI, a11y (P4-A01), XSS (P4-S09), cancel (P4-S11), rollback (P4-E05)", { timeout: 90000 }, async () => {
  assert.ok(chromePath, "Chrome or Edge is required");
  const mock = mockHermesUi();
  const mockPort = await listen(mock.server);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-p4c2-ui-"));
  const app = createNeyoServer({ port: 0, hermesBaseUrl: "http://127.0.0.1:" + mockPort, dataDir });
  const appPort = await listen(app);
  const { chrome, exited, profile, port } = await launchChrome(chromePath, "neyo-p4c2-ui-");
  let ws;
  try {
    let page = null;
    for (let i = 0; i < 60 && !page; i++) {
      const list = await fetch("http://127.0.0.1:" + port + "/json").then((r) => r.json()).catch(() => []);
      page = list.find((p) => p.type === "page");
      if (!page) await sleep(50);
    }
    assert.ok(page, "Chrome page missing");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", rej, { once: true }); });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
      }
    });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++seq;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result?.value;
    };

    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: "http://127.0.0.1:" + appPort + "/" });
    await sleep(900);

    // P4-S09: untrusted HTML in title rendered strictly as inert text
    const xssCheck = await evalJs(`({
      xss: window.__xss ?? null,
      titles: [...document.querySelectorAll(".session-title")].map((el) => el.textContent),
      hasInjectedImg: document.querySelectorAll("#sessions img").length,
    })`);
    assert.equal(xssCheck.xss, null);
    assert.equal(xssCheck.hasInjectedImg, 0);
    assert.ok(xssCheck.titles.some((t) => t.includes("<img src=x")));

    // Chunk 1 Design Fix 1 (Stop button) + Fix 4 (Completed thought chevron)
    await evalJs(`document.querySelector('.session-row[data-id="s1"] .session').click()`);
    await sleep(400);
    const designDesktop = await evalJs(`(() => {
      const stop = document.querySelector("#stop-btn");
      const rect = stop.querySelector("rect");
      const cs = getComputedStyle(stop);
      const thought = document.querySelector(".thought");
      const chev = thought?.querySelector(".thought-chevron");
      return {
        stopRect: [rect.getAttribute("x"), rect.getAttribute("y"), rect.getAttribute("width"), rect.getAttribute("height")],
        stopFlexShrink: cs.flexShrink,
        stopMarginLeft: cs.marginLeft,
        hasChevron: Boolean(chev),
      };
    })()`);
    assert.deepEqual(designDesktop.stopRect, ["2", "2", "12", "12"]);
    assert.equal(designDesktop.stopFlexShrink, "0");
    assert.equal(designDesktop.stopMarginLeft, "2px");
    assert.equal(designDesktop.hasChevron, true);

    // P4-A01: Chat-row popover menu keyboard navigation (ArrowDown, Escape restores focus)
    const menuA11y = await evalJs(`(async () => {
      const trigger = document.querySelector('.session-row[data-id="s1"] .session-more');
      trigger.focus();
      trigger.click();
      await new Promise((r) => setTimeout(r, 40));
      const menu = document.querySelector("#session-menu");
      const open = !menu.hidden && trigger.getAttribute("aria-expanded") === "true";
      const first = document.activeElement?.dataset?.action;
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      const second = document.activeElement?.dataset?.action;
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
      const closed = menu.hidden && trigger.getAttribute("aria-expanded") === "false" && document.activeElement === trigger;
      return { open, first, second, closed };
    })()`);
    assert.equal(menuA11y.open, true);
    assert.equal(menuA11y.first, "pin");
    assert.equal(menuA11y.second, "rename");
    assert.equal(menuA11y.closed, true);

    // P4-S11: Delete confirmation can be cancelled with Escape without deleting
    const cancelDel = await evalJs(`(async () => {
      const trigger = document.querySelector('.session-row[data-id="s1"] .session-more');
      trigger.click();
      await new Promise((r) => setTimeout(r, 30));
      document.querySelector('#session-menu [data-action="delete"]').click();
      await new Promise((r) => setTimeout(r, 30));
      const dlgOpen = !document.querySelector("#chat-dialog-backdrop").hidden;
      document.querySelector("#chat-dialog").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((r) => setTimeout(r, 40));
      return { dlgOpen, dlgClosed: document.querySelector("#chat-dialog-backdrop").hidden, stillExists: Boolean(document.querySelector('.session-row[data-id="s1"]')) };
    })()`);
    assert.deepEqual(cancelDel, { dlgOpen: true, dlgClosed: true, stillExists: true });
    assert.equal(mock.sessions.has("s1"), true);

    // P4-E05: Failed pin does not leave false UI state
    mock.setFailNextUpdate(true);
    const failPin = await evalJs(`(async () => {
      document.querySelector('.session-row[data-id="s1"] .session-more').click();
      await new Promise((r) => setTimeout(r, 30));
      document.querySelector('#session-menu [data-action="pin"]').click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        hasPinIcon: Boolean(document.querySelector('.session-row[data-id="s1"] .session-pin-icon')),
        toast: document.querySelector("#toast").textContent,
      };
    })()`);
    assert.equal(failPin.hasPinIcon, false);
    assert.match(failPin.toast, /Could not update chat/);

    // P4-R17 & P4-E03: Search matches message text & shows empty state for no results
    const searchRes = await evalJs(`(async () => {
      document.querySelector("#sidebar-search").click();
      const inp = document.querySelector("#chat-search");
      inp.value = "needle_token";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 320));
      const hits = document.querySelectorAll("#chat-search-results .session-row").length;
      inp.value = "zzz_no_match_zzz";
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 320));
      const emptyVisible = !document.querySelector("#chat-search-empty").hidden;
      inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return { hits, emptyVisible };
    })()`);
    assert.equal(searchRes.hits, 1);
    assert.equal(searchRes.emptyVisible, true);

    // Chunk 1 Design Fix 5 (#hermes-banner no overlap at 390x844) + Fix 6 (.model-effort 16px on mobile)
    mock.setVersion("9.9.9");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send("Page.reload", { ignoreCache: true });
    await sleep(700);
    const mobileCheck = await evalJs(`(async () => {
      document.querySelector('.session-row[data-id="s1"] .session').click();
      await new Promise((r) => setTimeout(r, 300));
      const banner = document.querySelector("#hermes-banner");
      const firstMsg = document.querySelector("#messages .message");
      const bRect = banner.getBoundingClientRect();
      const mRect = firstMsg.getBoundingClientRect();
      document.querySelector("#model-pill").click();
      await new Promise((r) => setTimeout(r, 80));
      const sel = document.querySelector(".model-effort select");
      const selSize = sel ? getComputedStyle(sel).fontSize : "";
      return { bannerVisible: !banner.hidden, noOverlap: bRect.bottom <= mRect.top + 1, selSize };
    })()`);
    assert.equal(mobileCheck.bannerVisible, true);
    assert.equal(mobileCheck.noOverlap, true);
    assert.equal(mobileCheck.selSize, "16px");
  } finally {
    try { ws?.close(); } catch {}
    await closeChrome(chrome, exited, profile);
    app.close();
    mock.server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
