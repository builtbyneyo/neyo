import { randomUUID } from "node:crypto";
import { currentProfile, rememberSessionProfile } from "./profile-scope.mjs";
import { hermesJson } from "./hermes.mjs";
import { webappConfigured, webappJson, webappRpc } from "./webapp.mjs";
import { pendingBranch, rowsOf, setBranchState } from "./branch-state.mjs";

const applying = new Map();

export function applyPendingTrim(config, sessionId) {
  if (!sessionId) return Promise.resolve({ ok: true });
  const key = (config.dataDir || "data") + ":" + sessionId;
  if (applying.has(key)) return applying.get(key);
  const task = apply(config, sessionId).catch((error) => ({ ok: false, error: error?.message || "branch_trim_failed" }))
    .finally(() => applying.delete(key));
  applying.set(key, task);
  return task;
}

async function apply(config, sessionId) {
  const pending = pendingBranch(config, sessionId);
  if (!pending) return { ok: true };
  if (!webappConfigured(config)) return { ok: false, error: "webapp_unavailable" };
  const enc = encodeURIComponent(sessionId);

  // A crash may have left an uncommitted replacement; discard it and retry from the untouched fork.
  if (pending.preparing) {
    const d = await hermesJson(config, "DELETE", "/api/sessions/" + encodeURIComponent(pending.preparing), undefined, 20000, true);
    if (![200, 404].includes(d.status)) return { ok: false, error: "branch_trim_recovery_failed" };
    if (pending.title !== undefined && pending.title !== null) {
      await hermesJson(config, "PATCH", "/api/sessions/" + enc, { title: pending.title }, 20000, true);
    }
  }

  const metaRes = await hermesJson(config, "GET", "/api/sessions/" + enc, undefined, 20000, true);
  if (metaRes.status !== 200) return { ok: false, error: "session_not_found" };
  const meta = metaRes.data?.session || metaRes.data || {};

  const resume = await webappRpc(config, "session.resume", { session_id: sessionId });
  if (!resume.ok) return { ok: false, error: resume.error || "resume_failed" };
  const rewindParams = {
    session_id: sessionId, operation: "rewind", request_id: "rewind:" + randomUUID(),
    expected_revision: resume.result?.revision ?? resume.result?.runtime_revision ?? 0,
    payload: { target_message_id: Number(pending.target) },
  };
  const gen = resume.result?.execution_generation ?? resume.result?.runtime_generation;
  if (gen !== undefined && gen !== null) rewindParams.expected_generation = gen;
  const rewound = await webappRpc(config, "session.mutate", rewindParams);
  if (rewound.ok) {
    setBranchState(config, sessionId, null);
    return { ok: true };
  }
  if (!String(rewound.error || "").includes("session_read_only")) {
    return { ok: false, error: rewound.error || "rewind_failed" };
  }

  const exported = await webappJson(config, "GET", "/api/sessions/" + enc + "/export", undefined, 20000, true);
  let source;
  let stored = {};
  if (exported.status === 200 && exported.data) {
    stored = exported.data.session && !Array.isArray(exported.data.messages) ? exported.data.session : exported.data;
    source = Array.isArray(exported.data.messages) ? exported.data.messages : rowsOf(exported.data);
  } else {
    const m = await hermesJson(config, "GET", "/api/sessions/" + enc + "/messages?order=oldest&limit=500", undefined, 20000, true);
    if (m.status !== 200) return { ok: false, error: "branch_history_unavailable" };
    source = rowsOf(m.data);
  }
  const keptIds = new Set(pending.kept.map(Number));
  const kept = source.filter((m) => m && keptIds.has(Number(m.id)));
  if (pending.kept.length !== kept.length || kept.some((m) => m.content_truncated)) {
    return { ok: false, error: "branch_history_incomplete" };
  }

  const replacement = "api_branch_" + randomUUID().replaceAll("-", "");
  rememberSessionProfile(config, replacement, currentProfile());
  const title = meta.title ?? null;
  const preparing = { ...pending, preparing: replacement, title };
  setBranchState(config, sessionId, preparing);

  const imported = {
    id: replacement,
    source: "api_server",
    messages: kept.map((m) => {
      const out = { role: m.role, content: m.content ?? null };
      for (const k of ["tool_call_id", "tool_calls", "tool_name", "timestamp", "token_count", "finish_reason", "reasoning", "reasoning_content", "reasoning_details", "display_kind", "display_metadata", "platform_message_id", "message_id"]) {
        if (m[k] !== undefined && m[k] !== null) out[k] = m[k];
      }
      return out;
    }),
  };
  for (const k of ["model", "system_prompt", "model_config"]) {
    const v = stored[k] ?? meta[k];
    if (v !== undefined && v !== null) imported[k] = v;
  }
  for (const k of ["pinned", "archived"]) if (meta[k] !== undefined) imported[k] = meta[k];

  const result = await webappRpc(config, "session.mutate", {
    session_id: replacement, operation: "import", request_id: "import:" + randomUUID(),
    expected_revision: 0, payload: { sessions: [imported] },
  }, 30000);
  const importedIds = result.result?.imported_ids;
  if (!result.ok || !Array.isArray(importedIds) || !importedIds.includes(replacement)) {
    await hermesJson(config, "DELETE", "/api/sessions/" + replacement, undefined, 20000, true);
    setBranchState(config, sessionId, pending);
    return { ok: false, error: result.error || "branch_import_failed" };
  }

  const newMessages = await hermesJson(config, "GET", "/api/sessions/" + replacement + "/messages?order=oldest&limit=500", undefined, 20000, true);
  if (newMessages.status !== 200) {
    await hermesJson(config, "DELETE", "/api/sessions/" + replacement, undefined, 20000, true);
    setBranchState(config, sessionId, pending);
    return { ok: false, error: "branch_history_unavailable" };
  }
  const nextRows = rowsOf(newMessages.data);
  const messageMap = {};
  if (nextRows.length === kept.length) kept.forEach((m, i) => { messageMap[String(m.id)] = nextRows[i].id; });

  setBranchState(config, sessionId, {
    replacement, parent: pending.parent, messageMap, preview: pending.preview,
  });

  const deleted = await hermesJson(config, "DELETE", "/api/sessions/" + enc, undefined, 20000, true);
  if (title) {
    if (deleted.status !== 200) {
      await hermesJson(config, "PATCH", "/api/sessions/" + enc, { title: "branch storage " + randomUUID() }, 20000, true);
      await hermesJson(config, "PATCH", "/api/sessions/" + enc, { hidden: true }, 20000, true);
    }
    const renamed = await hermesJson(config, "PATCH", "/api/sessions/" + replacement, { title }, 20000, true);
    if (renamed.status !== 200) return { ok: false, error: "branch_title_failed" };
  }
  if (meta.hidden) await hermesJson(config, "PATCH", "/api/sessions/" + replacement, { hidden: true }, 20000, true);
  return { ok: true };
}
