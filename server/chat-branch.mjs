import { randomUUID } from "node:crypto";
import { hermesJson } from "./hermes.mjs";
import { webappConfigured, webappRpc } from "./webapp.mjs";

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

async function rewindFork(config, sessionId, targetId) {
  let rew = await mutateSession(config, sessionId, "rewind", { target_message_id: Number(targetId) });
  if (!rew.ok && String(rew.error || "").includes("session_read_only")) {
    const bind = await hermesJson(
      config,
      "POST",
      "/api/sessions/" + encodeURIComponent(sessionId) + "/chat",
      { message: ".", max_tokens: 1 },
      30000,
    );
    if (bind.status !== 200 && bind.status !== 201) {
      return { ok: false, error: bind.data?.error?.code || "branch_bind_failed" };
    }
    rew = await mutateSession(config, sessionId, "rewind", { target_message_id: Number(targetId) });
  }
  return rew;
}

export async function forkBranch(config, sessionId, messageId) {
  const msgRes = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId) + "/messages?order=oldest");
  if (msgRes.status !== 200) return { ok: false, status: msgRes.status, error: "session_not_found" };
  const messages = Array.isArray(msgRes.data?.data) ? msgRes.data.data : Array.isArray(msgRes.data?.messages) ? msgRes.data.messages : [];
  let cutIndex = messages.length;
  if (messageId !== null) {
    const start = messages.findIndex((row) => Number(row.id) === Number(messageId));
    if (start < 0) return { ok: false, status: 404, error: "message_not_found" };
    cutIndex = start + 1;
  }
  const meta = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId));
  const title = await uniqueBranchTitle(config, meta.data?.session?.title || meta.data?.title || "Chat");
  const forked = await hermesJson(config, "POST", "/api/sessions/" + encodeURIComponent(sessionId) + "/fork", { title });
  const newId = forked.data?.session?.id || forked.data?.session_id || forked.data?.id;
  if ((forked.status !== 200 && forked.status !== 201) || !newId) {
    return { ok: false, status: forked.status || 502, error: forked.data?.error?.code || "branch_failed" };
  }
  const userCount = messages.slice(0, cutIndex).filter((r) => r && r.role === "user").length;
  const tailVisible = messages.slice(cutIndex).filter((r) => r && r.id && (r.role === "user" || r.role === "assistant"));
  if (tailVisible.length === 0) return { ok: true, sessionId: newId, title, trimmed: true, userCount };

  const fMsgsRes = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(newId) + "/messages?order=oldest");
  const fMsgs = Array.isArray(fMsgsRes.data?.data) ? fMsgsRes.data.data : Array.isArray(fMsgsRes.data?.messages) ? fMsgsRes.data.messages : [];
  const fTail = fMsgs.slice(cutIndex).filter((r) => r && r.id && (r.role === "user" || r.role === "assistant"));
  const targetRow = fTail.find((r) => r.role === "user") || fTail[0];
  if (!targetRow || !targetRow.id) {
    await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(newId)).catch(() => {});
    return { ok: false, status: 502, error: "branch_trim_target_missing" };
  }
  const rew = await rewindFork(config, newId, targetRow.id);
  if (!rew.ok) {
    await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(newId)).catch(() => {});
    return { ok: false, status: 502, error: rew.error || "rewind_failed" };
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
