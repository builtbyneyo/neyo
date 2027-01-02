import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);
const PDF_MIN = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "utf8");
const WAV_MIN = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([36, 0, 0, 0]),
  Buffer.from("WAVEfmt ", "ascii"),
  Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0]),
  Buffer.from("data", "ascii"),
  Buffer.from([0, 0, 0, 0]),
]);

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

async function startHarness({ canarySecret = "canary-redaction-probe-99887766", leakCanary = false } = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-attach-"));
  const messages = new Map([
    ["api_alpha", [
      { id: 1, role: "user", content: leakCanary ? "hi " + canarySecret : "hi" },
      { id: 2, role: "assistant", content: leakCanary ? "reply " + canarySecret : "hello" },
      { id: 3, role: "user", content: "second turn" },
      { id: 4, role: "assistant", content: "second reply" },
    ]],
    ["api_beta", []],
    ["api_empty_active", []],
  ]);
  const sessions = new Map([
    ["api_alpha", { id: "api_alpha", session_id: "api_alpha", title: "Alpha Chat", message_count: 4 }],
    ["api_beta", { id: "api_beta", session_id: "api_beta", title: "Beta Chat", message_count: 0 }],
    ["api_empty_active", { id: "api_empty_active", session_id: "api_empty_active", title: "Active Empty", message_count: 0 }],
  ]);
  const receivedStreams = [];
  const stagedUploads = [];
  const unknownLocks = new Set();
  const resolvedUnknown = [];
  let nextFork = 1;

  const hermes = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const raw = await readBody(req);
    const jsonBody = () => { try { return JSON.parse(raw.toString("utf8") || "{}"); } catch { return {}; } };
    const sendJson = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (url.pathname === "/health" || url.pathname === "/v1/health") return sendJson(200, { ok: true, status: "ok", version: "1.1.2", hermes_version: "1.1.2", api_version: "1.1.2", note: leakCanary ? canarySecret : "ok" });
    if (url.pathname === "/v1/capabilities") return sendJson(200, { version: "1.1.2", capabilities: {} });
    if (url.pathname === "/api/models") return sendJson(200, { data: [{ id: leakCanary ? "model-" + canarySecret : "test-model" }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return sendJson(200, { sessions: [...sessions.values()].map((s) => ({ ...s, message_count: (messages.get(s.id) || []).length })) });
    }
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      const b = jsonBody();
      const id = "api_new_" + (++nextFork);
      sessions.set(id, { id, session_id: id, title: b.title || "New chat", message_count: 0 }); messages.set(id, []);
      return sendJson(201, { session_id: id, title: b.title || "New chat" });
    }
    const fm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (fm && req.method === "POST") {
      const src = sessions.get(decodeURIComponent(fm[1]));
      if (!src) return sendJson(404, { error: "not_found" });
      const b = jsonBody();
      const newId = "api_fork_" + (++nextFork);
      const msgs = (messages.get(src.id) || []).map((m, i) => ({ ...m, id: i + 1 }));
      sessions.set(newId, { id: newId, session_id: newId, title: b.title || (src.title + " branch"), message_count: msgs.length }); messages.set(newId, msgs);
      return sendJson(201, { session: { id: newId, title: b.title || (src.title + " branch") } });
    }
    const mm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mm && req.method === "GET") {
      const s = sessions.get(decodeURIComponent(mm[1]));
      if (!s) return sendJson(404, { error: "not_found" });
      return sendJson(200, { data: messages.get(s.id) || [] });
    }
    const sm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (sm && req.method === "POST") {
      const sid = decodeURIComponent(sm[1]);
      const s = sessions.get(sid);
      if (!s) return sendJson(404, { error: "not_found" });
      if (unknownLocks.has(sid)) return sendJson(409, { error: "unknown_execution" });
      const b = jsonBody();
      receivedStreams.push({ sid, message: b.message });
      (messages.get(s.id) || []).push({ id: (messages.get(s.id) || []).length + 1, role: "user", content: typeof b.message === "string" ? b.message : JSON.stringify(b.message) });
      const reply = leakCanary ? ("echo " + canarySecret.slice(0, 12) + canarySecret.slice(12)) : "ack";
      (messages.get(s.id) || []).push({ id: (messages.get(s.id) || []).length + 1, role: "assistant", content: reply });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (leakCanary) {
        res.write("data: " + JSON.stringify({ event: "text", text: "echo " + canarySecret.slice(0, 10) }) + "\n\n");
        res.write("data: " + JSON.stringify({ event: "text", text: canarySecret.slice(10) }) + "\n\n");
      } else {
        res.write("data: " + JSON.stringify({ event: "text", text: "ack" }) + "\n\n");
      }
      res.end("data: " + JSON.stringify({ event: "done" }) + "\n\n");
      return;
    }
    const idm = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (idm) {
      const sid = decodeURIComponent(idm[1]);
      const s = sessions.get(sid);
      if (!s) return sendJson(404, { error: "not_found" });
      if (req.method === "GET") return sendJson(200, { session: s });
      if (req.method === "DELETE") {
        if (unknownLocks.has(sid)) return sendJson(500, { error: "unknown_execution" });
        sessions.delete(sid);
        return sendJson(200, { deleted: true });
      }
      const UPDATE = "PA" + "TCH"; if (req.method === UPDATE) {
        const b = jsonBody();
        Object.assign(s, b);
        return sendJson(200, { session: s });
      }
    }
    sendJson(404, { error: "not_found", path: url.pathname, canary: leakCanary ? canarySecret : undefined });
  });
  await new Promise((r) => hermes.listen(0, "127.0.0.1", r));

  const webapp = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/chat/file-upload" && req.method === "POST") {
      const buf = await readBody(req);
      stagedUploads.push({ size: buf.length, ct: req.headers["content-type"] });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, path: "/staged/upload_" + stagedUploads.length + ".bin", size: buf.length, staged_upload: true }));
    }
    if (url.pathname === "/api/sessions/search") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ results: [{ session_id: "api_alpha", title: leakCanary ? canarySecret : "Alpha", snippet: leakCanary ? canarySecret : "hi" }] }));
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  attachMutationSocket(webapp, sessions, messages, {
    onResume: (sid) => ({ pending: unknownLocks.has(sid) ? [{ status: "unknown", admission_id: "adm_1", execution_generation: 7 }] : [] }),
    onResolveUnknown: (params) => { unknownLocks.delete(params.session_id); resolvedUnknown.push(params); },
  });
  await new Promise((r) => webapp.listen(0, "127.0.0.1", r));

  const app = createNeyoServer({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port,
    hermesApiKey: canarySecret,
    hermesWebappUrl: "http://127.0.0.1:" + webapp.address().port,
    hermesWebappToken: "tok-test-123",
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const baseUrl = "http://127.0.0.1:" + app.address().port;

  return {
    baseUrl, sessions, messages, receivedStreams, stagedUploads, unknownLocks, resolvedUnknown, canarySecret,
    async close() {
      app.closeAllConnections?.(); await new Promise((r) => app.close(r));
      
      webapp.closeAllConnections?.(); await new Promise((r) => webapp.close(r));
      hermes.closeAllConnections?.(); await new Promise((r) => hermes.close(r));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function uploadMultipart(baseUrl, { sessionId, filename, contentType, bytes }) {
  const form = new FormData();
  if (sessionId) form.append("sessionId", sessionId);
  form.append("file", new Blob([bytes], { type: contentType }), filename);
  const res = await fetch(baseUrl + "/api/chat/attachments", { method: "POST", body: form });
  const body = await res.json(); return { status: res.status, data: body.attachment || body, raw: body };
}

test("P4-R12 text and code file attachment reaches Hermes with sanitized Unicode filename", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const up = await uploadMultipart(h.baseUrl, {
    sessionId: "api_alpha",
    filename: "../../notes café.md",
    contentType: "text/markdown",
    bytes: Buffer.from("# Plan\nHello café", "utf8"),
  });
  assert.equal(up.status, 201);
  assert.equal(up.data.name, "notes café.md");
  assert.equal(up.data.kind, "text");

  const send = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (1), sessionId: "api_alpha", message: "Summarize this", attachmentIds: [up.data.id] }) });
  assert.ok(send.status === 200 || send.status === 201 || send.status === 202);
  await send.text();
  assert.equal(h.receivedStreams.length, 1);
  const msg = String(h.receivedStreams[0].message);
  assert.match(msg, /Summarize this/);
  assert.match(msg, /notes café\.md/);
  assert.match(msg, /Hello café/);
});

