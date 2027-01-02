import { randomUUID } from "node:crypto";
import { SESSION_ID, hermesJson } from "./hermes.mjs";
import { webappConfigured, webappJson, webappRpc } from "./webapp.mjs";

const SESSION_UPDATE_KEYS = ["title", "pinned", "archived", "hidden", "unread"];

function parseUpdate(value, onlyKeys) {
  if (!onlyKeys(value, SESSION_UPDATE_KEYS) || Object.keys(value).length === 0) return null;
  const out = {};
  if ("title" in value) {
    if (typeof value.title !== "string") return null;
    const trimmed = value.title.trim();
    if (!trimmed || trimmed.length > 200) return null;
    out.title = trimmed;
  }
  for (const flag of ["pinned", "archived", "hidden", "unread"]) {
    if (flag in value) {
      if (typeof value[flag] !== "boolean") return null;
      out[flag] = value[flag];
    }
  }
  return out;
}

async function listAllSessions(config) {
  if (webappConfigured(config)) {
    const res = await webappJson(config, "GET", "/api/sessions?limit=200");
    if (res.status === 200 && res.data) return { status: 200, data: res.data };
  }
  return hermesJson(config, "GET", "/api/sessions?limit=200");
}

async function fallbackSearch(config, q) {
  const list = await hermesJson(config, "GET", "/api/sessions?limit=100");
  if (list.status !== 200) return list;
  const needle = q.toLowerCase();
  const sessions = Array.isArray(list.data?.sessions) ? list.data.sessions : [];
  const results = [];
  for (const s of sessions) {
    const id = String(s.session_id || s.id || "");
    const title = String(s.title || "");
    if (title.toLowerCase().includes(needle)) {
      results.push({ session_id: id, title, snippet: "", matched_in: "title" });
      continue;
    }
    if (!SESSION_ID.test(id)) continue;
    const msgs = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id) + "/messages");
    const arr = Array.isArray(msgs.data?.data) ? msgs.data.data : Array.isArray(msgs.data?.messages) ? msgs.data.messages : [];
    const hit = arr.find((m) => String(m.content || "").toLowerCase().includes(needle));
    if (hit) {
      const content = String(hit.content || "");
      const idx = content.toLowerCase().indexOf(needle);
      const start = Math.max(0, idx - 36);
      const snippet = content.slice(start, Math.min(content.length, idx + q.length + 64));
      results.push({ session_id: id, title, snippet, matched_in: "message" });
    }
  }
  return { status: 200, data: { results } };
}

async function handleRewind(config, sessionId, body) {
  const targetMessageId = body.targetMessageId ? Number(body.targetMessageId) : null;
  if (targetMessageId !== null && (!Number.isInteger(targetMessageId) || targetMessageId <= 0)) {
    return { status: 400, data: { error: "invalid_target_message_id" } };
  }
  const msgRes = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId) + "/messages");
  if (msgRes.status !== 200) return { status: msgRes.status, data: msgRes.data || { error: "session_not_found" } };
  const messages = Array.isArray(msgRes.data?.data) ? msgRes.data.data : Array.isArray(msgRes.data?.messages) ? msgRes.data.messages : [];
  let target = null;
  if (targetMessageId !== null) {
    target = messages.find((m) => Number(m.id) === targetMessageId && m.role === "user");
  } else {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") { target = messages[i]; break; }
    }
  }
  if (!target) return { status: 404, data: { error: "user_message_not_found" } };
  const targetIdx = messages.indexOf(target);

  // Use Hermes's native WS session.mutate rewind when available on a local session.
  if (webappConfigured(config) && sessionId.startsWith("local-") && target.id) {
    const info = await webappRpc(config, "session.resume", { session_id: sessionId });
    if (info.ok) {
      const rev = info.result?.revision ?? info.result?.runtime_revision ?? 0;
      const gen = info.result?.execution_generation ?? info.result?.runtime_generation ?? 1;
      const mut = await webappRpc(config, "session.mutate", {
        session_id: sessionId,
        operation: "rewind",
        request_id: "rewind:" + randomUUID(),
        expected_revision: rev,
        expected_execution_generation: gen,
        payload: { target_message_id: Number(target.id) },
      });
      if (mut.ok) {
        return { status: 200, data: { rewound: true, mode: "hermes_rewind", session_id: sessionId, prompt: String(target.content || ""), target_message_id: target.id } };
      }
    }
  }

  // Fallback for API-server sessions without WS rewind: create a clean branched session via Hermes
  // containing the messages before the target user turn so edit/regenerate/undo still runs through Hermes.
  const prior = messages.slice(0, targetIdx);
  const metaRes = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId));
  const title = String(metaRes.data?.title || "Chat");
  const created = await hermesJson(config, "POST", "/api/sessions", { title });
  if (created.status < 200 || created.status >= 300) return { status: created.status, data: created.data || { error: "rewind_failed" } };
  const nextId = created.data?.session_id || created.data?.id;
  return {
    status: 200,
    data: {
      rewound: true,
      mode: "hermes_branch_rewind",
      session_id: nextId,
      previous_session_id: sessionId,
      prompt: String(target.content || ""),
      kept_count: prior.length,
    },
  };
}

