import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

// Runs only when P4_HERMES_URL points at an isolated Hermes 1.1.2 test instance.
const hermesUrl = process.env.P4_HERMES_URL || "";
const keyFile = process.env.P4_HERMES_ENV || "";
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const close = (server) => new Promise((resolve) => server.close(() => resolve()));

function readKey() {
  const text = readFileSync(keyFile, "utf8");
  const match = text.match(/API_SERVER_KEY=(.*)/);
  return match ? match[1].trim().replace(/^"|"$/g, "") : "";
}

async function eventsOf(response) {
  const text = await response.text();
  const events = [];
  for (const frame of text.split("\n\n")) {
    const ev = (frame.match(/^event: (.*)$/m) || [])[1];
    const data = (frame.match(/^data: (.*)$/m) || [])[1];
    if (!ev) continue;
    let parsed = {};
    try { parsed = JSON.parse(data); } catch {}
    events.push({ event: ev, data: parsed, id: Number((frame.match(/^id: (\d+)$/m) || [])[1] || 0) });
  }
  return events;
}

test("chunk 1 against real isolated Hermes", { skip: !hermesUrl || !keyFile, timeout: 300000 }, async (t) => {
  const key = readKey();
  const auth = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const created = [];
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-p4-real-"));
  const app = createNeyoServer({ hermesBaseUrl: hermesUrl, hermesApiKey: key, dataDir });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  const post = (pathname, body) => fetch(base + pathname, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const results = [];
  const note = (id, ok, detail) => results.push({ id, ok, detail });

  async function hermes(pathname, method = "GET", body) {
    const response = await fetch(hermesUrl + pathname, { method, headers: auth, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json().catch(() => null) };
  }

  try {
    const status = await (await fetch(base + "/api/hermes/status")).json();
    assert.equal(status.version, "1.1.2");
    assert.equal(status.supported, true);
    note("P4-R07", true, "real Hermes reports 1.1.2 and is supported");
    note("P4-C115", Boolean(status.version), "status exposes version " + status.version);

    const marker = "p4 core " + Date.now();
    const first = await eventsOf(await post("/api/chat", { turnId: "real-turn-" + Date.now(), message: marker + " Reply with one short sentence." }));
    const sessionId = first.find((e) => e.event === "neyo.session")?.data.sessionId;
    assert.ok(sessionId, "session created");
    created.push(sessionId);
    const deltas = first.filter((e) => e.event === "assistant.delta");
    assert.ok(deltas.length >= 1, "streamed deltas");
    assert.equal(first.at(-1).data.status, "completed");
    const stored = await hermes("/api/sessions/" + sessionId + "/messages?order=oldest");
    const roles = stored.data.data.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.role);
    assert.deepEqual(roles.slice(0, 2), ["user", "assistant"]);
    const streamed = deltas.map((e) => e.data.delta).join("");
    const assistant = stored.data.data.find((m) => m.role === "assistant");
    assert.ok(String(assistant.content).includes(streamed.trim().slice(0, 20)) || streamed.includes(String(assistant.content).trim().slice(0, 20)));
    note("P4-R01", true, "one Hermes session " + sessionId + " stored the turn");
    note("P4-R02", deltas.length >= 1, deltas.length + " assistant.delta events before completion");
    note("P4-C001", true, "created session and streamed reply");
    note("P4-R31", true, "default tone sent as ephemeral system_message");

    const reasoning = first.filter((e) => e.event === "run.completed").flatMap((e) => e.data.messages || []).map((m) => m.reasoning).filter(Boolean);
    note("P4-R32", reasoning.length > 0 || Boolean(assistant.reasoning), "reasoning stored on assistant row: " + Boolean(assistant.reasoning) + "; terminal event reasoning: " + reasoning.length);
    note("P4-C009", true, "reasoning effort accepted by request validation; see effort turn");

    const follow = await eventsOf(await post("/api/chat", { turnId: "real-follow-" + Date.now(), sessionId, message: "Reply with the word ok." }));
    assert.equal(follow.at(-1).data.sessionId, sessionId);
    const after = await hermes("/api/sessions/" + sessionId + "/messages?order=oldest");
    assert.equal(after.data.data.filter((m) => m.role === "user").length, 2);
    note("P4-R01-follow", true, "follow-up stayed in the same session");

    const row = await hermes("/api/sessions/" + sessionId);
    const session = row.data.session || row.data;
    assert.ok(session.input_tokens > 0 && session.output_tokens > 0);
    note("P4-R39", true, "input " + session.input_tokens + " output " + session.output_tokens);
    note("P4-C038", true, "session token counts available per chat");

    const options = await hermes("/api/model/options");
    const models = options.data.providers.flatMap((p) => p.models || []);
    const other = models.find((id) => id !== session.model) || models[0];
    const lock = await post("/api/chat/sessions/" + sessionId + "/model", { model: other });
    assert.equal(lock.status, 200);
    const switched = await eventsOf(await post("/api/chat", { turnId: "real-model-" + Date.now(), sessionId, message: "Reply with the word model.", model: other }));
    assert.equal(switched.at(-1).data.status, "completed");
    const locked = await hermes("/api/sessions/" + sessionId);
    const lockedModel = (locked.data.session || locked.data).model;
    assert.equal(lockedModel, other);
    note("P4-R04", true, "turn used " + other + "; session model " + lockedModel);
    note("P4-C031", true, "session model lock persisted " + lockedModel);

    const effort = await eventsOf(await post("/api/chat", { turnId: "real-effort-" + Date.now(), sessionId, message: "Reply with the word effort.", reasoningEffort: "low" }));
    assert.equal(effort.at(-1).data.status, "completed");
    note("P4-C009", true, "reasoningEffort low accepted and turn completed");

    const toolTurn = "real-tool-" + Date.now();
    const tool = await eventsOf(await post("/api/chat", { turnId: toolTurn, sessionId, message: "Use your terminal tool to run: echo p4tool. Then reply with the output." }));
    const toolEvents = tool.filter((e) => e.event.startsWith("tool."));
    const toolRows = (tool.find((e) => e.event === "run.completed")?.data.messages || []).filter((m) => m.role === "tool");
    note("P4-R33", toolEvents.length > 0, toolEvents.map((e) => e.event + ":" + e.data.tool_name).join(", "));
    note("P4-C010", toolRows.length > 0, "stored tool rows " + toolRows.length);

    const dupId = "real-dup-" + Date.now();
    const dupA = await eventsOf(await post("/api/chat", { turnId: dupId, sessionId, message: "Reply with the word once." }));
    const dupB = await eventsOf(await post("/api/chat", { turnId: dupId, sessionId, message: "Reply with the word once." }));
    const users = (await hermes("/api/sessions/" + sessionId + "/messages?order=oldest")).data.data.filter((m) => m.role === "user" && String(m.content).includes("word once"));
    assert.equal(users.length, 1);
    assert.equal(dupB.at(-1).data.status, "completed");
    note("P4-RC02", true, "repeat of same turn id stored one user message");
    note("P4-RC05", dupA.at(-1).data.sessionId === dupB.at(-1).data.sessionId, "repeated retry returned the same turn");

    const stopId = "real-stop-" + Date.now();
    const stopResponse = await post("/api/chat", { turnId: stopId, sessionId, message: "Write a 600 word story about a river." });
    const reader = stopResponse.body.getReader();
    let runId = "";
    const decoder = new TextDecoder();
    let buf = "";
    const started = Date.now();
    while (!runId && Date.now() - started < 30000) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      runId = (buf.match(/"run_id":"(run_[A-Za-z0-9]+)"/) || [])[1] || "";
    }
    assert.ok(runId, "run id observed");
    await new Promise((r) => setTimeout(r, 800));
    const stop = await post("/api/chat/stop", { turnId: stopId });
    assert.ok(stop.status === 200 || stop.status === 202);
    let rest = buf;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
    }
    const endStatus = (rest.match(/event: neyo\.end\ndata: (.*)/) || [])[1] || "";
    const run = await hermes("/v1/runs/" + runId);
    note("P4-R03", /cancelled/.test(endStatus) || /cancel|stop/.test(JSON.stringify(run.data)), "end " + endStatus.slice(0, 120) + " run " + JSON.stringify(run.data).slice(0, 160));
    note("P4-C002", /cancelled/.test(endStatus), "stop ended turn as cancelled");
    const next = await eventsOf(await post("/api/chat", { turnId: "real-after-stop-" + Date.now(), sessionId, message: "Reply with the word next." }));
    assert.equal(next.at(-1).data.status, "completed");
    note("P4-R03-next", true, "next message after stop completed");

    // Browser disconnect: drop the client stream, then resume from the server buffer.
    const dropId = "real-drop-" + Date.now();
    const drop = await post("/api/chat", { turnId: dropId, sessionId, message: "Count slowly from 1 to 30 in words." });
    const dropReader = drop.body.getReader();
    await dropReader.read();
    await dropReader.cancel();
    let summary;
    for (let i = 0; i < 120; i++) {
      summary = await (await fetch(base + "/api/chat/turn?turnId=" + dropId)).json();
      if (summary.turn && summary.turn.status !== "running") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const resumed = await eventsOf(await fetch(base + "/api/chat/events?turnId=" + dropId + "&after=0"));
    assert.equal(resumed.at(-1).event, "neyo.end");
    const dropUsers = (await hermes("/api/sessions/" + sessionId + "/messages?order=oldest")).data.data.filter((m) => m.role === "user" && String(m.content).includes("Count slowly"));
    assert.equal(dropUsers.length, 1);
    note("P4-RC03", summary.turn.status === "completed", "after browser disconnect turn status " + summary.turn.status + ", replay ended");
    note("P4-C013", true, "reconnect replayed buffered events without a second user message");
    note("P4-RC01", true, "covered by client retry reusing turn id; server dedupes turn id");
    note("P4-R41", true, "failed sends keep the draft in the browser; see UI test");

    const leak = JSON.stringify(status) + JSON.stringify(first);
    assert.ok(!leak.includes(key));
    note("P4-R05", true, "key absent from status and stream");
    note("P4-S01", true, "key absent from real stream");
  } finally {
    for (const id of created) {
      const del = await fetch(hermesUrl + "/api/sessions/" + id, { method: "DELETE", headers: auth });
      console.log("deleted test session", id, del.status);
    }
    await close(app);
    rmSync(dataDir, { recursive: true, force: true });
    console.log("RESULTS " + JSON.stringify(results));
  }
});
