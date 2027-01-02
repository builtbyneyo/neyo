import { hermesJson, redact, SESSION_ID } from "./hermes.mjs";
import { upstreamId } from "./branch-state.mjs";
import { webappConfigured, webappRpc } from "./webapp.mjs";
import { loadRecentHistory, subagentsFromHistory } from "./subagent-history.mjs";

const PROMPT_ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const VALID_APPROVAL_CHOICES = new Set(["once", "session", "deny"]);
const APPROVAL_LABELS = { once: "Approved once", session: "Approved for this session", deny: "Denied" };

export function createControlStore() {
  return {
    pending: new Map(),
    settled: new Map(),
    inflight: new Set(),
    subagents: new Map(),
  };
}

function pKey(sessionId, promptId) {
  return String(sessionId) + "::" + String(promptId);
}

function isSecretKind(kind) {
  const k = String(kind || "").toLowerCase();
  return k === "secret" || k === "sudo" || k.includes("password") || k.includes("secret") || k.includes("unlock");
}

function normalizeControl(config, sessionId, runId, raw) {
  if (!raw || typeof raw !== "object") return null;
  const promptId = String(raw.prompt_id || raw.request_id || raw.id || "").trim();
  if (!promptId || !PROMPT_ID.test(promptId)) return null;
  const rawKind = String(raw.kind || raw.type || raw.method || "approval").toLowerCase();
  const kind = rawKind.includes("approv") ? "approval"
    : rawKind.includes("clarif") || rawKind.includes("question") ? "clarify"
    : rawKind.includes("confirm") ? "confirm"
    : isSecretKind(rawKind) ? "secret"
    : "request";
  const rawChoices = Array.isArray(raw.choices) ? raw.choices : Array.isArray(raw.options) ? raw.options : [];
  const choices = kind === "approval"
    ? rawChoices.map((c) => String(c || "").toLowerCase()).filter((c) => VALID_APPROVAL_CHOICES.has(c))
    : rawChoices.map((c) => typeof c === "string" ? c : String(c?.label || c?.value || c || "")).filter(Boolean);
  if (kind === "approval" && !choices.length) choices.push("once", "deny");
  const execGen = raw.execution_generation !== undefined && raw.execution_generation !== null ? Number(raw.execution_generation) : 0;
  return {
    promptId,
    kind,
    requestType: rawKind,
    sessionId: String(sessionId),
    runId: String(runId || raw.run_id || ""),
    executionGeneration: Number.isFinite(execGen) ? execGen : 0,
    command: redact(config, String(raw.command || raw.detail || "")),
    description: redact(config, String(raw.description || raw.why || raw.reason || raw.message || "")),
    question: redact(config, String(raw.question || raw.prompt || raw.title || raw.description || "")),
    choices,
    multiSelect: Boolean(raw.multi_select),
    source: raw._source || "run",
  };
}

function normalizeSubagents(config, rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.map((s, idx) => {
    const id = String(s?.subagent_id || s?.id || s?.child_session_id || ("sub_" + idx));
    const goal = redact(config, String(s?.goal || s?.task || s?.name || s?.description || "Subagent")).slice(0, 160);
    const st = String(s?.status || "running").toLowerCase();
    const status = st === "completed" || st === "done" || st === "succeeded" ? "done"
      : st === "failed" || st === "error" || st === "timeout" || st === "failure" || st === "stalled" ? "failed"
      : st === "stopped" || st === "cancelled" || st === "interrupted" ? "stopped"
      : "running";
    const result = redact(config, String(s?.summary || s?.result || s?.error || s?.last_tool || "")).slice(0, 200);
    return { id, goal, status, toolCount: Number(s?.tool_count) || 0, result, delegationId: String(s?.delegation_id || ""), taskIndex: Number.isFinite(Number(s?.task_index)) ? Number(s.task_index) : null, runId: "" };
  });
}


function mergeSubagents(prev, live, outcomes, runId) {
  const map = new Map();
  for (const item of prev || []) map.set(item.id, { ...item });
  for (const item of live || []) {
    const prior = map.get(item.id);
    map.set(item.id, { ...prior, ...item, runId: prior?.runId || runId || "" });
  }
  for (const outcome of Array.isArray(outcomes) ? outcomes : []) {
    const delegationId = String(outcome?.delegation_id || "");
    const rawIndex = outcome?.task_index;
    const hasIndex = !(rawIndex === undefined || rawIndex === null || rawIndex === "");
    const taskIndex = hasIndex ? Number(rawIndex) : 0;
    if (hasIndex && !Number.isFinite(taskIndex)) continue;
    const siblings = [...map.values()].filter((item) => delegationId && item.delegationId === delegationId);
    for (const item of map.values()) {
      if (!delegationId || item.delegationId !== delegationId) continue;
      if (hasIndex) {
        const itemIndex = item.taskIndex === null || item.taskIndex === undefined ? 0 : item.taskIndex;
        if (itemIndex !== taskIndex) continue;
      } else if (siblings.length !== 1) {
        continue;
      }
      const st = String(outcome?.status || "").toLowerCase();
      item.status = st === "completed" || st === "done" || st === "succeeded" ? "done"
        : st === "stopped" || st === "cancelled" || st === "interrupted" ? "stopped"
        : st === "failed" || st === "error" || st === "timeout" || st === "failure" || st === "stalled" ? "failed"
        : item.status;
    }
  }
  return [...map.values()];
}


