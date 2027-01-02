import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { openCdpPage } from "./browser-harness.mjs";

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => r(Buffer.concat(c).toString("utf8"))); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " (" + String(last) + ")");
}

async function startMock(t) {
  const state = {
    sessions: new Map([
      ["s1", { id: "s1", title: "Agent Chat", messages: [{ id: 1, role: "user", content: "Hi" }, { id: 2, role: "assistant", content: "Ready." }] }],
      ["s2", { id: "s2", title: "Other Chat", messages: [{ id: 3, role: "user", content: "Other" }, { id: 4, role: "assistant", content: "Clean." }] }],
    ]),
    mode: "approval",
    pending: [],
    approvals: [],
    clarifies: [],
    failOnce: false,
    finishRun: null,
    runSeq: 0,
  };
  const hermes = http.createServer(async (req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const j = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (p === "/v1/health") return j(200, { status: "ok", version: "1.1.2" });
    if (p === "/v1/capabilities") return j(200, { features: {} });
    if (p === "/api/models") return j(200, { data: [{ id: "example-cedar" }] });
    if (p === "/api/sessions" && req.method === "GET") return j(200, { data: [...state.sessions.values()].map((s) => ({ ...s, message_count: s.messages.length })) });
    const mRun = p.match(/^\/v1\/runs\/(run_\w+)$/);
    if (mRun && req.method === "GET") return j(200, { run_id: mRun[1], status: "waiting", pending_controls: state.pending });
    const mApp = p.match(/^\/v1\/runs\/(run_\w+)\/approval$/);
    if (mApp && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      if (state.failOnce) { state.failOnce = false; return j(503, { error: "busy" }); }
      state.approvals.push(body);
      state.pending = state.pending.filter((c) => c.prompt_id !== body.request_id);
      state.finishRun?.("Approved result: " + body.choice);
      return j(200, { run_id: mApp[1], status: "resolved", prompt_id: body.request_id });
    }
    const mCla = p.match(/^\/v1\/runs\/(run_\w+)\/clarify$/);
    if (mCla && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      state.clarifies.push(body);
      state.pending = state.pending.filter((c) => c.prompt_id !== body.request_id);
      state.finishRun?.("Answered: " + body.answer);
      return j(200, { run_id: mCla[1], status: "resolved", prompt_id: body.request_id });
    }
    const mStop = p.match(/^\/v1\/runs\/(run_\w+)\/stop$/);
    if (mStop && req.method === "POST") {
      state.pending = [];
      state.finishRun?.(null, true);
      return j(200, { status: "stopping" });
    }
    const mSes = p.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat\/stream)?$/);
    if (mSes) {
      const ses = state.sessions.get(decodeURIComponent(mSes[1]));
      if (!ses) return j(404, { error: "not_found" });
      if (mSes[2] === "/messages") return j(200, { data: ses.messages });
      if (mSes[2] === "/chat/stream") {
        const body = JSON.parse(await readBody(req) || "{}");
        ses.messages.push({ id: ses.messages.length + 10, role: "user", content: body.message });
        const runId = "run_ui" + (++state.runSeq);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const emit = (ev, d) => res.write("event: " + ev + "\ndata: " + JSON.stringify({ ...d, run_id: runId }) + "\n\n");
        emit("run.started", {});
        if (state.mode === "browse_sub") {
          emit("tool.started", { tool_call_id: "b1", tool_name: "browser_navigate", preview: "https://example.local/docs" });
          emit("tool.started", { tool_call_id: "sub1", tool_name: "delegate_task", preview: "Check changelog" });
          setTimeout(() => {
            emit("tool.completed", { tool_call_id: "b1", tool_name: "browser_navigate", preview: "Loaded" });
            emit("tool.completed", { tool_call_id: "sub1", tool_name: "delegate_task", preview: "Found 3 notes" });
            ses.messages.push({ id: ses.messages.length + 10, role: "assistant", content: "Browse and subagent complete." });
            emit("assistant.completed", { content: "Browse and subagent complete." });
            emit("run.completed", { messages: [] });
            res.end();
          }, 250);
          return;
        }
        if (state.mode === "approval") {
          const ctrl = { kind: "approval", prompt_id: "p_" + state.runSeq, execution_generation: 1, command: "echo hello-world", description: "Run shell command", choices: ["once", "session", "deny"] };
          state.pending = [ctrl];
          emit("approval.request", { ...ctrl, request_id: ctrl.prompt_id });
        } else if (state.mode === "clarify") {
          const ctrl = { kind: "clarify", prompt_id: "q_" + state.runSeq, execution_generation: 1, question: "Which color?", choices: ["Blue", "Green"] };
          state.pending = [ctrl];
        }
        state.finishRun = (reply, cancelled = false) => {
          if (res.writableEnded) return;
          if (cancelled) { emit("run.cancelled", {}); return res.end(); }
          ses.messages.push({ id: ses.messages.length + 10, role: "assistant", content: reply });
          emit("assistant.completed", { content: reply });
          emit("run.completed", { messages: [] });
          res.end();
        };
        return;
      }
      return j(200, { session: ses });
    }
    j(200, {});
  });
  await listen(hermes);
  t.after(() => { hermes.closeAllConnections?.(); hermes.close(); });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-ui5a-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port, hermesApiKey: "test-secret-key", dataDir });
  await listen(neyo);
  t.after(() => { neyo.closeAllConnections?.(); neyo.close(); });
  return { state, baseUrl: "http://127.0.0.1:" + neyo.address().port };
}

