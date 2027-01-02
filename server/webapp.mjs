import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { publicData, publicResponse, translateBody, upstreamId, upstreamMessageId, upstreamPath } from "./branch-state.mjs";
import { currentProfile } from "./profile-scope.mjs";

function scopedParams(params) {
  const profile = currentProfile();
  return profile !== "default" && params && typeof params === "object" ? { ...params, profile } : params;
}

export function readWebappToken(config) {
  if (config.hermesWebappToken) return String(config.hermesWebappToken).trim();
  const home = config.hermesHome || process.env.HERMES_HOME || "";
  if (!home) return "";
  try {
    return readFileSync(path.join(home, "webapp", "session-token"), "utf8").trim();
  } catch {
    return "";
  }
}

export function webappConfigured(config) {
  return Boolean(config.hermesWebappUrl && readWebappToken(config));
}

export function redactWebapp(config, text) {
  const token = readWebappToken(config);
  return token ? String(text).split(token).join("[redacted]") : String(text);
}

export async function webappJson(config, method, requestPath, body, timeoutMs = 15000, raw = false) {
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token) return { status: 0, data: null, unavailable: true };
  let target = raw ? requestPath : upstreamPath(config, requestPath);
  let sentBody = raw || body === undefined ? body : translateBody(config, body);
  const profile = currentProfile();
  if (profile !== "default") {
    const u = new URL(target, "http://localhost");
    const p = u.pathname;
    const supported = (method === "GET" && (/^\/api\/sessions(?:\/[^/]+(?:\/(?:messages|export|timeline))?)?$/.test(p) || p === "/api/audio/voice-config"))
      || (method === "DELETE" && /^\/api\/sessions\/[^/]+$/.test(p))
      || (method === "POST" && ["/api/audio/transcribe", "/api/audio/speak", "/api/model/set"].includes(p));
    if (method === "PATCH" && /^\/api\/sessions\/[^/]+$/.test(p)) sentBody = { ...sentBody, profile };
    else if (supported) target += (target.includes("?") ? "&" : "?") + "profile=" + encodeURIComponent(profile);
    else return { status: 501, data: { error: "profile_route_unsupported" }, unavailable: true };
  }
  try {
    const headers = { Accept: "application/json", "X-Hermes-Session-Token": token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(config.hermesWebappUrl + target, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(sentBody),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = redactWebapp(config, await response.text());
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!raw && data !== null) {
      data = publicResponse(config, requestPath, data);
      return { status: response.status, data, rawText: JSON.stringify(data) };
    }
    return { status: response.status, data, rawText: text };
  } catch (error) {
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    return { status: timedOut ? 504 : 502, data: { error: timedOut ? "hermes_timeout" : "hermes_unreachable" }, unavailable: true };
  }
}

function wsUrl(config, token) {
  return config.hermesWebappUrl.replace(/^http/i, "ws") + "/api/ws?token=" + encodeURIComponent(token)
    + (currentProfile() !== "default" ? "&profile=" + encodeURIComponent(currentProfile()) : "");
}

export async function webappRpc(config, method, inputParams = {}, timeoutMs = 15000) {
  const params = translateBody(config, inputParams);
  if (inputParams?.payload && typeof inputParams.payload === "object" && inputParams.session_id) {
    const p = { ...inputParams.payload };
    if (p.target_message_id !== undefined) p.target_message_id = Number(upstreamMessageId(config, inputParams.session_id, p.target_message_id));
    params.payload = p;
  }
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token || typeof WebSocket !== "function") {
    return { ok: false, unavailable: true, error: "webapp_unavailable" };
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(value);
    };
    const ws = new WebSocket(wsUrl(config, token));
    const id = "rpc_" + randomUUID();
    const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id, method, params: scopedParams(params) }));
    }, { once: true });
    ws.addEventListener("message", (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id !== id) return;
      if (msg.error) finish({ ok: false, error: msg.error.message || "rpc_error", data: msg.error.data || null, code: msg.error.code });
      else {
          try { finish({ ok: true, result: publicData(config, msg.result) }); }
          catch { finish({ ok: false, error: "branch_state_unavailable" }); }
        }
    });
    ws.addEventListener("error", () => finish({ ok: false, unavailable: true, error: "ws_error" }), { once: true });
    ws.addEventListener("close", () => finish({ ok: false, error: "ws_closed" }), { once: true });
  });
}