export function ensureControls(store) {
  if (!store.controls) store.controls = createControlStore();
  return store.controls;
}

export function registerControl(config, store, sessionId, runId, raw) {
  const cs = ensureControls(store);
  const item = normalizeControl(config, sessionId, runId, raw);
  if (!item) return null;
  const key = pKey(item.sessionId, item.promptId);
  if (cs.settled.has(key)) return null;
  const prev = cs.pending.get(key);
  if (prev && !item.runId && prev.runId) item.runId = prev.runId;
  cs.pending.set(key, item);
  return item;
}

export function settleControl(store, sessionId, promptId, label, extra = {}) {
  const cs = ensureControls(store);
  const key = pKey(sessionId, promptId);
  cs.pending.delete(key);
  cs.inflight.delete(key);
  const record = { promptId: String(promptId), sessionId: String(sessionId), label, settledAt: Date.now(), ...extra };
  cs.settled.set(key, record);
  return record;
}

export function recordTurnEvent(config, store, turn, event, data) {
  if (!turn?.sessionId || !data || typeof data !== "object") return null;
  if (event === "approval.request" || event === "clarify.request" || event === "question.request" || event === "request.open") {
    const kind = event.startsWith("approval") ? "approval" : event.startsWith("clarify") || event.startsWith("question") ? "clarify" : (data.kind || "request");
    return registerControl(config, store, turn.sessionId, turn.runId, { ...data, kind });
  }
  if (event === "approval.settled" || event === "clarify.settled" || event === "request.settled") {
    const pid = String(data.prompt_id || data.request_id || "");
    if (pid) settleControl(store, turn.sessionId, pid, String(data.label || "Settled"));
  }
  return null;
}

export function startRunControlObserver(config, store, turn, push) {
  let stopped = false;
  const emitted = new Set();
  let lastSubJson = "";
  const tick = async () => {
    if (stopped || turn.done) return;
    const sid = turn.sessionId;
    if (sid && turn.runId) {
      const r = await hermesJson(config, "GET", "/v1/runs/" + encodeURIComponent(turn.runId), undefined, 6000, true);
      if (stopped || turn.done) return;
      if (r.status !== 200 || !r.data || typeof r.data !== "object") return;
      const list = Array.isArray(r.data?.pending_controls) ? r.data.pending_controls : [];
      const liveIds = new Set();
      for (const raw of list) {
        const item = registerControl(config, store, sid, turn.runId, { ...raw, _source: "run" });
        if (!item) continue;
        liveIds.add(item.promptId);
        if (!emitted.has(item.promptId)) {
          emitted.add(item.promptId);
          push(turn, "neyo.control", item);
        }
      }
      for (const pid of [...emitted]) {
        if (!liveIds.has(pid)) {
          if (ensureControls(store).inflight.has(pKey(sid, pid))) continue;
          emitted.delete(pid);
          const cs = ensureControls(store);
          const settled = cs.settled.get(pKey(sid, pid));
          if (cs.pending.has(pKey(sid, pid))) cs.pending.delete(pKey(sid, pid));
          push(turn, "neyo.control.settled", { promptId: pid, sessionId: sid, label: settled?.label || "This request is no longer pending" });
        }
      }
    }
    if (sid && webappConfigured(config)) {
      const sub = await webappRpc(config, "subagent.list", { session_id: upstreamId(config, sid) }, 5000);
      if (stopped || turn.done) return;
      if (sub.ok && sub.result) {
          const cs = ensureControls(store);
          const live = normalizeSubagents(config, Array.isArray(sub.result.subagents) ? sub.result.subagents : []);
          const items = mergeSubagents(cs.subagents.get(sid) || [], live, sub.result.outcomes, turn.runId || "");
          cs.subagents.set(sid, items);
        const sig = JSON.stringify(items);
        if (sig !== lastSubJson) {
          lastSubJson = sig;
          push(turn, "neyo.subagents", { sessionId: sid, subagents: items });
        }
      }
    }
  };
  const timer = setInterval(() => { tick().catch(() => {}); }, 350);
  return () => { stopped = true; clearInterval(timer); };
}

