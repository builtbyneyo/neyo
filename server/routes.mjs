import { profileForSession, rememberSessionProfile, setRequestProfile, validProfile, currentProfile } from "./profile-scope.mjs";
import { EFFORTS, MODEL_ID, SESSION_ID, TURN_ID, hermesJson, hermesStatus } from "./hermes.mjs";
import { hermesDefaultModel, knownModels, setDefaultModel } from "./defaults.mjs";
import { handleChatRoutes } from "./chat-routes.mjs";
import { turnProfile } from "./request-scope.mjs";
import { handleAgentControlRoutes } from "./agent-controls.mjs";
import { handleSpeechRoutes } from "./speech-routes.mjs";
import { handleAttachRoutes } from "./attach-routes.mjs";
import { MAX_ATTACHMENTS_PER_MESSAGE, validAttachmentId, validScope } from "./attachments.mjs";
import { sessionTurn, startTurn, stopTurn, streamTurn, sweepTurns, turnSummary } from "./turns.mjs";
import { resolveUnknownExecutions, webappConfigured, webappJson } from "./webapp.mjs";

const MAX_MESSAGE_CHARS = 100000;

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}

async function readJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return { error: 413 };
    chunks.push(chunk);
  }
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) return { error: 415 };
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return { error: 400 };
    return { value };
  } catch {
    return { error: 400 };
  }
}

function onlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validateChat(body) {
  if (!onlyKeys(body, ["turnId", "sessionId", "message", "model", "reasoningEffort", "attachmentIds", "draftScope", "profile"])) return "unknown_field";
    if (body.profile !== undefined && body.profile !== null && body.profile !== "" && body.profile !== "default" && !validProfile(body.profile)) return "invalid_profile";
  if (typeof body.turnId !== "string" || !TURN_ID.test(body.turnId)) return "invalid_turn_id";
  if (body.sessionId !== undefined && body.sessionId !== null && (typeof body.sessionId !== "string" || !SESSION_ID.test(body.sessionId))) return "invalid_session_id";
  const hasAtts = Array.isArray(body.attachmentIds) && body.attachmentIds.length > 0;
  if (body.attachmentIds !== undefined && body.attachmentIds !== null) {
    if (!Array.isArray(body.attachmentIds)) return "invalid_attachment";
    if (body.attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) return "too_many_attachments";
    if (!body.attachmentIds.every((id) => validAttachmentId(id))) return "invalid_attachment";
  }
  if (body.draftScope !== undefined && body.draftScope !== null && body.draftScope !== "" && !validScope(body.draftScope)) return "invalid_scope";
  if (typeof body.message !== "string" || body.message.length > MAX_MESSAGE_CHARS || (!body.message.trim() && !hasAtts)) return "invalid_message";
  if (body.model !== undefined && body.model !== null && body.model !== "" && (typeof body.model !== "string" || !MODEL_ID.test(body.model))) return "invalid_model";
  if (body.reasoningEffort !== undefined && body.reasoningEffort !== null && !EFFORTS.includes(body.reasoningEffort)) return "invalid_reasoning_effort";
  return "";
}

function query(url, allowed) {
  for (const key of url.searchParams.keys()) if (!allowed.includes(key) && key !== "profile") return null;
  return url.searchParams;
}

