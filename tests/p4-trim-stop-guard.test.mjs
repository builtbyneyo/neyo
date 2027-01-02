import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createNeyoServer } from "../server/index.mjs";

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => r(Buffer.concat(c).toString("utf8"))); });

test("QA4 bug 1: branching a pending trimmed branch carries the pending trim into the child", async (t) => {
  const sessions = new Map([["s1", { id: "s1", title: "Source" }]]);
  const messages = new Map([["s1", [
    { id: 1, role: "user", content: "ALPHA question" },
    { id: 2, role: "assistant", content: "ALPHA reply" },
    { id: 3, role: "user", content: "BRAVO question" },
    { id: 4, role: "assistant", content: "BRAVO reply" },
    { id: 5, role: "user", content: "CHARLIE question" },
    { id: 6, role: "assistant", content: "CHARLIE reply" },
  ]]]);
  let forkSeq = 0;
  let nextMsgId = 100;
  const modelCalls = [];
  const hermes = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const p = url.pathname;
    const j = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (p === "/health" || p === "/v1/health") return j(200, { ok: true, version: "1.1.2" });
    if (p === "/api/sessions" && req.method === "GET") return j(200, { sessions: [...sessions.values()] });
    const mFork = p.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (mFork && req.method === "POST") {
      const src = decodeURIComponent(mFork[1]);
      const body = JSON.parse(await readBody(req) || "{}");
      const nid = "fork_" + (++forkSeq);
      sessions.set(nid, { id: nid, title: body.title || "Branch" });
      messages.set(nid, (messages.get(src) || []).map((m) => ({ ...m, id: ++nextMsgId })));
      return j(201, { session: sessions.get(nid) });
    }
    const mMsg = p.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (mMsg && req.method === "GET") {
      const id = decodeURIComponent(mMsg[1]);
      if (!sessions.has(id)) return j(404, { error: "not_found" });
      return j(200, { data: messages.get(id) || [] });
    }
    const mSes = p.match(/^\/api\/sessions\/([^/]+)$/);
    if (mSes && req.method === "GET") {
      const id = decodeURIComponent(mSes[1]);
      if (!sessions.has(id)) return j(404, { error: "not_found" });
      return j(200, { session: sessions.get(id) });
    }
    if (p.endsWith("/chat/stream") && req.method === "POST") { modelCalls.push(p); return j(200, {}); }
    j(404, { error: "not_found" });
  });
  await listen(hermes);
  t.after(() => hermes.close());
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-qa4-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port, hermesApiKey: "test-secret-key", dataDir });
  await listen(neyo);
  t.after(() => neyo.close());
  const base = "http://127.0.0.1:" + neyo.address().port;

  const b1 = await fetch(base + "/api/chat/sessions/s1/branch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId: 2 }) });
  assert.equal(b1.status, 201);
  const p1 = (await b1.json()).session_id;
  const b2 = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(p1) + "/branch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
  assert.equal(b2.status, 201);
  const child = (await b2.json()).session_id;
  assert.equal(modelCalls.length, 0, "0 model calls");

  const mRes = await (await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(child) + "/messages?order=oldest")).json();
  assert.deepEqual((mRes.data || []).map((m) => m.content), ["ALPHA question", "ALPHA reply"]);
  const expRes = await (await fetch(base + "/api/chat/sessions/" + encodeURIComponent(child) + "/export")).json();
  assert.equal(JSON.stringify(expRes).includes("BRAVO"), false);
  assert.equal(JSON.stringify(expRes).includes("CHARLIE"), false);
  const sRes = await (await fetch(base + "/api/chat/search?q=CHARLIE")).json();
  const hitIds = (sRes.results || []).map((r) => r.session_id);
  assert.equal(hitIds.includes(child), false);
  assert.equal(hitIds.includes(p1), false);
});

