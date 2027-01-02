import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const UPDATE = "PATCH";

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); }
    });
  });
}

function mockHermes() {
  const sessions = new Map();
  const messages = new Map();
  let n = 0;
  const streams = [];
  let splitKey = "";
  let failUpdate = false;
  let dropStream = false;
  const add = (id, title, rows) => {
    sessions.set(id, { id, title, pinned: false, archived: false, hidden: false, unread: false, message_count: rows.length, model: "muse-1", input_tokens: 4, output_tokens: 2 });
    messages.set(id, rows);
  };
  add("titlehit", "UniqueTitleWord", [{ id: 1, role: "user", content: "hello" }, { id: 2, role: "assistant", content: "hi" }]);
  add("msghit", "Other chat", [{ id: 3, role: "user", content: "buried UniqueMessageWord here" }]);
  add("plain", "Plain chat", [{ id: 4, role: "user", content: "nothing special" }]);
  add("empty1", "Empty one", []);
  add("keep", "Control chat", [{ id: 5, role: "user", content: "keep" }]);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/v1/capabilities") return send(200, { features: { run_stop: true, session_model_lock: true, tool_progress_events: true } });
    if (url.pathname === "/api/model/options") return send(200, { model: "muse-1", providers: [{ id: "local", models: ["muse-1"] }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      if (req.headers.authorization === "Bearer wrong-key") return send(401, { error: "unauthorized" });
      return send(200, { data: [...sessions.values()], sessions: [...sessions.values()] });
    }
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      const body = await readJson(req);
      const id = "new" + (++n);
      add(id, body.title || "New", []);
      return send(201, { session: sessions.get(id), session_id: id });
    }
    const one = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (one) {
      const id = decodeURIComponent(one[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      if (req.method === "GET") return send(200, { session: sessions.get(id), ...sessions.get(id) });
      if (req.method === UPDATE) {
        if (failUpdate) { failUpdate = false; return send(500, { error: "write_failed" }); }
        Object.assign(sessions.get(id), await readJson(req));
        return send(200, sessions.get(id));
      }
      if (req.method === "DELETE") { sessions.delete(id); messages.delete(id); return send(200, { deleted: true }); }
    }
    const exp = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
    if (exp && req.method === "GET") {
      const id = decodeURIComponent(exp[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { session: sessions.get(id), messages: messages.get(id) || [] });
    }
    const msg = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msg && req.method === "GET") {
      const id = decodeURIComponent(msg[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { data: messages.get(id) || [], messages: messages.get(id) || [] });
    }
    const model = url.pathname.match(/^\/api\/sessions\/([^/]+)\/model$/);
    if (model && req.method === "POST") {
      const id = decodeURIComponent(model[1]);
      if (sessions.has(id)) sessions.get(id).model = (await readJson(req)).model;
      return send(200, { ok: true });
    }
    const fork = url.pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (fork && req.method === "POST") {
      const id = decodeURIComponent(fork[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      const body = await readJson(req);
      const next = id + "_fork" + (++n);
      const src = messages.get(id) || [];
      const kept = body.up_to_message_id ? src.filter((row) => Number(row.id) <= Number(body.up_to_message_id)) : [...src];
      add(next, sessions.get(id).title, kept);
      return send(201, { session_id: next, session: sessions.get(next) });
    }
    const stream = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (stream && req.method === "POST") {
      const id = decodeURIComponent(stream[1]);
      const body = await readJson(req);
      streams.push(body);
      const rows = messages.get(id) || [];
      rows.push({ id: 100 + rows.length, role: "user", content: body.message });
      rows.push({ id: 100 + rows.length, role: "assistant", content: "reply to " + body.message, reasoning: "thought" });
      messages.set(id, rows);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const sse = (event, data) => res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
      sse("run.started", { run_id: "run_mock" });
      if (splitKey) {
        sse("assistant.delta", { delta: "before " + splitKey.slice(0, 7) });
        sse("assistant.delta", { delta: splitKey.slice(7) + " after" });
        sse("tool.progress", { tool_name: "_thinking", delta: splitKey.slice(0, 5) });
        sse("tool.progress", { tool_name: "_thinking", delta: splitKey.slice(5) });
        sse("tool.started", { tool_name: "terminal", preview: splitKey.slice(0, 4) });
        sse("tool.completed", { tool_name: "terminal", preview: splitKey.slice(4) });
        splitKey = "";
      } else {
        sse("assistant.delta", { delta: "reply to " + body.message });
      }
      if (dropStream) { dropStream = false; setTimeout(() => res.destroy(), 20); return; }
      sse("run.completed", { messages: rows.filter((row) => row.role !== "user"), usage: { input_tokens: 4, output_tokens: 2 } });
      return res.end();
    }
    if (req.method === "POST" && /\/stop$/.test(url.pathname)) return send(200, { status: "stopping" });
    send(404, { error: "not_found" });
  });
  attachMutationSocket(server, sessions, messages);
  return {
    server, sessions, messages, streams,
    setSplitKey: (v) => { splitKey = v; },
    setFailUpdate: (v) => { failUpdate = v; },
    setDropStream: (v) => { dropStream = v; },
  };
}

async function boot(t, extra = {}) {
  const mock = mockHermes();
  const mockPort = await listen(mock.server);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-c2ids-"));
  const home = mkdtempSync(path.join(tmpdir(), "neyo-c2home-"));
  mkdirSync(path.join(home, "webapp"), { recursive: true });
  writeFileSync(path.join(home, "webapp", "session-token"), "dash-token");
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + mockPort, hermesApiKey: extra.key || "test-key", ...(extra.noWebapp ? {} : { hermesWebappUrl: "http://127.0.0.1:" + mockPort, hermesHome: home }), dataDir, ...extra });
  const port = await listen(app);
  t.after(() => { app.closeAllConnections?.(); app.close(); mock.server.closeAllConnections?.(); mock.server.close(); rmSync(dataDir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  const base = "http://127.0.0.1:" + port;
  const call = async (urlPath, opts) => {
    const response = await fetch(base + urlPath, opts);
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: response.status, data, text };
  };
  return { mock, base, call };
}

const jsonHeaders = { "Content-Type": "application/json" };

test("P4-R17 searching chats finds title and message matches and restores after clear", async (t) => {
  const { call } = await boot(t);
  const title = await call("/api/chat/search?q=UniqueTitleWord");
  const message = await call("/api/chat/search?q=UniqueMessageWord");
  const miss = await call("/api/chat/search?q=zzz-no-match");
  const cleared = await call("/api/chat/search?q=");
  assert.deepEqual(title.data.results.map((r) => r.session_id), ["titlehit"]);
  assert.deepEqual(message.data.results.map((r) => r.session_id), ["msghit"]);
  assert.deepEqual(miss.data.results, []);
  assert.deepEqual(cleared.data.results, []);
});

test("P4-R18 renaming a chat stores a Unicode title", async (t) => {
  const { call, mock } = await boot(t);
  const title = "Café 🚀 日本語";
  const res = await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ title }) });
  assert.equal(res.status, 200);
  assert.equal(mock.sessions.get("plain").title, title);
});