export async function refreshSessionControls(config, store, sessionId) {
  const cs = ensureControls(store);
  const activeId = store.bySession?.get(sessionId);
  const activeTurn = activeId && store.turns?.get(activeId);
  const livePromptIds = new Set();
  let verifiedFromUpstream = false;
  if (activeTurn && !activeTurn.done && activeTurn.runId) {
    const r = await hermesJson(config, "GET", "/v1/runs/" + encodeURIComponent(activeTurn.runId), undefined, 6000, true);
    if (r.status === 200) {
      verifiedFromUpstream = true;
      for (const raw of Array.isArray(r.data?.pending_controls) ? r.data.pending_controls : []) {
        const item = registerControl(config, store, sessionId, activeTurn.runId, { ...raw, _source: "run" });
        if (item) livePromptIds.add(item.promptId);
      }
    }
  }
  if (webappConfigured(config)) {
    const [resumed, subs] = await Promise.all([
      webappRpc(config, "session.resume", { session_id: upstreamId(config, sessionId) }, 5000),
      webappRpc(config, "subagent.list", { session_id: upstreamId(config, sessionId) }, 5000),
    ]);
    if (resumed.ok && resumed.result) {
      verifiedFromUpstream = true;
      const prompts = Array.isArray(resumed.result.prompts) ? resumed.result.prompts : [];
      const openReqs = Array.isArray(resumed.result.open_requests) ? resumed.result.open_requests : [];
      for (const raw of prompts) {
        const item = registerControl(config, store, sessionId, activeTurn?.runId || "", { ...raw, _source: "webapp" });
        if (item) livePromptIds.add(item.promptId);
      }
      for (const raw of openReqs) {
        const item = registerControl(config, store, sessionId, activeTurn?.runId || "", { ...raw, _source: "webapp_request" });
        if (item) livePromptIds.add(item.promptId);
      }
    }
    if (subs.ok && subs.result) {
        const live = normalizeSubagents(config, Array.isArray(subs.result.subagents) ? subs.result.subagents : []);
        const items = mergeSubagents(cs.subagents.get(sessionId) || [], live, subs.result.outcomes, activeTurn?.runId || "");
        cs.subagents.set(sessionId, items);
      }
  }
  const controls = [];
  for (const [k, item] of cs.pending.entries()) {
    if (item.sessionId !== sessionId) continue;
    if (verifiedFromUpstream && !livePromptIds.has(item.promptId) && (!activeTurn || activeTurn.done)) {
      cs.pending.delete(k);
      continue;
    }
    controls.push(item);
  }
  const rows = await loadRecentHistory(hermesJson, config, upstreamId(config, sessionId));
  const merged = subagentsFromHistory(config, rows, cs.subagents.get(sessionId) || []);
  if (merged.length) cs.subagents.set(sessionId, merged);
  return { sessionId, controls, subagents: cs.subagents.get(sessionId) || [] };
}

