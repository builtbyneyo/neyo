import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createNeyoServer } from "../server/index.mjs";
import { webappRpc } from "../server/webapp.mjs";

const hermesUrl = process.env.P4_HERMES_URL || "";
const webappUrl = process.env.P4_WEBAPP_URL || "";
const hermesHome = process.env.P4_HERMES_HOME || "";
const keyFile = process.env.P4_HERMES_KEY_FILE || "";
const json = { "Content-Type": "application/json" };

function readKey() {
  if (!keyFile) return "";
  const raw = readFileSync(keyFile, "utf8");
  const m = raw.match(/^API_SERVER_KEY=(.+)$/m);
  return (m ? m[1] : raw).trim();
}
function rowsOf(data) {
  const arr = Array.isArray(data?.data) ? data.data : Array.isArray(data?.messages) ? data.messages : [];
  return arr.filter((r) => r && (r.role === "user" || r.role === "assistant"));
}
const skip = !hermesUrl || !keyFile || !webappUrl || !hermesHome || hermesUrl.includes(":8642");

test("P4-C005 real Hermes branch from earlier message stores exact trimmed history and stays continuable", { skip, timeout: 180000 }, async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-branch-real-"));
  const key = readKey();
  const headers = { ...json, Authorization: "Bearer " + key };
  const direct = async (method, p) => {
    const r = await fetch(hermesUrl + p, { method, headers });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const inference = [];
  const proxy = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      if (req.method === "POST" && /\/chat(?:\/stream)?$|^\/v1\/(?:runs|responses|chat\/completions)$/.test(req.url.split("?")[0])) {
        inference.push({ path: req.url, body: JSON.parse(body.toString() || "{}") });
      }
      const up = await fetch(hermesUrl + req.url, {
        method: req.method,
        headers: { Authorization: "Bearer " + key, ...(body.length ? json : {}) },
        body: body.length ? body : undefined,
      });
      res.writeHead(up.status, { "Content-Type": up.headers.get("content-type") || "application/json" });
      if (up.body) for await (const c of up.body) res.write(c);
      res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

  let app = null, base = "";
  const stop = async () => {
    if (!app) return;
    const a = app; app = null;
    a.closeAllConnections?.();
    await new Promise((r) => a.close(r));
  };
  const start = async () => {
    app = createNeyoServer({
      hermesBaseUrl: "http://127.0.0.1:" + proxy.address().port,
      hermesApiKey: key, hermesWebappUrl: webappUrl, hermesHome, dataDir,
    });
    await new Promise((r) => app.listen(0, "127.0.0.1", r));
    base = "http://127.0.0.1:" + app.address().port;
  };
  const created = new Set();
  t.after(async () => {
    if (app) {
      try {
        const state = JSON.parse(readFileSync(path.join(dataDir, "neyo-branches.json"), "utf8"));
        for (const s of Object.values(state)) {
          if (s.replacement) created.add(s.replacement);
          if (s.preparing) created.add(s.preparing);
        }
      } catch {}
    }
    for (const id of [...created].reverse()) await direct("DELETE", "/api/sessions/" + encodeURIComponent(id)).catch(() => {});
    await stop();
    proxy.closeAllConnections?.();
    await new Promise((r) => proxy.close(r));
    rmSync(dataDir, { recursive: true, force: true });
  });
  await start();

  const sid = "api_trimtest_" + randomUUID().replaceAll("-", "");
  created.add(sid);
  const seeded = await webappRpc({ hermesWebappUrl: webappUrl, hermesHome }, "session.mutate", {
    session_id: sid, operation: "import", request_id: randomUUID(), expected_revision: 0,
    payload: { sessions: [{ id: sid, source: "api_server", title: "Trim Branch Real " + Date.now(), messages: [
      { role: "user", content: "Remember the word ALPHA_KEPT." },
      { role: "assistant", content: "ALPHA_KEPT remembered." },
      { role: "user", content: "Remember the word BETA_REMOVED." },
      { role: "assistant", content: "BETA_REMOVED remembered." },
    ] }] },
  });
  assert.equal(seeded.ok, true, JSON.stringify(seeded));

  const visible = async (id) => rowsOf(await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest").then((r) => r.json()));
  const stored = async (id) => rowsOf((await direct("GET", "/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest")).data);
  const srcMsgs = await visible(sid);
  assert.equal(srcMsgs.length, 4);

  const brRes = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid) + "/branch", {
    method: "POST", headers: json, body: JSON.stringify({ messageId: srcMsgs[1].id }),
  });
  const br = await brRes.json();
  assert.equal(brRes.status, 201, JSON.stringify(br));
  assert.equal(br.trimmed, true);
  const bid = br.session_id;
  assert.ok(bid && bid !== sid);
  created.add(bid);

  assert.equal(inference.length, 0, "branching must not submit any model turn");
  const branchMeta = (await direct("GET", "/api/sessions/" + encodeURIComponent(bid))).data?.session;
  assert.equal(branchMeta.api_call_count, 0);

  const checkPending = async () => {
    const shown = await visible(bid);
    assert.deepEqual(shown.map((m) => m.content), ["Remember the word ALPHA_KEPT.", "ALPHA_KEPT remembered."]);
    const exported = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(bid) + "/export");
    assert.equal(exported.status, 200);
    const expText = await exported.text();
    assert.match(expText, /ALPHA_KEPT/);
    assert.doesNotMatch(expText, /BETA_REMOVED/);
    const search = await fetch(base + "/api/chat/search?q=BETA_REMOVED").then((r) => r.json());
    const hits = search.results || [];
    assert.equal(hits.some((h) => String(h.session_id || h.id) === bid), false, "search must not expose trimmed messages");
  };
  await checkPending();
  await stop();
  await start();
  await checkPending();
  assert.equal(inference.length, 0);

  const cont = await fetch(base + "/api/chat", {
    method: "POST", headers: json,
    body: JSON.stringify({ turnId: "trim_cont_" + Date.now(), sessionId: bid, message: "Without using tools, list every word containing an underscore that appears in our conversation before this message." }),
  });
  assert.equal(cont.status, 200);
  const stream = await cont.text();

  assert.equal(inference.length, 1, "only the user's real turn is submitted");
  assert.notEqual(inference[0].body.message, ".");
  const state = JSON.parse(readFileSync(path.join(dataDir, "neyo-branches.json"), "utf8"));
  const physical = state[bid]?.replacement || bid;
  created.add(physical);
  const actual = (await direct("GET", "/api/sessions/" + encodeURIComponent(physical) + "/messages?order=oldest")).data;
  const all = actual.data || actual.messages || [];
  assert.doesNotMatch(JSON.stringify(all), /BETA_REMOVED/, "Hermes stored history and model reasoning must not contain trimmed messages");

  const branchAfter = await visible(bid);
  assert.equal(branchAfter.length, 4, JSON.stringify({ branchAfter: branchAfter.map((m) => [m.role, m.content]), stream: stream.slice(-1200) }));
  assert.match(String(branchAfter[0].content), /ALPHA_KEPT/);
  assert.match(String(branchAfter[2].content), /list every word/);
  assert.match(String(branchAfter[3].content), /ALPHA_KEPT/);
  assert.doesNotMatch(String(branchAfter[3].content), /BETA_REMOVED/);

  const list = await fetch(base + "/api/chat/sessions").then((r) => r.json());
  const listed = (list.sessions || list.data || []).filter((s) => s.id === bid || s.id === physical);
  assert.equal(listed.length, 1, "the continued branch appears once under its original id");
  assert.equal(listed[0].title, br.title);

  await stop();
  await start();
  const afterRestart = await visible(bid);
  assert.deepEqual(afterRestart.map((m) => m.content), branchAfter.map((m) => m.content));

  const srcAfter = await stored(sid);
  assert.equal(srcAfter.length, 4, "source chat untouched");
  assert.match(String(srcAfter[2].content), /BETA_REMOVED/);
});
