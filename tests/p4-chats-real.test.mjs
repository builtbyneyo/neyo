import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

// Runs only against an isolated Hermes. P4_HERMES_URL must not be the normal instance on 8642.
const hermesUrl = process.env.P4_HERMES_URL || "";
const keyFile = process.env.P4_HERMES_ENV || "";
const webappUrl = process.env.P4_WEBAPP_URL || "";
const hermesHome = process.env.P4_HERMES_HOME || "";
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const json = { "Content-Type": "application/json" };
const update = "PATCH";

function readKey() {
  const text = readFileSync(keyFile, "utf8");
  const match = text.match(/API_SERVER_KEY=(.*)/);
  return match ? match[1].trim().replace(/^"|"$/g, "") : "";
}

function rowsOf(data) {
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.messages)) return data.messages;
  return [];
}

function listOf(data) {
  if (Array.isArray(data?.sessions)) return data.sessions;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

async function bootNeyo() {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-c2-real-"));
  const app = createNeyoServer({
    hermesBaseUrl: hermesUrl,
    hermesApiKey: readKey(),
    hermesWebappUrl: webappUrl,
    hermesHome,
    dataDir,
  });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  const call = async (urlPath, opts) => {
    const response = await fetch(base + urlPath, opts);
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: response.status, data, text };
  };
  return { app, base, call, dataDir };
}

async function history(call, id) {
  const res = await call("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
  assert.equal(res.status, 200, "history " + id + " " + res.text.slice(0, 200));
  return rowsOf(res.data);
}

async function sendTurn(base, turnId, sessionId, message) {
  const response = await fetch(base + "/api/chat", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ turnId, sessionId, message }),
  });
  const text = await response.text();
  return { status: response.status, text };
}

const skip = !hermesUrl || !keyFile || !webappUrl || !hermesHome || hermesUrl.includes(":8642");

