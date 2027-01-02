import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch { resolve({}); }
    });
  });
}

function startMockHermes() {
  const sessions = new Map([
    ["s1", { id: "s1", title: "Alpha Chat", pinned: false, archived: false, hidden: false, unread: false, message_count: 2 }],
    ["s2", { id: "s2", title: "Empty Draft", pinned: false, archived: false, hidden: false, unread: false, message_count: 0 }],
    ["s3", { id: "s3", title: "Keep Me", pinned: false, archived: false, hidden: false, unread: false, message_count: 1 }],
  ]);
  const messages = new Map([
    ["s1", [
      { id: 10, role: "user", content: "Hello quantum physics" },
      { id: 11, role: "assistant", content: "Quantum physics is fascinating." },
    ]],
    ["s2", []],
    ["s3", [{ id: 20, role: "user", content: "Stay safe" }]],
  ]);
  let dropNextStream = false;
  let modelSetCalls = [];

  const api = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.method === "GET" && url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (req.method === "GET" && url.pathname === "/api/model/options") {
      return send(200, { model: "muse-1", providers: [{ id: "local", models: ["muse-1", "muse-2"] }] });
    }
    if (req.method === "GET" && url.pathname === "/api/sessions") {
      return send(200, { sessions: [...sessions.values()] });
    }
    const exp = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
    if (exp && req.method === "GET") {
      const id = decodeURIComponent(exp[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { session: sessions.get(id), messages: messages.get(id) || [] });
    }
    if (req.method === "POST" && url.pathname === "/api/sessions") {
      const body = await readJson(req);
      const id = "s" + (sessions.size + 10);
      const row = { id, title: body.title || "New", pinned: false, archived: false, hidden: false, unread: false, message_count: 0 };
      sessions.set(id, row);
      messages.set(id, []);
      return send(201, { session: row, session_id: id });
    }
    const sMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sMatch) {
      const id = decodeURIComponent(sMatch[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      if (req.method === "GET") return send(200, sessions.get(id));
      if (req.method === "PATCH") {
        const body = await readJson(req);
        Object.assign(sessions.get(id), body);
        return send(200, sessions.get(id));
      }
      if (req.method === "DELETE") {
        sessions.delete(id);
        messages.delete(id);
        return send(200, { deleted: true });
      }
    }
    const mMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mMatch && req.method === "GET") {
      const id = decodeURIComponent(mMatch[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { messages: messages.get(id) || [] });
    }
    const fMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (fMatch && req.method === "POST") {
      const id = decodeURIComponent(fMatch[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      const body = await readJson(req);
      const nextId = id + "_branch";
      sessions.set(nextId, { ...sessions.get(id), id: nextId, title: sessions.get(id).title + " (branch)" });
      const src = messages.get(id) || [];
      messages.set(nextId, body.up_to_message_id ? src.filter((m) => m.id <= body.up_to_message_id) : [...src]);
      return send(201, { session_id: nextId, parent_session_id: id });
    }
    const cMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (cMatch && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: run.started\ndata: " + JSON.stringify({ run_id: "run_1" }) + "\n\n");
      res.write("event: assistant.delta\ndata: " + JSON.stringify({ delta: "Partial " }) + "\n\n");
      if (dropNextStream) {
        dropNextStream = false;
        setTimeout(() => res.destroy(), 30);
        return;
      }
      res.write("event: run.completed\ndata: " + JSON.stringify({ response: "Partial done" }) + "\n\n");
      return res.end();
    }
    send(404, { error: "not_found" });
  });

  const webapp = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.headers["x-hermes-session-token"] !== "tok123") return send(401, { error: "unauthorized" });
    if (req.method === "POST" && url.pathname === "/api/model/set") {
      const body = await readJson(req);
      modelSetCalls.push(body);
      return send(200, { ok: true, model: body.model });
    }
    if (req.method === "GET" && url.pathname === "/api/sessions") {
      return send(200, { sessions: [...sessions.values()] });
    }
    const exp = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
    if (exp && req.method === "GET") {
      const id = decodeURIComponent(exp[1]);
      if (!sessions.has(id)) return send(404, { error: "not_found" });
      return send(200, { session: sessions.get(id), messages: messages.get(id) || [] });
    }
    send(404, { error: "not_found" });
  });
  attachMutationSocket(webapp, sessions, messages);

  return {
    api, webapp, sessions, messages, modelSetCalls,
    setDropNextStream: (v) => { dropNextStream = v; },
  };
}

