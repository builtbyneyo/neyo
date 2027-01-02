import { DEFAULT_TONE, hermesHeaders, hermesJson, redact } from "./hermes.mjs";
import { hermesDefaultModel } from "./defaults.mjs";
import { streamWebappTurn, webappConfigured } from "./webapp.mjs";

const KEEP_MS = 60 * 60 * 1000;
const MAX_EVENTS = 20000;

// Turns live in the Neyo server so a browser disconnect never drops the Hermes stream,
// and a retried send with the same turn id never starts a second Hermes run.
export function createTurnStore() {
  return { turns: new Map(), bySession: new Map() };
}

function push(turn, event, data) {
  if (turn.events.length >= MAX_EVENTS) return;
  turn.seq += 1;
  const item = { seq: turn.seq, event, data };
  turn.events.push(item);
  for (const listener of turn.listeners) listener(item);
}

function finish(turn, status) {
  if (turn.done) return;
  turn.done = true;
  turn.status = status;
  turn.endedAt = Date.now();
  for (const listener of turn.listeners) listener(null);
  turn.listeners.clear();
}

export function turnSummary(turn) {
  return {
    turnId: turn.id, sessionId: turn.sessionId, runId: turn.runId, status: turn.status,
    seq: turn.seq, message: turn.message, model: turn.model || null, error: turn.error || null,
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

async function runWebappTurn(config, turn) {
  const res = await streamWebappTurn(config, {
    sessionId: turn.sessionId,
    message: turn.message,
    signal: turn.controller.signal,
    onEvent: (event, data) => push(turn, event, data),
  });
  if (res.fallback) return false;
  if (turn.stopped || res.aborted) return finish(turn, "cancelled"), true;
  if (res.ok) {
    push(turn, "run.completed", { response: res.response || "", reasoning: res.reasoning || "", usage: res.usage || null });
    return finish(turn, "completed"), true;
  }
  turn.error = res.error || "Hermes restarted or disconnected during the reply.";
  push(turn, "neyo.error", { message: turn.error, stored: null });
  return finish(turn, "interrupted"), true;
}

async function runTurn(config, store, turn, input) {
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
      store.bySession.set(id, turn.id);
      push(turn, "neyo.session", { sessionId: id });
    }
    if (turn.stopped) return finish(turn, "cancelled");
    if (!input.model && input.newSession) {
      const fallback = store.defaults?.read() || await hermesDefaultModel(config);
      if (fallback) { input.model = fallback; turn.model = fallback; }
    }
    if (webappConfigured(config) && turn.sessionId.startsWith("local-")) {
      const handled = await runWebappTurn(config, turn);
      if (handled) return;
    }
    await lockModel(config, turn.sessionId, input.model);
    const body = { message: turn.message, system_message: DEFAULT_TONE };
    if (input.model) body.model = input.model;
    if (input.reasoningEffort) body.model_options = { reasoning: input.reasoningEffort === "none" ? { enabled: false } : { enabled: true, effort: input.reasoningEffort } };
    const response = await fetch(config.hermesBaseUrl + "/api/sessions/" + encodeURIComponent(turn.sessionId) + "/chat/stream", {
      method: "POST",
      headers: hermesHeaders(config, { "Content-Type": "application/json", Accept: "text/event-stream" }),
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
      try { data = JSON.parse(redact(config, raw)); } catch { return; }
      if (typeof data.run_id === "string") turn.runId = data.run_id;
      if (event === "done") return;
      if (event.startsWith("run.") && event !== "run.started") terminal = event.slice(4);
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
  const existing = store.turns.get(input.turnId);
  if (existing) {
    if (existing.message !== input.message || (input.sessionId && existing.sessionId && input.sessionId !== existing.sessionId)) {
      return { status: 409, body: { error: "turn_conflict" } };
    }
    return { status: 200, turn: existing, duplicate: true };
  }
  if (input.sessionId) {
    const activeId = store.bySession.get(input.sessionId);
    const active = activeId && store.turns.get(activeId);
    if (active && !active.done) return { status: 409, body: { error: "session_busy", turnId: active.id } };
    const session = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(input.sessionId));
    if (session.status === 404) return { status: 404, body: { error: "session_not_found" } };
    if (session.status !== 200) return { status: session.status === 401 ? 502 : session.status, body: { error: session.status === 401 ? "hermes_unauthorized" : "hermes_unavailable" } };
  }
  input.newSession = !input.sessionId;
  const turn = {
    id: input.turnId, sessionId: input.sessionId || null, message: input.message, model: input.model || "",
    runId: null, controller: new AbortController(), status: "running", seq: 0, events: [], listeners: new Set(), done: false, stopped: false,
    createdAt: Date.now(), endedAt: 0, error: null,
  };
  store.turns.set(turn.id, turn);
  if (turn.sessionId) store.bySession.set(turn.sessionId, turn.id);
  runTurn(config, store, turn, input);
  return { status: 202, turn, duplicate: false };
}

export async function stopTurn(config, turn) {
  turn.stopped = true;
  if (!turn.runId) {
    turn.controller.abort();
    return { status: 202, body: { status: "stopping" } };
  }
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
