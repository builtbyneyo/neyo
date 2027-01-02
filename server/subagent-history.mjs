import { redact } from "./hermes.mjs";

function parseJsonish(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

function mapStatus(status) {
  const st = String(status || "").toLowerCase();
  if (st === "completed" || st === "done" || st === "succeeded" || st === "success") return "done";
  if (st === "stopped" || st === "cancelled" || st === "interrupted") return "stopped";
  if (st === "failed" || st === "error" || st === "timeout" || st === "failure" || st === "stalled") return "failed";
  return "";
}

export function isInternalDelegationNotice(content) {
  const text = typeof content === "string" ? content : "";
  return /^\[?ASYNC DELEGATION (?:BATCH COMPLETE|TASK FAILED)\b/i.test(text.trim());
}

function readTaskBlocks(text) {
  const blocks = [];
  const re = /---\s*([✓✗⚠])\s*TASK\s+(\d+)\/(\d+)(?::\s*([^\n(]*?))?\s*\(status=([^,)]+)[^)]*\)\s*---\n?([\s\S]*?)(?=\n---\s*[✓✗⚠]\s*TASK\s+|\n\[|$)/g;
  let match;
  while ((match = re.exec(text))) {
    const body = String(match[6] || "").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("Full live transcript") && !line.startsWith("Handed off") && !line.startsWith("Child ")).join(" ").trim();
    blocks.push({
      index: Number(match[2]) - 1,
      status: mapStatus(match[5]) || (match[1] === "✗" ? "failed" : match[1] === "✓" ? "done" : ""),
      result: body.slice(0, 200),
    });
  }
  return blocks;
}

export function subagentsFromHistory(config, rows, prev) {
  const map = new Map();
  for (const item of prev || []) map.set(item.id, { ...item });
  const completed = new Map();
  const failedEarly = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const text = String(row?.content || "");
    const batch = text.match(/ASYNC DELEGATION BATCH COMPLETE[^\n]*?(deleg_[A-Za-z0-9]+)/i);
    if (batch) completed.set(batch[1], readTaskBlocks(text));
    const early = text.match(/ASYNC DELEGATION TASK FAILED[^\n]*?(deleg_[A-Za-z0-9]+)[^\n]*task\s+(\d+)\/(\d+)/i);
    if (early) {
      const err = (text.match(/Error:\s*(.+)/) || [])[1] || "";
      const status = mapStatus((text.match(/Status:\s*(\S+)/) || [])[1]) || "failed";
      failedEarly.set(early[1] + ":" + (Number(early[2]) - 1), { status, result: err.slice(0, 200) });
    }
  }
  let userTurnIndex = -1;
  let userMessageId = "";
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.role === "user" && String(row.content || "").trim() && !isInternalDelegationNotice(row.content)) {
      userTurnIndex += 1;
      userMessageId = row.id !== undefined && row.id !== null ? String(row.id) : "";
      continue;
    }
    if (row?.role !== "tool" || !/delegate_task/i.test(String(row?.tool_name || ""))) continue;
    const parsed = parseJsonish(row.content);
    if (!parsed) continue;
    const ids = Array.isArray(parsed.subagent_ids) ? parsed.subagent_ids : [];
    const goals = Array.isArray(parsed.goals) ? parsed.goals : [];
    const delegationId = String(parsed.delegation_id || "");
    const tasks = completed.get(delegationId) || [];
    ids.forEach((id, index) => {
      const sid = String(id || "");
      if (!sid) return;
      const prior = map.get(sid) || {};
      const task = tasks.find((item) => item.index === index);
      const early = failedEarly.get(delegationId + ":" + index);
      let status = prior.status || "running";
      if (task?.status) status = task.status;
      else if (early?.status) status = early.status;
      else if (delegationId && completed.has(delegationId) && status === "running") status = "done";
      map.set(sid, {
        id: sid,
        goal: redact(config, String(goals[index] || prior.goal || "delegated task")).slice(0, 160),
        status,
        toolCount: prior.toolCount || 0,
        result: redact(config, String(task?.result || early?.result || prior.result || "")).slice(0, 200),
        delegationId: delegationId || prior.delegationId || "",
        taskIndex: index,
        runId: prior.runId || "",
        userTurnIndex: userTurnIndex >= 0 ? userTurnIndex : (Number.isInteger(prior.userTurnIndex) ? prior.userTurnIndex : -1),
        userMessageId: userMessageId || prior.userMessageId || "",
      });
    });
  }
  return [...map.values()];
}

export async function loadRecentHistory(hermesJson, config, sessionId) {
  const pages = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const query = "/api/sessions/" + encodeURIComponent(sessionId) + "/messages?order=latest&limit=500" + (cursor ? "&before_cursor=" + encodeURIComponent(cursor) : "");
    const history = await hermesJson(config, "GET", query, undefined, 20000, true);
    if (!history || history.status !== 200) {
      const error = new Error("history_unavailable");
      error.status = history?.status || 502;
      throw error;
    }
    const payload = history.data;
    const chunk = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.messages) ? payload.messages : [];
    pages.push(chunk);
    const pagination = payload?.pagination || {};
    if (!pagination.has_more || !pagination.next_cursor) break;
    cursor = String(pagination.next_cursor);
  }
  return pages.reverse().flat();
}
