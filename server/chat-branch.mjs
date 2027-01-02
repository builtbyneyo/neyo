import { randomUUID } from "node:crypto";
import { currentProfile, rememberSessionProfile } from "./profile-scope.mjs";
import { hermesJson, readSessionMessages } from "./hermes.mjs";
import { webappConfigured, webappRpc } from "./webapp.mjs";
import { pendingBranch, setBranchState, upstreamMessageId } from "./branch-state.mjs";

export async function mutateSession(config, sessionId, operation, payload = {}) {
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

export async function uniqueBranchTitle(config, baseTitle) {
  const base = String(baseTitle || "Chat").trim() || "Chat";
  const list = await hermesJson(config, "GET", "/api/sessions?limit=200");
  const rows = Array.isArray(list.data?.data) ? list.data.data : Array.isArray(list.data?.sessions) ? list.data.sessions : [];
  const used = new Set(rows.map((s) => String(s.title || "").trim().toLowerCase()));
  let candidate = base + " branch";
  if (!used.has(candidate.toLowerCase())) return candidate;
  for (let n = 2; n < 500; n++) {
    candidate = base + " branch " + n;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return base + " branch " + Date.now().toString(36);
}

export async function forkBranch(config, sessionId, requestedMessageId) {
  const messageId = upstreamMessageId(config, sessionId, requestedMessageId);
  const visRes = await readSessionMessages(config, sessionId, { order: "oldest" });
  if (visRes.status !== 200) return { ok: false, status: visRes.status, error: "session_not_found" };
  const visible = visRes.messages;
  let cutIndex = visible.length;
  if (messageId !== null) {
    const start = visible.findIndex((row) => Number(row.id) === Number(messageId));
    if (start < 0) return { ok: false, status: 404, error: "message_not_found" };
    cutIndex = start + 1;
  }
  const keptVisible = visible.slice(0, cutIndex);
  const keptVisibleIds = new Set(keptVisible.map((m) => Number(m.id)));
  const parentPending = pendingBranch(config, sessionId);
  const rawParent = parentPending
    ? (await readSessionMessages(config, sessionId, { order: "oldest", raw: true })).messages
    : visible;
  const keptPositions = [];
  for (let i = 0; i < rawParent.length; i++) {
    if (keptVisibleIds.has(Number(rawParent[i]?.id))) keptPositions.push(i);
  }
  const needsTrim = keptPositions.length < rawParent.length;
  const meta = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId));
  const title = await uniqueBranchTitle(config, meta.data?.session?.title || meta.data?.title || "Chat");
  const forked = await hermesJson(config, "POST", "/api/sessions/" + encodeURIComponent(sessionId) + "/fork", { title });
  const newId = forked.data?.session?.id || forked.data?.session_id || forked.data?.id;
  if ((forked.status === 200 || forked.status === 201) && newId) rememberSessionProfile(config, newId, currentProfile());
  if ((forked.status !== 200 && forked.status !== 201) || !newId) {
    return { ok: false, status: forked.status || 502, error: forked.data?.error?.code || "branch_failed" };
  }
  const userCount = keptVisible.filter((r) => r && r.role === "user").length;
  if (!needsTrim) return { ok: true, sessionId: newId, title, trimmed: true, userCount };

  const fMsgsRes = await readSessionMessages(config, newId, { order: "oldest", raw: true });
  const fMsgs = fMsgsRes.messages;
  const keptPosSet = new Set(keptPositions);
  const fKept = fMsgs.filter((_, i) => keptPosSet.has(i));
  const fTail = fMsgs.filter((r, i) => !keptPosSet.has(i) && r && r.id && (r.role === "user" || r.role === "assistant"));
  const targetRow = fTail.find((r) => r.role === "user") || fTail[0];
  if (!targetRow || !targetRow.id) {
    await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(newId)).catch(() => {});
    return { ok: false, status: 502, error: "branch_trim_target_missing" };
  }
  const last = [...fKept].reverse().find((m) => m.role === "user" || m.role === "assistant");
  try {
    setBranchState(config, newId, {
      parent: sessionId,
      kept: fKept.map((m) => Number(m.id)),
      target: Number(targetRow.id),
      preview: typeof last?.content === "string" ? last.content.slice(0, 160) : "",
    });
  } catch {
    await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(newId)).catch(() => {});
    return { ok: false, status: 500, error: "branch_state_write_failed" };
  }
  return { ok: true, sessionId: newId, title, trimmed: true, userCount };
}
export async function fallbackSearch(config, q, SESSION_ID) {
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
    const msgs = await readSessionMessages(config, id);
    const arr = msgs.messages;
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