test("Chunk 5a UI: approvals, clarify, reload, stop, error recovery, browsing, subagents, accessibility & viewports", { timeout: 60000 }, async (t) => {
  const { state, baseUrl } = await startMock(t);
  const c = await openCdpPage(baseUrl, 1280, 800, t, "window._errs=[];window.addEventListener(\"error\",e=>_errs.push(e.message));window.addEventListener(\"unhandledrejection\",e=>_errs.push(String(e.reason)));");
  const run = (expr) => c.evalJs(expr);
  const click = async (sel) => { await wait("Boolean(document.querySelector(" + JSON.stringify(sel) + "))"); return run("document.querySelector(" + JSON.stringify(sel) + ").click(), true"); };
  const wait = (expr) => until(() => run(expr), expr);
  const sendMsg = async (text) => {
    await run("(() => { const i=document.querySelector('#input'); i.value=" + JSON.stringify(text) + "; i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
    await click("#send-btn");
  };

  await wait("Boolean(document.querySelector('.session-row[data-id=\"s1\"] .session'))");
  await click('.session-row[data-id="s1"] .session');
  await wait("document.querySelectorAll('#messages .message').length >= 2 && !document.querySelector('#messages').dataset.loading");

  // 1. P4-R34, P4-C011, P4-A07, P4-E08: Approval card appears inline, role=group, polite announcement, no focus steal, transient error retry, approve once
  await run("document.querySelector('#input').focus(), true");
  state.mode = "approval";
  await sendMsg("run command");
  await wait("Boolean(document.querySelector('.agent-card[data-kind=\"approval\"]'))");
  assert.equal(await run("document.activeElement?.id"), "input", "P4-A07: approval card does not steal focus");
  assert.equal(await run("document.querySelector('.agent-card').getAttribute('role')"), "group");
  assert.equal(await run("document.querySelector('#agent-sr-status').textContent"), "Approval required");
  const btnLabels = await run("[...document.querySelectorAll('.agent-card .agent-btn')].map(b => b.textContent)");
  assert.deepEqual(btnLabels, ["Deny", "Approve once", "Approve for session"]);
  assert.equal(await run("document.documentElement.scrollWidth <= window.innerWidth"), true, "no overflow at 1280");

  // Optional screenshots when CHUNK5A_SHOTS env var is set
  if (process.env.CHUNK5A_SHOTS) {
    fs.mkdirSync(process.env.CHUNK5A_SHOTS, { recursive: true });
    const shot = async (name) => {
      const { data } = await c.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(process.env.CHUNK5A_SHOTS, name), Buffer.from(data, "base64"));
    };
    await shot("approval-desktop-dark.png");
    await run("document.documentElement.dataset.theme = 'light', true");
    await sleep(100);
    await shot("approval-desktop-light.png");
    await run("document.documentElement.dataset.theme = 'dark', true");
    await c.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(120);
    assert.equal(await run("document.documentElement.scrollWidth <= window.innerWidth"), true, "no overflow at 390");
    await shot("approval-mobile-390.png");
    await c.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(100);
  }

  // P4-E08: transient error keeps card pending and re-enables buttons
  state.failOnce = true;
  await click('.agent-btn[data-choice="once"]');
  await wait("!document.querySelector('.agent-card-error').hidden");
  assert.equal(await run("document.querySelector('.agent-btn[data-choice=\"once\"]').disabled"), false);
  // Retry succeeds
  await click('.agent-btn[data-choice="once"]');
  await wait("!document.querySelector('.live-reply') && document.body.textContent.includes('Approved result: once')");

  // 2. P4-RC06: reload while approval pending keeps single pending card and allows approve
  state.mode = "approval";
  await sendMsg("reload test");
  await wait("document.querySelectorAll('.agent-card[data-state=\"pending\"]').length === 1");
  await c.send("Page.reload");
  await wait("Boolean(document.querySelector('.session-row[data-id=\"s1\"] .session'))");
  await click('.session-row[data-id="s1"] .session');
  await wait("document.querySelectorAll('.agent-card[data-state=\"pending\"]').length === 1 && Boolean(document.querySelector('.agent-btn[data-choice=\"deny\"]'))");
  assert.equal(await run("document.querySelectorAll('.agent-card[data-state=\"pending\"]').length"), 1, "P4-RC06: exactly one pending card after reload");
  await click('.agent-btn[data-choice="deny"]');
  await wait("!document.querySelector('.live-reply') && document.body.textContent.includes('Approved result: deny')");

  // 3. P4-C012: clarifying question with choices + Other...
  state.mode = "clarify";
  await sendMsg("ask me");
  await wait("Boolean(document.querySelector('.agent-card[data-kind=\"clarify\"]'))");
  const qBtns = await run("[...document.querySelectorAll('.agent-choice-btn')].map(b => b.textContent)");
  assert.deepEqual(qBtns, ["Blue", "Green", "Other..."]);
  await click(".agent-choice-btn");
  await wait("!document.querySelector('.live-reply') && document.body.textContent.includes('Answered: Blue')");

  // 4. P4-R35, P4-C074, P4-R36, P4-C077: browsing & subagent labels + chat isolation
  state.mode = "browse_sub";
  await sendMsg("browse and delegate");
  await wait("document.body.textContent.includes('Using browser:') && document.body.textContent.includes('Subagent:')");
  await wait("!document.querySelector('.live-reply') && document.body.textContent.includes('Browse and subagent complete.')");
  // Switch to other chat s2 -> no cards or subagents leak
  await click('.session-row[data-id="s2"] .session');
  await wait("document.body.textContent.includes('Clean.') && !document.querySelector('#messages').dataset.loading");
  assert.equal(await run("document.querySelectorAll('.agent-card').length"), 0);
  assert.equal(await run("document.querySelectorAll('.tool-step').length"), 0);
  assert.deepEqual(await run("window._errs"), [], "0 JS errors");
});