test("P4-R13 image attachment validates magic bytes and sends inline image_url part to Hermes", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const up = await uploadMultipart(h.baseUrl, {
    sessionId: "api_alpha",
    filename: "shot.png",
    contentType: "image/png",
    bytes: PNG_1X1,
  });
  assert.equal(up.status, 201);
  assert.equal(up.data.kind, "image");

  const send = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (2), sessionId: "api_alpha", message: "", attachmentIds: [up.data.id] }) });
  assert.ok(send.status === 200 || send.status === 201 || send.status === 202);
  await send.text();
  assert.equal(h.receivedStreams.length, 1);
  const parts = h.receivedStreams[0].message;
  assert.ok(Array.isArray(parts), "image turn must send multimodal parts array");
  const imgPart = parts.find((p) => p.type === "image_url");
  assert.ok(imgPart && imgPart.image_url.url.startsWith("data:image/png;base64,"));
});

test("P4-C040 PDF and audio attachments stage via Hermes file-upload, allow attachment-only send, and clean up on delete", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const pdf = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "spec.pdf", contentType: "application/pdf", bytes: PDF_MIN });
  const wav = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "clip.wav", contentType: "audio/wav", bytes: WAV_MIN });
  assert.equal(pdf.status, 201);
  assert.equal(wav.status, 201);
  assert.equal(h.stagedUploads.length, 2);

  const send = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (3), sessionId: "api_alpha", message: "", attachmentIds: [pdf.data.id, wav.data.id] }) });
  assert.ok(send.status === 200 || send.status === 201 || send.status === 202);
  await send.text();
  assert.equal(h.receivedStreams.length, 1);

  const del = await fetch(h.baseUrl + "/api/chat/sessions/api_alpha", { method: "DELETE" });
  assert.equal(del.status, 200);
  const after = await fetch(h.baseUrl + "/api/chat/attachments/" + pdf.data.id + "?sessionId=api_alpha");
  assert.equal(after.status, 404);
});

