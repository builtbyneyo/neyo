import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";
import { closeChrome, launchChrome } from "./chrome-helper.mjs";

export const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const UPDATE = "PATCH";
const WIN_CHROME = path.join(process.env.LOCALAPPDATA || "", "hermes", "tools", "chromium-1254", "chrome-win64", "chrome.exe");
const CHROME = process.env.CHROME_BIN || (process.platform === "win32" && existsSync(WIN_CHROME) ? WIN_CHROME : "/usr/bin/google-chrome");

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

export async function startUiHarness() {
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

  const controlRef = { voice: false, turns: [] };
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
      if (controlRef.voice) {
        controlRef.turns.push({ sid, message: b.message });
        const emit = (event, data) => res.write("event: " + event + "\n" + "data: " + JSON.stringify(data) + "\n\n");
        emit("assistant.delta", { delta: "Got your file." });
        emit("assistant.completed", { content: "Got your file." });
        emit("run.completed", { messages: list.filter((m) => m.role !== "user") });
        res.end();
        return;
      }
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

  const control = { holdUpload: false, uploadWaiters: [], audio: [], audioFail: false, transcript: "spoken words", releaseUpload() {} };
  control.releaseUpload = () => {
    control.holdUpload = false;
    for (const resolve of control.uploadWaiters.splice(0)) resolve();
  };
  const webapp = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/audio/")) {
      const raw = (await readBody(req)).toString("utf8");
      control.audio.push({ path: url.pathname, body: raw ? JSON.parse(raw) : {} });
      res.writeHead(control.audioFail ? 503 : 200, { "Content-Type": "application/json" });
      if (control.audioFail) return res.end(JSON.stringify({ detail: "unavailable" }));
      if (url.pathname === "/api/audio/voice-config") return res.end(JSON.stringify({ stt: { mode: "relay", provider: "local" }, tts: { mode: "relay", provider: "piper", available: true } }));
      if (url.pathname === "/api/audio/transcribe") return res.end(JSON.stringify({ ok: true, transcript: control.transcript, provider: "local" }));
      return res.end(JSON.stringify({ ok: true, data_url: "data:audio/wav;base64,UklGRg==", mime_type: "audio/wav", provider: "piper" }));
    }
    if (url.pathname === "/api/chat/file-upload" && req.method === "POST") {
      const buf = await readBody(req);
      if (control.holdUpload) await new Promise((resolve) => control.uploadWaiters.push(resolve));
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
    baseUrl, sessions, messages, dataDir, control, turns: controlRef.turns,
    enableVoice() { controlRef.voice = true; },
    async close() {
      control.releaseUpload();
      app.closeAllConnections?.(); await new Promise((r) => app.close(r));
      webapp.closeAllConnections?.(); await new Promise((r) => webapp.close(r));
      hermes.closeAllConnections?.(); await new Promise((r) => hermes.close(r));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function openCdpPage(url, width, height, t, initScript = "") {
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
  if (initScript) await send("Page.addScriptToEvaluateOnNewDocument", { source: initScript });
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

