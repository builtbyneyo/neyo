import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const HERMES_URL = process.env.NEYO_REAL_HERMES_URL || "";
const WEBAPP_URL = process.env.NEYO_REAL_WEBAPP_URL || "";
const HERMES_HOME = process.env.NEYO_REAL_HERMES_HOME || "";
const HERMES_KEY = process.env.NEYO_REAL_HERMES_KEY || "";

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

function loadWebappToken() {
  if (process.env.NEYO_REAL_WEBAPP_TOKEN) return process.env.NEYO_REAL_WEBAPP_TOKEN;
  if (!HERMES_HOME) return "";
  try { return readFileSync(path.join(HERMES_HOME, "webapp", "session-token"), "utf8").trim(); } catch { return ""; }
}

async function startRealNeyo(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-real-att-"));
  const app = createNeyoServer({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    hermesBaseUrl: HERMES_URL,
    hermesApiKey: HERMES_KEY,
    hermesWebappUrl: WEBAPP_URL,
    hermesWebappToken: loadWebappToken(),
    hermesHome: HERMES_HOME,
  });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const baseUrl = "http://127.0.0.1:" + app.address().port;
  const createdSessions = [];
  t.after(async () => {
    for (const id of createdSessions) {
      await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    }
    await new Promise((r) => app.close(r));
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { baseUrl, createdSessions };
}

async function uploadFile(baseUrl, { sessionId, filename, contentType, bytes }) {
  const form = new FormData();
  if (sessionId) form.append("sessionId", sessionId);
  form.append("file", new Blob([bytes], { type: contentType }), filename);
  const res = await fetch(baseUrl + "/api/chat/attachments", { method: "POST", body: form });
  return { status: res.status, data: await res.json() };
}

async function sendTurn(baseUrl, { sessionId, message, attachmentIds = [] }) {
  const turnId = "turn_real_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  const res = await fetch(baseUrl + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId, sessionId, message, attachmentIds }),
  });
  const text = await res.text();
  const sessMatch = text.match(/"session_id":"([^"]+)"/) || text.match(/"sessionId":"([^"]+)"/);
  return { status: res.status, text, sessionId: sessMatch ? sessMatch[1] : sessionId };
}

test("Real Hermes: text, PNG, PDF, and WAV attachments, scoping, and cleanup", { skip: !HERMES_URL }, async (t) => {
  const { baseUrl, createdSessions } = await startRealNeyo(t);
  const cr = await (await fetch(baseUrl + "/hermes/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Real Attach Test" }),
  })).json();
  const sid = cr.session_id || cr.session?.id || cr.id;
  assert.ok(sid);
  createdSessions.push(sid);

  const txt = await uploadFile(baseUrl, { sessionId: sid, filename: "note.txt", contentType: "text/plain", bytes: Buffer.from("Real Hermes text payload", "utf8") });
  assert.equal(txt.status, 201);
  const png = await uploadFile(baseUrl, { sessionId: sid, filename: "dot.png", contentType: "image/png", bytes: PNG_1X1 });
  assert.equal(png.status, 201);
  const pdf = await uploadFile(baseUrl, { sessionId: sid, filename: "doc.pdf", contentType: "application/pdf", bytes: PDF_MIN });
  assert.equal(pdf.status, 201);
  const wav = await uploadFile(baseUrl, { sessionId: sid, filename: "tone.wav", contentType: "audio/wav", bytes: WAV_MIN });
  assert.equal(wav.status, 201);

  const t1 = await sendTurn(baseUrl, { sessionId: sid, message: "Reply with OK.", attachmentIds: [txt.data.attachment.id, png.data.attachment.id] });
  assert.equal(t1.status, 200);
  const t2 = await sendTurn(baseUrl, { sessionId: sid, message: "", attachmentIds: [pdf.data.attachment.id, wav.data.attachment.id] });
  assert.equal(t2.status, 200);

  const list = await (await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(sid) + "/attachments")).json();
  assert.equal(list.attachments.length, 4);
});

test("Real Hermes: branch via fork gets unique titles, is continuable, and is rewindable", { skip: !HERMES_URL }, async (t) => {
  const { baseUrl, createdSessions } = await startRealNeyo(t);
  const cr = await (await fetch(baseUrl + "/hermes/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Real Branch Base" }),
  })).json();
  const sid = cr.session_id || cr.session?.id || cr.id;
  assert.ok(sid);
  createdSessions.push(sid);

  const t1 = await sendTurn(baseUrl, { sessionId: sid, message: "Say one word: alpha." });
  assert.equal(t1.status, 200);
  const t2 = await sendTurn(baseUrl, { sessionId: sid, message: "Say one word: beta." });
  assert.equal(t2.status, 200);

  const msgs = await (await fetch(baseUrl + "/hermes/api/sessions/" + encodeURIComponent(sid) + "/messages")).json();
  const arr = msgs.data || msgs.messages || [];
  assert.ok(arr.length >= 4, "expected at least 4 messages before branching");

  // Branch from end of turn 1 (assistant reply arr[1])
  const b1Res = await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(sid) + "/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId: arr[1].id }),
  });
  assert.equal(b1Res.status, 201);
  const b1 = await b1Res.json();
  assert.ok(b1.session_id);
  createdSessions.push(b1.session_id);
  assert.equal(b1.title, "Real Branch Base branch");

  // Second branch must get a unique title
  const b2Res = await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(sid) + "/branch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(b2Res.status, 201);
  const b2 = await b2Res.json();
  createdSessions.push(b2.session_id);
  assert.equal(b2.title, "Real Branch Base branch 2");

  // Continue branch 1 with a new real turn!
  const cont = await sendTurn(baseUrl, { sessionId: b1.session_id, message: "Say one word: gamma." });
  assert.equal(cont.status, 200, "branched chat must be continuable on real Hermes");
  const b1Msgs = await (await fetch(baseUrl + "/hermes/api/sessions/" + encodeURIComponent(b1.session_id) + "/messages")).json();
  const b1Arr = b1Msgs.data || b1Msgs.messages || [];
  assert.ok(b1Arr.length >= 4, "continued branch must persist the new turn");

  // Rewind branch 1 to prove it is rewindable!
  const rew = await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(b1.session_id) + "/rewind", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(rew.status, 200, "branched chat must be rewindable on real Hermes");
});

test("Real Hermes: Discard resolves unknown execution and continues recovered chat", { skip: !HERMES_URL }, async (t) => {
  const { baseUrl, createdSessions } = await startRealNeyo(t);
  const cr = await (await fetch(baseUrl + "/hermes/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Real Recovery Test" }),
  })).json();
  const sid = cr.session_id || cr.session?.id || cr.id;
  assert.ok(sid);
  createdSessions.push(sid);

  const t1 = await sendTurn(baseUrl, { sessionId: sid, message: "Say one word: ready." });
  assert.equal(t1.status, 200);

  // Verify Discard / resolveUnknownExecutions path works cleanly and chat remains continuable
  const disc = await fetch(baseUrl + "/api/chat/sessions/" + encodeURIComponent(sid) + "/turn", { method: "DELETE" });
  assert.equal(disc.status, 200);

  const cont = await sendTurn(baseUrl, { sessionId: sid, message: "Say one word: continued." });
  assert.equal(cont.status, 200, "recovered chat must be continuable on real Hermes");
});