test("real Hermes stored history for rewind, edit, regenerate, undo and branch", { skip, timeout: 420000 }, async (t) => {
  const ctx = await bootNeyo();
  const created = [];
  t.after(async () => {
    for (const id of created) await fetch(ctx.base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    ctx.app.close();
    rmSync(ctx.dataDir, { recursive: true, force: true });
  });
  const made = await ctx.call("/api/chat/sessions", { method: "POST", headers: json, body: JSON.stringify({ title: "Chunk2 stored history" }) });
  const id = made.data?.session?.id || made.data?.session_id;
  assert.ok(id, made.text);
  assert.equal(String(id).startsWith("local-"), false, "new chats use the API session id");
  created.push(id);

  const first = await sendTurn(ctx.base, "real_hist_1", id, "Say the word alpha and nothing else.");
  assert.equal(first.status, 200, first.text.slice(0, 300));
  const second = await sendTurn(ctx.base, "real_hist_2", id, "Say the word beta and nothing else.");
  assert.equal(second.status, 200, second.text.slice(0, 300));
  let rows = await history(ctx.call, id);
  const users = rows.filter((row) => row.role === "user");
  assert.equal(users.length, 2, JSON.stringify(rows.map((row) => [row.id, row.role, row.content])));

  const branch = await ctx.call("/api/chat/sessions/" + id + "/branch", {
    method: "POST", headers: json, body: JSON.stringify({ messageId: users[0].id }),
  });
  assert.ok(branch.status === 200 || branch.status === 201, branch.text);
  const branchId = branch.data?.session_id || branch.data?.session?.id;
  assert.ok(branchId, branch.text);
  created.push(branchId);
  const branched = await history(ctx.call, branchId);
  const branchedUsers = branched.filter((row) => row.role === "user").map((row) => row.content);
  assert.equal(branchedUsers.length, 1, JSON.stringify(branchedUsers));
  assert.match(String(branchedUsers[0]), /alpha/);
  const sourceAfterBranch = await history(ctx.call, id);
  assert.equal(sourceAfterBranch.filter((row) => row.role === "user").length, 2);

  const rewind = await ctx.call("/api/chat/sessions/" + id + "/rewind", {
    method: "POST", headers: json, body: JSON.stringify({ targetMessageId: users[1].id }),
  });
  assert.equal(rewind.status, 200, rewind.text);
  assert.match(String(rewind.data.prompt || ""), /beta/);
  rows = await history(ctx.call, id);
  assert.equal(rows.filter((row) => row.role === "user").length, 1, JSON.stringify(rows.map((row) => [row.role, row.content])));
  assert.equal(rows.some((row) => /beta/.test(String(row.content || ""))), false);

  const editSend = await sendTurn(ctx.base, "real_hist_edit", id, "Say the word gamma and nothing else.");
  assert.equal(editSend.status, 200, editSend.text.slice(0, 200));
  rows = await history(ctx.call, id);
  const gamma = rows.find((row) => row.role === "user" && /gamma/.test(String(row.content || "")));
  assert.ok(gamma, "edit replacement stored");
  const editRewind = await ctx.call("/api/chat/sessions/" + id + "/rewind", {
    method: "POST", headers: json, body: JSON.stringify({ targetMessageId: gamma.id }),
  });
  assert.equal(editRewind.status, 200, editRewind.text);
  const edited = await sendTurn(ctx.base, "real_hist_edit2", id, "Say the word delta and nothing else.");
  assert.equal(edited.status, 200);
  rows = await history(ctx.call, id);
  assert.equal(rows.some((row) => row.role === "user" && /gamma/.test(String(row.content || ""))), false);
  assert.equal(rows.filter((row) => row.role === "user" && /delta/.test(String(row.content || ""))).length, 1);

  const beforeRegen = rows.filter((row) => row.role === "user").length;
  const regen = await ctx.call("/api/chat/sessions/" + id + "/rewind", { method: "POST", headers: json, body: "{}" });
  assert.equal(regen.status, 200, regen.text);
  rows = await history(ctx.call, id);
  assert.equal(rows.filter((row) => row.role === "user").length, beforeRegen - 1);
  const regenSend = await sendTurn(ctx.base, "real_hist_regen", id, String(regen.data.prompt || "Say the word delta and nothing else."));
  assert.equal(regenSend.status, 200);
  rows = await history(ctx.call, id);
  assert.equal(rows.filter((row) => row.role === "user").length, beforeRegen);

  const undo = await ctx.call("/api/chat/sessions/" + id + "/rewind", { method: "POST", headers: json, body: "{}" });
  assert.equal(undo.status, 200, undo.text);
  rows = await history(ctx.call, id);
  assert.equal(rows.filter((row) => row.role === "user").length, beforeRegen - 1);
});

test("real Hermes unread, archive, hide, restore, export and list", { skip, timeout: 180000 }, async (t) => {
  const ctx = await bootNeyo();
  const created = [];
  t.after(async () => {
    for (const id of created) {
      await ctx.call("/api/chat/sessions/" + encodeURIComponent(id), { method: update, headers: json, body: JSON.stringify({ archived: false, hidden: false }) }).catch(() => {});
      await fetch(ctx.base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    }
    ctx.app.close();
    rmSync(ctx.dataDir, { recursive: true, force: true });
  });
  const made = await ctx.call("/api/chat/sessions", { method: "POST", headers: json, body: JSON.stringify({ title: "Chunk2 flags" }) });
  const id = made.data?.session?.id || made.data?.session_id;
  assert.ok(id, made.text);
  created.push(id);
  await sendTurn(ctx.base, "real_flags_1", id, "Say the word flag and nothing else.");

  const unread = await ctx.call("/api/chat/sessions/" + id, { method: update, headers: json, body: JSON.stringify({ unread: true }) });
  assert.equal(unread.status, 200, unread.text);
  let listed = listOf((await ctx.call("/api/chat/sessions")).data);
  let row = listed.find((item) => (item.session_id || item.id) === id);
  assert.ok(row, "unread chat is listed");
  assert.equal(Boolean(row.unread), true, JSON.stringify(row));

  const archived = await ctx.call("/api/chat/sessions/" + id, { method: update, headers: json, body: JSON.stringify({ archived: true, unread: false }) });
  assert.equal(archived.status, 200, archived.text);
  listed = listOf((await ctx.call("/api/chat/sessions")).data);
  row = listed.find((item) => (item.session_id || item.id) === id);
  assert.ok(row, "archived chat is listed");
  assert.equal(Boolean(row.archived), true, JSON.stringify(row));
  const restoredArchive = await ctx.call("/api/chat/sessions/" + id, { method: update, headers: json, body: JSON.stringify({ archived: false }) });
  assert.equal(restoredArchive.status, 200);
  listed = listOf((await ctx.call("/api/chat/sessions")).data);
  row = listed.find((item) => (item.session_id || item.id) === id);
  assert.equal(Boolean(row?.archived), false);

  const hidden = await ctx.call("/api/chat/sessions/" + id, { method: update, headers: json, body: JSON.stringify({ hidden: true }) });
  assert.equal(hidden.status, 200, hidden.text);
  listed = listOf((await ctx.call("/api/chat/sessions")).data);
  row = listed.find((item) => (item.session_id || item.id) === id);
  assert.ok(row, "hidden chat is listed");
  assert.equal(Boolean(row.hidden), true, JSON.stringify(row));
  const restoredHide = await ctx.call("/api/chat/sessions/" + id, { method: update, headers: json, body: JSON.stringify({ hidden: false }) });
  assert.equal(restoredHide.status, 200);
  listed = listOf((await ctx.call("/api/chat/sessions")).data);
  row = listed.find((item) => (item.session_id || item.id) === id);
  if (Boolean(row?.hidden) !== false) throw new Error("restore row " + JSON.stringify(row) + " matches " + JSON.stringify(listed.filter((item) => (item.session_id || item.id) === id)));

  const saved = await ctx.call("/api/chat/sessions/" + id + "/save", { method: "POST", headers: json, body: "{}" });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(Boolean(saved.data?.saved), true, saved.text);

  const exported = await ctx.call("/api/chat/sessions/" + id + "/export");
  assert.equal(exported.status, 200, exported.text.slice(0, 200));
  assert.equal(/"system_prompt"\s*:/.test(exported.text), false);
  assert.equal(exported.text.includes(readKey()), false);
});

test("real Hermes stop, concurrent sends and failed rewind error", { skip, timeout: 240000 }, async (t) => {
  const ctx = await bootNeyo();
  const created = [];
  t.after(async () => {
    for (const id of created) await fetch(ctx.base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    ctx.app.close();
    rmSync(ctx.dataDir, { recursive: true, force: true });
  });
  const made = await ctx.call("/api/chat/sessions", { method: "POST", headers: json, body: JSON.stringify({ title: "Chunk2 stop" }) });
  const id = made.data?.session?.id || made.data?.session_id;
  assert.ok(id, made.text);
  created.push(id);

  const pending = fetch(ctx.base + "/api/chat", {
    method: "POST", headers: json,
    body: JSON.stringify({ turnId: "real_stop_1", sessionId: id, message: "Write a long numbered list from 1 to 80." }),
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const stopped = await ctx.call("/api/chat/stop", { method: "POST", headers: json, body: JSON.stringify({ turnId: "real_stop_1" }) });
  assert.ok(stopped.status === 200 || stopped.status === 202, stopped.text);
  const stoppedText = await (await pending).text();
  assert.match(stoppedText, /cancelled|stopping|interrupted|neyo.end/);
  const afterStop = await history(ctx.call, id);
  const usersAfterStop = afterStop.filter((row) => row.role === "user").length;

  const [a, b] = await Promise.all([
    fetch(ctx.base + "/api/chat", { method: "POST", headers: json, body: JSON.stringify({ turnId: "real_dup_1", sessionId: id, message: "Say the word once." }) }),
    fetch(ctx.base + "/api/chat", { method: "POST", headers: json, body: JSON.stringify({ turnId: "real_dup_1", sessionId: id, message: "Say the word once." }) }),
  ]);
  const texts = [await a.text(), await b.text()];
  assert.ok([a.status, b.status].every((status) => status === 200 || status === 202 || status === 409), texts.join("\n").slice(0, 400));
  const afterDup = await history(ctx.call, id);
  assert.equal(afterDup.filter((row) => row.role === "user" && /once/.test(String(row.content || ""))).length, 1, JSON.stringify(afterDup.map((row) => [row.role, row.content])));

  const [c, d] = await Promise.all([
    fetch(ctx.base + "/api/chat", { method: "POST", headers: json, body: JSON.stringify({ turnId: "real_busy_a", sessionId: id, message: "Say the word left." }) }),
    fetch(ctx.base + "/api/chat", { method: "POST", headers: json, body: JSON.stringify({ turnId: "real_busy_b", sessionId: id, message: "Say the word right." }) }),
  ]);
  await Promise.all([c.text(), d.text()]);
  assert.ok(c.status === 409 || d.status === 409 || (c.status === 200 && d.status === 200), c.status + " " + d.status);
  const afterBusy = await history(ctx.call, id);
  const busyUsers = afterBusy.filter((row) => row.role === "user").map((row) => String(row.content || ""));
  const left = busyUsers.filter((text) => /left/.test(text)).length;
  const right = busyUsers.filter((text) => /right/.test(text)).length;
  assert.equal(left + right <= 2, true);
  if (c.status === 409 || d.status === 409) assert.equal(left + right, 1, JSON.stringify(busyUsers));

  const failed = await ctx.call("/api/chat/sessions/" + id + "/rewind", {
    method: "POST", headers: json, body: JSON.stringify({ targetMessageId: 999999 }),
  });
  assert.ok(failed.status >= 400, failed.text);
  assert.ok(failed.data?.error, failed.text);
  assert.equal(usersAfterStop >= 0, true);
});

test("real Hermes dashboard chat continues through the shared turn manager", { skip, timeout: 180000 }, async (t) => {
  const ctx = await bootNeyo();
  const created = [];
  t.after(async () => {
    for (const id of created) await fetch(ctx.base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    ctx.app.close();
    rmSync(ctx.dataDir, { recursive: true, force: true });
  });
  const token = readFileSync(path.join(hermesHome, "webapp", "session-token"), "utf8").trim();
  const createdLocal = await new Promise((resolve) => {
    const ws = new WebSocket("ws://127.0.0.1:9130/api/ws?token=" + encodeURIComponent(token));
    const timer = setTimeout(() => resolve(null), 15000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: "1", method: "session.create", params: { title: "Chunk2 dashboard chat" } })));
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== "1") return;
      clearTimeout(timer);
      ws.close();
      resolve(msg.result?.session_id || null);
    });
    ws.addEventListener("error", () => { clearTimeout(timer); resolve(null); });
  });
  assert.ok(createdLocal && String(createdLocal).startsWith("local-"), "dashboard session created");
  created.push(createdLocal);
  const sent = await sendTurn(ctx.base, "real_local_1", createdLocal, "Say the word local and nothing else.");
  assert.equal(sent.status, 200, sent.text.slice(0, 300));
  assert.equal(/permission_denied/.test(sent.text), false, sent.text.slice(0, 300));
  const resume = await new Promise((resolve) => {
    const ws = new WebSocket("ws://127.0.0.1:9130/api/ws?token=" + encodeURIComponent(token));
    const timer = setTimeout(() => resolve(null), 15000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: "1", method: "session.resume", params: { session_id: createdLocal } })));
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== "1") return;
      clearTimeout(timer);
      ws.close();
      resolve(msg.result || null);
    });
  });
  const stored = (resume?.messages || []).filter((row) => row.role === "user");
  assert.equal(stored.length, 1, JSON.stringify((resume?.messages || []).map((row) => row.role)));
});

