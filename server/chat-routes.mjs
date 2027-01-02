import { forgetSettledSessions } from "./settled-store.mjs";
import { currentProfile, profileForSession, rememberSessionProfile, runWithProfileStore, setRequestProfile, validProfile } from "./profile-scope.mjs";
import { listProfileSessions } from "./bots.mjs";
import { randomUUID } from "node:crypto";
import { readHidden, writeHidden } from "./hidden-chats.mjs";
import { belongsToCurrent } from "./request-scope.mjs";
import {SESSION_ID, hermesJson, readSessionMessages } from "./hermes.mjs";
import { fallbackSearch, forkBranch, mutateSession } from "./chat-branch.mjs";
import { resolveUnknownExecutions, webappConfigured, webappJson, webappRpc } from "./webapp.mjs";
import { applyPendingTrim } from "./branch-trim.mjs";
import { pendingBranch, readBranches, setBranchState, upstreamMessageId } from "./branch-state.mjs";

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
    if (profileForSession(config, hid) !== currentProfile()) continue;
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

async function handleRewind(config, sessionId, body, store) {
  const targetMessageId = body.targetMessageId ? Number(upstreamMessageId(config, sessionId, body.targetMessageId)) : null;
  if (targetMessageId !== null && (!Number.isInteger(targetMessageId) || targetMessageId <= 0)) {
    return { status: 400, data: { error: "invalid_target_message_id" } };
  }
  const msgRes = await readSessionMessages(config, sessionId, { order: "oldest" });
  if (msgRes.status !== 200) return { status: msgRes.status, data: msgRes.data || { error: "session_not_found" } };
  const messages = msgRes.messages;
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
  const pending = pendingBranch(config, sessionId);
  if (pending) {
    const keptRows = messages.slice(0, targetIdx);
    const lastKept = [...keptRows].reverse().find((m) => m.role === "user" || m.role === "assistant");
    setBranchState(config, sessionId, { ...pending, kept: keptRows.map((m) => Number(m.id)), target: Number(target.id), preview: typeof lastKept?.content === "string" ? lastKept.content.slice(0, 160) : "" });
  }
  const mut = pending
    ? { ok: true }
    : await mutateSession(config, sessionId, "rewind", { target_message_id: Number(target.id) });
  if (!mut.ok) {
    return { status: 502, data: { error: "rewind_failed", message: mut.error || "Hermes could not rewind this chat." } };
  }
  const userOrdinal = messages.slice(0, targetIdx).filter((m) => m && m.role === "user").length;
  const attachmentIds = store?.attachments?.stashRewound ? store.attachments.stashRewound(sessionId, userOrdinal) : [];
  return { status: 200, data: { rewound: true, mode: "hermes_rewind", session_id: sessionId, prompt: String(target.content || ""), target_message_id: target.id, attachment_ids: attachmentIds } };
}

