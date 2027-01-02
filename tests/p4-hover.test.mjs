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
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  path.join(process.env.PROGRAMFILES || "", "Google", "Chrome", "Application", "chrome.exe"),
  path.join(process.env.LOCALAPPDATA || "", "hermes", "tools", "chromium-1254", "chrome-win64", "chrome.exe"),
].filter(Boolean).find((p) => existsSync(p));

function mockHermes() {
  const sessions = [
    { id: "s1", title: "First Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 2 },
    { id: "s2", title: "Second Chat", pinned: true, archived: false, hidden: false, unread: false, message_count: 1 },
  ];
  return http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/api/model/options") return send(200, { model: "muse-1", providers: [{ id: "local", models: ["muse-1"] }] });
    if (url.pathname === "/api/sessions") return send(200, { sessions });
    if (url.pathname === "/api/sessions/s1") return send(200, sessions[0]);
    if (url.pathname === "/api/sessions/s1/messages") return send(200, { data: [{ id: 1, role: "user", content: "Hello" }, { id: 2, role: "assistant", content: "Hi" }] });
    send(404, { error: "not_found" });
  });
}

test("hover keeps size and position of controls on approved screens", { timeout: 90000 }, async () => {
  assert.ok(chromePath, "Chrome is required");
  const mock = mockHermes();
  const mockPort = await listen(mock);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-hover-"));
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + mockPort, hermesApiKey: "hover-key", dataDir });
  const appPort = await listen(app);
  const launched = await launchChrome(chromePath, "neyo-hover-");
  let ws;
  try {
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
    const screens = [
      { name: "desktop-light", width: 1920, height: 1072, theme: "light" },
      { name: "desktop-dark", width: 1920, height: 1072, theme: "dark" },
      { name: "iphone-light", width: 390, height: 844, theme: "light" },
      { name: "iphone-dark", width: 390, height: 844, theme: "dark" },
    ];
    const selectors = ["#new-chat", "#sidebar-search", "#attach-btn", "#model-pill", "#mic-btn", ".session-row", ".icon-btn", "#account-btn"];
    for (const screen of screens) {
      await send("Emulation.setDeviceMetricsOverride", { width: screen.width, height: screen.height, deviceScaleFactor: 1, mobile: screen.width < 500 });
      await send("Page.navigate", { url: "http://127.0.0.1:" + appPort + "/" });
      await sleep(700);
      await evalJs('document.documentElement.dataset.theme = "' + screen.theme + '"');
      await evalJs('document.querySelector("#sessions .session")?.click()');
      await sleep(400);
      for (const selector of selectors) {
        const before = await evalJs('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); if (r.width < 1 || r.height < 1 || cs.visibility === "hidden") return null; return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
        if (!before) continue;
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: before.x + before.w / 2, y: before.y + before.h / 2 });
        await sleep(80);
        const after = await evalJs('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
        for (const key of ["x", "y", "w", "h"]) {
          assert.ok(Math.abs(after[key] - before[key]) < 0.6, screen.name + " " + selector + " " + key + " changed from " + before[key] + " to " + after[key]);
        }
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      }
    }
  } finally {
    try { ws?.close(); } catch {}
    await closeChrome(launched);
    app.close();
    mock.closeAllConnections?.();
    mock.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
