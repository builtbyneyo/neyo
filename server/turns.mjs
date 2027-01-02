import { rememberSessionProfile, scopedHermes, currentProfile } from "./profile-scope.mjs";
import { recordTurnEvent, settleSessionControlsOnStop, startRunControlObserver } from "./agent-controls.mjs";
import { DEFAULT_TONE, hermesHeaders, hermesJson, redact } from "./hermes.mjs";
import { hermesDefaultModel } from "./defaults.mjs";
import { createStreamRedactor, currentSecretList, redactSecrets, redactValue, secretList } from "./redact.mjs";
import { streamWebappTurn, webappConfigured } from "./webapp.mjs";
import { applyPendingTrim } from "./branch-trim.mjs";
import { publicData, upstreamPath } from "./branch-state.mjs";

const KEEP_MS = 60 * 60 * 1000;
const MAX_EVENTS = 20000;

// Turns live in the Neyo server so a browser disconnect never drops the Hermes stream,
// and a retried send with the same turn id never starts a second Hermes run.
export function createTurnStore() {
  return { turns: new Map(), bySession: new Map() };
}

function pushRaw(turn, event, data) {
  if (turn.events.length >= MAX_EVENTS) return;
  turn.seq += 1;
  const item = { seq: turn.seq, event, data };
  turn.events.push(item);
  for (const listener of turn.listeners) listener(item);
}

function channelOf(event, data) {
  if (event === "assistant.delta") return "text";
  if (event === "reasoning.delta") return "reasoning";
  if (event === "tool.progress" && data?.tool_name === "_thinking") return "reasoning";
  if (event === "tool.progress" || event === "tool.started" || event === "tool.completed" || event === "tool.failed") return "tool";
  return "";
}

function streamField(event, data) {
  if (event === "assistant.delta") return typeof data.delta === "string" ? "delta" : typeof data.text === "string" ? "text" : "";
  if (event === "reasoning.delta") return typeof data.text === "string" ? "text" : typeof data.delta === "string" ? "delta" : "";
  if (event === "tool.progress") return typeof data.delta === "string" ? "delta" : "";
  if (typeof data?.preview === "string") return "preview";
  return "";
}

function flushHeld(turn) {
  if (!turn.redactor) return;
  for (const held of turn.redactor.flushAll()) {
    if (held.channel === "reasoning") pushRaw(turn, "reasoning.delta", { text: held.text });
    else if (held.channel === "tool") pushRaw(turn, "tool.progress", { delta: held.text });
    else pushRaw(turn, "assistant.delta", { delta: held.text });
  }
}

function push(turn, event, data) {
  const secrets = turn.secrets || [];
  let payload = data && typeof data === "object" ? { ...data } : data;
  const channel = payload && typeof payload === "object" ? channelOf(event, payload) : "";
  const field = channel ? streamField(event, payload) : "";
  if (field && turn.redactor) {
    const emitted = turn.redactor.push(channel, payload[field]);
    payload[field] = emitted;
    for (const key of ["delta", "text", "content", "preview", "result"]) {
      if (key !== field && typeof payload[key] === "string") payload[key] = emitted;
    }
    payload = redactValue(secrets, payload);
    if (emitted === "") return;
    return pushRaw(turn, event, payload);
  }
  if (event.startsWith("run.") && event !== "run.started") flushHeld(turn);
  pushRaw(turn, event, redactValue(secrets, payload));
}

function finish(turn, status) {
  if (turn.done) return;
  flushHeld(turn);
  turn.stopObserver?.();
  if (status === "cancelled") turn.onCancelled?.();
  turn.done = true;
  turn.resolveRunId?.();
  turn.status = status;
  turn.endedAt = Date.now();
  for (const listener of turn.listeners) listener(null);
  turn.listeners.clear();
}

export function turnSummary(turn) {
  return {
    turnId: turn.id, sessionId: turn.sessionId, runId: turn.runId, status: turn.status,
    seq: turn.seq, message: redactSecrets(turn.secrets || [], turn.message), model: turn.model || null,
    error: turn.error ? redactSecrets(turn.secrets || [], turn.error) : null,
  };
}

async function createSession(config, title) {
  const created = await hermesJson(config, "POST", "/api/sessions", { title });
  if (created.status === 400 && created.data?.error?.code === "invalid_title") {
    return hermesJson(config, "POST", "/api/sessions", { title: title + " " + Date.now().toString(36) });
  }
  return created;
}

