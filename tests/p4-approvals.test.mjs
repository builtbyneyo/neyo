import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => r(Buffer.concat(c).toString("utf8"))); });

async function startApprovalMock(t) {
  const state = { approvals: [], clarifies: [], failOnce: false, pending: [], finishRun: null };
  const hermes = http.createServer(async (req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const j = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (p === "/v1/health") return j(200, { status: "ok", version: "1.1.2" });
    if (p === "/api/sessions") return j(200, { sessions: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }] });
    if (p === "/api/sessions/s1" || p === "/api/sessions/s2") return j(200, { session: { id: p.slice(-2), title: "Chat" } });
    if (p === "/v1/runs/run_a1" && req.method === "GET") return j(200, { run_id: "run_a1", status: "waiting_for_approval", pending_controls: state.pending });
    if (p === "/v1/runs/run_a1/approval" && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      if (state.failOnce) { state.failOnce = false; return j(503, { error: "busy" }); }
      state.approvals.push(body);
      state.pending = state.pending.filter((c) => c.prompt_id !== body.request_id);
      state.finishRun?.();
      return j(200, { run_id: "run_a1", status: "resolved", prompt_id: body.request_id });
    }
    if (p === "/v1/runs/run_a1/clarify" && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      state.clarifies.push(body);
      state.pending = state.pending.filter((c) => c.prompt_id !== body.request_id);
      state.finishRun?.();
      return j(200, { run_id: "run_a1", status: "resolved", prompt_id: body.request_id });
    }
    if (p === "/api/sessions/s1/chat/stream" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: run.started\ndata: " + JSON.stringify({ run_id: "run_a1" }) + "\n\n");
      for (const c of state.pending) {
        if (c.kind === "approval") {
          res.write("event: approval.request\ndata: " + JSON.stringify({ ...c, request_id: c.prompt_id, run_id: "run_a1" }) + "\n\n");
        }
      }
      state.finishRun = () => {
        if (res.writableEnded) return;
        res.write("event: assistant.completed\ndata: " + JSON.stringify({ content: "Done" }) + "\n\n");
        res.write("event: run.completed\ndata: {}\n\n");
        res.end();
      };
      return;
    }
    j(200, {});
  });
  await listen(hermes);
  t.after(() => hermes.close());
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-appr-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port, hermesApiKey: "test-secret-key", dataDir });
  await listen(neyo);
  t.after(() => neyo.close());
  return { state, base: "http://127.0.0.1:" + neyo.address().port };
}

test("P4-S08 P4-E08 approvals are session-bound, single-use, never accept always, and survive transient errors", async (t) => {
  const { state, base } = await startApprovalMock(t);
  state.pending = [{ kind: "approval", prompt_id: "apr_1", execution_generation: 1, command: "rm -rf /var/scratch/x", description: "Run shell", choices: ["once", "deny"] }];
  const chatP = fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_appr_0001", sessionId: "s1", message: "run" }) });
  await new Promise((r) => setTimeout(r, 120));

  // Wrong session rejected
  const wrongSes = await fetch(base + "/api/chat/sessions/s2/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }) });
  assert.equal(wrongSes.status, 409);
  // "always" rejected
  const badChoice = await fetch(base + "/api/chat/sessions/s1/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "always" }) });
  assert.equal(badChoice.status, 400);
  // "session" rejected when Hermes did not offer it
  const noSes = await fetch(base + "/api/chat/sessions/s1/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "session" }) });
  assert.equal(noSes.status, 400);
  // Transient 503 keeps approval pending
  state.failOnce = true;
  const failed = await fetch(base + "/api/chat/sessions/s1/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }) });
  assert.equal(failed.status, 502);
  // Retry succeeds
  const ok = await fetch(base + "/api/chat/sessions/s1/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).label, "Approved once");
  // Replay rejected (single-use)
  const replay = await fetch(base + "/api/chat/sessions/s1/approvals/apr_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }) });
  assert.equal(replay.status, 409);
  assert.equal(state.approvals.length, 1);
  await chatP.then((r) => r.text()).catch(() => {});
});

test("P4-C012 clarify and secret requests block empty answers and never echo secrets", async (t) => {
  const { state, base } = await startApprovalMock(t);
  state.pending = [{ kind: "secret", prompt_id: "sec_1", execution_generation: 1, question: "Enter sudo password" }];
  const chatP = fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId: "turn_sec_0001", sessionId: "s1", message: "sudo" }) });
  await new Promise((r) => setTimeout(r, 450));

  const empty = await fetch(base + "/api/chat/sessions/s1/controls/sec_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "   " }) });
  assert.equal(empty.status, 400);
  const ok = await fetch(base + "/api/chat/sessions/s1/controls/sec_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "my-super-secret-pw" }) });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.label, "Answered");
  assert.equal(JSON.stringify(body).includes("my-super-secret-pw"), false);
  const replay = await fetch(base + "/api/chat/sessions/s1/controls/sec_1", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "again" }) });
  assert.equal(replay.status, 409);
  await chatP.then((r) => r.text()).catch(() => {});
});
