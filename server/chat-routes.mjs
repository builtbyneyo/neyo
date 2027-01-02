import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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

function stripExport(value) {
  if (Array.isArray(value)) return value.map(stripExport);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "system_prompt" || key === "user_id") continue;
    out[key] = stripExport(item);
  }
  return out;
}


function hiddenFile(config) {
  return path.join(config.dataDir || "data", "neyo-hidden.json");
}
function readHidden(config) {
  try { return JSON.parse(readFileSync(hiddenFile(config), "utf8")); } catch { return {}; }
}
function writeHidden(config, map) {
  mkdirSync(path.dirname(hiddenFile(config)), { recursive: true });
  writeFileSync(hiddenFile(config), JSON.stringify(map));
}

function sessionRows(data) {
  if (Array.isArray(data?.sessions)) return data.sessions;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

async function pageSessions(config, viaWebapp, query) {
  const rows = [];
  for (let offset = 0; offset < 5000; offset += 100) {
    const path = "/api/sessions?limit=100&offset=" + offset + query;
    const res = viaWebapp ? await webappJson(config, "GET", path) : await hermesJson(config, "GET", path);
    if (res.status !== 200) return { status: res.status || 502, data: res.data || { error: "hermes_error" }, rows };
    const page = sessionRows(res.data);
    rows.push(...page);
    if (page.length < 100) return { status: 200, rows };
  }
  return { status: 200, rows };
}

async function listAllSessions(config) {
  const merged = new Map();
  const add = (rows) => {
    for (const row of rows) {
      const id = String(row.session_id || row.id || "");
      if (!id) continue;
      merged.set(id, { ...(merged.get(id) || {}), ...row, id, session_id: id });
    }
  };
  if (webappConfigured(config)) {
    const active = await pageSessions(config, true, "&archived=include");
    if (active.status !== 200) return { status: active.status, data: active.data };
    add(active.rows);
    const archived = await pageSessions(config, true, "&archived=only");
    if (archived.status === 200) add(archived.rows);
    const hidden = await webappRpc(config, "session.list", { scope: "stored", include_hidden: true, limit: 200 });
    if (hidden.ok) add(sessionRows(hidden.result));
  } else {
    const api = await pageSessions(config, false, "");
    if (api.status !== 200) return { status: api.status, data: api.data };
    add(api.rows);
  }
  const hiddenMap = readHidden(config);
  for (const [hid, saved] of Object.entries(hiddenMap)) {
    if (merged.has(hid)) {
      merged.get(hid).hidden = true;
      continue;
    }
    const got = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(hid));
    if (got.status === 404) { delete hiddenMap[hid]; continue; }
    if (got.status !== 200) continue;
    const row = got.data?.session || got.data || saved;
    merged.set(hid, { ...row, id: hid, session_id: hid, hidden: true });
  }
  writeHidden(config, hiddenMap);
  const sessions = [...merged.values()];
  return { status: 200, data: { sessions, data: sessions } };
}

