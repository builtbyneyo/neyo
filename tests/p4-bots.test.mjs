import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

test("P4-R23 P4-R25 P4-R26 P4-C051 P4-C052 bots list, create, and soul stay on the chosen profile", async (t) => {
  const state = {
    profiles: [
      { name: "qa-bot-alpha", is_default: false, display_name: "", bot_title: "" },
      { name: "default", is_default: true, display_name: "", bot_title: "" },
    ],
    souls: { default: "default soul", "qa-bot-alpha": "alpha soul" },
    created: [],
  };
  const webapp = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.method === "GET" && url.pathname === "/api/profiles") return json(200, { profiles: state.profiles });
    if (req.method === "POST" && url.pathname === "/api/profiles") {
      state.created.push(body.name);
      state.profiles.push({ name: body.name, is_default: false, display_name: "", bot_title: "" });
      state.souls[body.name] = "new soul";
      return json(200, { ok: true, name: body.name });
    }
    const soul = url.pathname.match(/^\/api\/profiles\/([^/]+)\/soul$/);
    if (soul) {
      const name = decodeURIComponent(soul[1]);
      if (req.method === "GET") return json(200, { content: state.souls[name] || "", exists: true });
      if (req.method === "PUT") { state.souls[name] = body.content; return json(200, { ok: true }); }
    }
    if (req.method === "POST" && url.pathname === "/api/env/reveal") return json(404, { detail: "not found" });
    if (req.method === "PUT" && url.pathname === "/api/env") return json(200, { ok: true });
    if (req.method === "GET" && url.pathname === "/api/profiles/sessions") return json(200, { sessions: [] });
    if (req.method === "GET" && url.pathname === "/api/learning/graph") {
      return json(200, { nodes: [
        { id: "memory:memory:0:aaa", kind: "memory", memorySource: "memory", label: "agent note" },
        { id: "memory:profile:1:bbb", kind: "memory", memorySource: "profile", label: "user note" },
      ], memory: [
        { source: "memory", body: "agent note" },
        { source: "profile", body: "user note" },
      ] });
    }
    if (req.method === "GET" && url.pathname === "/api/learning/node") {
      const id = url.searchParams.get("id") || "";
      return json(200, { ok: true, content: id.includes(":profile:") ? "user note full" : "agent note full" });
    }
    if (req.method === "GET" && url.pathname === "/api/memory/pending") return json(200, { write_approval: true, items: [{ id: "abcd1234", target: "memory", action: "add", summary: "remember tea" }] });
    json(404, { error: "not_found" });
  });
  const api = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [] }));
  });
  await listen(webapp);
  await listen(api);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-5b-"));
  const app = createNeyoServer({
    hermesBaseUrl: "http://127.0.0.1:" + api.address().port,
    hermesApiKey: "test-secret-key",
    hermesWebappUrl: "http://127.0.0.1:" + webapp.address().port,
    hermesWebappToken: "test-webapp-token",
    dataDir,
  });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  t.after(async () => {
    app.closeAllConnections?.();
    webapp.closeAllConnections?.();
    api.closeAllConnections?.();
    await Promise.all([app, webapp, api].map((s) => new Promise((r) => s.close(r))));
    rmSync(dataDir, { recursive: true, force: true });
  });

  const listed = await fetch(base + "/api/bots").then((r) => r.json());
  assert.equal(listed.bots[0].id, "default");
  assert.deepEqual(listed.bots.map((b) => b.id).sort(), ["default", "qa-bot-alpha"]);

  const created = await fetch(base + "/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "research-bot" }) });
  assert.equal(created.status, 201);
  assert.deepEqual(state.created, ["research-bot"]);

  const empty = await fetch(base + "/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "  " }) });
  assert.equal(empty.status, 400);
  assert.deepEqual(state.created, ["research-bot"]);

  const saved = await fetch(base + "/api/bots/qa-bot-alpha/soul", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: "alpha updated" }) });
  assert.equal(saved.status, 200);
  assert.equal(state.souls["qa-bot-alpha"], "alpha updated");
  assert.equal(state.souls.default, "default soul");

  const memory = await fetch(base + "/api/bots/default/memory").then((r) => r.json());
  assert.equal(memory.agent[0].text, "agent note full");
  assert.equal(memory.user[0].text, "user note full");
  assert.equal(memory.pending[0].id, "abcd1234");
  assert.equal(memory.agent.some((item) => item.text.includes("user")), false);
});
