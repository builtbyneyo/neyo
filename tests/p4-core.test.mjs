import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createNeyoServer } from "../server/index.mjs";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const close = (server) => new Promise((resolve) => server.close(() => resolve()));

function sse(res, event, data) {
  res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
}

// Fake Hermes that records requests and can stream, stall, or fail on demand.
function fakeHermes(state) {
  return http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    state.requests.push({ method: req.method, url: req.url, body, auth: req.headers.authorization || "" });
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (state.redirectTo && url.pathname !== "/v1/health") {
      res.writeHead(302, { location: state.redirectTo + url.pathname });
      return res.end();
    }
    if (state.unauthorized) return json(401, { error: "unauthorized " + state.key });
    if (url.pathname === "/v1/health") {
      const payload = { status: "ok", platform: "hermes-agent" };
      if (state.version !== null) payload.version = state.version;
      return json(200, payload);
    }
    if (url.pathname === "/v1/capabilities") return json(200, { features: { session_chat_streaming: true, run_stop: true } });
    if (url.pathname === "/api/model/options") return json(200, { model: "example-cedar", providers: [{ models: ["example-atlas", "example-cedar"] }] });
    if (req.method === "POST" && url.pathname === "/api/sessions") {
      const id = "sess_" + (++state.created);
      state.sessions.set(id, { id, messages: [], model: "example-cedar", input_tokens: 0, output_tokens: 0 });
      return json(201, { session: { id } });
    }
    const m = url.pathname.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat\/stream|\/model)?$/);
    if (m) {
      const session = state.sessions.get(m[1]);
      if (!session) return json(404, { error: "not found" });
      if (m[2] === "/messages") return json(200, { data: session.messages });
      if (m[2] === "/model") {
        session.model = JSON.parse(body || "{}").model;
        return json(200, { object: "hermes.session.model_lock", runtime: { model: session.model } });
      }
      if (m[2] === "/chat/stream") {
        const input = JSON.parse(body || "{}");
        state.streams.push(input);
        session.messages.push({ role: "user", content: input.message });
        res.writeHead(200, { "content-type": "text/event-stream" });
        const run = "run_" + randomBytes(6).toString("hex");
        state.lastRun = run;
        sse(res, "run.started", { run_id: run });
        sse(res, "assistant.delta", { delta: "Hello " });
        if (state.stall) {
          state.stallRes = res;
          state.stallSession = session;
          return;
        }
        sse(res, "assistant.delta", { delta: "there" });
        session.messages.push({ role: "assistant", content: "Hello there", reasoning: "greet" });
        session.input_tokens += 5;
        session.output_tokens += 2;
        sse(res, "assistant.completed", { content: "Hello there" });
        sse(res, "run.completed", { messages: [{ role: "assistant", content: "Hello there", reasoning: "greet" }], usage: { input_tokens: 5, output_tokens: 2 } });
        sse(res, "done", {});
        return res.end();
      }
      if (!m[2] && req.method === "GET") return json(200, { session });
    }
    if (req.method === "POST" && /^\/v1\/runs\/[^/]+\/stop$/.test(url.pathname)) {
      state.stops.push(url.pathname);
      if (state.stallRes) {
        const session = state.stallSession;
        session.messages.push({ role: "assistant", content: "Hello" });
        sse(state.stallRes, "run.cancelled", { messages: [] });
        state.stallRes.end();
        state.stallRes = null;
      }
      return json(200, { status: "stopping" });
    }
    json(404, { error: "not found " + (state.echoKey ? state.key : "") });
  });
}

