import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label) {
  for (let i = 0; i < 100; i++) { const v = await fn(); if (v) return v; await sleep(30); }
  throw new Error("Timed out: " + label);
}

test("5b checks with separate Hermes profiles", { timeout: 60000 }, async (t) => {
  const profiles = new Map();
  const make = (name) => {
    const p = {
      name, soul: name + " personality", key: "profile-canary-" + name + "-0123456789",
      sessions: new Map(),
      memory: { memory: [name + " agent memory", name + " removable agent memory"], profile: [name + " user memory", name + " removable user memory"] },
      pending: [],
    };
    profiles.set(name, p);
    return p;
  };
  make("default"); make("ci-alpha"); make("ci-beta");
  let seq = 0;
  let releaseSlow = null;
  const writes = [];
  const readBody = async (req) => {
    let raw = "";
    for await (const c of req) raw += c;
    return raw ? JSON.parse(raw) : {};
  };
  const json = (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const locate = (p, id) => {
    const [, source, index] = String(id).split(":");
    return { list: p.memory[source], index: Number(index) };
  };
  const dashboard = async (req, res, url, body) => {
    const name = url.searchParams.get("profile") || body.profile || "default";
    const p = profiles.get(name);
    if (url.pathname === "/api/profiles" && req.method === "GET") return json(res, 200, { profiles: [...profiles.keys()].map((n) => ({ name: n, is_default: n === "default" })) });
    if (url.pathname === "/api/profiles" && req.method === "POST") { make(body.name); return json(res, 200, { ok: true, name: body.name }); }
    const soul = url.pathname.match(/^\/api\/profiles\/([^/]+)\/soul$/);
    if (soul) {
      const target = profiles.get(soul[1]);
      if (!target) return json(res, 404, {});
      if (req.method === "PUT") target.soul = body.content;
      return json(res, 200, { ok: true, content: target.soul, exists: true });
    }
    if (!p) return json(res, 404, {});
    if (url.pathname === "/api/env/reveal") return json(res, 200, { value: profiles.get(body.profile || name).key });
    if (url.pathname === "/api/env") { writes.push(body); return json(res, 200, { ok: true }); }
    if (url.pathname === "/api/profiles/sessions") return json(res, 200, { sessions: [...p.sessions.values()].map((s) => ({ id: s.id, title: s.title, model: s.model })) });
    if (url.pathname === "/api/learning/graph") {
      const nodes = [], memory = [];
      for (const [source, list] of Object.entries(p.memory)) list.forEach((bodyText, i) => {
        const fingerprint = "fp" + i;
        nodes.push({ id: "memory:" + source + ":" + i + ":" + fingerprint, kind: "memory", memorySource: source, label: bodyText });
        memory.push({ source, body: bodyText, fingerprint });
      });
      return json(res, 200, { nodes, memory });
    }
    if (url.pathname === "/api/learning/node") {
      const { list, index } = locate(p, url.searchParams.get("id") || body.id);
      if (!list || list[index] === undefined) return json(res, 404, { detail: "missing" });
      const content = list[index];
      if (req.method === "PUT") list[index] = body.content;
      if (req.method === "DELETE") list.splice(index, 1);
      return json(res, 200, { ok: true, content });
    }
    if (url.pathname === "/api/memory/pending") return json(res, 200, { write_approval: true, items: p.pending });
    const pending = url.pathname.match(/^\/api\/memory\/pending\/([0-9a-f]{8})\/(approve|discard)$/);
    if (pending && req.method === "POST") {
      const item = p.pending.find((x) => x.id === pending[1]);
      if (!item) return json(res, 404, { detail: "missing" });
      p.pending = p.pending.filter((x) => x !== item);
      if (pending[2] === "approve") for (const op of item.operations) p.memory[op.target === "user" ? "profile" : "memory"].push(op.after);
      return json(res, 200, { ok: true });
    }
  };
  const upstream = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      const body = await readBody(req);
      if (req.headers["x-hermes-session-token"] === "dashboard-canary-0123456789") {
        if (await dashboard(req, res, url, body)) return;
        return json(res, 404, {});
      }
      const scoped = url.pathname.match(/^\/p\/([^/]+)(\/.*)$/);
      const p = profiles.get(scoped ? scoped[1] : "default");
      const route = scoped ? scoped[2] : url.pathname;
      if (route === "/v1/health") return json(res, 200, { status: "ok", version: "1.1.2" });
      if (!p || req.headers.authorization !== "Bearer " + p.key) return json(res, 401, { error: "unauthorized" });
      if (route === "/api/sessions" && req.method === "GET") return json(res, 200, { sessions: [...p.sessions.values()].map(({ messages, ...s }) => s) });
      if (route === "/api/sessions" && req.method === "POST") {
        const s = { id: "api_ci_" + (++seq), title: body.title || "Chat", model: "model-" + p.name, messages: [] };
        p.sessions.set(s.id, s);
        return json(res, 201, { session_id: s.id, session: { id: s.id, title: s.title } });
      }
      const m = route.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
      if (m) {
        const s = p.sessions.get(decodeURIComponent(m[1]));
        if (!s) return json(res, 404, { error: "missing" });
        if (!m[2] && req.method === "GET") { const { messages, ...rest } = s; return json(res, 200, { session: rest }); }
        if (m[2] === "/messages" && req.method === "GET") return json(res, 200, { data: s.messages });
        if (m[2] === "/chat/stream" && req.method === "POST") {
          s.messages.push({ id: s.messages.length * 2 + 1, role: "user", content: body.message });
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const emit = (event, data) => { if (!res.destroyed) res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); };
          let reply = p.name + ": " + p.soul;
          if (String(body.message).includes("LEAK")) reply = "Echo " + p.key;
          const complete = () => {
            s.messages.push({ id: s.messages.length * 2 + 2, role: "assistant", content: reply });
            emit("assistant.delta", { delta: reply });
            emit("assistant.completed", { content: reply });
            emit("run.completed", { messages: [s.messages.at(-1)] });
            res.end();
          };
          if (String(body.message).includes("SLOW")) {
            emit("assistant.delta", { delta: "partial " + p.name });
            releaseSlow = complete;
          } else complete();
          return;
        }
      }
      json(res, 200, { object: "list", data: [] });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: String(e) }); else res.end();
    }
  });
  await listen(upstream);
  const origin = "http://127.0.0.1:" + upstream.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-5b-checks-"));
  const app = createNeyoServer({ hermesBaseUrl: origin, hermesApiKey: profiles.get("default").key, hermesWebappUrl: origin, hermesWebappToken: "dashboard-canary-0123456789", dataDir });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  t.after(async () => {
    if (releaseSlow) { try { releaseSlow(); } catch {} releaseSlow = null; }
    for (const s of [app, upstream]) { s.closeAllConnections?.(); s.close(); }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const exposed = [];
  const api = async (method, route, body) => {
    const r = await fetch(base + route, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    exposed.push(text);
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, text };
  };
  const sid = {};
  let turns = 0;
  const chat = async (p, message) => {
    const turnId = "ci5b_" + (++turns) + "_" + crypto.randomUUID();
    const r = await api("POST", "/api/chat", { turnId, message, ...(sid[p] ? { sessionId: sid[p] } : { profile: p }) });
    assert.equal(r.status, 200, r.text);
    assert.doesNotMatch(r.text, /event: neyo\.error/);
    if (!sid[p]) sid[p] = [...profiles.get(p).sessions.keys()].at(-1);
    return r;
  };
  const history = async (p) => (await api("GET", "/hermes/api/sessions/" + sid[p] + "/messages")).data.data;

  await t.test("P4-R23 lists Hermes profiles and opens the chosen profile's chat", async () => {
    const list = await api("GET", "/api/bots");
    assert.deepEqual(list.data.bots.map((b) => b.id), ["default", "ci-alpha", "ci-beta"]);
    await chat("ci-alpha", "hello alpha");
    const s = await api("GET", "/api/bots/ci-alpha/sessions");
    assert.deepEqual(s.data.sessions.map((x) => x.id), [sid["ci-alpha"]]);
    assert.equal((await history("ci-alpha"))[0].content, "hello alpha");
  });
  await t.test("P4-R24 switching to another bot records messages only there", async () => {
    const before = structuredClone(await history("ci-alpha"));
    await chat("ci-beta", "hello beta");
    assert.deepEqual(await history("ci-alpha"), before);
    assert.equal((await history("ci-beta"))[0].content, "hello beta");
  });
  await t.test("P4-R25 creates one profile and rejects an empty name", async () => {
    assert.equal((await api("POST", "/api/bots", { name: "" })).status, 400);
    const r = await api("POST", "/api/bots", { name: "ci-gamma" });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual((await api("GET", "/api/bots")).data.bots.filter((b) => b.id === "ci-gamma").length, 1);
    assert.deepEqual((await api("GET", "/api/bots/ci-gamma/sessions")).data.sessions, []);
  });
  await t.test("P4-R26 saves personality only for the selected bot", async () => {
    const r = await api("PUT", "/api/bots/ci-alpha/soul", { content: "Reply briefly, ending with qa-alpha." });
    assert.equal(r.status, 200, r.text);
    assert.equal(profiles.get("ci-alpha").soul, "Reply briefly, ending with qa-alpha.");
    assert.equal(profiles.get("ci-beta").soul, "ci-beta personality");
  });
  await t.test("P4-C051 lists and opens a created bot and routes messages to every bot", async () => {
    assert.equal((await api("GET", "/api/bots/ci-gamma")).data.bot.id, "ci-gamma");
    for (const p of ["ci-alpha", "ci-beta", "ci-gamma"]) {
      await chat(p, "all bots " + p);
      const messages = await history(p);
      assert.equal(messages.at(-2).content, "all bots " + p);
      assert.equal(messages.at(-1).content, p + ": " + profiles.get(p).soul);
    }
  });
  await t.test("P4-C052 repeated personality edits change only that bot's replies", async () => {
    await api("PUT", "/api/bots/ci-alpha/soul", { content: "Updated alpha instructions." });
    assert.equal((await api("GET", "/api/bots/ci-alpha/soul")).data.content, "Updated alpha instructions.");
    await chat("ci-alpha", "check alpha");
    await chat("ci-beta", "check beta");
    assert.equal((await history("ci-alpha")).at(-1).content, "ci-alpha: Updated alpha instructions.");
    assert.equal((await history("ci-beta")).at(-1).content, "ci-beta: ci-beta personality");
  });
  await t.test("P4-R27 reads and edits populated agent and user memory", async () => {
    let m = (await api("GET", "/api/bots/ci-alpha/memory")).data;
    for (const [group, source] of [["agent", "memory"], ["user", "profile"]]) {
      const r = await api("PUT", "/api/bots/ci-alpha/memory", { id: m[group][0].id, content: "Edited " + source });
      assert.equal(r.status, 200, r.text);
      m = r.data;
      assert.equal(profiles.get("ci-alpha").memory[source][0], "Edited " + source);
    }
    assert.equal(m.agent[0].text, "Edited memory");
    assert.equal(m.user[0].text, "Edited profile");
    assert.equal((await api("PUT", "/api/bots/ci-alpha/memory", { id: m.agent[0].id, content: " " })).status, 400);
  });
  await t.test("P4-C056 deletes agent and user memory separately", async () => {
    const r = await api("GET", "/api/bots/ci-alpha/memory");
    const del = await api("DELETE", "/api/bots/ci-alpha/memory", { id: r.data.agent[1].id });
    assert.deepEqual(del.data.agent.map((x) => x.text), ["Edited memory"]);
    assert.equal(del.data.user.length, 2);
    const delUser = await api("DELETE", "/api/bots/ci-alpha/memory", { id: r.data.user[1].id });
    assert.deepEqual(delUser.data.user.map((x) => x.text), ["Edited profile"]);
    assert.deepEqual(delUser.data.agent.map((x) => x.text), ["Edited memory"]);
  });
  // Shape captured from isolated Hermes /api/memory/pending.
  const staged = (id, target, action, after, before = null) => ({
    id, origin: "assistant_tool", target, action: "batch", created_at: 1798917916.469101,
    summary: "apply 1 op(s) to " + target, stale: false, unpinned: false,
    operations: [{ action, target, before, after, new_text: null, pinned: true, stale: false }],
  });
  await t.test("P4-C057 shows proposed memory text, approves and discards Hermes pending writes", async () => {
    const p = profiles.get("ci-alpha");
    p.pending = [staged("38288726", "memory", "add", "Save this"), staged("72a14a00", "user", "add", "Discard this"), staged("fed1cd69", "user", "remove", null, "Previous user entry")];
    const list = (await api("GET", "/api/bots/ci-alpha/memory/pending")).data.items;
    assert.deepEqual(list.map((x) => x.text), ["Save this", "Discard this", "Remove: Previous user entry"]);
    assert.equal((await api("POST", "/api/bots/ci-alpha/memory/pending/38288726/approve", {})).status, 200);
    assert.equal((await api("POST", "/api/bots/ci-alpha/memory/pending/72a14a00/discard", {})).status, 200);
    assert.ok(p.memory.memory.includes("Save this"));
    assert.ok(!p.memory.profile.includes("Discard this"));
    assert.deepEqual((await api("GET", "/api/bots/ci-alpha/memory")).data.pending.map((x) => x.id), ["fed1cd69"]);
    assert.ok((await api("POST", "/api/bots/ci-alpha/memory/pending/38288726/approve", {})).status >= 400);
  });
  await t.test("P4-RC08 recovers an interrupted response from its original bot session", async () => {
    const a = sid["ci-alpha"];
    const before = structuredClone(await history("ci-beta"));
    const controller = new AbortController();
    const response = await fetch(base + "/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId: "ci5b_slow_0123456789abcdef", message: "SLOW message", sessionId: a }), signal: controller.signal,
    });
    const reader = response.body.getReader();
    let seen = "";
    while (!seen.includes("partial ci-alpha")) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      seen += new TextDecoder().decode(value);
    }
    controller.abort();
    await assert.rejects(reader.read());
    assert.deepEqual((await api("GET", "/api/bots/ci-beta/sessions")).data.sessions.map((s) => s.id), [sid["ci-beta"]]);
    releaseSlow();
    releaseSlow = null;
    const recovered = await api("GET", "/api/chat/events?turnId=ci5b_slow_0123456789abcdef&after=0");
    assert.match(recovered.text, /ci-alpha: Updated alpha instructions/);
    await until(async () => (await history("ci-alpha")).at(-1).role === "assistant", "stored recovered reply");
    assert.deepEqual(await history("ci-beta"), before);
    assert.doesNotMatch(JSON.stringify((await api("GET", "/api/bots/ci-beta/sessions")).data), /SLOW message/);
  });
  await t.test("P4-S07 keeps each bot's chats and memory separate and redacts profile keys", async () => {
    const echo = await chat("ci-beta", "LEAK the key");
    assert.match(echo.text, /\[redacted\]/);
    const a = (await api("GET", "/api/bots/ci-alpha/memory")).data;
    const b = (await api("GET", "/api/bots/ci-beta/memory")).data;
    assert.deepEqual(b.agent.map((x) => x.text), profiles.get("ci-beta").memory.memory);
    assert.ok(a.agent.every((x) => !x.text.includes("ci-beta")));
    assert.doesNotMatch(JSON.stringify(await history("ci-alpha")), /hello beta|ci-beta:/);
    const env = await api("POST", "/hermes/api/env/reveal", { key: "API_SERVER_KEY", profile: "ci-beta" });
    assert.ok(env.status >= 400);
    for (const p of profiles.values()) assert.equal(exposed.some((x) => x.includes(p.key)), false, "credential exposed for " + p.name);
    assert.deepEqual(writes, []);
  });
  await t.test("Existing rejected profile key is not overwritten", async () => {
    const p = make("ci-rejected");
    const original = upstream.listeners("request")[0];
    upstream.removeAllListeners("request");
    upstream.on("request", (req, res) => {
      if (req.url.startsWith("/p/ci-rejected/")) { req.resume(); return json(res, 401, { error: "unauthorized" }); }
      return original.call(upstream, req, res);
    });
    const r = await api("POST", "/api/chat/sessions", { title: "Rejected", profile: p.name });
    assert.equal(r.status, 502, r.text);
    assert.equal(r.data.error, "profile_key_rejected");
    assert.deepEqual(writes, []);
  });
});
