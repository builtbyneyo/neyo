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
async function until(fn, label, timeout = 4000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " (" + String(last) + ")");
}

async function navigate(page, url) {
  await page.send("Page.navigate", { url });
  await until(() => page.evalJs("Boolean(document.querySelector('#input')) && document.readyState === 'complete'"), "navigate " + url);
}

async function startMock(t) {
  const state = {
    sessions: new Map([
      ["s1", { id: "s1", title: "Turn Placement Chat", messages: [{ id: 1, role: "user", content: "Turn 1 hello" }, { id: 2, role: "assistant", content: "Turn 1 reply." }] }],
      ["s_hist", {
        id: "s_hist", title: "History Checks",
        messages: [
          { id: 10, role: "user", content: "Check mentions page and delegate" },
          { id: 11, role: "tool", tool_name: "browser_navigate", content: "200 OK http://127.0.0.1:19877/mentions\nNetwork errors explained\nERR_CONNECTION_REFUSED\nThis site can't be reached\nMENTIONS_TOKEN_4412" },
          { id: 12, role: "tool", tool_name: "delegate_task", content: JSON.stringify({ delegation_id: "deleg_a", subagent_ids: ["sa_a1"], goals: ["Alpha task"] }) },
          { id: 13, role: "tool", tool_name: "delegate_task", content: JSON.stringify({ delegation_id: "deleg_b", subagent_ids: ["sa_b1"], goals: ["Beta task"] }) },
          { id: 14, role: "user", content: "[ASYNC DELEGATION BATCH COMPLETE deleg_a]\n--- ✓ TASK 1/1: Alpha (status=completed) ---\nAlpha done" },
          { id: 15, role: "user", content: "Turn 2 plain question" },
          { id: 16, role: "assistant", content: "Turn 2 answer." },
        ],
      }],
    ]),
    pending: [],
    finishRun: null,
    runSeq: 0,
    sessionSeq: 0,
  };
  const hermes = http.createServer(async (req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const j = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (p === "/api/sessions/s1" && req.method === "GET" && state.runSeq === 0 && !state.resumeRace) { state.resumeRace = true; await sleep(1200); }
    if (p === "/v1/health") return j(200, { status: "ok", version: "1.1.2" });
    if (p === "/v1/capabilities") return j(200, { features: {} });
    if (p === "/api/models") return j(200, { data: [{ id: "example-cedar" }] });
    if (p === "/api/sessions" && req.method === "GET" && state.focusRace) await sleep(150);
    if (p === "/api/sessions" && req.method === "GET") return j(200, { data: [...state.sessions.values()].map((s) => ({ ...s, message_count: s.messages.length })) });
    if (p === "/api/sessions" && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      const id = "s_new_" + (++state.sessionSeq);
      state.sessions.set(id, { id, title: body.title || "New Chat", messages: [] });
      return j(201, { id, session_id: id, title: body.title || "New Chat", session: state.sessions.get(id) });
    }
    const mRun = p.match(/^\/v1\/runs\/(run_\w+)$/);
    if (mRun && req.method === "GET") return j(200, { run_id: mRun[1], status: "waiting", pending_controls: state.pending });
    const mApp = p.match(/^\/v1\/runs\/(run_\w+)\/approval$/);
    if (mApp && req.method === "POST") {
      const body = JSON.parse(await readBody(req) || "{}");
      state.pending = state.pending.filter((c) => c.prompt_id !== body.request_id);
      state.finishRun?.("Approved: " + body.choice);
      if (state.runSeq === 2) { state.focusRace = true; await sleep(300); }
      return j(200, { run_id: mApp[1], status: "resolved", prompt_id: body.request_id });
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
      if (!ses) return j(200, {});
      if (mSes[2] === "/messages") return j(200, { data: ses.messages });
      if (mSes[2] === "/chat/stream") {
        const body = JSON.parse(await readBody(req) || "{}");
        ses.messages.push({ id: ses.messages.length + 100, role: "user", content: body.message });
        const runId = "run_r" + (++state.runSeq);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const emit = (ev, d) => res.write("event: " + ev + "\ndata: " + JSON.stringify({ ...d, run_id: runId }) + "\n\n");
        emit("run.started", {});
        const ctrl = { kind: "approval", prompt_id: "p_r" + state.runSeq, execution_generation: 1, command: "echo test", description: "Run test", choices: ["once", "deny"] };
        state.pending = [ctrl];
        emit("approval.request", { ...ctrl, request_id: ctrl.prompt_id });
        state.finishRun = (reply, stopped) => {
          state.finishRun = null;
          if (stopped) { emit("run.cancelled", {}); res.end(); return; }
          ses.messages.push({ id: ses.messages.length + 100, role: "assistant", content: reply });
          emit("assistant.completed", { content: reply });
          emit("run.completed", { messages: [] });
          res.end();
        };
        req.on("close", () => { if (!res.writableEnded) res.end(); });
        return;
      }
      return j(200, { session: { ...ses, input_tokens: 10, output_tokens: 5 } });
    }
    j(200, {});
  });
  await listen(hermes);
  t.after(() => { hermes.closeAllConnections?.(); hermes.close(); });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-retest-ui-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + hermes.address().port, hermesApiKey: "test-secret-key", dataDir });
  await listen(neyo);
  t.after(() => { neyo.closeAllConnections?.(); neyo.close(); });
  return { base: "http://127.0.0.1:" + neyo.address().port, state };
}