function parseFrames(buffer, onFrame) {
  let index;
  while ((index = buffer.indexOf("\n\n")) >= 0) {
    const frame = buffer.slice(0, index);
    buffer = buffer.slice(index + 2);
    let event = "message";
    const data = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) onFrame(event, data.join("\n"));
  }
  return buffer;
}

async function lockModel(config, sessionId, model) {
  if (!model) return;
  await hermesJson(config, "POST", "/api/sessions/" + encodeURIComponent(sessionId) + "/model", { model });
}

function buildHermesMessage(text, attachments) {
  const items = Array.isArray(attachments) ? attachments : [];
  if (!items.length) return text;
  const blocks = [];
  if (text) blocks.push(text);
  const imageParts = [];
  for (const att of items) {
    if (att.kind === "image") {
      imageParts.push({ type: "image_url", image_url: { url: "data:" + att.mime + ";base64," + att.bytes.toString("base64") } });
    } else if (att.kind === "text") {
      if (text.includes("[Attached file: " + att.name + "]")) continue;
      blocks.push("[Attached file: " + att.name + "]\n" + (att.textContent || "") + "\n[/Attached file]");
    } else if (att.stagedPath) {
      if (text.includes("[Attached file: " + att.name + " ")) continue;
      blocks.push("[Attached file: " + att.name + " (staged at " + att.stagedPath + ")]");
    } else {
      blocks.push("[Attached file: " + att.name + "]");
    }
  }
  const combined = blocks.join("\n\n") || "Please inspect the attached file(s).";
  if (!imageParts.length) return combined;
  return [{ type: "text", text: combined }, ...imageParts];
}

async function runTurn(config, store, turn, input) {
  try {
    await runTurnSteps(config, store, turn, input);
  } finally {
    store.attachments?.release(input.attachmentIds);
  }
}