test("P4-R17..22 P4-R37..38 P4-C003..008 P4-E03..04 P4-RC04 chunk 2 server routes & default-model", async (t) => {
  const mock = startMockHermes();
  const apiPort = await listen(mock.api);
  const webPort = await listen(mock.webapp);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "neyo-p4c2-"));
  const server = createNeyoServer({
    port: 0,
    hermesBaseUrl: "http://127.0.0.1:" + apiPort,
    hermesWebappUrl: "http://127.0.0.1:" + webPort,
    hermesWebappToken: "tok123",
    dataDir,
  });
  const port = await listen(server);
  const base = "http://127.0.0.1:" + port;
  t.after(() => { server.closeAllConnections?.(); server.close(); mock.api.closeAllConnections?.(); mock.api.close(); mock.webapp.closeAllConnections?.(); mock.webapp.close(); rmSync(dataDir, { recursive: true, force: true }); });

  // Search titles & message text + empty results (P4-R17, P4-C006, P4-E03)
  const sHit = await fetch(base + "/api/chat/search?q=quantum").then((r) => r.json());
  assert.equal(sHit.results.length, 1);
  assert.equal(sHit.results[0].session_id, "s1");
  const sMiss = await fetch(base + "/api/chat/search?q=nonexistent_xyz").then((r) => r.json());
  assert.deepEqual(sMiss.results, []);

  // Rename (Unicode), Pin, Archive, Hide, Mark Unread (P4-R18..21, P4-C007)
  const uni = "Café 🚀 日本語";
  const rRename = await fetch(base + "/api/chat/sessions/s1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: uni, pinned: true, unread: true, archived: true, hidden: false }),
  });
  assert.equal(rRename.status, 200);
  assert.equal(mock.sessions.get("s1").title, uni);
  assert.equal(mock.sessions.get("s1").pinned, true);
  assert.equal(mock.sessions.get("s1").unread, true);
  assert.equal(mock.sessions.get("s1").archived, true);

  // Branch whole chat & from earlier message (P4-R37, P4-C005)
  const rBranch = await fetch(base + "/api/chat/sessions/s1/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId: 10 }),
  }).then((r) => r.json());
  assert.equal(rBranch.session_id, "s1_branch");
  assert.equal((await fetch(base + "/hermes/api/sessions/s1_branch/messages").then((r) => r.json()).then((d) => d.data || d.messages)).length, 1);

  // Export JSON (P4-R38, P4-C003)
  const exp = await fetch(base + "/api/chat/sessions/s1/export").then((r) => r.json());
  assert.equal(exp.session.id, "s1");
  assert.equal(exp.messages.length, 2);

  // Rewind (P4-R15, P4-R16, P4-C004)
  const rew = await fetch(base + "/api/chat/sessions/s1/rewind", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetMessageId: 10 }),
  }).then((r) => r.json());
  assert.equal(rew.rewound, true);
  assert.equal(rew.prompt, "Hello quantum physics");

  // Empty count & delete empty only (P4-C008, P4-S11)
  const eCount = await fetch(base + "/api/chat/sessions/empty/count").then((r) => r.json());
  assert.ok(eCount.count >= 1);
  const eDel = await fetch(base + "/api/chat/sessions/empty", { method: "DELETE" }).then((r) => r.json());
  assert.ok(eDel.deleted >= 1);
  assert.equal(mock.sessions.has("s2"), false);
  assert.equal(mock.sessions.has("s3"), true);

  // Bulk delete deletes only selected (P4-C008, P4-S11)
  const bDel = await fetch(base + "/api/chat/sessions/bulk-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_ids: ["s1_branch"] }),
  }).then((r) => r.json());
  assert.equal(bDel.deleted, 1);
  assert.equal(mock.sessions.has("s1_branch"), false);
  assert.equal(mock.sessions.has("s3"), true);

  // Missing target 404 (P4-E04)
  const r404 = await fetch(base + "/api/chat/sessions/does_not_exist", { method: "DELETE" });
  assert.equal(r404.status, 404);

  // Default model decision: calls Hermes POST /api/model/set when webapp available
  const rDef = await fetch(base + "/api/chat/default-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "muse-2" }),
  }).then((r) => r.json());
  assert.equal(rDef.source, "hermes");
  assert.equal(mock.modelSetCalls.length, 1);
  assert.equal(mock.modelSetCalls[0].model, "muse-2");
  assert.equal(mock.modelSetCalls[0].scope, "main");

  // P4-RC04: mid-run upstream drop emits neyo.error & finishes interrupted (never hangs)
  mock.setDropNextStream(true);
  const tStart = await fetch(base + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "t_rc04_midrun_drop", sessionId: "s1", message: "test drop" }),
  });
  assert.equal(tStart.status, 200);
  const sseText = await tStart.text();
  assert.match(sseText, /event: neyo.error/);
  assert.match(sseText, /"status":"interrupted"/);
});