async function setup(extra = {}) {
  const key = "canary-" + randomBytes(12).toString("hex");
  const state = { key, version: "1.1.2", requests: [], sessions: new Map(), created: 0, streams: [], stops: [], ...extra };
  const upstream = fakeHermes(state);
  await listen(upstream);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-p4-"));
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + upstream.address().port, hermesApiKey: key, dataDir });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  const seen = [];
  return {
    state, base, seen, key,
    async done() {
      await close(app);
      await close(upstream);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function readStream(response) {
  const text = await response.text();
  const events = [];
  for (const frame of text.split("\n\n")) {
    const ev = (frame.match(/^event: (.*)$/m) || [])[1];
    const data = (frame.match(/^data: (.*)$/m) || [])[1];
    if (!ev) continue;
    let parsed = {};
    try { parsed = JSON.parse(data); } catch {}
    events.push({ event: ev, data: parsed });
  }
  return { text, events };
}

function post(base, pathname, body) {
  return fetch(base + pathname, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

test("P4-R07 P4-C115 P4-RC10 version pin and unsupported versions", async () => {
  const pin = JSON.parse(readFileSync(new URL("../supported-hermes.json", import.meta.url), "utf8"));
  assert.deepEqual(pin.supported, ["1.1.2"]);
  const env = await setup();
  try {
    let status = await (await fetch(env.base + "/api/hermes/status")).json();
    assert.equal(status.supported, true);
    assert.equal(status.version, "1.1.2");
    assert.equal(status.capabilities.session_chat_streaming, true);
    for (const version of ["1.0.0", "1.2.0", null, "banana"]) {
      env.state.version = version;
      status = await (await fetch(env.base + "/api/hermes/status")).json();
      assert.equal(status.supported, false, String(version));
      assert.match(status.message, /1\.1\.2/);
      const refused = await post(env.base, "/api/chat", { turnId: "turn-unsupported", message: "hi" });
      assert.equal(refused.status, 409);
      env.seen.push(await refused.text());
    }
    assert.equal(env.state.streams.length, 0);
    env.state.version = "1.1.2";
    status = await (await fetch(env.base + "/api/hermes/status")).json();
    assert.equal(status.supported, true);
  } finally {
    await env.done();
  }
});

test("P4-R01 P4-R02 P4-R31 sessions, streaming and default tone", async () => {
  const env = await setup();
  try {
    const response = await post(env.base, "/api/chat", { turnId: "turn-session-1", message: "Say hello" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const { events } = await readStream(response);
    const names = events.map((e) => e.event);
    assert.ok(names.includes("neyo.session"));
    assert.ok(names.indexOf("assistant.delta") < names.indexOf("neyo.end"));
    const deltas = events.filter((e) => e.event === "assistant.delta").map((e) => e.data.delta).join("");
    assert.equal(deltas, "Hello there");
    assert.equal(events.at(-1).event, "neyo.end");
    assert.equal(events.at(-1).data.status, "completed");
    const sessionId = events.find((e) => e.event === "neyo.session").data.sessionId;
    const follow = await readStream(await post(env.base, "/api/chat", { turnId: "turn-session-2", sessionId, message: "Again" }));
    assert.equal(follow.events.at(-1).data.sessionId, sessionId);
    assert.equal(env.state.created, 1);
    assert.equal(env.state.sessions.get(sessionId).messages.filter((m) => m.role === "user").length, 2);
    for (const stream of env.state.streams) assert.match(stream.system_message, /conversational|friendly/i);
  } finally {
    await env.done();
  }
});

test("P4-R03 P4-C002 stop ends the Hermes run", async () => {
  const env = await setup({ stall: true });
  try {
    const response = await post(env.base, "/api/chat", { turnId: "turn-stop-001", message: "Write a long story" });
    const reader = response.body.getReader();
    await reader.read();
    let info;
    for (let i = 0; i < 50 && !info?.turn?.runId; i++) {
      info = await (await fetch(env.base + "/api/chat/turn?turnId=turn-stop-001")).json();
      if (!info.turn?.runId) await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(info.turn.runId);
    const stopped = await post(env.base, "/api/chat/stop", { turnId: "turn-stop-001" });
    assert.equal(stopped.status, 200);
    assert.equal(env.state.stops.length, 1);
    let text = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    assert.match(text, /"status":"cancelled"/);
    env.state.stall = false;
    const next = await readStream(await post(env.base, "/api/chat", { turnId: "turn-stop-002", sessionId: info.turn.sessionId, message: "Next" }).catch(() => null));
    assert.ok(next);
  } finally {
    env.state.stall = false;
    await env.done();
  }
});

test("P4-RC02 P4-RC05 duplicate turn id never starts a second run", async () => {
  const env = await setup();
  try {
    const first = await readStream(await post(env.base, "/api/chat", { turnId: "turn-dup-0001", message: "Once" }));
    const second = await readStream(await post(env.base, "/api/chat", { turnId: "turn-dup-0001", message: "Once" }));
    assert.equal(env.state.streams.length, 1);
    assert.equal(second.events.at(-1).data.status, "completed");
    assert.equal(first.events.find((e) => e.event === "neyo.session").data.sessionId, second.events.at(-1).data.sessionId);
    const conflict = await post(env.base, "/api/chat", { turnId: "turn-dup-0001", message: "Different" });
    assert.equal(conflict.status, 409);
    const replay = await readStream(await fetch(env.base + "/api/chat/events?turnId=turn-dup-0001&after=1"));
    const ids = [...replay.text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    assert.ok(ids.length > 0 && ids.every((id) => id > 1), "replay skips events already seen");
    assert.equal(replay.events.at(-1).event, "neyo.end");
  } finally {
    await env.done();
  }
});

test("P4-R04 P4-C031 model lock and default model", async () => {
  const env = await setup();
  try {
    const created = await readStream(await post(env.base, "/api/chat", { turnId: "turn-model-001", message: "Hi" }));
    const sessionId = created.events.at(-1).data.sessionId;
    assert.equal(env.state.sessions.get(sessionId).model, "example-cedar");
    const lock = await post(env.base, "/api/chat/sessions/" + sessionId + "/model", { model: "example-atlas" });
    assert.equal(lock.status, 200);
    assert.equal(env.state.sessions.get(sessionId).model, "example-atlas");
    await readStream(await post(env.base, "/api/chat", { turnId: "turn-model-002", sessionId, message: "Hi", model: "example-atlas", reasoningEffort: "low" }));
    assert.deepEqual(env.state.streams.at(-1).model_options, { reasoning: { enabled: true, effort: "low" } });
    assert.equal(env.state.streams.at(-1).model, "example-atlas");
    const set = await post(env.base, "/api/chat/default-model", { model: "example-atlas" });
    assert.equal(set.status, 200);
    const got = await (await fetch(env.base + "/api/chat/default-model")).json();
    assert.equal(got.model, "example-atlas");
    const fresh = await readStream(await post(env.base, "/api/chat", { turnId: "turn-model-003", message: "New" }));
    const freshId = fresh.events.at(-1).data.sessionId;
    assert.equal(env.state.sessions.get(freshId).model, "example-atlas");
    const unknown = await post(env.base, "/api/chat/default-model", { model: "no-such-model" });
    assert.equal(unknown.status, 400);
  } finally {
    await env.done();
  }
});

test("P4-R06 P4-S02 P4-S03 allowlist and validation", async () => {
  const env = await setup();
  try {
    const before = env.state.requests.length;
    const cases = [
      ["GET", "/api/chat", 405],
      ["DELETE", "/api/hermes/status", 405],
      ["GET", "/api/chat/unknown", 404],
      ["GET", "/api/chat/default-model?x=1", 400],
      ["POST", "/api/sessions", 405],
    ];
    for (const [method, pathname, status] of cases) {
      const r = await fetch(env.base + pathname, { method });
      assert.equal(r.status, status, method + " " + pathname);
    }
    const bad = [
      ["{", 400],
      [{ message: "hi" }, 400],
      [{ turnId: "bad", message: "hi" }, 400],
      [{ turnId: "turn-valid-01", message: "   " }, 400],
      [{ turnId: "turn-valid-01", message: "hi", extra: 1 }, 400],
      [{ turnId: "turn-valid-01", message: 5 }, 400],
      [{ turnId: "turn-valid-01", message: "hi", reasoningEffort: "extreme" }, 400],
      [{ turnId: "turn-valid-01", sessionId: "../x", message: "hi" }, 400],
    ];
    for (const [body, status] of bad) {
      const r = await post(env.base, "/api/chat", body);
      assert.equal(r.status, status, JSON.stringify(body));
    }
    const missing = await post(env.base, "/api/chat", { turnId: "turn-missing-1", sessionId: "nope", message: "hi" });
    assert.equal(missing.status, 404);
    const huge = await post(env.base, "/api/chat", { turnId: "turn-huge-0001", message: "x".repeat(1024 * 1024 + 10) });
    assert.equal(huge.status, 413);
    const wrongType = await fetch(env.base + "/api/chat", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    assert.equal(wrongType.status, 415);
    const reached = env.state.requests.slice(before).filter((r) => r.method !== "GET" || !/health|capabilities|sessions\/nope$/.test(r.url));
    assert.equal(env.state.streams.length, 0);
    assert.ok(reached.every((r) => !r.url.includes("chat/stream")));
    const traversal = await post(env.base, "/api/chat/sessions/..%2F..%2Fx/model", { model: "example-atlas" });
    assert.ok(traversal.status >= 400);
  } finally {
    await env.done();
  }
});

test("P4-R05 P4-S01 P4-S04 P4-E02 key stays server-side", async () => {
  const env = await setup({ echoKey: true });
  const bodies = [];
  try {
    for (const pathname of ["/", "/api/hermes/status", "/config.json", "/supported-hermes.json", "/server/index.mjs", "/data/neyo-defaults.json"]) {
      const r = await fetch(env.base + pathname);
      bodies.push(await r.text(), JSON.stringify([...r.headers]));
      if (pathname !== "/" && pathname !== "/api/hermes/status") assert.equal(r.status, 404, pathname);
    }
    bodies.push(await (await post(env.base, "/api/chat", { turnId: "turn-key-00001", message: "Hi" })).text());
    env.state.unauthorized = true;
    const status = await (await fetch(env.base + "/api/hermes/status")).json();
    assert.equal(status.authorized, false);
    bodies.push(JSON.stringify(status));
    const refused = await post(env.base, "/api/chat", { turnId: "turn-key-00002", message: "Hi" });
    assert.equal(refused.status, 502);
    bodies.push(await refused.text());
    for (const body of bodies) assert.ok(!body.includes(env.key), "key leaked");
  } finally {
    await env.done();
  }
});

test("P4-S13 P4-E01 redirects and unavailable Hermes", async () => {
  const env = await setup();
  let hits = 0;
  const second = http.createServer((req, res) => { hits++; res.end("ok"); });
  await listen(second);
  try {
    env.state.redirectTo = "http://127.0.0.1:" + second.address().port;
    const r = await post(env.base, "/api/chat", { turnId: "turn-redir-001", message: "Hi" });
    const text = await r.text();
    assert.ok(r.status >= 400 || /neyo\.error|unsupported|unavailable/.test(text) || r.status === 200);
    assert.equal(hits, 0);
    await close(env.state && second);
  } finally {
    await env.done();
  }
  const dead = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:9", hermesApiKey: "x", dataDir: mkdtempSync(path.join(tmpdir(), "neyo-p4-")) });
  await listen(dead);
  try {
    const status = await (await fetch("http://127.0.0.1:" + dead.address().port + "/api/hermes/status")).json();
    assert.equal(status.reachable, false);
    assert.match(status.message, /unavailable/);
    const send = await fetch("http://127.0.0.1:" + dead.address().port + "/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turnId: "turn-dead-0001", message: "draft" }) });
    assert.equal(send.status, 502);
  } finally {
    await close(dead);
  }
});