async function runTurnSteps(config, store, turn, input) {
  try {
    if (!turn.sessionId) {
      const created = await createSession(config, turn.message.replace(/\s+/g, " ").slice(0, 60) || "New chat");
      const id = created.data?.session?.id || created.data?.session_id;
      if ((created.status !== 200 && created.status !== 201) || !id) {
        turn.error = created.status === 401 ? "Hermes rejected the key configured on the Neyo server." : "Could not start a conversation in Hermes.";
        push(turn, "neyo.error", { message: turn.error, stored: false });
        return finish(turn, "failed");
      }
      turn.sessionId = id;
      rememberSessionProfile(config, id, currentProfile());
      store.bySession.set(id, turn.id);
      push(turn, "neyo.session", { sessionId: id });
    }
    if (turn.stopped) return finish(turn, "cancelled");
    const trim = await applyPendingTrim(config, turn.sessionId);
    if (!trim.ok) {
      turn.error = "Could not prepare this branched chat. Try again.";
      push(turn, "neyo.error", { message: turn.error, stored: false, detail: String(trim.error || "") });
      return finish(turn, "failed");
    }
    if (input.attachmentIds?.length && store.attachments) {
      let ordinal = input.newSession ? 0 : null;
      if (ordinal === null) {
        const mh = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(turn.sessionId) + "/messages?order=oldest").catch(() => null);
        const mr = Array.isArray(mh?.data?.data) ? mh.data.data : Array.isArray(mh?.data?.messages) ? mh.data.messages : [];
        ordinal = mr.filter((r) => r && r.role === "user").length;
      }
      store.attachments.bindToSession(input.attachmentIds, turn.sessionId, turn.id, ordinal);
    }
    if (turn.stopped) return finish(turn, "cancelled");
    if (!input.model && input.newSession) {
      const fallback = store.defaults?.read() || await hermesDefaultModel(config);
      if (fallback) { input.model = fallback; turn.model = fallback; }
    }
    await lockModel(config, turn.sessionId, input.model);
    if (String(turn.sessionId || "").startsWith("local-")) {
      if (!webappConfigured(config)) {
        turn.error = "This chat needs the Hermes web app to continue.";
        push(turn, "neyo.error", { message: turn.error, stored: false });
        return finish(turn, "failed");
      }
      const result = await streamWebappTurn(config, {
        sessionId: turn.sessionId,
        message: typeof buildHermesMessage(turn.message, input.attachments) === "string" ? buildHermesMessage(turn.message, input.attachments) : (turn.message || "Please inspect the attached file(s)."),
        tone: DEFAULT_TONE,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        signal: turn.controller.signal,
        onEvent: (event, data) => push(turn, event, data),
      });
      if (turn.stopped || result.aborted) return finish(turn, "cancelled");
      if (!result.ok) {
        turn.error = result.error || "Hermes could not continue this chat.";
        push(turn, "neyo.error", { message: turn.error, stored: false });
        return finish(turn, "failed");
      }
      if (result.reasoning) push(turn, "reasoning.delta", { text: result.reasoning });
      return finish(turn, "completed");
    }
    const body = { message: buildHermesMessage(turn.message, input.attachments), system_message: DEFAULT_TONE };
    if (input.model) body.model = input.model;
    if (input.reasoningEffort) body.model_options = { reasoning: input.reasoningEffort === "none" ? { enabled: false } : { enabled: true, effort: input.reasoningEffort } };
    turn.stopObserver = startRunControlObserver(config, store, turn, push);
    const scoped = await scopedHermes(config);
    if (!scoped.ok) {
      turn.error = "This bot is not ready for chat.";
      push(turn, "neyo.error", { message: turn.error, stored: false });
      return finish(turn, "failed");
    }
    const upstreamConfig = scoped.config;
    const response = await fetch(upstreamConfig.hermesBaseUrl + upstreamPath(config, "/api/sessions/" + encodeURIComponent(turn.sessionId) + "/chat/stream"), {
      method: "POST",
      headers: hermesHeaders(upstreamConfig, { "Content-Type": "application/json", Accept: "text/event-stream" }),
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.any([turn.controller.signal, AbortSignal.timeout(config.upstreamTimeoutMs)]),
    });
    if (response.status !== 200 || !response.body) {
      const text = redact(config, await response.text().catch(() => ""));
      turn.error = response.status === 401 ? "Hermes rejected the key configured on the Neyo server." : "Hermes could not start the response (" + response.status + ").";
      push(turn, "neyo.error", { message: turn.error, stored: false, detail: text.slice(0, 300) });
      return finish(turn, "failed");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let terminal = "";
    const onFrame = (event, raw) => {
      let data = {};
      try { data = publicData(config, JSON.parse(redact(config, raw))); } catch { return; }
      if (typeof data.run_id === "string") { turn.runId = data.run_id; turn.resolveRunId?.(); if (turn.stopped && !turn.stopSent) { turn.stopSent = true; turn.stopPromise = hermesJson(config, "POST", "/v1/runs/" + encodeURIComponent(turn.runId) + "/stop", {}).catch(() => null); } }
      if (event === "done") return;
      if (event.startsWith("run.") && event !== "run.started") terminal = event.slice(4);
      const ctrl = recordTurnEvent(config, store, turn, event, data);
      if (ctrl) push(turn, "neyo.control", ctrl);
      push(turn, event, data);
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = parseFrames(buffer + decoder.decode(value, { stream: true }), onFrame);
    }
    if (!terminal && !turn.stopped) {
      turn.error = "Hermes restarted or disconnected during the reply.";
      push(turn, "neyo.error", { message: turn.error, stored: null });
    }
    finish(turn, terminal || (turn.stopped ? "cancelled" : "interrupted"));
  } catch (error) {
    if (turn.stopped) return finish(turn, "cancelled");
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    turn.error = timedOut ? "Hermes took too long to respond." : "Hermes restarted or disconnected during the reply.";
    push(turn, "neyo.error", { message: turn.error, stored: null });
    finish(turn, "interrupted");
  }
}

export async function startTurn(config, store, input) {
  if (!store.starting) store.starting = new Map();
  if (store.starting.has(input.turnId)) await store.starting.get(input.turnId);
  const existingNow = store.turns.get(input.turnId);
  if (existingNow) {
    if (existingNow.message !== input.message || (input.sessionId && existingNow.sessionId && input.sessionId !== existingNow.sessionId)) {
      return { status: 409, body: { error: "turn_conflict" } };
    }
    return { status: 200, turn: existingNow, duplicate: true };
  }
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  store.starting.set(input.turnId, gate);
  try {
    return await startTurnReserved(config, store, input);
  } finally {
    store.starting.delete(input.turnId);
    release();
  }
}

async function startTurnReserved(config, store, input) {
  try {
  return await startTurnBody(config, store, input);
  } finally {
    if (input.releaseSession) input.releaseSession();
  }
}