test("Chunk 5a retest UI: stopped turn placement, focus retention, thinking hidden, subagent placement, mentions page, internal notice, immediate sidebar", async (t) => {
  const { base } = await startMock(t);
  const page = await openCdpPage(base, 1280, 800, t);

  // Open s1
  await page.evalJs(`document.querySelector('.session-row[data-id="s1"] .session')?.click()`);
  await until(() => page.evalJs(`document.getElementById('messages')?.textContent?.includes('Turn 1 reply.')`), "s1 loaded");

  // 1. Design 1 + Design 4 + QA stopped persistence
  await page.evalJs(`(() => {
    const el = document.querySelector("#input");
    el.value = "Turn 2 needs approval";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#send-btn").click();
  })()`);
  await until(() => page.evalJs(`Boolean(document.querySelector('.agent-card[data-state="pending"]'))`), "pending card");
  const thinkingNow = await page.evalJs(`(() => {
    const card = document.querySelector('.agent-card[data-state="pending"]');
    const live = document.querySelector('.live-reply');
    const th = live && live.querySelector(':scope > .thinking');
    return {
      display: th ? getComputedStyle(th).display : "missing",
      cardInLive: Boolean(live && card && live.contains(card)),
      host: card && card.closest(".message") ? card.closest(".message").className : null,
    };
  })()`);
  const thinkingDisplay = thinkingNow.display;
  assert.equal(thinkingDisplay, "none", "Thinking spinner must be hidden while a card is pending " + JSON.stringify(thinkingNow));

  // Stop the turn while pending
  await page.evalJs(`document.querySelector("#stop-btn, #send-btn").click()`);
  await until(() => page.evalJs(`document.querySelector('.agent-card-status')?.textContent === 'Stopped before approval'`), "stopped label");
  await until(() => page.evalJs(`!document.querySelector('.live-reply')`), "turn finished after stop");

  const placement = await page.evalJs(`(() => {
    const msgs = [...document.querySelectorAll('#messages .message')];
    const t1ReplyIdx = msgs.findIndex((m) => m.textContent.includes('Turn 1 reply.'));
    const t2UserIdx = msgs.findIndex((m) => m.textContent.includes('Turn 2 needs approval'));
    const cardMsgIdx = msgs.findIndex((m) => m.querySelector('.agent-card'));
    return { t1ReplyIdx, t2UserIdx, cardMsgIdx, insideT1: msgs[t1ReplyIdx]?.contains(document.querySelector('.agent-card')) };
  })()`);
  assert.equal(placement.insideT1, false, "Stopped card must NOT land inside Turn 1 reply");
  assert.ok(placement.cardMsgIdx > placement.t2UserIdx, "Stopped card must land after Turn 2 user message");

  // Reload and reopen s1 -> Stopped before approval is STILL visible in Turn 2
  await navigate(page, base);
  await until(() => page.evalJs(`Boolean(document.querySelector('.session-row[data-id="s1"] .session'))`), "s1 row after reload");
  await page.evalJs(`document.querySelector('.session-row[data-id="s1"] .session').click()`);
  await until(() => page.evalJs(`document.querySelector('.agent-card-status')?.textContent === 'Stopped before approval'`), "stopped label after reload");
  const afterReload = await page.evalJs(`(() => {
    const msgs = [...document.querySelectorAll('#messages .message')];
    const t2UserIdx = msgs.findIndex((m) => m.textContent.includes('Turn 2 needs approval'));
    const cardMsgIdx = msgs.findIndex((m) => m.querySelector('.agent-card'));
    return { t2UserIdx, cardMsgIdx };
  })()`);
  assert.ok(afterReload.cardMsgIdx > afterReload.t2UserIdx, "Stopped card stays in Turn 2 after reload");

  // 2. Design 2: Focus stays on .agent-card-status when turn ends
  await page.evalJs(`(() => {
    const el = document.querySelector("#input");
    el.value = "Turn 3 approve keyboard";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#send-btn").click();
  })()`);
  await until(() => page.evalJs(`Boolean(document.querySelector('.agent-card[data-state="pending"] .agent-btn'))`), "pending card for focus");
  // The turn ends before the approval response. Wait for the approval, history and final session reload.
  await page.evalJs(`(() => {
      window.focusTrace = [];
      const send = window.fetch;
      window.restoreFocusTrace = () => { window.fetch = send; };
      window.fetch = async (...args) => {
        const entry = { url: String(args[0]?.url || args[0]), done: false };
        window.focusTrace.push(entry);
        const res = await send(...args);
        const json = res.json.bind(res);
        res.json = () => json().finally(() => { entry.done = true; });
        return res;
      };
      const btn = document.querySelector('.agent-card[data-state="pending"] .agent-btn');
      btn.focus();
      btn.click();
    })()`);
  await until(() => page.evalJs(`(() => {
      const trace = window.focusTrace;
      const approval = trace.findIndex((e) => e.url.includes('/approvals/') && e.done);
      if (approval < 0) return false;
      const history = trace.findIndex((e, i) => i > approval && e.url.includes('/sessions/s1/messages') && e.done);
      if (history < 0) return false;
      const sessions = trace.slice(history + 1).some((e) => e.url.startsWith('/api/chat/sessions?') && e.done);
      return sessions && !document.querySelector('.live-reply') && document.body.textContent.includes('Approved:')
        && Boolean(document.querySelector('.agent-card[data-prompt-id="p_r2"][data-state="settled"]'));
    })()`), "turn 3 finished", 10000);
  await page.evalJs(`new Promise((resolve) => setTimeout(() => { window.restoreFocusTrace(); resolve(true); }, 0))`);
  const activeClass = await page.evalJs(`document.activeElement?.className || document.activeElement?.id || ''`);
  assert.match(activeClass, /agent-card-status/, "Focus must remain on .agent-card-status after turn completion, got: " + activeClass);

  // 3. Design 3 + QA P2 + QA internal notice hidden on s_hist
  await page.evalJs(`document.querySelector('.session-row[data-id="s_hist"] .session').click()`);
  await until(() => page.evalJs(`document.querySelectorAll('.subagent-row').length === 2`), "two subagents in s_hist");
  const histCheck = await page.evalJs(`(() => {
    const users = [...document.querySelectorAll('#messages .message[data-role="user"]')].map((m) => m.textContent.trim());
    const msgs = [...document.querySelectorAll('#messages .message')];
    const u1Idx = msgs.findIndex((m) => m.textContent.includes('Check mentions page'));
    const u2Idx = msgs.findIndex((m) => m.textContent.includes('Turn 2 plain question'));
    const saIdxs = ['sa_a1', 'sa_b1'].map((id) => msgs.findIndex((m) => m.querySelector('[data-subagent-id="' + id + '"]')));
    const browserStep = document.querySelector('.tool-step[data-tool="browser_navigate"]');
    return {
      users,
      hasInternal: document.getElementById('messages').textContent.includes('ASYNC DELEGATION'),
      u1Idx, u2Idx, saIdxs,
      browserState: browserStep?.dataset?.state,
      browserText: browserStep?.textContent || '',
    };
  })()`);
  assert.equal(histCheck.users.length, 2, "Internal delegation notice must not render as a user message");
  assert.equal(histCheck.hasInternal, false);
  assert.ok(histCheck.saIdxs.every((i) => i > histCheck.u1Idx && i < histCheck.u2Idx), "Both Turn 1 subagents must stay in Turn 1 (even with no Turn 1 reply text)");
  assert.equal(histCheck.browserState, "done", "Normal mentions page must not be marked failed");
  assert.match(histCheck.browserText, /Used browser/);

  // 4. QA observation: new chat appears in sidebar immediately once its session exists (before first turn ends)
  await page.evalJs(`document.querySelector('#new-chat')?.click()`);
  await until(() => page.evalJs(`document.querySelectorAll('#messages .message').length === 0`), "new chat cleared");
  await page.evalJs(`(() => {
    const el = document.querySelector("#input");
    el.value = "Brand new chat stays open";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#send-btn").click();
  })()`);
  await until(() => page.evalJs(`Boolean(document.querySelector('.agent-card[data-state="pending"]'))`), "new chat waiting on approval");
  const inSidebar = await until(() => page.evalJs(`document.getElementById('sessions')?.textContent?.includes('Brand new chat stays open') || false`), "new chat in sidebar before turn ends");
  assert.equal(inSidebar, true);
  await page.evalJs(`document.querySelector("#stop-btn").click()`);
  await until(() => page.evalJs(`!document.querySelector('.live-reply')`), "new chat stopped");
});