export async function handleChatRoutes(req, res, config, url, { json, onlyKeys, query, readJson, store }) {
  const p = url.pathname;

  if (p === "/api/chat/search") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, ["q", "profile"])) return json(res, 400, { error: "invalid_query" }), true;
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return json(res, 200, { results: [] }), true;
    if (q.length > 200) return json(res, 400, { error: "query_too_long" }), true;
    if (webappConfigured(config)) {
      const r = await webappJson(config, "GET", "/api/sessions/search?q=" + encodeURIComponent(q));
      if (r.status === 200 && r.data) {
        for (const k of ["results", "sessions", "data"]) {
          if (Array.isArray(r.data[k])) r.data[k] = r.data[k].filter((row) => row && belongsToCurrent(config, row));
        }
        const pending = Object.entries(readBranches(config)).filter(([, s]) => !s.replacement).map(([id]) => id);
        if (pending.length) {
          const local = await fallbackSearch(config, q, SESSION_ID);
          if (local.status !== 200) return json(res, local.status || 502, { error: "search_failed" }), true;
          const out = { ...r.data };
          for (const k of ["results", "sessions", "data"]) {
            if (!Array.isArray(out[k])) continue;
            out[k] = out[k].filter((x) => !pending.includes(String(x.session_id || x.id || "")));
            out[k].push(...(local.data?.results || []).filter((x) => pending.includes(String(x.session_id))));
          }
          return json(res, 200, out), true;
        }
        return json(res, 200, r.data), true;
      }
    }
    const fb = await fallbackSearch(config, q, SESSION_ID);
    return json(res, fb.status, fb.data ?? { error: "search_failed" }), true;
  }

  if (p === "/api/chat/sessions") {
    if (req.method === "GET") {
      if (!query(url, ["limit", "profile"])) return json(res, 400, { error: "invalid_query" }), true;
      const profile = currentProfile();
      if (profile !== "default") {
        if (!validProfile(profile)) return json(res, 400, { error: "invalid_profile" }), true;
        const scoped = await listProfileSessions(config, profile);
        return json(res, scoped.status, scoped.data ?? { error: "hermes_error" }), true;
      }
      const r = await listAllSessions(config);
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    if (req.method === "POST") {
      if (!query(url, ["profile"])) return json(res, 400, { error: "invalid_query" }), true;
      const body = await readJson(req, 4096);
      if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
      if (!onlyKeys(body.value, ["title", "profile"])) return json(res, 400, { error: "invalid_body" }), true;
      const profile = typeof body.value.profile === "string" && body.value.profile ? body.value.profile : currentProfile();
      if (profile !== "default" && !validProfile(profile)) return json(res, 400, { error: "invalid_profile" }), true;
      setRequestProfile(profile);
      const title = typeof body.value.title === "string" ? body.value.title.trim().slice(0, 200) : "";
      const r = await hermesJson(config, "POST", "/api/sessions", title ? { title } : {});
      const id = r.data?.session?.id || r.data?.session_id || r.data?.id;
      if (id) rememberSessionProfile(config, id, currentProfile());
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    return json(res, 405, { error: "method_not_allowed" }), true;
  }

  if (p === "/api/chat/sessions/empty/count") {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, ["exclude", "profile"])) return json(res, 400, { error: "invalid_query" }), true;
    const exclude = url.searchParams.get("exclude") || "";
    const list = await hermesJson(config, "GET", "/api/sessions?limit=200");
    if (list.status !== 200) return json(res, list.status, list.data ?? { error: "hermes_error" }), true;
    const sessions = Array.isArray(list.data?.data) ? list.data.data : Array.isArray(list.data?.sessions) ? list.data.sessions : [];
    const count = sessions.filter((s) => {
      const id = String(s.session_id || s.id || "");
      return id && id !== exclude && Number(s.message_count || 0) === 0 && !store?.bySession?.has(id) && belongsToCurrent(config, s);
    }).length;
    return json(res, 200, { count }), true;
  }

  if (p === "/api/chat/sessions/empty") {
    if (req.method !== "DELETE") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, ["exclude", "profile"])) return json(res, 400, { error: "invalid_query" }), true;
    const exclude = url.searchParams.get("exclude") || "";
    const list = await hermesJson(config, "GET", "/api/sessions?limit=200");
    if (list.status !== 200) return json(res, list.status, list.data ?? { error: "hermes_error" }), true;
    const empty = (Array.isArray(list.data?.data) ? list.data.data : Array.isArray(list.data?.sessions) ? list.data.sessions : []).filter((s) => {
      const id = String(s.session_id || s.id || "");
      return id && id !== exclude && Number(s.message_count || 0) === 0 && !store?.bySession?.has(id) && belongsToCurrent(config, s);
    });
    let deleted = 0;
    for (const s of empty) {
      const id = String(s.session_id || s.id || "");
      if (!SESSION_ID.test(id)) continue;
      const d = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      if (d.status >= 200 && d.status < 300) {
        deleted++;
        store?.attachments?.deleteForSession(id);
        forgetSettledSessions(store, [id]);
      }
    }
    return json(res, 200, { deleted }), true;
  }

  if (p === "/api/chat/sessions/bulk-delete") {
    // Named-profile chats are deleted through their own profile below.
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
    if (url.searchParams.has("profile") && ids.some((id) => profileForSession(config, id) !== currentProfile())) {
      return json(res, 409, { error: "profile_mismatch" }), true;
    }
    const hasNamedProfiles = ids.some((id) => profileForSession(config, id) !== "default");
    if (webappConfigured(config) && !hasNamedProfiles) {
      const r = await webappJson(config, "POST", "/api/sessions/bulk-delete", { session_ids: ids });
      if (r.status >= 200 && r.status < 300) { forgetSettledSessions(store, ids); return json(res, 200, r.data ?? { deleted: ids.length }), true; }
    }
    const deletedIds = [];
    const failedIds = [];
    for (const id of ids) {
      const d = await runWithProfileStore(() => { setRequestProfile(profileForSession(config, id)); return hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id)); });
      if (d.status >= 200 && d.status < 300) { deletedIds.push(id); forgetSettledSessions(store, [id]); }
      else failedIds.push(id);
    }
    return json(res, failedIds.length === ids.length ? 502 : 200, { deleted: deletedIds.length, deleted_ids: deletedIds, failed_ids: failedIds }), true;
  }

  const single = p.match(/^\/api\/chat\/sessions\/([^/]+)$/);
  if (single) {
    const id = decodeURIComponent(single[1]);
    if (!SESSION_ID.test(id)) return json(res, 400, { error: "invalid_session_id" }), true;
    if (req.method === "PATCH") {
      const body = await readJson(req, 4096);
      if (body.error) return json(res, body.error, { error: "invalid_body" }), true;
      const changes = parseUpdate(body.value, onlyKeys);
      if (!changes) return json(res, 400, { error: "invalid_update" }), true;
      const r = await hermesJson(config, "PATCH", "/api/sessions/" + encodeURIComponent(id), changes);
      if (r.status === 200 && "hidden" in changes) {
        const map = readHidden(config);
        if (changes.hidden) map[id] = { id, title: r.data?.session?.title || r.data?.title || "" };
        else delete map[id];
        writeHidden(config, map);
      }
      return json(res, r.status, r.data ?? { error: "hermes_error" }), true;
    }
    if (req.method === "DELETE") {
      let r = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      if (r.status === 500 || r.status === 409) {
        const rec = await resolveUnknownExecutions(config, id);
        if (rec.resolved > 0) r = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(id));
      }
      if (r.status >= 200 && r.status < 300) { store?.attachments?.deleteForSession(id); forgetSettledSessions(store, [id]); }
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
        readSessionMessages(config, id, { order: "oldest" }),
      ]);
      if (meta.status !== 200) return json(res, meta.status, meta.data ?? { error: "session_not_found" }), true;
      return json(res, 200, stripExport({ session: meta.data, messages: msgs.messages })), true;
    }

    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    const body = await readJson(req, 4096);
    if (body.error) return json(res, body.error, { error: "invalid_body" }), true;

    if (kind === "save") {
      if (!onlyKeys(body.value, [])) return json(res, 400, { error: "invalid_body" }), true;
      if (!webappConfigured(config)) return json(res, 501, { error: "save_requires_hermes_webapp", detail: "Saving to Hermes requires Hermes's local webapp service." }), true;
      if (pendingBranch(config, id)) {
        const trim = await applyPendingTrim(config, id);
        if (!trim.ok) return json(res, 502, { error: "branch_trim_failed" }), true;
      }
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
      const forked = await forkBranch(config, id, messageId);
      if (!forked.ok) return json(res, forked.status || 502, { error: "branch_failed", message: forked.error || "Hermes could not branch this chat." }), true;
      if (store?.attachments?.cloneToSession) store.attachments.cloneToSession(id, forked.sessionId, typeof forked.userCount === "number" ? forked.userCount : null);
      return json(res, 201, { session_id: forked.sessionId, parent_session_id: id, title: forked.title, trimmed: forked.trimmed, mode: "hermes_fork" }), true;
    }

    if (kind === "rewind") {
      if (!onlyKeys(body.value, ["targetMessageId"])) return json(res, 400, { error: "invalid_body" }), true;
      const r = await handleRewind(config, id, body.value, store);
      return json(res, r.status, r.data), true;
    }
  }

  return false;
}
