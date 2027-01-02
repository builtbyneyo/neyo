import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createNeyoServer } from "../server/index.mjs";
import { launchChrome, closeChrome } from "./chrome-helper.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const chromePath = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/google/chrome-next/chrome",
].find((p) => existsSync(p));

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(message);
}

test("computed motion styles and interaction regressions at desktop and mobile", { timeout: 90000 }, async () => {
  assert.ok(chromePath, "Chrome or Edge is required");
  const stub = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === "/v1/health") res.end(JSON.stringify({ status: "ok", version: "1.1.2" }));
    else if (req.url === "/api/model/options") res.end(JSON.stringify({ model: "Auto", providers: [{ slug: "local", name: "Local", models: ["Auto", "Fast"] }] }));
    else res.end(JSON.stringify({ object: "list", data: [] }));
  });
  await listen(stub);
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + stub.address().port, hermesApiKey: "", userLabel: "Alex" });
  await listen(app);
  const launched = await launchChrome(chromePath, "neyo-motion-");
  const { chrome, exited, profile, port } = launched;
  let ws;
  try {
    const page = await until(async () => (await (await fetch("http://127.0.0.1:" + port + "/json")).json()).find((p) => p.type === "page"), "Chrome page missing");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const ev = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "evaluate failed");
      return result.result.value;
    };
    const viewport = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const style = (selector) => ev(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const cs = getComputedStyle(el);
      return {
        duration: cs.transitionDuration,
        delay: cs.transitionDelay,
        timing: cs.transitionTimingFunction,
        animation: cs.animationName,
        animationDuration: cs.animationDuration,
        transform: cs.transform,
        pointerEvents: cs.pointerEvents,
      };
    })()`);

    await send("Page.enable");
    await send("Page.navigate", { url: "http://127.0.0.1:" + app.address().port + "/" });
    await until(() => ev("document.readyState === 'complete' && !!document.querySelector('#composer')"), "page did not load");
    await sleep(250);

    await viewport(1920, 1072);
    await sleep(80);
    const deskSettings = await style(".settings-layer");
    assert.equal(deskSettings.duration, "0.15s");
    const deskAccount = await style("#account-menu");
    assert.equal(deskAccount.duration.split(",")[0].trim(), "0.03s");
    const deskComposer = await style("#composer");
    assert.match(deskComposer.duration, /^0\.03s/);
    const deskVoice = await style("#voice-stage");
    assert.equal(deskVoice.animationDuration, "0.22s");
    const deskApp = await style("#app");
    assert.equal(deskApp.animation, "none");

    await ev("document.querySelector('#account-btn').click()");
    await sleep(40);
    await ev("document.querySelector('#menu-settings').click()");
    await sleep(20);
    const deskDialog = await ev("getComputedStyle(document.querySelector('.settings-dialog')).transform");
    assert.notEqual(deskDialog, "none");
    await ev("document.querySelector('.settings-backdrop').click()");
    await until(() => ev("document.querySelector('#settings-layer').hidden"), "settings did not close");

    await viewport(390, 844);
    await sleep(80);
    await ev("document.querySelector('#app').dataset.drawer = 'open'");
    const mobileSettingsOpen = await style(".settings-layer");
    assert.equal(mobileSettingsOpen.duration, "0.18s");
    const mobileAccount = await style("#account-menu");
    assert.equal(mobileAccount.duration.split(",")[0].trim(), "0.12s");
    const drawerOpen = await style("#sidebar");
    assert.equal(drawerOpen.duration.split(",")[0].trim(), "0.165s");
    assert.equal(drawerOpen.delay.split(",")[0].trim(), "0.09s");
    const mobileVoice = await style("#voice-stage");
    assert.equal(mobileVoice.animationDuration, "0.16s");

    await ev("document.querySelector('#app').dataset.drawer = 'closed'");
    const closedDrawer = await style("#sidebar");
    assert.equal(closedDrawer.pointerEvents, "none");
    assert.equal(closedDrawer.duration.split(",")[0].trim(), "0.1s");

    await ev("document.querySelector('#account-btn').click()");
    await sleep(30);
    await ev("document.querySelector('#menu-settings').click()");
    await sleep(30);
    const mobileDialog = await ev("getComputedStyle(document.querySelector('.settings-dialog')).transform");
    assert.equal(mobileDialog, "none");
    await ev("document.querySelector('.settings-close').click()");
    await sleep(20);
    const mobileLeave = await style(".settings-layer");
    assert.equal(mobileLeave.duration.split(",")[0].trim(), "0.2s");
    await until(() => ev("document.querySelector('#settings-layer').hidden"), "mobile settings did not close");

    await viewport(1920, 1072);
    await sleep(60);
    await ev("document.querySelector('#sidebar-collapse').click()");
    assert.equal(await ev("document.activeElement && document.activeElement.id"), "sidebar-expand");

    await ev("document.querySelector('#model-pill').hidden = false");
    await ev("document.querySelector('#model-pill').click()");
    await sleep(40);
    await ev("document.querySelector('#model-pill').click()");
    await sleep(15);
    await ev("document.querySelector('#model-pill').click()");
    await sleep(80);
    assert.equal(await ev("document.querySelector('#model-picker').hidden"), false);
    assert.equal(await ev("document.querySelector('#model-pill').getAttribute('aria-expanded')"), "true");

    await ev("document.querySelector('#account-btn').click()");
    await sleep(40);
    await ev("document.querySelector('#account-btn').click()");
    await sleep(20);
    await ev("document.querySelector('#account-btn').click()");
    await sleep(80);
    assert.equal(await ev("document.querySelector('#account-menu').hidden"), false);

    await viewport(390, 844);
    await sleep(60);
    await ev("document.querySelector('#account-menu').hidden = true");
    await ev("document.querySelector('#app').dataset.drawer = 'open'");
    const opened = await ev("(() => { const b = document.querySelector('#account-btn'); b.click(); return { hidden: document.querySelector('#account-menu').hidden, rect: b.getBoundingClientRect().toJSON?.() || null, drawer: document.querySelector('#app').dataset.drawer }; })()");
    await sleep(160);
    const beforeEsc = await ev("({ drawer: document.querySelector('#app').dataset.drawer, menu: document.querySelector('#account-menu').hidden, width: innerWidth })");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(180);
    const afterEsc = await ev("({ drawer: document.querySelector('#app').dataset.drawer, menu: document.querySelector('#account-menu').hidden })");
    assert.equal(afterEsc.drawer, "open", JSON.stringify({ opened, beforeEsc, afterEsc }));

    await ev("document.querySelector('#sidebar-expand').click()");
    await sleep(30);
    const hit = await ev("(() => { const b = document.querySelector('#sidebar-expand').getBoundingClientRect(); const n = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return n && (n.id || n.closest('button')?.id || n.id); })()");
    assert.equal(hit, "sidebar-expand", "closing drawer still intercepts the reopen tap: " + hit);

    await ev("document.querySelector('#app').dataset.drawer = 'open'");
    await sleep(280);
    await ev("document.querySelector('#account-btn').click()");
    await sleep(40);
    await ev("document.querySelector('#menu-settings').click()");
    await sleep(220);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(40);
    assert.equal(await ev("document.querySelector('#app').dataset.drawer"), "open", "settings detail Escape closed the drawer");
    assert.equal(await ev("document.querySelector('#settings-layer').hidden"), false);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(30);
    await ev("document.querySelector('#menu-settings')?.click()");
    await ev("(() => { const menu = document.querySelector('#account-menu'); if (menu.hidden) document.querySelector('#account-btn').click(); })()");
    await sleep(40);
    await ev("document.querySelector('#menu-settings').click()");
    await sleep(250);
    assert.equal(await ev("document.querySelector('#settings-layer').hidden"), false, "settings did not reopen during close");
    assert.equal(await ev("document.querySelector('#settings-layer').classList.contains('motion-leave')"), false);
    assert.equal(await ev("document.querySelector('#app').dataset.drawer"), "open", "settings close Escape closed the drawer");
  } finally {
    ws?.close();
    await closeChrome(chrome, exited);
    app.closeAllConnections?.();
    stub.closeAllConnections?.();
    app.close();
    stub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