async function startTurnBody(config, store, input) {
  const existing = store.turns.get(input.turnId);
  if (existing) {
    if (existing.message !== input.message || (input.sessionId && existing.sessionId && input.sessionId !== existing.sessionId)) {
      return { status: 409, body: { error: "turn_conflict" } };
    }
    return { status: 200, turn: existing, duplicate: true };
  }
  if (input.sessionId) {
    if (!store.sessionStarting) store.sessionStarting = new Map();
    if (store.sessionStarting.has(input.sessionId)) await store.sessionStarting.get(input.sessionId);
    const activeId = store.bySession.get(input.sessionId);
    const active = activeId && store.turns.get(activeId);
    if (active && !active.done) return { status: 409, body: { error: "session_busy", turnId: active.id } };
    let releaseSession = () => {};
    const sessionGate = new Promise((resolve) => { releaseSession = resolve; });
    store.sessionStarting.set(input.sessionId, sessionGate);
    input.releaseSession = () => {
      if (store.sessionStarting.get(input.sessionId) === sessionGate) store.sessionStarting.delete(input.sessionId);
      releaseSession();
    };
    const session = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(input.sessionId));
    if (session.status === 404) return { status: 404, body: { error: "session_not_found" } };
    if (session.status !== 200) return { status: session.status === 401 ? 502 : session.status, body: { error: session.status === 401 ? "hermes_unauthorized" : "hermes_unavailable" } };
  }
  input.newSession = !input.sessionId;
  const turn = {
    id: input.turnId, profile: currentProfile(), sessionId: input.sessionId || null, message: input.message, model: input.model || "",
    runId: null, controller: new AbortController(), status: "running", seq: 0, events: [], listeners: new Set(), done: false, stopped: false, stopSent: false,
    createdAt: Date.now(), endedAt: 0, error: null,
    secrets: secretList(config),
  };
  turn.onCancelled = () => settleSessionControlsOnStop(store, turn.sessionId, turn.message);
  turn.redactor = createStreamRedactor(turn.secrets, () => (turn.secrets = currentSecretList(turn.secrets)));
  turn.runIdReady = new Promise((resolve) => { turn.resolveRunId = resolve; });
  store.turns.set(turn.id, turn);
  if (turn.sessionId) store.bySession.set(turn.sessionId, turn.id);
  if (input.releaseSession) input.releaseSession();
  runTurn(config, store, turn, input);
  return { status: 202, turn, duplicate: false };
}

export async function stopTurn(config, turn) {
  turn.stopped = true;
  if (!turn.runId && !turn.done && turn.runIdReady) {
    await Promise.race([turn.runIdReady, new Promise((r) => setTimeout(r, 1500))]);
  }
  if (!turn.runId) {
    turn.controller.abort();
    return { status: 202, body: { status: "stopping" } };
  }
  if (turn.stopSent) { if (turn.stopPromise) await turn.stopPromise; return { status: 200, body: { status: "stopping", runId: turn.runId } }; }
  turn.stopSent = true;
  const result = await hermesJson(config, "POST", "/v1/runs/" + encodeURIComponent(turn.runId) + "/stop", {});
  return { status: result.status === 200 ? 200 : result.status, body: { status: result.data?.status || "stopping", runId: turn.runId } };
}

export function sessionTurn(store, sessionId) {
  const id = store.bySession.get(sessionId);
  const turn = id && store.turns.get(id);
  return turn ? turnSummary(turn) : null;
}

export function streamTurn(req, res, turn, after) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Accel-Buffering": "no",
  });
  const write = (item) => res.write("id: " + item.seq + "\nevent: " + item.event + "\ndata: " + JSON.stringify(item.data) + "\n\n");
  res.write("event: neyo.turn\ndata: " + JSON.stringify(turnSummary(turn)) + "\n\n");
  for (const item of turn.events) if (item.seq > after) write(item);
  if (turn.done) {
    res.write("event: neyo.end\ndata: " + JSON.stringify(turnSummary(turn)) + "\n\n");
    return res.end();
  }
  const listener = (item) => {
    if (item === null) {
      res.write("event: neyo.end\ndata: " + JSON.stringify(turnSummary(turn)) + "\n\n");
      res.end();
      return;
    }
    write(item);
  };
  turn.listeners.add(listener);
  const ping = setInterval(() => res.write(": keepalive\n\n"), 15000);
  res.on("close", () => {
    clearInterval(ping);
    turn.listeners.delete(listener);
  });
}

export function sweepTurns(store, now = Date.now()) {
  for (const [id, turn] of store.turns) {
    if (turn.done && now - turn.endedAt > KEEP_MS) {
      store.turns.delete(id);
      if (turn.sessionId && store.bySession.get(turn.sessionId) === id) store.bySession.delete(turn.sessionId);
    }
  }
}