export async function webappSessionRpc(config, sessionId, method, inputParams = {}, timeoutMs = 15000) {
  const upstreamSid = upstreamId(config, sessionId);
  const params = translateBody(config, inputParams);
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token || typeof WebSocket !== "function") {
    return { ok: false, unavailable: true, error: "webapp_unavailable" };
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(value);
    };
    const ws = new WebSocket(wsUrl(config, token));
    const resumeId = "res_" + randomUUID();
    const callId = "rpc_" + randomUUID();
    const timer = setTimeout(() => finish({ ok: false, unavailable: true, error: "timeout" }), timeoutMs);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id: resumeId, method: "session.resume", params: scopedParams({ session_id: upstreamSid }) }));
    }, { once: true });
    ws.addEventListener("message", (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id === resumeId) {
        if (msg.error) {
          return finish({ ok: false, resumeFailed: true, error: msg.error.message || "resume_failed", data: msg.error.data || null, code: msg.error.code });
        }
        const resumed = msg.result && typeof msg.result === "object" ? msg.result : {};
        const pid = String(params.prompt_id || params.request_id || "");
        const list = [...(Array.isArray(resumed.prompts) ? resumed.prompts : []), ...(Array.isArray(resumed.open_requests) ? resumed.open_requests : [])];
        const match = pid ? list.find((item) => String(item?.prompt_id || item?.request_id || item?.id || "") === pid) : null;
        const freshGen = Number(match?.execution_generation ?? resumed.execution_generation);
        if (Number.isFinite(freshGen) && freshGen > 0) params.execution_generation = freshGen;
        if (params.session_id) params.session_id = upstreamSid;
        ws.send(JSON.stringify({ id: callId, method, params: scopedParams(params) }));
        return;
      }
      if (msg.id !== callId) return;
      if (msg.error) finish({ ok: false, error: msg.error.message || "rpc_error", data: msg.error.data || null, code: msg.error.code });
      else {
        try { finish({ ok: true, result: publicData(config, msg.result) }); }
        catch { finish({ ok: false, error: "branch_state_unavailable" }); }
      }
    });
    ws.addEventListener("error", () => finish({ ok: false, unavailable: true, error: "ws_error" }), { once: true });
    ws.addEventListener("close", () => finish({ ok: false, unavailable: true, error: "ws_closed" }), { once: true });
  });
}
export async function streamWebappTurn(config, { sessionId, message, tone, model, reasoningEffort, onEvent, signal }) {
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token || typeof WebSocket !== "function") {
    return { ok: false, fallback: true, error: "webapp_unavailable" };
  }
  return new Promise((resolve) => {
    let settled = false;
    let seq = 0;
    const pending = new Map();
    const ws = new WebSocket(wsUrl(config, token));
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      try { ws.close(); } catch {}
      resolve(value);
    };
    const rpc = (method, params = {}) => new Promise((res, rej) => {
      const id = "t" + (++seq);
      pending.set(id, { res, rej });
      try {
        ws.send(JSON.stringify({ id, method, params: scopedParams(params) }));
      } catch (err) {
        pending.delete(id);
        rej(err);
      }
    });
    const onAbort = () => {
      rpc("session.interrupt", { session_id: sessionId }).catch(() => {});
      finish({ ok: false, aborted: true });
    };
    if (signal) {
      if (signal.aborted) return finish({ ok: false, aborted: true });
      signal.addEventListener("abort", onAbort, { once: true });
    }
    ws.addEventListener("open", async () => {
      try {
        const res = await rpc("session.resume", { session_id: sessionId });
        if (res.error) return finish({ ok: false, fallback: true, error: res.error.message || "resume_failed" });
        const submit = { session_id: sessionId, submission_id: randomUUID(), text: message };
        if (tone) submit.api_text = message + "\n\n" + tone;
        if (model || reasoningEffort) {
          submit.model_override = {};
          if (model) submit.model_override.model = model;
          if (reasoningEffort) submit.model_override.reasoning = reasoningEffort;
          if (!submit.model_override.model) delete submit.model_override;
        }
        const sub = await rpc("prompt.submit", submit);
        if (sub.error) return finish({ ok: false, error: sub.error.message || "submit_failed" });
        onEvent("turn.started", { session_id: sessionId, live_reasoning: true });
      } catch {
        finish({ ok: false, error: "hermes_disconnected" });
      }
    }, { once: true });
    ws.addEventListener("message", (ev) => {
      let msg = null;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        p.res(msg);
        return;
      }
      const p = msg.params;
      if (!p || (p.session_id && p.session_id !== sessionId)) return;
      const type = String(p.type || "");
      const d = (p.payload && typeof p.payload === "object") ? p.payload : (p.data && typeof p.data === "object") ? p.data : p;
      if (type === "reasoning.delta") {
        const text = String(d.text ?? d.delta ?? "");
        if (text) onEvent("reasoning.delta", { text });
      } else if (type === "message.delta") {
        const text = String(d.delta ?? d.text ?? d.content ?? "");
        if (text) onEvent("assistant.delta", { delta: text, text });
      } else if (type === "tool.start" || type === "tool.started") {
        onEvent("tool.started", { tool_name: d.tool || d.name || "", tool_call_id: d.call_id || "", preview: d.preview || "" });
      } else if (type === "tool.complete" || type === "tool.completed" || type === "tool.result") {
        onEvent("tool.completed", { tool_name: d.tool || d.name || "", tool_call_id: d.call_id || "", preview: d.preview || d.result || "" });
      } else if (type === "tool.error" || type === "tool.failed") {
        onEvent("tool.failed", { tool_name: d.tool || d.name || "", tool_call_id: d.call_id || "", error: d.error || "Tool failed" });
      } else if (type === "session.usage") {
        onEvent("usage", d.usage || d);
      } else if (type === "message.complete" || type === "turn.completed") {
        finish({ ok: true, response: d.content || d.text || "", reasoning: d.reasoning || "", usage: d.usage || null });
      } else if (type === "message.error" || type === "turn.failed" || type === "error") {
        finish({ ok: false, error: d.message || d.error || "Hermes reported an error." });
      }
    });
    ws.addEventListener("error", () => finish({ ok: false, error: "Hermes disconnected during the reply." }), { once: true });
    ws.addEventListener("close", () => finish({ ok: false, error: "Hermes restarted or disconnected during the reply." }), { once: true });
  });
}

export async function resolveUnknownExecutions(config, sessionId) {
  if (!webappConfigured(config) || !sessionId) return { ok: false, resolved: 0 };
  const resumed = await webappRpc(config, "session.resume", { session_id: sessionId });
  if (!resumed.ok) return { ok: false, resolved: 0, error: resumed.error || "resume_failed" };
  const pending = Array.isArray(resumed.result?.pending) ? resumed.result.pending : [];
  let resolved = 0;
  for (const row of pending) {
    if (row?.status !== "unknown" || !row.admission_id) continue;
    const r = await webappRpc(config, "prompt.resolve_unknown", {
      session_id: sessionId,
      admission_id: row.admission_id,
      execution_generation: Number(row.execution_generation) || Number(resumed.result?.execution_generation) || 0,
    });
    if (r.ok) resolved++;
  }
  return { ok: true, resolved };
}