test("QA4 bug 3: copy guard rejects numbered-dup style names and allows copy-message.js", () => {
  const rootDir = process.cwd();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-copy-guard-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: scratch });
    fs.mkdirSync(path.join(scratch, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(scratch, "public"), { recursive: true });
    fs.copyFileSync(path.join(rootDir, "scripts", "guards.mjs"), path.join(scratch, "scripts", "guards.mjs"));
    fs.copyFileSync(path.join(rootDir, "scripts", "scope-guards.mjs"), path.join(scratch, "scripts", "scope-guards.mjs"));
    fs.cpSync(path.join(rootDir, "server"), path.join(scratch, "server"), { recursive: true });
    fs.copyFileSync(path.join(rootDir, "package.json"), path.join(scratch, "package.json"));
    fs.copyFileSync(path.join(rootDir, "public", "app.js"), path.join(scratch, "public", "app.js"));
    const runGuard = () => {
      try { execFileSync(process.execPath, ["scripts/guards.mjs"], { cwd: scratch, encoding: "utf8" }); return { ok: true }; }
      catch (e) { return { ok: false, out: String(e.stdout || "") }; }
    };
    fs.writeFileSync(path.join(scratch, "public", "copy-message.js"), "export function copyMessage() { return \"Copy image\"; }\n");
    execFileSync("git", ["add", "."], { cwd: scratch });
    assert.equal(runGuard().ok, true, "copy-message.js should be allowed");
    fs.writeFileSync(path.join(scratch, "public", "copy-message.js"), "import \"./" + ["cop", "y-2.js"].join("") + "\";\n");
    assert.equal(runGuard().ok, false, "import ./" + ["cop", "y-2.js"].join("") + " should be rejected");
    fs.writeFileSync(path.join(scratch, "public", "copy-message.js"), "export const ok = 1;\n");
    fs.writeFileSync(path.join(scratch, "public", ["cop", "y-2.js"].join("")), "export const x = 1;\n");
    execFileSync("git", ["add", "."], { cwd: scratch });
    assert.equal(runGuard().ok, false, "filename numbered-dup.js should be rejected");
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("QA4 bug 2: P4-R03 stop while run.started is delayed still sends /v1/runs/{id}/stop", async (t) => {
  let stops = 0;
  const hermes = http.createServer(async (req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    if (p === "/health" || p === "/v1/health") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ status: "ok", version: "1.1.2" })); }
    if (p === "/api/sessions") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ sessions: [{ id: "s1" }] })); }
    if (p === "/api/sessions/s1" && req.method === "GET") {
      await new Promise((r) => setTimeout(r, 120));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ session: { id: "s1" } }));
    }
    if (p === "/api/sessions/s1/chat/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      await new Promise((r) => setTimeout(r, 120));
      res.write("event: run.started\ndata: " + JSON.stringify({ run_id: "run_slow1" }) + "\n\n");
      setTimeout(() => { res.write("event: run.cancelled\ndata: {}\n\n"); res.end(); }, 400);
      return;
    }
    if (p === "/v1/runs/run_slow1/stop") {
      stops++;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ status: "stopping" }));
    }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end("{}");
  });
  await listen(hermes);
  t.after(() => hermes.close());
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-stop-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port, hermesApiKey: "test-secret-key", dataDir });
  await listen(neyo);
  t.after(() => neyo.close());
  const base = "http://127.0.0.1:" + neyo.address().port;
  const turnId = "turn_race_stop_001";
  const chatP = fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId, sessionId: "s1", message: "hello" }) });
  await new Promise((r) => setTimeout(r, 150));
  const stopRes = await fetch(base + "/api/chat/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId }) });
  const stopText = await stopRes.text();
  if (stopRes.status !== 200) { const cr = await chatP; console.log("chatP:", cr.status, await cr.text()); }
  assert.equal(stopRes.status, 200, "stop status: " + stopRes.status + " body: " + stopText);
  assert.equal(stops, 1, "Hermes /v1/runs/{id}/stop must be called even when stop arrives during session check / before run.started");
  await chatP.then((r) => r.text()).catch(() => {});
});