export async function handleAgentControlRoutes(req, res, config, store, url, { json, onlyKeys, readJson }) {
  const p = url.pathname;
  const listMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/controls$/);
  if (listMatch) {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    const sessionId = decodeURIComponent(listMatch[1]);
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    try {
      const data = await refreshSessionControls(config, store, sessionId);
      return json(res, 200, data), true;
    } catch (error) {
      if (error?.message === "history_unavailable") return json(res, 502, { error: "history_unavailable", message: "Could not read this chat's history from Hermes." }), true;
      throw error;
    }
  }

  const appMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/approvals\/([^/]+)$/);
  if (appMatch) {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const sessionId = decodeURIComponent(appMatch[1]);
    const promptId = decodeURIComponent(appMatch[2]);
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    if (!PROMPT_ID.test(promptId)) return json(res, 400, { error: "invalid_prompt_id" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["choice"])) return json(res, 400, { error: "invalid_body" }), true;
    const choice = String(body.value.choice || "").toLowerCase();
    if (!VALID_APPROVAL_CHOICES.has(choice)) return json(res, 400, { error: "invalid_choice" }), true;

    const cs = ensureControls(store);
    const key = pKey(sessionId, promptId);
    if (cs.settled.has(key) || cs.inflight.has(key)) {
      return json(res, 409, { error: "already_settled", message: "This request is no longer pending." }), true;
    }
    let item = cs.pending.get(key);
    if (!item) {
      await refreshSessionControls(config, store, sessionId);
      item = cs.pending.get(key);
    }
    if (!item || item.kind !== "approval" || item.sessionId !== sessionId) {
      return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
    }
    if (choice === "session" && !item.choices.includes("session")) {
      return json(res, 400, { error: "choice_not_allowed" }), true;
    }
    cs.inflight.add(key);
    try {
      let resUp = null;
      if (item.runId) {
        resUp = await hermesJson(config, "POST", "/v1/runs/" + encodeURIComponent(item.runId) + "/approval", {
          request_id: promptId, execution_generation: item.executionGeneration, choice,
        }, 15000, true);
      } else if (webappConfigured(config)) {
        const rpc = await webappRpc(config, "approval.respond", {
          session_id: upstreamId(config, sessionId), execution_generation: item.executionGeneration, prompt_id: promptId, choice,
        }, 15000);
        resUp = { status: rpc.ok ? 200 : (rpc.unavailable ? 502 : 409), data: rpc.result || { error: rpc.error } };
      } else {
        return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
      }
      if (resUp.status === 404 || resUp.status === 409 || resUp.status === 410) {
        settleControl(store, sessionId, promptId, "This request is no longer pending");
        return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
      }
      if (resUp.status < 200 || resUp.status >= 300) {
        return json(res, 502, { error: "approval_failed", message: "Could not send approval to Hermes. Try again." }), true;
      }
      const label = APPROVAL_LABELS[choice];
      settleControl(store, sessionId, promptId, label, { choice });
      return json(res, 200, { ok: true, promptId, choice, label }), true;
    } finally {
      cs.inflight.delete(key);
    }
  }

  const ctrlMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/controls\/([^/]+)$/);
  if (ctrlMatch) {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const sessionId = decodeURIComponent(ctrlMatch[1]);
    const promptId = decodeURIComponent(ctrlMatch[2]);
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    if (!PROMPT_ID.test(promptId)) return json(res, 400, { error: "invalid_prompt_id" }), true;
    const body = await readJson(req, 16384);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["answer", "confirmed"])) return json(res, 400, { error: "invalid_body" }), true;
    const cs = ensureControls(store);
    const key = pKey(sessionId, promptId);
    if (cs.settled.has(key) || cs.inflight.has(key)) {
      return json(res, 409, { error: "already_settled", message: "This request is no longer pending." }), true;
    }
    let item = cs.pending.get(key);
    if (!item) {
      await refreshSessionControls(config, store, sessionId);
      item = cs.pending.get(key);
    }
    if (!item || item.kind === "approval" || item.sessionId !== sessionId) {
      return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
    }
    const isConfirm = item.kind === "confirm";
    const answer = typeof body.value.answer === "string" ? body.value.answer.trim() : "";
    const confirmed = typeof body.value.confirmed === "boolean" ? body.value.confirmed : null;
    if (!isConfirm && !answer) return json(res, 400, { error: "empty_answer", message: "Please enter an answer." }), true;
    if (isConfirm && confirmed === null) return json(res, 400, { error: "invalid_body" }), true;
    cs.inflight.add(key);
    try {
      let resUp = null;
      if (item.runId) {
        resUp = await hermesJson(config, "POST", "/v1/runs/" + encodeURIComponent(item.runId) + "/clarify", {
          request_id: promptId, execution_generation: item.executionGeneration, answer: isConfirm ? (confirmed ? "yes" : "no") : answer,
        }, 15000, true);
      } else if (webappConfigured(config)) {
        const rpc = await webappRpc(config, item.kind === "clarify" ? "clarify.respond" : "request.respond", {
          session_id: upstreamId(config, sessionId), execution_generation: item.executionGeneration, prompt_id: promptId, request_id: promptId,
          answer: isConfirm ? (confirmed ? "yes" : "no") : answer, confirmed,
        }, 15000);
        resUp = { status: rpc.ok ? 200 : (rpc.unavailable ? 502 : 409), data: rpc.result || { error: rpc.error } };
      } else {
        return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
      }
      if (resUp.status === 404 || resUp.status === 409 || resUp.status === 410) {
        settleControl(store, sessionId, promptId, "This request is no longer pending");
        return json(res, 409, { error: "not_pending", message: "This request is no longer pending." }), true;
      }
      if (resUp.status < 200 || resUp.status >= 300) {
        return json(res, 502, { error: "control_failed", message: "Could not send your response to Hermes. Try again." }), true;
      }
      const secret = isSecretKind(item.kind) || isSecretKind(item.requestType);
      const label = isConfirm ? (confirmed ? "Confirmed" : "Declined") : secret ? "Answered" : ("Answered: " + redact(config, answer).slice(0, 120));
      settleControl(store, sessionId, promptId, label);
      return json(res, 200, { ok: true, promptId, label }), true;
    } finally {
      cs.inflight.delete(key);
    }
  }
  return false;
}