test("P4-R19 pinning and unpinning a chat persists only on that chat", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ pinned: true }) });
  assert.equal(mock.sessions.get("plain").pinned, true);
  assert.equal(mock.sessions.get("keep").pinned, false);
  await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ pinned: false }) });
  assert.equal(mock.sessions.get("plain").pinned, false);
});

test("P4-R20 archiving a chat marks only that chat archived", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ archived: true }) });
  assert.equal(mock.sessions.get("plain").archived, true);
  assert.equal(mock.sessions.get("keep").archived, false);
  assert.equal(mock.sessions.has("plain"), true);
});

test("P4-R21 marking a chat unread persists in Hermes", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ unread: true }) });
  assert.equal(mock.sessions.get("plain").unread, true);
});

test("P4-R22 deleting one chat leaves the other chat intact", async (t) => {
  const { call, mock } = await boot(t);
  const res = await call("/api/chat/sessions/plain", { method: "DELETE" });
  assert.equal(res.status, 200);
  assert.equal(mock.sessions.has("plain"), false);
  assert.equal(mock.sessions.has("keep"), true);
});

test("P4-R37 branching creates a distinct Hermes session", async (t) => {
  const { call, mock } = await boot(t);
  const res = await call("/api/chat/sessions/titlehit/branch", { method: "POST", headers: jsonHeaders, body: "{}" });
  assert.ok(res.status === 200 || res.status === 201);
  const id = res.data.session_id;
  assert.ok(id && id !== "titlehit");
  assert.equal(mock.sessions.has(id), true);
  assert.equal(mock.messages.get("titlehit").length, 2);
});

test("P4-R38 export returns that chat and excludes other chats", async (t) => {
  const { call } = await boot(t);
  const res = await call("/api/chat/sessions/titlehit/export");
  assert.equal(res.status, 200);
  const text = JSON.stringify(res.data);
  assert.match(text, /UniqueTitleWord|hello/);
  assert.equal(text.includes("buried UniqueMessageWord"), false);
});

test("P4-C003 save is unavailable without the web app and export still works", async (t) => {
  const { call } = await boot(t, { noWebapp: true });
  const saved = await call("/api/chat/sessions/titlehit/save", { method: "POST", headers: jsonHeaders, body: "{}" });
  assert.equal(saved.status, 501);
  const exported = await call("/api/chat/sessions/titlehit/export");
  assert.equal(exported.status, 200);
});

test("P4-C004 rewind returns the target user prompt without duplicating it", async (t) => {
  const { call } = await boot(t);
  const res = await call("/api/chat/sessions/titlehit/rewind", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ targetMessageId: 1 }) });
  assert.equal(res.status, 200);
  assert.equal(res.data.rewound, true);
  assert.equal(res.data.prompt, "hello");
});

