import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const BASE = process.env.P4_HERMES_BASE_URL || "";
const KEY = process.env.P4_HERMES_API_KEY || "";
const WEBAPP = process.env.P4_HERMES_WEBAPP_URL || "";
const WEBAPP_TOKEN = process.env.P4_HERMES_WEBAPP_TOKEN || "";
const ENABLED = Boolean(BASE && KEY && process.env.P4_SCRIPTED_REAL === "1");
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startTurn(base, message) {
  const res = await fetch(base + "/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "scripted_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), message }),
  });
  assert.equal(res.status, 200);
  let stream = "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const done = (async () => {
    while (true) {
      const { value, done: end } = await reader.read();
      if (end) break;
      stream += dec.decode(value, { stream: true });
    }
    return stream;
  })();
  return { done, text: () => stream };
}

async function waitFor(fn, label, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(last));
}

test("scripted real Hermes: clarify answered immediately, two subagents finish, failed browsing", { skip: !ENABLED, timeout: 180000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-scripted-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: BASE, hermesApiKey: KEY, hermesWebappUrl: WEBAPP, hermesWebappToken: WEBAPP_TOKEN, dataDir });
  await listen(neyo);
  t.after(() => { neyo.closeAllConnections?.(); neyo.close(); });
  const base = "http://127.0.0.1:" + neyo.address().port;
  const created = [];
  t.after(async () => {
    for (const sid of created) await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid), { method: "DELETE" }).catch(() => {});
  });

  const clarify = await startTurn(base, "CLARIFY_SCRIPT please ask");
  const clarifySession = await waitFor(() => (clarify.text().match(/"sessionId":"([^"]+)"/) || [])[1], "clarify session");
  created.push(clarifySession);
  const question = await waitFor(async () => {
    const data = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(clarifySession) + "/controls").then((r) => r.json());
    return (data.controls || []).find((c) => c.kind === "clarify");
  }, "clarify card");
  const answered = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(clarifySession) + "/controls/" + encodeURIComponent(question.promptId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "SAPPHIRE_99" }),
  });
  assert.equal(answered.status, 200, await answered.text());
  const clarifyStream = await clarify.done;
  assert.match(clarifyStream, /SAPPHIRE_99/);

  const delegated = await startTurn(base, "DELEGATE_SCRIPT two tasks");
  const delegateSession = await waitFor(() => (delegated.text().match(/"sessionId":"([^"]+)"/) || [])[1], "delegate session");
  created.push(delegateSession);
  await delegated.done;
  const finished = await waitFor(async () => {
    const data = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(delegateSession) + "/controls").then((r) => r.json());
    const subs = data.subagents || [];
    return subs.length === 2 && subs.every((s) => s.status === "done" && s.result) ? subs : null;
  }, "two finished subagents");
  assert.equal(finished.length, 2);
  assert.deepEqual(finished.map((s) => s.result).sort(), ["TASK 1/2", "TASK 2/2"]);

  const browse = await startTurn(base, "BROWSE_FAIL_SCRIPT");
  const browseSession = await waitFor(() => (browse.text().match(/"sessionId":"([^"]+)"/) || [])[1], "browse session");
  created.push(browseSession);
  const approval = await waitFor(async () => {
    const data = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(browseSession) + "/controls").then((r) => r.json());
    return (data.controls || []).find((c) => c.kind === "approval") || (browse.text().includes("neyo.end") ? "done" : null);
  }, "browse approval or end", 20000).catch(() => null);
  if (approval && approval !== "done") {
    const ok = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(browseSession) + "/approvals/" + encodeURIComponent(approval.promptId), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }),
    });
    assert.equal(ok.status, 200, await ok.text());
  }
  await browse.done;
  const history = await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(browseSession) + "/messages?order=latest&limit=500").then((r) => r.json());
  const rows = history.data || [];
  const tool = rows.find((m) => m.role === "tool" && /browser/i.test(String(m.tool_name || "")));
  assert.ok(tool, "browser tool result stored");
  const content = String(tool.content || "");
  assert.match(content, /untrusted_tool_result|ERR_CONNECTION_REFUSED|chrome-error|error/i);
});
