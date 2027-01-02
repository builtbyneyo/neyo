import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

export const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, label, timeout = 6000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " (" + String(last) + ")");
}

export async function startScopeHarness(t) {
  const profiles = new Map();
  const state = { profiles, calls: [], listFailure: null, hold: null, seq: 0 };
  for (const name of ["default", "alpha", "beta"]) {
    const sessions = new Map();
    const id = name + "_chat";
    sessions.set(id, {
      id, title: name + " chat", preview: name + "   preview\ntext", model: "model-" + name,
      pinned: false, archived: false, hidden: false, unread: false, message_count: 2,
      messages: [
        { id: 1, role: "user", content: name + " unique marker" },
        { id: 2, role: "assistant", content: name + " reply" },
      ],
    });
    sessions.set(name + "_empty", { id: name + "_empty", title: name + " empty", message_count: 0, messages: [] });
    profiles.set(name, { name, key: "scope-test-key-" + name + "-0123456789", sessions, pending: [] });
  }
  const json = (res, status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const summary = ({ messages, ...rest }) => rest;
  const read = async (req) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try { return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { return {}; }
  };
  const dashboard = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await read(req);
    const name = url.searchParams.get("profile") || body.profile || "default";
    state.calls.push({ via: "dashboard", method: req.method, path: url.pathname, profile: name });
    if (url.pathname === "/api/profiles" && req.method === "GET") {
      const f = state.listFailure;
      if (f === "error") return json(res, 503, { error: "unavailable" });
      if (f === "malformed") return json(res, 200, { profiles: null });
      if (f === "partial") return json(res, 200, { profiles: [{ name: "default" }], partial: true });
      if (f === "invalid-row") return json(res, 200, { profiles: [{ name: "default" }, {}] });
      return json(res, 200, { profiles: [...profiles.keys()].map((n) => ({ name: n, is_default: n === "default" })) });
    }
    if (url.pathname === "/api/profiles" && req.method === "POST") {
      profiles.set(body.name, { name: body.name, key: "scope-test-key-" + body.name + "-0123456789", sessions: new Map(), pending: [] });
      return json(res, 200, { ok: true, name: body.name });
    }
    if (state.revealFailure && url.pathname === "/api/env/reveal") return json(res, 503, {});
    const p = profiles.get(url.pathname === "/api/env/reveal" ? body.profile : name);
    if (url.pathname === "/api/env/reveal") return p ? json(res, 200, { value: p.key }) : json(res, 404, {});
    if (url.pathname === "/api/env") return json(res, 200, { ok: true });
    const soul = url.pathname.match(/^\/api\/profiles\/([^/]+)\/soul$/);
    if (soul) {
      if (state.confirmFailure === "error") return json(res, 503, { error: "unavailable" });
      if (state.confirmFailure === "generic404") return json(res, 404, { detail: "Not Found" });
      if (state.confirmFailure === "exists") return json(res, 200, { content: "", exists: false });
      if (!profiles.has(soul[1])) return json(res, 404, { detail: "Profile '" + soul[1] + "' does not exist." });
      return json(res, 200, { content: soul[1] + " soul", exists: true });
    }
    if (!p) return json(res, 404, { detail: "missing profile" });
    if (url.pathname === "/api/profiles/sessions" || (url.pathname === "/api/sessions" && req.method === "GET")) {
      if (state.failOpen === name && url.pathname === "/api/profiles/sessions") return json(res, 503, {});
      const archived = url.searchParams.get("archived") || "exclude";
      let rows = [...p.sessions.values()].filter((s) => !s.hidden && (archived === "include" || (archived === "only" ? s.archived : !s.archived)));
      rows = rows.slice(Number(url.searchParams.get("offset") || 0));
      if (url.searchParams.has("limit")) rows = rows.slice(0, Number(url.searchParams.get("limit")));
      return json(res, 200, { sessions: rows.map((s) => ({ ...summary(s), profile: name })) });
    }
    if (url.pathname === "/api/sessions/search") {
      const q = url.searchParams.get("q") || "";
      const results = [...p.sessions.values()].filter((s) => (s.title + " " + s.messages.map((m) => m.content).join(" ")).includes(q)).map((s) => ({ session_id: s.id, title: s.title, snippet: q }));
      return json(res, 200, { results });
    }
    if (url.pathname === "/api/sessions/bulk-delete") {
      for (const id of body.session_ids || []) p.sessions.delete(id);
      return json(res, 200, { deleted: (body.session_ids || []).length });
    }
    const ex = url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
    if (ex) {
      const s = p.sessions.get(ex[1]);
      return s ? json(res, 200, { session: summary(s), messages: s.messages }) : json(res, 404, {});
    }
    if (url.pathname === "/api/memory/pending") return json(res, 200, { write_approval: true, items: p.pending });
    const pending = url.pathname.match(/^\/api\/memory\/pending\/([a-f0-9]+)\/(approve|discard)$/);
    if (pending) {
      if (state.memoryFailure) return json(res, 500, {});
      p.pending = p.pending.filter((x) => x.id !== pending[1]);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/chat/file-upload") return json(res, 200, { ok: true, path: "/staged/" + name });
    json(res, 404, {});
  });
  dashboard.on("upgrade", (req, socket) => socket.destroy());

  const api = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await read(req);
    const scoped = url.pathname.match(/^\/p\/([^/]+)(\/.*)$/);
    const name = scoped ? scoped[1] : "default";
    const route = scoped ? scoped[2] : url.pathname;
    const p = profiles.get(name);
    if (route === "/v1/health") return json(res, 200, { status: "ok", version: "1.1.2" });
    if (route === "/v1/capabilities") return json(res, 200, { features: {} });
    if (!p) return json(res, 404, {});
    if (route === "/api/model/options") return json(res, 200, { model: "model-" + name, providers: [{ provider: "local", name: "local", models: ["model-default", "model-alpha", "model-beta"] }] });
    state.calls.push({ via: "api", method: req.method, path: route, profile: name });
    if (route === "/api/sessions" && req.method === "GET") {
      const offset = Number(url.searchParams.get("offset") || 0);
      const rows = [...p.sessions.values()].slice(offset, offset + Number(url.searchParams.get("limit") || 100));
      return json(res, 200, { data: rows.map(summary), sessions: rows.map(summary) });
    }
    if (route === "/api/sessions" && req.method === "POST") {
      const id = name + "_new_" + (++state.seq);
      const s = { id, title: body.title || "New chat", message_count: 0, messages: [] };
      p.sessions.set(id, s);
      return json(res, 201, { session: summary(s) });
    }
    const m = route.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
    if (!m) return json(res, 404, {});
    const s = p.sessions.get(decodeURIComponent(m[1]));
    if (!s) return json(res, 404, { error: "missing" });
    if (!m[2]) {
      if (req.method === "GET") return json(res, 200, { session: summary(s) });
      if (req.method === "PATCH") { Object.assign(s, body); return json(res, 200, { session: summary(s) }); }
      if (req.method === "DELETE") { p.sessions.delete(s.id); return json(res, 200, { deleted: true }); }
    }
    if (m[2] === "/messages") return json(res, 200, { data: s.messages });
    if (m[2] === "/fork") {
      const id = name + "_fork_" + (++state.seq);
      const copy = { ...structuredClone(s), id, title: body.title || "Branch" };
      p.sessions.set(id, copy);
      return json(res, 201, { session: summary(copy) });
    }
    if (m[2] === "/model") return json(res, 200, { ok: true });
    if (m[2] === "/chat/stream") {
      s.messages.push({ id: s.messages.length + 1, role: "user", content: String(body.message) });
      s.message_count = s.messages.length;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const emit = (event, data) => { if (!res.destroyed) res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); };
      const complete = () => {
        s.messages.push({ id: s.messages.length + 1, role: "assistant", content: name + " completed" });
        s.message_count = s.messages.length;
        emit("assistant.completed", { content: name + " completed" });
        emit("run.completed", {});
        res.end();
      };
      if (String(body.message).includes("HOLD")) { state.hold = complete; emit("assistant.delta", { delta: "waiting" }); }
      else complete();
      return;
    }
    json(res, 404, {});
  });

  await listen(dashboard);
  await listen(api);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-scope-"));
  const app = createNeyoServer({
    hermesBaseUrl: "http://127.0.0.1:" + api.address().port,
    hermesApiKey: profiles.get("default").key,
    hermesWebappUrl: "http://127.0.0.1:" + dashboard.address().port,
    hermesWebappToken: "scope-dashboard-token",
    dataDir,
  });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  t.after(async () => {
    if (state.hold) { try { state.hold(); } catch {} state.hold = null; }
    for (const s of [app, api, dashboard]) { s.closeAllConnections?.(); s.close(); }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const call = async (method, route, body) => {
    const r = await fetch(base + route, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: r.status, data };
  };
  const mappings = () => {
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, "neyo-session-profiles.json"), "utf8")); } catch { return {}; }
  };
  return { state, base, call, mappings, dataDir };
}