test("P4-C005 branch from an earlier message keeps history only through that message", async (t) => {
  const { call, mock, base } = await boot(t);
  const res = await call("/api/chat/sessions/titlehit/branch", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ messageId: 1 }) });
  const id = res.data.session_id;
  assert.ok(id);
  const visible = await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(id) + "/messages").then((r) => r.json());
  assert.equal((visible.data || visible.messages).length, 1);
  assert.equal(mock.messages.get("titlehit").length, 2);
});

test("P4-C006 search finds a title term and a term buried in a message", async (t) => {
  const { call } = await boot(t);
  const a = await call("/api/chat/search?q=UniqueTitleWord");
  const b = await call("/api/chat/search?q=UniqueMessageWord");
  assert.equal(a.data.results[0].session_id, "titlehit");
  assert.equal(b.data.results[0].session_id, "msghit");
});

test("P4-C007 hide changes only the target chat", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ hidden: true }) });
  assert.equal(mock.sessions.get("plain").hidden, true);
  assert.equal(mock.sessions.get("keep").hidden, false);
});

test("P4-C008 bulk delete and empty-chat delete leave the control chat", async (t) => {
  const { call, mock } = await boot(t);
  const bulk = await call("/api/chat/sessions/bulk-delete", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ session_ids: ["plain", "msghit"] }) });
  assert.equal(bulk.status, 200);
  assert.equal(mock.sessions.has("plain"), false);
  assert.equal(mock.sessions.has("msghit"), false);
  assert.equal(mock.sessions.has("keep"), true);
  const empty = await call("/api/chat/sessions/empty", { method: "DELETE" });
  assert.equal(empty.status, 200);
  assert.equal(mock.sessions.has("empty1"), false);
  assert.equal(mock.sessions.has("keep"), true);
});

test("P4-E03 no search results is an empty list", async (t) => {
  const { call } = await boot(t);
  const miss = await call("/api/chat/search?q=absolutely-missing-term");
  assert.equal(miss.status, 200);
  assert.deepEqual(miss.data.results, []);
});

test("P4-E04 deleted target returns an error and does not change another chat", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/plain", { method: "DELETE" });
  const rename = await call("/api/chat/sessions/plain", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ title: "Nope" }) });
  const exported = await call("/api/chat/sessions/plain/export");
  assert.equal(rename.status, 404);
  assert.equal(exported.status, 404);
  assert.equal(mock.sessions.get("keep").title, "Control chat");
});

test("P4-E05 failed rename leaves the stored title unchanged", async (t) => {
  const { call, mock } = await boot(t);
  mock.setFailUpdate(true);
  const res = await call("/api/chat/sessions/keep", { method: UPDATE, headers: jsonHeaders, body: JSON.stringify({ title: "Changed" }) });
  assert.equal(res.status, 500);
  assert.equal(mock.sessions.get("keep").title, "Control chat");
});

test("P4-E09 failed export is an error, not a chat file", async (t) => {
  const { call } = await boot(t);
  const res = await call("/api/chat/sessions/missing-chat/export");
  assert.equal(res.status, 404);
  assert.equal(Boolean(res.data?.messages), false);
});

test("P4-S11 bulk delete removes only the selected ids", async (t) => {
  const { call, mock } = await boot(t);
  await call("/api/chat/sessions/bulk-delete", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ session_ids: ["plain"] }) });
  assert.equal(mock.sessions.has("plain"), false);
  assert.equal(mock.sessions.has("keep"), true);
  assert.equal(mock.sessions.has("titlehit"), true);
});

test("P4-S01 split key across stream events is redacted before the browser and on replay", async (t) => {
  const key = "canary-split-QQQQQQQQQQQQQQQQQQQQ";
  const { call, mock, base } = await boot(t, { key });
  mock.setSplitKey(key);
  const started = await fetch(base + "/api/chat", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ turnId: "t_split_key_01", sessionId: "keep", message: "hello" }) });
  const text = await started.text();
  assert.equal(text.includes(key), false);
  assert.equal(text.includes(key.slice(0, 7)) && text.includes(key.slice(7)) && !text.includes("[redacted]"), false);
  const replay = await fetch(base + "/api/chat/events?turnId=t_split_key_01&after=0").then((r) => r.text());
  assert.equal(replay.includes(key), false);
  assert.match(text, /\[redacted\]/);
});

test("P4-E02 status reports a rejected key instead of connected", async (t) => {
  const { call } = await boot(t, { key: "wrong-key" });
  const status = await call("/api/hermes/status");
  assert.equal(status.data.authorized, false);
  assert.match(status.data.message, /rejected the key/);
});

test("P4-RC05 second interruption during recovery does not duplicate the user message", async (t) => {
  const { mock, base } = await boot(t);
  mock.setDropStream(true);
  const first = await fetch(base + "/api/chat", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ turnId: "t_rc05_second", sessionId: "keep", message: "recover me" }) });
  const firstText = await first.text();
  assert.match(firstText, /interrupted/);
  const again = await fetch(base + "/api/chat", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ turnId: "t_rc05_second", sessionId: "keep", message: "recover me" }) });
  assert.equal(again.status, 200);
  const users = mock.messages.get("keep").filter((row) => row.role === "user" && row.content === "recover me");
  assert.equal(users.length, 1);
});
