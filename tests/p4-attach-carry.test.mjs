import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { attachMutationSocket } from "./mock-mutation-socket.mjs";

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PDF_MIN = Buffer.from("%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n", "utf8");

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

async function bootHarness(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-carry-"));
  const home = mkdtempSync(path.join(tmpdir(), "neyo-carry-home-"));
  mkdirSync(path.join(home, "webapp"), { recursive: true });
  writeFileSync(path.join(home, "webapp", "session-token"), "carry-tok");
  const sessions = new Map();
  const messages = new Map();
  const receivedBodies = [];
  let seq = 10;

  const hermes = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const raw = await readBody(req);
    const jsonBody = () => { try { return JSON.parse(raw.toString("utf8") || "{}"); } catch { return {}; } };
    const send = (st, obj) => { res.writeHead(st, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };

    if (url.pathname === "/v1/health") return send(200, { status: "ok", version: "1.1.2" });
    if (url.pathname === "/api/chat/file-upload" && req.method === "POST") return send(200, { ok: true, path: "/staged/" + (++seq) });
    if (url.pathname === "/v1/capabilities") return send(200, { version: "1.1.2", features: {} });
    if (url.pathname === "/api/model/options") return send(200, { model: "mock-m", providers: [{ id: "local", models: ["mock-m"] }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") return send(200, { sessions: [...sessions.values()], data: [...sessions.values()] });
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      const b = jsonBody();
      const id = "api_c_" + (++seq);
      sessions.set(id, { id, session_id: id, title: b.title || "Chat", message_count: 0 });
      messages.set(id, []);
      return send(201, { session_id: id, session: sessions.get(id) });
    }
    const fm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (fm && req.method === "POST") {
      const srcId = decodeURIComponent(fm[1]);
      const b = jsonBody();
      const nextId = srcId + "_fork_" + (++seq);
      sessions.set(nextId, { id: nextId, session_id: nextId, title: b.title || "Branch", message_count: (messages.get(srcId) || []).length });
      messages.set(nextId, (messages.get(srcId) || []).map((m) => ({ ...m, id: ++seq })));
      return send(201, { session_id: nextId, session: sessions.get(nextId) });
    }
    const mm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mm && req.method === "GET") return send(200, { data: messages.get(decodeURIComponent(mm[1])) || [] });
    const sm = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (sm && req.method === "POST") {
      const sid = decodeURIComponent(sm[1]);
      const b = jsonBody();
      receivedBodies.push({ sid, message: b.message });
      const text = typeof b.message === "string" ? b.message : (b.message.find((p) => p.type === "text")?.text || "");
      const arr = messages.get(sid) || [];
      arr.push({ id: ++seq, role: "user", content: text });
      arr.push({ id: ++seq, role: "assistant", content: "ok" });
      messages.set(sid, arr);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('event: assistant.delta\ndata: {"delta":"ok"}\n\nevent: run.completed\ndata: {"status":"completed"}\n\n');
      return;
    }
    const one = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (one && req.method === "GET") {
      const s = sessions.get(decodeURIComponent(one[1]));
      return s ? send(200, { session: s }) : send(404, { error: "not_found" });
    }
    if (one && req.method === "DELETE") {
      const id = decodeURIComponent(one[1]);
      sessions.delete(id);
      messages.delete(id);
      return send(200, { deleted: true });
    }
    send(404, { error: "not_found" });
  });
  attachMutationSocket(hermes, sessions, messages);
  await new Promise((r) => hermes.listen(0, "127.0.0.1", r));
  const hPort = hermes.address().port;

  const app = createNeyoServer({
    hermesBaseUrl: "http://127.0.0.1:" + hPort,
    hermesApiKey: "carry-key",
    hermesWebappUrl: "http://127.0.0.1:" + hPort,
    hermesHome: home,
    dataDir,
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + app.address().port;

  t.after(async () => {
    app.closeAllConnections?.();
    await new Promise((r) => app.close(r));
    hermes.closeAllConnections?.();
    await new Promise((r) => hermes.close(r));
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  async function upload(sessionId, filename, mime, bytes) {
    const form = new FormData();
    form.append("sessionId", sessionId);
    form.append("file", new Blob([bytes], { type: mime }), filename);
    const r = await fetch(base + "/api/chat/attachments", { method: "POST", body: form });
    assert.equal(r.status, 201);
    return (await r.json()).attachment;
  }

  return { base, upload, receivedBodies, messages };
}

test("Server carries attachments across edit and regenerate without client passing attachmentIds, and copies into branches", async (t) => {
  const { base, upload, receivedBodies, messages } = await bootHarness(t);
  const made = await fetch(base + "/api/chat/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Carry Chat" }),
  }).then((r) => r.json());
  const sid = made.session.id;

  const img = await upload(sid, "pic.png", "image/png", PNG_1X1);
  const txt = await upload(sid, "note.txt", "text/plain", Buffer.from("SECRET_NOTE_TEXT", "utf8"));
  const pdf = await upload(sid, "doc.pdf", "application/pdf", PDF_MIN);

  // Turn 1 with 3 attachments
  const t1 = await fetch(base + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "turn_carry_1", sessionId: sid, message: "Initial prompt", attachmentIds: [img.id, txt.id, pdf.id] }),
  });
  assert.equal(t1.status, 200);
  await t1.text();
  assert.equal(Array.isArray(receivedBodies[0].message), true, "turn 1 has image_url part");

  // 1) REGENERATE: rewind + resend WITHOUT attachmentIds from client
  const rw1 = await fetch(base + "/api/chat/sessions/" + sid + "/rewind", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).then((r) => r.json());
  assert.equal(rw1.rewound, true);
  assert.equal(rw1.attachment_ids.length, 3);

  const regen = await fetch(base + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "turn_carry_2", sessionId: sid, message: rw1.prompt }),
  });
  assert.equal(regen.status, 200);
  await regen.text();
  assert.equal(Array.isArray(receivedBodies[1].message), true, "regenerate carries image_url on server");
  const regenText = receivedBodies[1].message.find((p) => p.type === "text")?.text || "";
  assert.equal((regenText.match(/\[Attached file: note\.txt\]/g) || []).length, 1, "no duplicate inline text block on regenerate");

  // 2) EDIT: rewind + send edited text WITHOUT attachmentIds from client
  const rw2 = await fetch(base + "/api/chat/sessions/" + sid + "/rewind", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).then((r) => r.json());
  assert.equal(rw2.rewound, true);

  const edit = await fetch(base + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "turn_carry_3", sessionId: sid, message: "Edited prompt text" }),
  });
  assert.equal(edit.status, 200);
  await edit.text();
  assert.equal(Array.isArray(receivedBodies[2].message), true, "edit carries image_url on server");
  const editText = receivedBodies[2].message.find((p) => p.type === "text")?.text || "";
  assert.match(editText, /Edited prompt text/);
  assert.match(editText, /SECRET_NOTE_TEXT/);
  const listAfterEdit = await fetch(base + "/api/chat/sessions/" + sid + "/attachments").then((r) => r.json());
  assert.equal(listAfterEdit.attachments.length, 3);

  // Add Turn 2 with a 4th attachment, then branch from Turn 1 -> branch should only have Turn 1's 3 attachments!
  const t2Att = await upload(sid, "later.txt", "text/plain", Buffer.from("LATER_ONLY", "utf8"));
  const t2 = await fetch(base + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "turn_carry_4", sessionId: sid, message: "Second turn", attachmentIds: [t2Att.id] }),
  });
  assert.equal(t2.status, 200);
  await t2.text();

  const curMsgs = messages.get(sid);
  const turn1AssistantId = curMsgs[1].id;
  const br = await fetch(base + "/api/chat/sessions/" + sid + "/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId: turn1AssistantId }),
  }).then((r) => r.json());
  assert.equal(br.trimmed, true);
  const brAtts = await fetch(base + "/api/chat/sessions/" + br.session_id + "/attachments").then((r) => r.json());
  assert.equal(brAtts.attachments.length, 3, "trimmed branch copies only kept turn's attachments");
  assert.equal(brAtts.attachments.some((a) => a.name === "later.txt"), false);
  // Verify branch attachment is independently downloadable
  const dl = await fetch(base + "/api/chat/attachments/" + brAtts.attachments[0].id + "?scope=" + encodeURIComponent(br.session_id));
  assert.equal(dl.status, 200);
});
