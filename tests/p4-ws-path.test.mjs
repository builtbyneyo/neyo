import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const KEY = "ws-api-" + "key-" + "K".repeat(12);
const DASH = "ws-dash-" + "token-" + "T".repeat(8);

function accept(key) {
  return createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}

function encodeText(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const head = Buffer.alloc(4);
  head[0] = 0x81;
  head[1] = 126;
  head.writeUInt16BE(payload.length, 2);
  return Buffer.concat([head, payload]);
}

function decodeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const second = buffer[offset + 1];
    const masked = (second & 0x80) !== 0;
    let len = second & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    let payload = buffer.subarray(pos + maskLen, pos + maskLen + len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
    }
    messages.push(payload.toString("utf8"));
    offset = pos + maskLen + len;
  }
  return { messages, rest: buffer.subarray(offset) };
}

function startMock(options = {}) {
  const seen = { submits: [], interrupts: 0, locks: [], creates: 0 };
  const sessions = new Map();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };

    if (url.pathname === "/api/sessions" && req.method === "POST") {
      seen.apiCreates = (seen.apiCreates || 0) + 1;
      const id = "api_" + seen.apiCreates;
      sessions.set(id, { id, title: "New", message_count: 0 });
      return send(201, { session: { id }, session_id: id });
    }
    const stream = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (stream && req.method === "POST") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const parsed = JSON.parse(body || "{}");
        seen.submits.push(parsed);
        const sid = decodeURIComponent(stream[1]);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const frame = (event, data) => res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
        frame("run.started", { run_id: "run_" + sid, session_id: sid });
        if (options.mode === "error") {
          frame("run.failed", { error: "model failed " + KEY });
          return res.end();
        }
        if (options.mode === "hold") {
          seen.holdRes = res;
          frame("assistant.delta", { delta: "partial" });
          const timer = setInterval(() => {}, 1000);
          req.on("close", () => clearInterval(timer));
          return;
        }
        const secret = options.splitSecret || "";
        if (secret) {
          frame("assistant.delta", { delta: "before " + secret.slice(0, 6) });
          frame("assistant.delta", { delta: secret.slice(6) + " after" });
          frame("reasoning.delta", { text: secret.slice(0, 4) });
          frame("reasoning.delta", { text: secret.slice(4) });
          frame("tool.started", { tool: "terminal", preview: secret.slice(0, 5) });
          frame("tool.completed", { tool: "terminal", preview: secret.slice(5) });
        } else {
          frame("reasoning.delta", { text: "thinking live" });
          frame("tool.started", { tool: "terminal", preview: "ls" });
          frame("tool.completed", { tool: "terminal", preview: "ok" });
          frame("assistant.delta", { delta: "hello from api" });
          frame("usage", { usage: { input_tokens: 3, output_tokens: 2 } });
        }
        frame("run.completed", { session_id: sid });
        res.end();
      });
      return;
    }
    const stop = url.pathname.match(/^\/v1\/runs\/([^/]+)\/stop$/);
    if (stop && req.method === "POST") {
      seen.interrupts += 1;
      if (seen.holdRes && !seen.holdRes.writableEnded) {
        seen.holdRes.write("event: run.cancelled\ndata: {}\n\n");
        seen.holdRes.end();
      }
      return send(200, { status: "stopping" });
    }
    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/v1/capabilities") return send(200, { features: { run_stop: true, session_model_lock: true, tool_progress_events: true } });
    if (url.pathname === "/api/sessions" && req.method === "GET") return send(200, { data: [...sessions.values()] });
    const one = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (one && req.method === "GET") {
      const id = decodeURIComponent(one[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { session: sessions.get(id), ...sessions.get(id) });
    }
    const model = url.pathname.match(/^\/api\/sessions\/([^/]+)\/model$/);
    if (model && req.method === "POST") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        seen.locks.push(JSON.parse(body || "{}"));
        send(200, { ok: true });
      });
      return;
    }
    const messages = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (messages) return send(200, { data: [] });
    send(404, { error: "not_found" });
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept(key) + "\r\n\r\n");
    let buf = Buffer.alloc(0);
    const send = (obj) => socket.write(encodeText(JSON.stringify(obj)));
    const event = (type, payload) => send({ method: "event", params: { type, session_id: payload.session_id, payload } });
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const decoded = decodeFrames(buf);
      buf = decoded.rest;
      for (const raw of decoded.messages) {
        let msg;
        try { msg = JSON.parse(raw); } catch { continue; }
        if (msg.method === "session.create") {
          seen.creates += 1;
          const id = "local-" + (seen.creates);
          sessions.set(id, { id, title: msg.params?.title || "New", message_count: 0 });
          send({ id: msg.id, result: { session_id: id } });
        } else if (msg.method === "session.resume") {
          send({ id: msg.id, result: { session_id: msg.params.session_id } });
        } else if (msg.method === "session.interrupt") {
          seen.interrupts += 1;
          send({ id: msg.id, result: { ok: true } });
        } else if (msg.method === "prompt.submit") {
          seen.submits.push(msg.params);
          send({ id: msg.id, result: { ok: true } });
          const sid = msg.params.session_id;
          if (options.mode === "error") {
            event("message.error", { session_id: sid, message: "model failed " + KEY });
            continue;
          }
          if (options.mode === "hold") {
            event("message.delta", { session_id: sid, delta: "partial" });
            continue;
          }
          const secret = options.splitSecret || "";
          if (secret) {
            event("message.delta", { session_id: sid, delta: "before " + secret.slice(0, 6), text: "before " + secret.slice(0, 6) });
            event("message.delta", { session_id: sid, delta: secret.slice(6) + " after", text: secret.slice(6) + " after" });
            event("reasoning.delta", { session_id: sid, text: secret.slice(0, 4) });
            event("reasoning.delta", { session_id: sid, text: secret.slice(4) });
            event("tool.start", { session_id: sid, tool: "terminal", preview: secret.slice(0, 5) });
            event("tool.complete", { session_id: sid, tool: "terminal", preview: secret.slice(5) });
          } else {
            event("reasoning.delta", { session_id: sid, text: "thinking live" });
            event("tool.start", { session_id: sid, tool: "terminal", preview: "ls" });
            event("tool.complete", { session_id: sid, tool: "terminal", preview: "ok" });
            event("message.delta", { session_id: sid, delta: "hello from ws" });
            event("session.usage", { session_id: sid, usage: { input_tokens: 3, output_tokens: 2 } });
          }
          event("message.complete", { session_id: sid, content: "hello from ws", reasoning: "" });
        } else {
          send({ id: msg.id, result: {} });
        }
      }
    });
  });
  return { server, seen, sessions };
}

