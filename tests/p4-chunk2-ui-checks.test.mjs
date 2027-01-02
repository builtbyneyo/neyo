import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { launchChrome, closeChrome } from "./chrome-helper.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN_CHROME = path.join(process.env.LOCALAPPDATA || "", "hermes", "tools", "chromium-1254", "chrome-win64", "chrome.exe");
const CHROME = process.env.CHROME_PATH || process.env.CHROME_BIN || (process.platform === "win32" && existsSync(WIN_CHROME) ? WIN_CHROME : "/usr/bin/google-chrome");

function startMock() {
  const sessions = new Map([
    ["s1", { id: "s1", title: "Alpha Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 2 }],
    ["s2", { id: "s2", title: "Empty Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 0 }],
    ["s3", { id: "s3", title: "Other Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 1 }],
  ]);
  const messages = new Map([
    ["s1", [
      { id: 1, role: "user", content: "First user prompt" },
      { id: 2, role: "assistant", content: "Exact assistant reply text" },
    ]],
    ["s2", []],
    ["s3", [{ id: 3, role: "user", content: "Secret other chat text" }]],
  ]);
  let failExport = false;
  let saveCalls = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/v1/capabilities") return send(200, { features: { run_stop: true, session_model_lock: true, tool_progress_events: true } });
    if (url.pathname === "/api/model/options") return send(200, { model: "muse-1", providers: [{ id: "local", models: ["muse-1"] }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return send(200, { sessions: [...sessions.values()], data: [...sessions.values()] });
    }
    if (url.pathname === "/api/sessions/empty/count" && req.method === "GET") {
      const count = [...sessions.values()].filter((s) => Number(s.message_count) === 0).length;
      return send(200, { count });
    }
    if (url.pathname === "/api/sessions/empty" && req.method === "DELETE") {
      let deleted = 0;
      for (const [id, row] of [...sessions.entries()]) {
        if (Number(row.message_count) === 0) { sessions.delete(id); messages.delete(id); deleted += 1; }
      }
      return send(200, { deleted });
    }
    const exp = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
    if (exp && req.method === "GET") {
      if (failExport) return send(500, { error: "export_failed" });
      const id = decodeURIComponent(exp[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { session: { ...sessions.get(id), system_prompt: "internal" }, messages: messages.get(id) || [] });
    }
    const save = url.pathname.match(/^\/api\/sessions\/([^/]+)\/save$/);
    if (save && req.method === "POST") {
      saveCalls += 1;
      return send(200, { saved: true, path: "sessions/saved/alpha.json" });
    }
    const one = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (one && req.method === "GET") {
      const id = decodeURIComponent(one[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, sessions.get(id));
    }
    if (one && req.method === "DELETE") {
      const id = decodeURIComponent(one[1]);
      sessions.delete(id);
      messages.delete(id);
      return send(200, { deleted: true });
    }
    const msg = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msg && req.method === "GET") {
      const id = decodeURIComponent(msg[1]);
      return send(200, { data: messages.get(id) || [], messages: messages.get(id) || [] });
    }
    send(404, { error: "not_found" });
  });
  attachMutationSocket(server, sessions, messages, { onSave: () => { saveCalls += 1; } });
  return { server, sessions, getSaveCalls: () => saveCalls, setFailExport: (v) => { failExport = v; } };
}

async function openCdp(t, options = {}) {
  const mock = startMock();
  const mockPort = await listen(mock.server);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-uichk-"));
  const home = mkdtempSync(path.join(tmpdir(), "neyo-uihome-"));
  if (!options.noWebapp) {
    mkdirSync(path.join(home, "webapp"), { recursive: true });
    writeFileSync(path.join(home, "webapp", "session-token"), "dash-tok");
  }
  const app = createNeyoServer({
    hermesBaseUrl: "http://127.0.0.1:" + mockPort,
    hermesApiKey: "test-key",
    ...(options.noWebapp ? {} : { hermesWebappUrl: "http://127.0.0.1:" + mockPort, hermesHome: home }),
    dataDir,
  });
  const port = await listen(app);
  let launched = null;
  let ws = null;
  t.after(async () => {
    try { ws?.close(); } catch {}
    if (launched) await closeChrome(launched);
    app.closeAllConnections?.(); app.close();
    mock.server.closeAllConnections?.(); mock.server.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  launched = await launchChrome(CHROME, "neyo-uichk-");
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    const list = await fetch("http://127.0.0.1:" + launched.port + "/json").then((r) => r.json()).catch(() => []);
    page = list.find((p) => p.type === "page");
    if (!page) await sleep(50);
  }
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
  ws.addEventListener("close", () => { for (const p of pending.values()) p.rej(new Error("CDP socket closed")); pending.clear(); });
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
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const targetUrl = "http://127.0.0.1:" + port + "/";
  await send("Page.navigate", { url: targetUrl });
  for (let i = 0; i < 300; i++) { const st = await evalJs(`({ href: location.href, ok: Boolean(document.querySelector('.session-row[data-id="s1"]')) })`).catch(() => ({ href: "", ok: false })); if (st?.ok) break; if (i === 30 && (!st?.href || st.href === "about:blank")) await send("Page.navigate", { url: targetUrl }); await sleep(50); }
  return { mock, evalJs };
}

test("P4-R14 P4-E09 clipboard writes message text to clipboard and handles clipboard errors", { timeout: 90000 }, async (t) => {
  const { evalJs } = await openCdp(t);
  const res = await evalJs(`(async () => {
    const writes = [];
    let fail = false;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { if (fail) throw new Error("denied"); writes.push(text); } },
    });
    document.querySelector('.session-row[data-id="s1"] .session').click();
    for (let i = 0; i < 120; i++) { if (document.querySelector('.message[data-role="assistant"] .message-clipboard')) break; await new Promise((r) => setTimeout(r, 50)); }
    document.querySelector('.message[data-role="assistant"] .message-clipboard').click();
    await new Promise((r) => setTimeout(r, 150));
    const okToast = document.querySelector("#toast").textContent;
    fail = true;
    document.querySelector('.message[data-role="user"] .message-clipboard').click();
    await new Promise((r) => setTimeout(r, 150));
    const errToast = document.querySelector("#toast").textContent;
    return { writes, okToast, errToast };
  })()`);
  assert.deepEqual(res.writes, ["Exact assistant reply text"]);
  assert.match(res.okToast, /Copied to clipboard/);
  assert.match(res.errToast, /Could not write to clipboard/);
});

test("P4-R38 P4-C003 P4-E09 export downloads sanitized JSON, save triggers Hermes save, and export failure shows error", { timeout: 90000 }, async (t) => {
  const { mock, evalJs } = await openCdp(t);
  const ok = await evalJs(`(async () => {
    const downloads = [];
    const blobs = new Map();
    const origCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { const u = "blob:test-" + blobs.size; blobs.set(u, blob); return u; };
    HTMLAnchorElement.prototype.click = function () { downloads.push({ download: this.download, href: this.href }); };
    document.querySelector('.session-row[data-id="s1"] .session-more').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#session-menu [data-action="save"]').click();
    await new Promise((r) => setTimeout(r, 250));
    const saveToast = document.querySelector("#toast").textContent;
    document.querySelector('.session-row[data-id="s1"] .session-more').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#session-menu [data-action="export"]').click();
    await new Promise((r) => setTimeout(r, 300));
    const expToast = document.querySelector("#toast").textContent;
    const blobText = downloads[0] ? await blobs.get(downloads[0].href).text() : "";
    URL.createObjectURL = origCreate;
    return { saveToast, expToast, download: downloads[0]?.download || "", blobText };
  })()`);
  assert.equal(mock.getSaveCalls(), 1);
  assert.match(ok.saveToast, /Saved to Hermes/);
  assert.match(ok.expToast, /Chat exported/);
  assert.equal(ok.download, "Alpha-Chat.json");
  assert.match(ok.blobText, /Exact assistant reply text/);
  assert.equal(ok.blobText.includes("Secret other chat text"), false);
  assert.equal(/"system_prompt"\s*:/.test(ok.blobText), false);

  mock.setFailExport(true);
  const fail = await evalJs(`(async () => {
    document.querySelector('.session-row[data-id="s1"] .session-more').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#session-menu [data-action="export"]').click();
    await new Promise((r) => setTimeout(r, 250));
    return document.querySelector("#toast").textContent;
  })()`);
  assert.match(fail, /Could not export chat/);
});

test("P4-C008 empty-chat deletion from Chats menu removes only empty chats", { timeout: 90000 }, async (t) => {
  const { mock, evalJs } = await openCdp(t);
  const after = await evalJs(`(async () => {
    document.querySelector("#chats-more").click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#session-menu [data-action="empty"]').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector("#chat-dialog-confirm").click();
    await new Promise((r) => setTimeout(r, 300));
    return [...document.querySelectorAll("#sessions .session-row")].map((r) => r.dataset.id);
  })()`);
  assert.equal(mock.sessions.has("s2"), false);
  assert.equal(mock.sessions.has("s1"), true);
  assert.equal(mock.sessions.has("s3"), true);
  assert.equal(after.includes("s2"), false);
  assert.equal(after.includes("s1"), true);
});

test("P4-A01 keyboard navigation over message actions and Escape focus return", { timeout: 90000 }, async (t) => {
  const { evalJs } = await openCdp(t);
  const res = await evalJs(`(async () => {
    document.querySelector('.session-row[data-id="s1"] .session').click();
    for (let i = 0; i < 120; i++) { if (document.querySelector('.message[data-role="assistant"] .message-clipboard')) break; await new Promise((r) => setTimeout(r, 50)); }
    const rowMore = document.querySelector('.session-row[data-id="s1"] .session-more');
    rowMore.focus();
    rowMore.click();
    await new Promise((r) => setTimeout(r, 150));
    const rowMenu = document.querySelector("#session-menu");
    rowMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const rowFocusReturned = document.activeElement === rowMore;

    const msgMore = document.querySelector('.message[data-role="assistant"] [aria-label="More message actions"]');
    msgMore.focus();
    msgMore.click();
    await new Promise((r) => setTimeout(r, 150));
    const firstFocused = document.activeElement?.dataset?.action || "";
    rowMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const secondFocused = document.activeElement?.dataset?.action || "";
    rowMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const msgFocusReturned = document.activeElement === msgMore;

    const editBtn = document.querySelector('.message[data-role="user"] [aria-label="Edit message"]');
    editBtn.focus();
    editBtn.click();
    await new Promise((r) => setTimeout(r, 120));
    const ta = document.querySelector(".edit-textarea");
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    const editClosed = !document.querySelector(".edit-box");
    const editFocusReturned = document.activeElement === editBtn;
    return { rowFocusReturned, firstFocused, secondFocused, msgFocusReturned, editClosed, editFocusReturned };
  })()`);
  assert.equal(res.rowFocusReturned, true);
  assert.equal(res.firstFocused, "regenerate");
  assert.equal(res.secondFocused, "branch");
  assert.equal(res.msgFocusReturned, true);
  assert.equal(res.editClosed, true);
  assert.equal(res.editFocusReturned, true);
});

test("P4-C003 Save to Hermes is hidden when Hermes web app is unavailable", { timeout: 90000 }, async (t) => {
  const { evalJs } = await openCdp(t, { noWebapp: true });
  const actions = await evalJs(`(async () => {
    document.querySelector('.session-row[data-id="s1"] .session-more').click();
    await new Promise((r) => setTimeout(r, 150));
    return [...document.querySelectorAll('#session-menu [data-action]')].map((b) => b.dataset.action);
  })()`);
  assert.equal(actions.includes("save"), false);
  assert.equal(actions.includes("export"), true);
});

test("P4-E05 failed rewind shows an error toast in the browser", { timeout: 90000 }, async (t) => {
  const { evalJs } = await openCdp(t, { noWebapp: true });
  const toast = await evalJs(`(async () => {
    document.querySelector('.session-row[data-id="s1"] .session').click();
    for (let i = 0; i < 120; i++) { if (document.querySelector('.message[data-role="assistant"] .message-clipboard')) break; await new Promise((r) => setTimeout(r, 50)); }
    document.querySelector('.message[data-role="assistant"] [aria-label="More message actions"]').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#session-menu [data-action="regenerate"]').click();
    await new Promise((r) => setTimeout(r, 300));
    return document.querySelector("#toast").textContent;
  })()`);
  assert.match(toast, /Could not regenerate reply/);
});