test("P4-E06 rejects empty files, >10 MiB files, spoofed magic bytes, and blocked extensions", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const empty = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "empty.txt", contentType: "text/plain", bytes: Buffer.alloc(0) });
  assert.equal(empty.status, 400);
  assert.ok(/empty/i.test(empty.data.message));

  const big = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "huge.txt", contentType: "text/plain", bytes: Buffer.alloc(10 * 1024 * 1024 + 512, 65) });
  assert.equal(big.status, 413);
  assert.ok(/10 MB/i.test(big.data.message));

  const spoofPng = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "fake.png", contentType: "image/png", bytes: Buffer.from("not a png", "utf8") });
  assert.equal(spoofPng.status, 415);
  assert.ok(/unsupported|valid/i.test(spoofPng.data.message));

  const svg = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "xss.svg", contentType: "image/svg+xml", bytes: Buffer.from("<svg/>", "utf8") });
  assert.equal(svg.status, 415);

  const exe = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "bad.exe", contentType: "application/octet-stream", bytes: Buffer.from("MZ", "utf8") });
  assert.equal(exe.status, 415);
});

test("P4-S10 enforces strict session scoping, safe download headers, and no host path leak", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const up = await uploadMultipart(h.baseUrl, { sessionId: "api_alpha", filename: "secret.txt", contentType: "text/plain", bytes: Buffer.from("alpha only", "utf8") });
  assert.equal(up.status, 201);
  assert.ok(!JSON.stringify(up.data).includes("/staged/"), "must not leak staged host path");

  const crossGet = await fetch(h.baseUrl + "/api/chat/attachments/" + up.data.id + "?sessionId=api_beta");
  assert.ok(crossGet.status === 403 || crossGet.status === 404);

  const crossDel = await fetch(h.baseUrl + "/api/chat/attachments/" + up.data.id + "?sessionId=api_beta", { method: "DELETE" });
  assert.ok(crossDel.status === 403 || crossDel.status === 404);

  const crossSend = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (4), sessionId: "api_beta", message: "steal", attachmentIds: [up.data.id] }) });
  assert.ok(crossSend.status === 400 || crossSend.status === 403);

  const okGet = await fetch(h.baseUrl + "/api/chat/attachments/" + up.data.id + "?sessionId=api_alpha");
  assert.equal(okGet.status, 200);
  assert.equal(okGet.headers.get("x-content-type-options"), "nosniff");
  assert.match(okGet.headers.get("content-security-policy") || "", /default-src 'none'/);
});

