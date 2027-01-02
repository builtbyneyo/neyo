import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import http from "node:http";
import { createNeyoServer } from "../server/index.mjs";
import { storedToolFailed } from "../public/live.js";
import { openCdpPage } from "./browser-harness.mjs";

const BASE = process.env.P4_HERMES_BASE_URL || "";
const KEY = process.env.P4_HERMES_API_KEY || "";
const WEBAPP = process.env.P4_HERMES_WEBAPP_URL || "";
const WEBAPP_TOKEN = process.env.P4_HERMES_WEBAPP_TOKEN || "";
const ENABLED = Boolean(BASE && KEY && process.env.P4_SCRIPTED_REAL === "1");
const listen = (s, port = 0) => new Promise((r, reject) => { s.once("error", reject); s.listen(port, "127.0.0.1", () => { s.off("error", reject); r(); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

async function spawnNeyo(dataDir) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), ".."),
    env: {
      ...process.env,
      NEYO_HOST: "127.0.0.1",
      NEYO_PORT: String(port),
      NEYO_DATA_DIR: dataDir,
      HERMES_BASE_URL: BASE,
      HERMES_API_KEY: KEY,
      HERMES_WEBAPP_URL: WEBAPP,
      HERMES_WEBAPP_TOKEN: WEBAPP_TOKEN,
    },
    stdio: "ignore",
    windowsHide: true,
  });
  const base = "http://127.0.0.1:" + port;
  await waitFor(async () => {
    try { const r = await fetch(base + "/"); return r.ok ? true : null; } catch { return null; }
  }, "neyo child ready", 15000);
  return { child, base };
}

async function killChild(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  try { child.kill("SIGKILL"); } catch {}
  await Promise.race([exited, sleep(3000)]);
}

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
    await sleep(50);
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
  assert.match(content, /chrome-error:\/\//);
  assert.equal(storedToolFailed(tool.tool_name, content), true);

  const normalPage = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<html><head><title>Network errors explained ERR_CONNECTION_REFUSED</title></head><body>ERR_CONNECTION_REFUSED. This site can't be reached. Chrome uses chrome-error://chromewebdata/.</body></html>");
  });
  let ownsPage = false;
  try {
    await listen(normalPage, 19877);
    ownsPage = true;
  } catch (e) {
    if (e.code !== "EADDRINUSE") throw e;
    ownsPage = false;
  }
  t.after(() => { if (ownsPage) { normalPage.closeAllConnections?.(); normalPage.close(); } });
  const normal = await startTurn(base, "BROWSE_OK_SCRIPT");
  const normalSession = await waitFor(() => (normal.text().match(/"sessionId":"([^"]+)"/) || [])[1], "normal browser session");
  created.push(normalSession);
  const normalApproval = await waitFor(async () => {
    const data = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(normalSession) + "/controls").then((r) => r.json());
    return (data.controls || []).find((c) => c.kind === "approval") || (normal.text().includes("neyo.end") ? "done" : null);
  }, "normal browser approval or end", 20000);
  if (normalApproval !== "done") {
    const ok = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(normalSession) + "/approvals/" + encodeURIComponent(normalApproval.promptId), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }),
    });
    assert.equal(ok.status, 200, await ok.text());
  }
  await normal.done;
  const normalHistory = await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(normalSession) + "/messages?order=latest&limit=500").then((r) => r.json());
  const normalTool = (normalHistory.data || []).find((m) => m.role === "tool" && /browser/i.test(String(m.tool_name || "")));
  assert.ok(normalTool, "normal browser tool result stored");
  assert.equal(storedToolFailed(normalTool.tool_name, String(normalTool.content || "")), false);

  const page = await openCdpPage(base, 1280, 800, t);
  try {
    for (const [sid, expected] of [[browseSession, "failed"], [normalSession, "done"]]) {
      const row = ".session-row[data-id=\"" + sid + "\"] .session";
      await waitFor(() => page.evalJs("Boolean(document.querySelector(" + JSON.stringify(row) + "))"), "browser chat row");
      await page.evalJs("document.querySelector(" + JSON.stringify(row) + ").click()");
      await waitFor(() => page.evalJs("document.getElementById(\"messages\")?.dataset.sessionId === " + JSON.stringify(sid)), "browser chat opened");
      const state = await waitFor(() => page.evalJs("[...document.querySelectorAll(\"#messages .tool-step\")].find(e => /browser/i.test(e.dataset.tool || \"\"))?.dataset.state || null"), "browser tool state");
      assert.equal(state, expected);
    }
  } finally {
    await page.close();
  }
});

test("scripted real Hermes: approval restored after Neyo restart can be answered and chat stays usable", { skip: !ENABLED, timeout: 180000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-scripted-restart-"));
  const throwaway = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-restart-rm-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  t.after(() => fs.rmSync(throwaway, { recursive: true, force: true }));

  let proc1 = await spawnNeyo(dataDir);
  let proc2 = null;
  let sessionId = "";
  t.after(async () => {
    if (sessionId && proc2) {
      await fetch(proc2.base + "/api/chat/sessions/" + encodeURIComponent(sessionId), { method: "DELETE" }).catch(() => {});
    }
    await killChild(proc1?.child);
    await killChild(proc2?.child);
  });

  // Trigger a real manual approval on isolated Hermes via child Neyo #1
  const turn = await startTurn(proc1.base, "RESTART_APPROVAL_SCRIPT " + throwaway);
  turn.done.catch(() => {});
  sessionId = await waitFor(() => (turn.text().match(/"sessionId":"([^"]+)"/) || [])[1], "restart approval session");
  const pending1 = await waitFor(async () => {
    const data = await fetch(proc1.base + "/api/chat/sessions/" + encodeURIComponent(sessionId) + "/controls").then((r) => r.json());
    return (data.controls || []).find((c) => c.kind === "approval");
  }, "pending approval before restart");

  // Hard-kill Neyo #1 while isolated Hermes keeps waiting on the approval
  await killChild(proc1.child);

  // Start fresh Neyo #2 child process with empty in-memory turn store
  proc2 = await spawnNeyo(dataDir);

  // Pending approval must be restored with the same promptId
  const listed2 = await waitFor(async () => {
    const data = await fetch(proc2.base + "/api/chat/sessions/" + encodeURIComponent(sessionId) + "/controls").then((r) => r.json());
    return (data.controls || []).find((c) => c.promptId === pending1.promptId);
  }, "pending approval restored after Neyo restart");
  assert.equal(listed2.kind, "approval");

  // Answer Deny after restart: must succeed (200) and leave throwaway folder intact
  const denied = await fetch(proc2.base + "/api/chat/sessions/" + encodeURIComponent(sessionId) + "/approvals/" + encodeURIComponent(pending1.promptId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "deny" }),
  });
  assert.equal(denied.status, 200, await denied.text());
  assert.equal(fs.existsSync(throwaway), true, "denied command must not delete throwaway folder");

  // Verify Hermes settled the turn and a follow-up turn works in the same chat
  await waitFor(async () => {
    const hist = await fetch(proc2.base + "/hermes/api/sessions/" + encodeURIComponent(sessionId) + "/messages?order=latest&limit=20").then((r) => r.json());
    return (hist.data || []).some((m) => m.role === "assistant" && String(m.content || "").trim());
  }, "assistant settled after deny", 30000);

  const follow = await fetch(proc2.base + "/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId: "followup_" + Date.now(), sessionId, message: "Follow up after restart approval" }),
  });
  assert.equal(follow.status, 200);
  const followText = await follow.text();
  assert.match(followText, /neyo\.end/);
});