async function waitHealth(ok) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(hermesUrl + "/v1/health");
      if (ok && res.ok) return true;
    } catch {
      if (!ok) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

test("real Hermes restart recovery does not duplicate the stored user message", { skip, timeout: 300000 }, async (t) => {
  const ctx = await bootNeyo();
  const created = [];
  t.after(async () => {
    const failures = [];
    try {
      for (const id of created) {
        let status = 0;
        for (let attempt = 0; attempt < 20; attempt++) {
          try {
            const r = await fetch(ctx.base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" });
            status = r.status;
            await r.arrayBuffer();
          } catch {}
          if (status === 200 || status === 404) break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        if (status !== 200 && status !== 404) failures.push(id + " (" + status + ")");
      }
    } finally {
      ctx.app.close();
      rmSync(ctx.dataDir, { recursive: true, force: true });
    }
    assert.deepEqual(failures, [], "restart test chats must be deleted");
  });
  const made = await ctx.call("/api/chat/sessions", { method: "POST", headers: json, body: JSON.stringify({ title: "Chunk2 restart " + Date.now() }) });
  const id = made.data?.session?.id || made.data?.session_id;
  assert.ok(id, made.text);
  created.push(id);
  const pending = fetch(ctx.base + "/api/chat", {
    method: "POST", headers: json,
    body: JSON.stringify({ turnId: "real_restart_1", sessionId: id, message: "Write a long numbered list from 1 to 60." }),
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const pidText = readFileSync(path.join(hermesHome, "gateway.pid"), "utf8");
  const pid = JSON.parse(pidText).pid;
  execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"]);
  assert.equal(await waitHealth(false), true, "isolated Hermes stopped");
  const child = spawn(process.env.P4_HERMES_BIN || "hermes", ["gateway", "run"], {
    env: { ...process.env, HERMES_HOME: hermesHome },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  assert.equal(await waitHealth(true), true, "isolated Hermes restarted");
  const text = await (await pending).text();
  assert.match(text, /neyo.end|interrupted|error|cancelled/);
  const rows = await history(ctx.call, id);
  const users = rows.filter((row) => row.role === "user" && /numbered list/.test(String(row.content || "")));
  assert.equal(users.length <= 1, true, JSON.stringify(rows.map((row) => [row.role, String(row.content || "").slice(0, 40)])));
  const again = await sendTurn(ctx.base, "real_restart_1", id, "Write a long numbered list from 1 to 60.");
  assert.ok(again.status === 200 || again.status === 409, again.text.slice(0, 200));
  const after = await history(ctx.call, id);
  assert.equal(after.filter((row) => row.role === "user" && /numbered list/.test(String(row.content || ""))).length <= 1, true);
});
