import test from "node:test";
import assert from "node:assert/strict";
import { loadRecentHistory, subagentsFromHistory } from "../server/subagent-history.mjs";

const config = {};

test("loadRecentHistory reads latest pages and follows next_cursor", async () => {
  const calls = [];
  const hermesJson = async (_config, method, path) => {
    calls.push({ method, path });
    if (!path.includes("before_cursor=")) {
      return { status: 200, data: { data: [{ id: 2, role: "user", content: "newest" }], pagination: { has_more: true, next_cursor: "cur-2" } } };
    }
    return { status: 200, data: { data: [{ id: 1, role: "user", content: "older" }], pagination: { has_more: false, next_cursor: null } } };
  };
  const rows = await loadRecentHistory(hermesJson, config, "s1");
  assert.deepEqual(rows.map((row) => row.content), ["older", "newest"]);
  assert.equal(calls[0].path, "/api/sessions/s1/messages?order=latest&limit=500");
  assert.equal(calls[1].path, "/api/sessions/s1/messages?order=latest&limit=500&before_cursor=cur-2");
});

test("loadRecentHistory returns chronological order across cursor pages", async () => {
  const hermesJson = async (_config, _method, path) => {
    if (!path.includes("before_cursor=")) {
      return { status: 200, data: { data: [{ id: 3 }, { id: 4 }], pagination: { has_more: true, next_cursor: "cur-2" } } };
    }
    return { status: 200, data: { data: [{ id: 1 }, { id: 2 }], pagination: { has_more: false, next_cursor: null } } };
  };
  const rows = await loadRecentHistory(hermesJson, config, "s1");
  assert.deepEqual(rows.map((row) => row.id), [1, 2, 3, 4]);
});

test("loadRecentHistory throws when Hermes history fails", async () => {
  const hermesJson = async () => ({ status: 502, data: { error: "hermes_unreachable" } });
  await assert.rejects(() => loadRecentHistory(hermesJson, config, "s1"), /history_unavailable/);
});

test("subagentsFromHistory keeps both children and fills per-task result and failed status", () => {
  const rows = [
    {
      role: "tool",
      tool_name: "delegate_task",
      content: JSON.stringify({
        status: "dispatched",
        delegation_id: "deleg_abc",
        subagent_ids: ["sa-0-aaa", "sa-1-bbb"],
        goals: ["Reply with exactly TASK 1/2", "Reply with exactly TASK 2/2"],
      }),
    },
    {
      role: "user",
      content: [
        "[ASYNC DELEGATION BATCH COMPLETE — deleg_abc]",
        "A background fan-out unit you dispatched earlier — 2 subagent(s) — has finished.",
        "",
        "--- ✓ TASK 1/2: Reply with exactly TASK 1/2  (status=completed) ---",
        "TASK 1/2",
        "",
        "--- ✗ TASK 2/2: Reply with exactly TASK 2/2  (status=failed) ---",
        "(failed: boom)",
      ].join("\n"),
    },
  ];
  const subs = subagentsFromHistory(config, rows, []);
  assert.equal(subs.length, 2);
  assert.equal(subs[0].id, "sa-0-aaa");
  assert.equal(subs[0].status, "done");
  assert.equal(subs[0].result, "TASK 1/2");
  assert.equal(subs[1].id, "sa-1-bbb");
  assert.equal(subs[1].status, "failed");
  assert.match(subs[1].result, /boom/);
});