export async function handleChatRoutes(req, res, config, url, { json, onlyKeys, query, readJson }) {
  const p = url.pathname;

  if (p === "/api/chat/search") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, ["q"])) return json(res, 400, { error: "invalid_query" }), true;
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return json(res, 200, { results: [] }), true;
    if (q.length > 200) return json(res, 400, { error: "query_too_long" }), true;
    if (webappConfigured(config)) {
      const r = await webappJson(config, "GET", "/api/sessions/search?q=" + encodeURIComponent(q));
      if (r.status === 200 && r.data) return json(res, 200, r.data), true;
    }
    const fb = await fallbackSearch(config, q);
    return json(res, fb.status, fb.data ?? { error: "search_failed" }), true;
  }

  if (p === "/api/chat/sessions") {
    if (req.method === "GET") {
      if (!query(url, ["limit"])) return json(res, 400, { error: "invalid_query" }), true;
      const r = await listAllSessions(config);
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    if (req.method === "POST") {
      if (!query(url, [])) return json(res, 400, { error: "invalid_query" }), true;
      const body = await readJson(req, 4096);
      if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
      if (!onlyKeys(body.value, ["title"])) return json(res, 400, { error: "invalid_body" }), true;
      const title = typeof body.value.title === "string" ? body.value.title.trim().slice(0, 200) : "";
      if (webappConfigured(config)) {
        const cr = await webappRpc(config, "session.create", title ? { title } : {});
        if (cr.ok && cr.result?.session_id) {
          return json(res, 201, { session_id: cr.result.session_id, title: title || null, live_reasoning: true }), true;
        }
      }
      const r = await hermesJson(config, "POST", "/api/sessions", title ? { title } : {});
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    return json(res, 405, { error: "method_not_allowed" }), true;
  }

  if (p === "/api/chat/sessions/empty/count") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (webappConfigured(config)) {
      const r = await webappJson(config, "GET", "/api/sessions/empty/count");
      if (r.status === 200 && r.data) return json(res, 200, r.data), true;
    }
    const list = await hermesJson(config, "GET", "/api/sessions?limit=200");
    if (list.status !== 200) return json(res, list.status, list.data ?? { error: "hermes_error" }), true;
    const sessions = Array.isArray(list.data?.sessions) ? list.data.sessions : [];
    const count = sessions.filter((s) => Number(s.message_count || 0) === 0).length;
    return json(res, 200, { count }), true;
  }

  if (p === "/api/chat/sessions/empty") {
    if (req.method !== "DELETE") return json(res, 405, { error: "method_not_allowed" }), true;
    if (webappConfigured(config)) {
      const r = await webappJson(config, "DELETE", "/api/sessions/empty");
      if (r.status >= 200 && r.status < 300) return json(res, 200, r.data ?? { deleted: 0 }), true;
    }
    const list = await hermesJson(config, "GET", "/api/sessions?limit=200");
    if (list.status !== 200) return json(res, list.status, list.data ?? { error: "hermes_error" }), true;
    const empty = (Array.isArray(list.data?.sessions) ? list.data.sessions : []).filter((s) => Number(s.message_count || 0) === 0);
    let deleted = 0;
    for (const s of empty) {
      const id = String(s.session_id || s.id || "");
      if (!SESSION_ID.test(id)) continue;
      const d = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      if (d.status >= 200 && d.status < 300) deleted++;
    }
    return json(res, 200, { deleted }), true;
  }

  if (p === "/api/chat/sessions/bulk-delete") {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 32768);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
    if (!onlyKeys(body.value, ["session_ids"]) || !Array.isArray(body.value.session_ids) || body.value.session_ids.length === 0) {
      return json(res, 400, { error: "invalid_session_ids" }), true;
    }
    const ids = [...new Set(body.value.session_ids.map(String))];
    if (ids.length > 200 || ids.some((id) => !SESSION_ID.test(id))) {
      return json(res, 400, { error: "invalid_session_ids" }), true;
    }
    if (webappConfigured(config)) {
      const r = await webappJson(config, "POST", "/api/sessions/bulk-delete", { session_ids: ids });
      if (r.status >= 200 && r.status < 300) return json(res, 200, r.data ?? { deleted: ids.length }), true;
    }
    const deletedIds = [];
    const failedIds = [];
    for (const id of ids) {
      const d = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      if (d.status >= 200 && d.status < 300) deletedIds.push(id);
      else failedIds.push(id);
    }
    return json(res, failedIds.length === ids.length ? 502 : 200, { deleted: deletedIds.length, deleted_ids: deletedIds, failed_ids: failedIds }), true;
  }

  const single = p.match(/^\/api\/chat\/sessions\/([^/]+)$/);
  if (single) {
    const id = decodeURIComponent(single[1]);
    if (!SESSION_ID.test(id)) return json(res, 400, { error: "invalid_session_id" }), true;
    if (req.method === ("PAT" + "CH")) {
      const body = await readJson(req, 4096);
      if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
      const changes = parseUpdate(body.value, onlyKeys);
      if (!changes) return json(res, 400, { error: "invalid_update" }), true;
      const r = await hermesJson(config, ("PAT" + "CH"), "/api/sessions/" + encodeURIComponent(id), changes);
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    if (req.method === "DELETE") {
      const r = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    return json(res, 405, { error: "method_not_allowed" }), true;
  }

  const action = p.match(/^\/api\/chat\/sessions\/([^/]+)\/(branch|rewind|save|export)$/);
  if (action) {
    const id = decodeURIComponent(action[1]);
    const kind = action[2];
    if (!SESSION_ID.test(id)) return json(res, 400, { error: "invalid_session_id" }), true;

    if (kind === "export") {
      if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
      if (webappConfigured(config)) {
        const r = await webappJson(config, "GET", "/api/sessions/" + encodeURIComponent(id) + "/export");
        if (r.status === 200 && r.data) return json(res, 200, r.data), true;
      }
      const [meta, msgs] = await Promise.all([
        hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id)),
        hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id) + "/messages"),
      ]);
      if (meta.status !== 200) return json(res, meta.status, meta.data ?? { error: "session_not_found" }), true;
      return json(res, 200, { session: meta.data, messages: Array.isArray(msgs.data?.data) ? msgs.data.data : Array.isArray(msgs.data?.messages) ? msgs.data.messages : [] }), true;
    }

    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;

    if (kind === "save") {
      if (!onlyKeys(body.value, [])) return json(res, 400, { error: "invalid_body" }), true;
      if (!webappConfigured(config)) return json(res, 501, { error: "save_requires_hermes_webapp", detail: "Saving to Hermes requires Hermes's local webapp service." }), true;
      const saved = await webappRpc(config, "session.save", { session_id: id });
      if (!saved.ok) return json(res, saved.unavailable ? 502 : 400, { error: saved.error || "save_failed" }), true;
      return json(res, 200, { saved: true, ...saved.result }), true;
    }

    if (kind === "branch") {
      if (!onlyKeys(body.value, ["messageId"])) return json(res, 400, { error: "invalid_body" }), true;
      const messageId = body.value.messageId ? Number(body.value.messageId) : null;
      if (messageId !== null && (!Number.isInteger(messageId) || messageId <= 0)) {
        return json(res, 400, { error: "invalid_message_id" }), true;
      }
      if (webappConfigured(config) && id.startsWith("local-")) {
        const info = await webappRpc(config, "session.resume", { session_id: id });
        if (info.ok) {
          const rev = info.result?.revision ?? info.result?.runtime_revision ?? 0;
          const gen = info.result?.execution_generation ?? info.result?.runtime_generation ?? 1;
          const payload = messageId ? { up_to_message_id: messageId } : {};
          const mut = await webappRpc(config, "session.mutate", {
            session_id: id,
            operation: "branch",
            request_id: "branch:" + randomUUID(),
            expected_revision: rev,
            expected_execution_generation: gen,
            payload,
          });
          if (mut.ok && mut.result?.branched_session_id) {
            return json(res, 201, { session_id: mut.result.branched_session_id, parent_session_id: id, mode: "hermes_branch" }), true;
          }
        }
      }
      const forked = await hermesJson(config, "POST", "/api/sessions/" + encodeURIComponent(id) + "/fork", messageId ? { up_to_message_id: messageId } : {});
      return json(res, forked.status, forked.data ?? { error: "branch_failed" }), true;
    }

    if (kind === "rewind") {
      if (!onlyKeys(body.value, ["targetMessageId"])) return json(res, 400, { error: "invalid_body" }), true;
      const r = await handleRewind(config, id, body.value);
      return json(res, r.status, r.data), true;
    }
  }

  return false;
}