async function boot(t, options = {}) {
  const mock = startMock(options);
  const mockPort = await listen(mock.server);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-ws-"));
  const home = mkdtempSync(path.join(tmpdir(), "neyo-home-"));
  mkdirSync(path.join(home, "webapp"), { recursive: true });
  writeFileSync(path.join(home, "webapp", "session-token"), DASH);
  const app = createNeyoServer({
    hermesBaseUrl: "http://127.0.0.1:" + mockPort,
    hermesApiKey: KEY,
    hermesWebappUrl: "http://127.0.0.1:" + mockPort,
    hermesHome: home,
    dataDir,
  });
  const port = await listen(app);
  t.after(() => { app.close(); mock.server.close(); rmSync(dataDir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  return { mock, base: "http://127.0.0.1:" + port };
}

async function turn(base, body) {
  const res = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, text: await res.text() };
}

test("single API path with webapp configured: streams text, reasoning, tool progress and usage", async (t) => {
  const { mock, base } = await boot(t);
  const res = await turn(base, { turnId: "t_ws_stream_01", message: "hello", model: "muse-1" });
  assert.equal(res.status, 200);
  assert.match(res.text, /hello from api/);
  assert.equal(mock.seen.creates, 0);
  assert.match(res.text, /thinking live/);
  assert.match(res.text, /tool\.started|tool\.completed/);
  assert.match(res.text, /usage/);
  assert.equal((mock.seen.apiCreates || 0) >= 1, true);
});

test("WS path sends default tone in api_text and locks the model", async (t) => {
  const { mock, base } = await boot(t);
  await turn(base, { turnId: "t_ws_tone_01", message: "hello tone", model: "muse-1", reasoningEffort: "high" });
  const submit = mock.seen.submits[0];
  assert.ok(submit);
  assert.equal(submit.message, "hello tone");
  assert.match(String(submit.system_message || ""), /./);
  assert.equal(submit.model, "muse-1");
  assert.equal(mock.seen.locks.some((row) => row.model === "muse-1"), true);
  assert.equal(mock.seen.creates, 0);
});

test("WS path duplicate turn id does not submit twice", async (t) => {
  const { mock, base } = await boot(t);
  await turn(base, { turnId: "t_ws_dup_01", message: "once" });
  await turn(base, { turnId: "t_ws_dup_01", message: "once" });
  assert.equal(mock.seen.submits.length, 1);
});

test("WS path stop interrupts the web app session", async (t) => {
  const { mock, base } = await boot(t, { mode: "hold" });
  const pending = fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "t_ws_stop_01", message: "stop me" }) });
  await new Promise((r) => setTimeout(r, 150));
  const stopped = await fetch(base + "/api/chat/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "t_ws_stop_01" }) });
  assert.ok(stopped.status === 200 || stopped.status === 202);
  const text = await (await pending).text();
  assert.equal(mock.seen.interrupts >= 1, true);
  assert.match(text, /cancelled|stopping|interrupted/);
});

test("WS path reconnect replays events without the secret", async (t) => {
  const { base } = await boot(t, { splitSecret: KEY });
  const first = await turn(base, { turnId: "t_ws_replay_01", message: "split" });
  assert.equal(first.text.includes(KEY), false);
  const replay = await fetch(base + "/api/chat/events?turnId=t_ws_replay_01&after=0").then((r) => r.text());
  assert.equal(replay.includes(KEY), false);
  assert.match(replay, /\[redacted\]/);
});

test("WS path redacts a dashboard token split across text, reasoning and tool events", async (t) => {
  const { base } = await boot(t, { splitSecret: DASH });
  const res = await turn(base, { turnId: "t_ws_token_01", message: "split token" });
  assert.equal(res.text.includes(DASH), false);
  assert.match(res.text, /\[redacted\]/);
});

test("WS path reports a model error without leaking the key", async (t) => {
  const { base } = await boot(t, { mode: "error" });
  const res = await turn(base, { turnId: "t_ws_error_01", message: "fail" });
  assert.equal(res.text.includes(KEY), false);
  assert.match(res.text, /error|failed|interrupted/i);
});