async function mutateSession(config, sessionId, operation, payload) {
  if (!webappConfigured(config)) return { ok: false, error: "webapp_unavailable" };
  const info = await webappRpc(config, "session.resume", { session_id: sessionId });
  if (!info.ok) return { ok: false, error: info.error || "resume_failed" };
  const rev = info.result?.revision ?? info.result?.runtime_revision ?? 0;
  const gen = info.result?.execution_generation ?? info.result?.runtime_generation;
  const params = {
    session_id: sessionId,
    operation,
    request_id: operation + ":" + randomUUID(),
    expected_revision: rev,
    payload,
  };
  if (gen !== undefined && gen !== null) params.expected_generation = gen;
  return webappRpc(config, "session.mutate", params);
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


async function importBranchPrefix(config, sessionId, messageId) {
  const msgRes = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId) + "/messages");
  if (msgRes.status !== 200) return { ok: false, error: "session_not_found" };
  const messages = Array.isArray(msgRes.data?.data) ? msgRes.data.data : Array.isArray(msgRes.data?.messages) ? msgRes.data.messages : [];
  let end = messages.length;
  if (messageId !== null) {
    const start = messages.findIndex((row) => Number(row.id) === Number(messageId));
    if (start < 0) return { ok: false, error: "message_not_found" };
    for (let i = start + 1; i < messages.length; i++) {
      if (messages[i].role === "user") { end = i; break; }
    }
  }
  const kept = messages.slice(0, end)
    .filter((row) => row.role === "user" || row.role === "assistant")
    .map((row) => ({ role: row.role, content: row.content == null ? "" : row.content }));
  const meta = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId));
  const title = String(meta.data?.session?.title || meta.data?.title || "Chat") + " branch";
  const newId = "local-branch" + randomUUID().replace(/-/g, "");
  const imported = await webappRpc(config, "session.mutate", {
    session_id: newId,
    operation: "import",
    request_id: "import:" + randomUUID(),
    expected_revision: 0,
    payload: { sessions: [{ id: newId, title, messages: kept }] },
  });
  if (!imported.ok || !(imported.result?.imported_ids || []).includes(newId)) {
    return { ok: false, error: imported.error || "import_failed" };
  }
  return { ok: true, sessionId: newId };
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

  if (!webappConfigured(config)) {
    return { status: 501, data: { error: "rewind_requires_hermes_webapp", message: "Rewind needs the Hermes web app." } };
  }
  const mut = await mutateSession(config, sessionId, "rewind", { target_message_id: Number(target.id) });
  if (!mut.ok) {
    return { status: 502, data: { error: "rewind_failed", message: mut.error || "Hermes could not rewind this chat." } };
  }
  return { status: 200, data: { rewound: true, mode: "hermes_rewind", session_id: sessionId, prompt: String(target.content || ""), target_message_id: target.id } };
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
      if (r.status === 200 && "hidden" in changes) {
        const map = readHidden(config);
        if (changes.hidden) map[id] = { id, title: r.data?.session?.title || r.data?.title || "" };
        else delete map[id];
        writeHidden(config, map);
      }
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
        if (r.status === 200 && r.data) return json(res, 200, stripExport(r.data)), true;
        if (r.status >= 400) return json(res, r.status, r.data ?? { error: "export_failed" }), true;
      }
      const [meta, msgs] = await Promise.all([
        hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id)),
        hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id) + "/messages"),
      ]);
      if (meta.status !== 200) return json(res, meta.status, meta.data ?? { error: "session_not_found" }), true;
      return json(res, 200, stripExport({ session: meta.data, messages: Array.isArray(msgs.data?.data) ? msgs.data.data : Array.isArray(msgs.data?.messages) ? msgs.data.messages : [] })), true;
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
      if (messageId !== null) {
        if (!webappConfigured(config)) return json(res, 501, { error: "branch_requires_hermes_webapp" }), true;
        const mut = await mutateSession(config, id, "branch", { through_message_id: messageId });
        if (mut.ok && mut.result?.branched_session_id) {
          return json(res, 201, { session_id: mut.result.branched_session_id, parent_session_id: id, mode: "hermes_branch" }), true;
        }
        if (String(mut.error || "").includes("runtime_coordination_required")) {
          const copied = await importBranchPrefix(config, id, messageId);
          if (copied.ok) return json(res, 201, { session_id: copied.sessionId, parent_session_id: id, mode: "imported_branch" }), true;
          return json(res, 502, { error: "branch_failed", message: copied.error || "Hermes could not branch this chat." }), true;
        }
        return json(res, 502, { error: "branch_failed", message: mut.error || "Hermes could not branch this chat." }), true;
      }
      if (!webappConfigured(config)) return json(res, 501, { error: "branch_requires_hermes_webapp", message: "Branch needs the Hermes web app." }), true;
      const copied = await importBranchPrefix(config, id, null);
      if (!copied.ok) return json(res, 502, { error: "branch_failed", message: copied.error || "Hermes could not branch this chat." }), true;
      return json(res, 201, { session_id: copied.sessionId, parent_session_id: id, mode: "imported_branch" }), true;
    }

    if (kind === "rewind") {
      if (!onlyKeys(body.value, ["targetMessageId"])) return json(res, 400, { error: "invalid_body" }), true;
      const r = await handleRewind(config, id, body.value);
      return json(res, r.status, r.data), true;
    }
  }

  return false;
}