// Returns true when the request was handled here.
export async function handleApi(req, res, config, store, url) {
  const p = url.pathname;
  if (!p.startsWith("/api/hermes/") && !p.startsWith("/api/chat") && !p.startsWith("/api/speech/")) return false;
  sweepTurns(store);
  if (p === "/api/hermes/status") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, [])) return json(res, 400, { error: "invalid_query" }), true;
    const status = await hermesStatus(config);
    let webapp = false;
    if (webappConfigured(config)) {
      const probe = await webappJson(config, "GET", "/api/sessions?limit=1", undefined, 4000);
      webapp = probe.status === 200;
    }
    json(res, 200, { ...status, webapp });
    return true;
  }
  if (p === "/api/chat") {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 1024 * 1024);
    if (body.error) return json(res, body.error, { error: body.error === 413 ? "body_too_large" : "invalid_body" }), true;
    const problem = validateChat(body.value);
    if (problem) return json(res, 400, { error: problem }), true;
    if (body.value.sessionId) setRequestProfile(profileForSession(config, body.value.sessionId));
    else if (validProfile(body.value.profile)) setRequestProfile(body.value.profile);
    if (!store.preStarting) store.preStarting = new Map();
    let releaseChatStart = () => {};
    const chatStartGate = new Promise((resolve) => { releaseChatStart = resolve; });
    const ownGate = !store.preStarting.has(body.value.turnId);
    if (ownGate) store.preStarting.set(body.value.turnId, chatStartGate);
    const releaseStart = () => { if (ownGate && store.preStarting.get(body.value.turnId) === chatStartGate) store.preStarting.delete(body.value.turnId); releaseChatStart(); };
    try {
    const status = await hermesStatus(config);
    if (!status.reachable || !status.authorized) return json(res, 502, { error: status.authorized === false && status.reachable ? "hermes_unauthorized" : "hermes_unavailable", message: status.message }), true;
    if (!status.supported) return json(res, 409, { error: "unsupported_hermes_version", message: status.message }), true;
    const carried = body.value.sessionId && store.attachments?.peekRewound ? store.attachments.peekRewound(body.value.sessionId) : [];
    const attIds = [...new Set([...carried, ...(Array.isArray(body.value.attachmentIds) ? body.value.attachmentIds : [])])];
    const resolved = store.attachments ? store.attachments.resolveForTurn(attIds, { sessionId: body.value.sessionId || null, draftScope: body.value.draftScope || "" }) : { ok: true, items: [] };
    if (!resolved.ok) return json(res, resolved.status, { error: resolved.error, message: resolved.message }), true;
    if (carried.length) store.attachments.consumeRewound(body.value.sessionId);
    store.attachments?.reserve(attIds);
    const requested = typeof body.value.profile === "string" && body.value.profile ? body.value.profile : (url.searchParams.get("profile") || "");
    if (body.value.sessionId) {
      const owner = profileForSession(config, body.value.sessionId);
      if (requested && requested !== owner) {
        store.attachments?.release(attIds);
        if (carried.length) store.attachments.restoreRewound(body.value.sessionId, carried);
        return json(res, 409, { error: "profile_mismatch" }), true;
      }
      setRequestProfile(owner);
    } else if (requested === "default" || validProfile(requested)) setRequestProfile(requested);
    const input = { ...body.value, message: body.value.message.trim(), sessionId: body.value.sessionId || null, model: body.value.model || "", attachmentIds: attIds, attachments: resolved.items };
    let result;
    try {
      result = await startTurn(config, store, input);
    } catch (error) {
      store.attachments?.release(attIds);
      throw error;
    }
    if (!result.turn) {
      if (carried.length) store.attachments.restoreRewound(body.value.sessionId, carried);
      store.attachments?.release(attIds);
      return json(res, result.status, result.body), true;
    }
    if (result.duplicate && result.turn.done) store.attachments?.release(attIds);
    releaseStart();
    const after = 0;
    streamTurn(req, res, result.turn, after);
    return true;
    } finally { releaseStart(); }
  }
  if (p === "/api/chat/stop") {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["turnId"]) || typeof body.value.turnId !== "string" || !TURN_ID.test(body.value.turnId)) return json(res, 400, { error: "invalid_turn_id" }), true;
    if (store.preStarting?.has(body.value.turnId)) await store.preStarting.get(body.value.turnId);
    if (store.starting?.has(body.value.turnId)) await store.starting.get(body.value.turnId);
    const turn = store.turns.get(body.value.turnId);
    if (!turn) return json(res, 404, { error: "turn_not_found" }), true;
    const requested = url.searchParams.get("profile");
    if (requested && requested !== turnProfile(config, turn)) return json(res, 409, { error: "profile_mismatch" }), true;
    setRequestProfile(turnProfile(config, turn));
    if (turn.done) return json(res, 200, { status: turn.status, runId: turn.runId }), true;
    const result = await stopTurn(config, turn);
    json(res, result.status, result.body);
    return true;
  }
  if (p === "/api/chat/turn") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    const q = query(url, ["sessionId", "turnId"]);
    if (!q) return json(res, 400, { error: "invalid_query" }), true;
    if (q.get("turnId")) {
      if (!TURN_ID.test(q.get("turnId"))) return json(res, 400, { error: "invalid_turn_id" }), true;
      const turn = store.turns.get(q.get("turnId"));
      return json(res, turn ? 200 : 404, turn ? { turn: turnSummary(turn) } : { error: "turn_not_found" }), true;
    }
    const sessionId = q.get("sessionId") || "";
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    json(res, 200, { turn: sessionTurn(store, sessionId) });
    return true;
  }
  if (p === "/api/chat/events") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    const q = query(url, ["turnId", "after"]);
    if (!q || !TURN_ID.test(q.get("turnId") || "")) return json(res, 400, { error: "invalid_turn_id" }), true;
    const afterText = q.get("after") ?? "0";
    if (!/^\d{1,9}$/.test(afterText)) return json(res, 400, { error: "invalid_after" }), true;
    const turn = store.turns.get(q.get("turnId"));
    if (!turn) return json(res, 404, { error: "turn_not_found" }), true;
    streamTurn(req, res, turn, Number(afterText));
    return true;
  }
  const modelMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/model$/);
  if (modelMatch) {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const sessionId = decodeURIComponent(modelMatch[1]);
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["model"]) || typeof body.value.model !== "string" || !MODEL_ID.test(body.value.model)) return json(res, 400, { error: "invalid_model" }), true;
    const result = await hermesJson(config, "POST", "/api/sessions/" + encodeURIComponent(sessionId) + "/model", { model: body.value.model });
    json(res, result.status, result.data ?? { error: "hermes_error" });
    return true;
  }
  if (p === "/api/chat/default-model") {
    if (!query(url, [])) return json(res, 400, { error: "invalid_query" }), true;
    if (req.method === "GET") {
      const chosen = store.defaults?.read() || "";
      const hermesDefault = await hermesDefaultModel(config);
      json(res, 200, { model: chosen || hermesDefault, source: chosen ? "neyo" : "hermes", hermesDefault });
      return true;
    }
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["model"]) || typeof body.value.model !== "string" || !MODEL_ID.test(body.value.model)) return json(res, 400, { error: "invalid_model" }), true;
    const ids = await knownModels(config);
    if (!ids.has(body.value.model)) return json(res, 400, { error: "unknown_model" }), true;
    const updated = await setDefaultModel(config, store.defaults, body.value.model);
    json(res, 200, { model: updated.model, source: updated.source });
    return true;
  }
  const discardMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/turn$/);
  if (discardMatch) {
    if (req.method !== "DELETE") return json(res, 405, { error: "method_not_allowed" }), true;
    const sessionId = decodeURIComponent(discardMatch[1]);
    if (!SESSION_ID.test(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    const id = store.bySession.get(sessionId);
    const turn = id && store.turns.get(id);
    if (turn && !turn.done) return json(res, 409, { error: "turn_running" }), true;
    if (turn) store.turns.delete(id);
    store.bySession.delete(sessionId);
    const recovered = await resolveUnknownExecutions(config, sessionId);
    json(res, 200, { discarded: Boolean(turn) || recovered.resolved > 0, resolvedUnknown: recovered.resolved });
    return true;
  }
  if (await handleSpeechRoutes(req, res, config, url, { json, readJson })) return true;
  if (await handleAttachRoutes(req, res, config, store, url, { json, query })) return true;
  if (await handleAgentControlRoutes(req, res, config, store, url, { json, onlyKeys, readJson })) return true;
  if (await handleChatRoutes(req, res, config, url, { json, onlyKeys, query, readJson, store })) {
    if (req.method === "DELETE" && res.statusCode < 300 && store.attachments) {
      const m = p.match(/^\/api\/chat\/sessions\/([^/]+)$/);
      if (m) store.attachments.deleteForSession(decodeURIComponent(m[1]));
    }
    return true;
  }
  json(res, 404, { error: "not_found" });
  return true;
}