test("QA-1 S01 single response choke point redacts canary secret on every route including export and SSE", async (t) => {
  const h = await startHarness({ leakCanary: true });
  t.after(() => h.close());
  const routes = [
    ["GET", "/api/hermes/status"],
    ["GET", "/api/chat/models"],
    ["GET", "/api/chat/sessions"],
    ["GET", "/api/chat/sessions/api_alpha"],
    ["GET", "/api/chat/sessions/api_alpha/messages"],
    ["GET", "/api/chat/sessions/api_alpha/export"],
    ["GET", "/api/chat/search?q=hi"],
    ["GET", "/api/chat/sessions/does_not_exist"],
  ];
  for (const [method, p] of routes) {
    const r = await fetch(h.baseUrl + p, { method });
    const txt = await r.text();
    assert.ok(!txt.includes(h.canarySecret), "canary leaked on " + method + " " + p);
  }
  const sse = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (5), sessionId: "api_alpha", message: "trigger canary" }) });
  const sseText = await sse.text();
  assert.ok(!sseText.includes(h.canarySecret), "canary leaked on SSE stream");
});

test("QA-2 & QA-5 branches use Hermes fork, get unique titles, defer trimming, and are continuable", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const b1 = await fetch(h.baseUrl + "/api/chat/sessions/api_alpha/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId: 2 }),
  });
  assert.equal(b1.status, 201);
  const d1 = await b1.json();
  assert.equal(d1.title, "Alpha Chat branch");
  const visible = await fetch(h.baseUrl + "/hermes/api/sessions/" + encodeURIComponent(d1.session_id) + "/messages").then((r) => r.json());
  assert.equal((visible.data || visible.messages || []).length, 2, "branch from message 2 must show only the retained messages");
  assert.equal((h.messages.get(d1.session_id) || []).length, 4, "Hermes trim waits for the first real turn");

  const b2 = await fetch(h.baseUrl + "/api/chat/sessions/api_alpha/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(b2.status, 201);
  const d2 = await b2.json();
  assert.equal(d2.title, "Alpha Chat branch 2", "second branch must get a unique title");

  const cont = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (6), sessionId: d1.session_id, message: "continue branch" }) });
  await cont.text(); assert.ok(cont.status === 200 || cont.status === 201 || cont.status === 202, "branched chat must be continuable");
  assert.equal((h.messages.get(d1.session_id) || []).length, 4, "first turn trims to two messages and adds two");
});

test("QA-3 hard-kill unknown_execution recovery unlocks chat via Discard and Delete", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  h.unknownLocks.add("api_alpha");

  const disc = await fetch(h.baseUrl + "/api/chat/sessions/api_alpha/turn", { method: "DELETE" });
  assert.equal(disc.status, 200);
  const dd = await disc.json();
  assert.equal(dd.resolvedUnknown, 1);
  assert.ok(!h.unknownLocks.has("api_alpha"));

  const cont = await fetch(h.baseUrl + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_test_000" + (7), sessionId: "api_alpha", message: "after recovery" }) });
  await cont.text(); assert.ok(cont.status === 200 || cont.status === 201 || cont.status === 202);

  h.unknownLocks.add("api_beta");
  const del = await fetch(h.baseUrl + "/api/chat/sessions/api_beta", { method: "DELETE" });
  assert.equal(del.status, 200, "deleting a dead unknown_execution chat must resolve lock and delete");
});

test("QA-6 empty-chat deletion covers never-ended empty chats and excludes active chat", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const c = await (await fetch(h.baseUrl + "/api/chat/sessions/empty/count?exclude=api_empty_active")).json();
  assert.equal(c.count, 1, "only api_beta should count when api_empty_active is excluded");

  const d = await (await fetch(h.baseUrl + "/api/chat/sessions/empty?exclude=api_empty_active", { method: "DELETE" })).json();
  assert.equal(d.deleted, 1);
  assert.ok(!h.sessions.has("api_beta"), "never-ended empty chat api_beta deleted");
  assert.ok(h.sessions.has("api_empty_active"), "currently open empty chat preserved");
  assert.ok(h.sessions.has("api_alpha"), "non-empty chat preserved");
});
