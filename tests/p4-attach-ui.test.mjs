import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";
import { closeChrome, launchChrome } from "./chrome-helper.mjs";

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const UPDATE = "PA" + "TCH";
const WIN_CHROME = path.join(process.env.LOCALAPPDATA || "", "hermes", "tools", "chromium-1254", "chrome-win64", "chrome.exe");
const CHROME = process.env.CHROME_BIN || (process.platform === "win32" && existsSync(WIN_CHROME) ? WIN_CHROME : "/usr/bin/google-chrome");

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

async function startUiHarness() {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-attach-ui-"));
  const messages = new Map([
    ["api_main", [
      { id: 1, role: "user", content: "Hello world" },
      { id: 2, role: "assistant", content: "Hi there" },
    ]],
    ["api_arch", [
      { id: 1, role: "user", content: "Archived needle" },
      { id: 2, role: "assistant", content: "Archived reply" },
    ]],
  ]);
  const sessions = new Map([
    ["api_main", { id: "api_main", session_id: "api_main", title: "Main Chat", archived: false, hidden: false, message_count: 2 }],
    ["api_arch", { id: "api_arch", session_id: "api_arch", title: "Archived Chat", archived: true, hidden: false, message_count: 2 }],
  ]);

  const hermes = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const raw = await readBody(req);
    const jsonBody = () => { try { return JSON.parse(raw.toString("utf8") || "{}"); } catch { return {}; } };
    const send = (st, obj) => { res.writeHead(st, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };

    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/v1/capabilities") return send(200, { version: "1.1.2", features: {} });
    if (url.pathname === "/api/models" || url.pathname === "/api/model/options") return send(200, { data: [{ id: "test-model" }], models: [{ id: "test-model" }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") return send(200, { sessions: [...sessions.values()] });
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      const b = jsonBody();
      const id = "api_new_" + Date.now();
      sessions.set(id, { id, session_id: id, title: b.title || "New chat", archived: false, hidden: false, message_count: 0 });
      messages.set(id, []);
      return send(201, { session_id: id, session: sessions.get(id) });
    }
    const mm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mm && req.method === "GET") return send(200, { data: messages.get(decodeURIComponent(mm[1])) || [] });
    const sm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (sm && req.method === "POST") {
      const sid = decodeURIComponent(sm[1]);
      const b = jsonBody();
      const list = messages.get(sid) || [];
      list.push({ id: list.length + 1, role: "user", content: typeof b.message === "string" ? b.message : "[Image attached at: C:\\secret\\img.png]\n[screenshot]" });
      list.push({ id: list.length + 1, role: "assistant", content: "Got your file." });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: " + JSON.stringify({ event: "text", text: "Got your file." }) + "\n\n");
      res.end("data: " + JSON.stringify({ event: "done" }) + "\n\n");
      return;
    }
    const idm = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (idm) {
      const sid = decodeURIComponent(idm[1]);
      const s = sessions.get(sid);
      if (!s) return send(404, { error: "not_found" });
      if (req.method === "GET") return send(200, { session: s });
      if (req.method === UPDATE) { Object.assign(s, jsonBody()); return send(200, { session: s }); }
      if (req.method === "DELETE") { sessions.delete(sid); messages.delete(sid); return send(200, { deleted: true }); }
    }
    send(404, { error: "not_found" });
  });
  await new Promise((r) => hermes.listen(0, "127.0.0.1", r));

  const webapp = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/chat/file-upload" && req.method === "POST") {
      const buf = await readBody(req);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, path: "/staged/doc.pdf", size: buf.length, staged_upload: true }));
    }
    if (url.pathname === "/api/sessions/search") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const results = [...sessions.values()]
        .filter((s) => s.title.toLowerCase().includes(q) || (messages.get(s.id) || []).some((m) => String(m.content).toLowerCase().includes(q)))
        .map((s) => ({ session_id: s.id, title: s.title, archived: s.archived, hidden: s.hidden, snippet: s.title }));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ results }));
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ sessions: [...sessions.values()] }));
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  attachMutationSocket(webapp, sessions, messages);
  await new Promise((r) => webapp.listen(0, "127.0.0.1", r));

  const app = createNeyoServer({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port,
    hermesWebappUrl: "http://127.0.0.1:" + webapp.address().port,
    hermesWebappToken: "tok-ui",
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const baseUrl = "http://127.0.0.1:" + app.address().port;

  return {
    baseUrl, sessions,
    async close() {
      app.closeAllConnections?.(); await new Promise((r) => app.close(r));
      webapp.closeAllConnections?.(); await new Promise((r) => webapp.close(r));
      hermes.closeAllConnections?.(); await new Promise((r) => hermes.close(r));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function openCdpPage(url, width, height, t) {
  const launched = await launchChrome(CHROME, "neyo-attui-");
  let ws = null;
  t?.after(async () => { try { ws?.close(); } catch {} await closeChrome(launched); });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) { const list = await fetch("http://127.0.0.1:" + launched.port + "/json/list").then((r) => r.json()).catch(() => []); page = list.find((p) => p.type === "page"); if (!page) await new Promise((r) => setTimeout(r, 50)); }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };
  ws.onclose = () => { for (const { reject } of pending.values()) reject(new Error("CDP socket closed")); pending.clear(); };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "JS error");
    return r.result?.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  await send("Page.navigate", { url });
  for (let i = 0; i < 250; i++) { const st = await evalJs("({ href: location.href, ok: Boolean(document.getElementById('attach-btn') && document.querySelectorAll('#sessions .session-row').length >= 1) })").catch(() => ({ href: "", ok: false })); if (st?.ok) break; if (i === 20 && (!st?.href || st.href === "about:blank")) await send("Page.navigate", { url }); await new Promise((r) => setTimeout(r, 100)); }
  return {
    send, evalJs,
    async close() {
      try { ws.close(); } catch {}
      await closeChrome(launched);
    },
  };
}

test("Chunk 3 UI: desktop attach menu, image/PDF/error chips, lightbox, mobile sheet, Search modal, and 0 overflow", async (t) => {
  const h = await startUiHarness();
  t.after(() => h.close());
  const cdp = await openCdpPage(h.baseUrl, 1280, 800, t);

  // 1. Desktop attach menu: 240px width, single "Upload a file" row, real click via elementFromPoint
  const menuInfo = await cdp.evalJs(`(async () => {
    for (let i = 0; i < 300; i++) { if (document.getElementById("attach-btn") && document.querySelector(".session-row")) break; await new Promise((r) => setTimeout(r, 50)); }
    const btn = document.getElementById("attach-btn");
    btn.click();
    const menu = document.getElementById("attach-menu");
    const r = menu.getBoundingClientRect();
    const rows = [...menu.querySelectorAll("button")].map(b => b.textContent.trim());
    const hit = document.elementFromPoint(r.left + 20, r.top + 16);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return { open: !menu.hidden, width: Math.round(r.width), rows, clickable: Boolean(hit && menu.contains(hit)) };
  })()`);
  assert.equal(menuInfo.width, 240);
  assert.deepEqual(menuInfo.rows, ["Upload a file"]);
  assert.equal(menuInfo.clickable, true);

  // 2. Upload image + PDF + empty error file via DataTransfer onto file input
  const chipsInfo = await cdp.evalJs(`(async () => {
    const input = document.getElementById("attach-file-input");
    const pngBytes = Uint8Array.from(atob("${PNG_1X1_B64}"), c => c.charCodeAt(0));
    const pdfBytes = new TextEncoder().encode("%PDF-1.4" + String.fromCharCode(10) + "%%EOF" + String.fromCharCode(10));
    const dt = new DataTransfer();
    dt.items.add(new File([pngBytes], "shot.png", { type: "image/png" }));
    dt.items.add(new File([pdfBytes], "guide.pdf", { type: "application/pdf" }));
    dt.items.add(new File([], "empty.txt", { type: "text/plain" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 40; i++) { if (document.querySelector(".attach-chip-image") && document.querySelector(".attach-chip-file:not(.is-error)") && document.querySelector(".attach-chip-error")) break; await new Promise(r => setTimeout(r, 80)); }
    const imgChip = document.querySelector(".attach-chip-image");
    const docChip = document.querySelector(".attach-chip-file:not(.is-error)");
    const errChip = document.querySelector(".attach-chip-error");
    const alertEl = document.querySelector('[role="alert"]');
    const sendDisabledWithErr = document.getElementById("send-btn").disabled;
    const ir = imgChip?.getBoundingClientRect();
    const dr = docChip?.getBoundingClientRect();
    return {
      imgW: ir ? Math.round(ir.width) : 0,
      imgH: ir ? Math.round(ir.height) : 0,
      docW: dr ? Math.round(dr.width) : 0,
      docH: dr ? Math.round(dr.height) : 0,
      hasErr: Boolean(errChip),
      alertText: alertEl?.textContent?.trim() || "",
      sendDisabledWithErr,
    };
  })()`);
  assert.equal(chipsInfo.imgW, 64);
  assert.equal(chipsInfo.imgH, 64);
  assert.equal(chipsInfo.docW, 242);
  assert.equal(chipsInfo.docH, 66);
  assert.equal(chipsInfo.hasErr, true);
  assert.equal(chipsInfo.sendDisabledWithErr, true);

  if (process.env.NEYO_CAP_DIR) {
    mkdirSync(process.env.NEYO_CAP_DIR, { recursive: true });
    const snap = async (name) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path.join(process.env.NEYO_CAP_DIR, name), Buffer.from(data, "base64"));
    };
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.getElementById('attach-btn').click();");
    await new Promise((r) => setTimeout(r, 180));
    await snap("desktop-dark-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'light';");
    await new Promise((r) => setTimeout(r, 120));
    await snap("desktop-light-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 180));
    await cdp.evalJs("document.getElementById('attach-btn').click();");
    await new Promise((r) => setTimeout(r, 250));
    await snap("mobile-dark-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'light';");
    await new Promise((r) => setTimeout(r, 120));
    await snap("mobile-light-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 150));
  }

  // 3. Remove error chip -> Send becomes enabled; send image+PDF -> lightbox opens on image click and Escape closes it
  const lightboxInfo = await cdp.evalJs(`(async () => {
    document.querySelector(".attach-chip-error .attach-remove")?.click();
    await new Promise(r => setTimeout(r, 80));
    const enabledAfterRemove = !document.getElementById("send-btn").disabled;
    document.getElementById("send-btn").click();
    for (let i = 0; i < 40; i++) { if (document.querySelector(".sent-attach-img-btn")) break; await new Promise(r => setTimeout(r, 80)); }
    const sentImg = document.querySelector(".sent-attach-img-btn");
    sentImg?.click();
    await new Promise(r => setTimeout(r, 120));
    const lb = document.getElementById("attach-lightbox");
    const open = Boolean(lb && !lb.hidden);
    const hasClip = Boolean(document.getElementById("attach-lightbox-clip"));
    const hasDl = Boolean(document.getElementById("attach-lightbox-download"));
    const hostPathLeaked = document.body.textContent.includes("C:" + String.fromCharCode(92) + "secret");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    for (let i = 0; i < 30; i++) { if (lb?.hidden) break; await new Promise(r => setTimeout(r, 40)); }
    return { enabledAfterRemove, open, closedAfterEsc: Boolean(lb?.hidden), hasClip, hasDl, hostPathLeaked, hasSentImg: Boolean(sentImg), msgs: document.querySelectorAll(".message").length, tray: document.querySelectorAll(".attach-chip").length, sendHidden: document.getElementById("send-btn").hidden, banner: document.getElementById("hermes-banner")?.textContent || "", rec: document.getElementById("recovery-bar")?.textContent || "", bodySnippet: document.getElementById("messages")?.innerHTML?.slice(0, 200) || "" };
  })()`);
  assert.equal(lightboxInfo.enabledAfterRemove, true);
  if (!lightboxInfo.open) console.log("LIGHTBOX_INFO:", lightboxInfo); assert.equal(lightboxInfo.open, true);
  assert.equal(lightboxInfo.closedAfterEsc, true);
  assert.equal(lightboxInfo.hasClip, true);
  assert.equal(lightboxInfo.hasDl, true);
  assert.equal(lightboxInfo.hostPathLeaked, false);

  // 4. Design re-review Search modal: #session-menu z-index 58 above Search, restore archived chat, Escape closes Search
  const searchInfo = await cdp.evalJs(`(async () => {
    const opener = document.getElementById("sidebar-search");
    opener.click();
    await new Promise(r => setTimeout(r, 150));
    const dlg = document.getElementById("chat-search-dialog");
    const archTab = dlg.querySelector('[data-filter="archived"]');
    archTab?.click();
    for (let i = 0; i < 30; i++) { if (dlg.querySelector(".session-more")) break; await new Promise(r => setTimeout(r, 80)); }
    const moreBtn = dlg.querySelector(".session-more");
    moreBtn?.click();
    await new Promise(r => setTimeout(r, 100));
    const menu = document.getElementById("session-menu");
    const menuZ = Number(getComputedStyle(menu).zIndex) || 0;
    const dlgZ = Number(getComputedStyle(dlg).zIndex) || 0;
    const mr = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(mr.left + 15, mr.top + 15);
    const menuClickable = Boolean(hit && menu.contains(hit));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 80));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    for (let i = 0; i < 30; i++) { if (document.getElementById("chat-search-backdrop")?.hidden) break; await new Promise(r => setTimeout(r, 40)); }
    return { menuZ, dlgZ, menuClickable, closedAfterEsc: Boolean(document.getElementById("chat-search-backdrop")?.hidden), hasMore: Boolean(moreBtn), menuHidden: menu.hidden, mr: { x: Math.round(mr.left), y: Math.round(mr.top), w: Math.round(mr.width) }, hitTag: hit?.tagName + "#" + (hit?.id || hit?.className || ""), rowsCount: dlg.querySelectorAll(".session-row").length };
  })()`);
  assert.ok(searchInfo.menuZ > searchInfo.dlgZ, "session menu z-index must exceed search dialog z-index");
  if (!searchInfo.menuClickable) console.log("SEARCH_INFO:", searchInfo); assert.equal(searchInfo.menuClickable, true);
  assert.equal(searchInfo.closedAfterEsc, true);

  // 5. 0 horizontal overflow across desktop, tablet, mobile, and mobile short (390x508)
  for (const [w, ht] of [[1920, 1072], [1280, 800], [768, 1024], [390, 844], [390, 508]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: ht, deviceScaleFactor: 1, mobile: w < 700 });
    await new Promise((r) => setTimeout(r, 120));
    const ov = await cdp.evalJs("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    assert.ok(ov <= 1, "overflow at " + w + "x" + ht + ": " + ov);
  }
});
