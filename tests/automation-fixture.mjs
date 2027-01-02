import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createNeyoServer } from "../server/index.mjs";

export const captured = JSON.parse(fs.readFileSync(new URL("./fixtures-automation.json", import.meta.url), "utf8"));
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));

export async function automationFixture(t) {
  const profiles = new Map();
  for (const name of ["default", "ci-alpha", "ci-beta"]) {
    profiles.set(name, {
      key: "profile-canary-" + name + "-0123456789",
      jobs: [],
      skills: structuredClone(captured.skills),
      toolsets: structuredClone(captured.toolsets),
      config: { platform_toolsets: { api_server: ["hermes-api-server", "clarify", "no_mcp"] }, agent: {} },
      runs: 0,
    });
  }
  const state = { profiles, failures: new Set(), fallback: false, writes: [], seq: 0 };
  const json = (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  const setSchedule = (job, value) => {
    job.schedule = value.startsWith("every ") ? { kind: "interval", minutes: parseInt(value.slice(6), 10), display: value } : { kind: "cron", expr: value, display: value };
    job.schedule_display = value;
  };
  function jobs(req, res, p, profile, route, body, dashboard) {
    const prefix = dashboard ? "/api/cron/jobs" : "/api/jobs";
    const parts = route.slice(prefix.length).split("/").filter(Boolean);
    const id = parts[0], action = parts[1];
    const reply = (job) => json(res, 200, dashboard ? job : { job });
    if (!id && req.method === "GET") {
      const url = new URL(req.url, "http://127.0.0.1");
      if (dashboard) return json(res, 200, p.jobs.map((j) => ({ ...j, profile, hermes_home: "private-home-path" })));
      return json(res, 200, { jobs: url.searchParams.get("include_disabled") === "true" ? p.jobs : p.jobs.filter((j) => j.enabled) });
    }
    if ((!id && req.method === "POST") || (id && ["PUT", "PATCH"].includes(req.method))) {
      const value = dashboard && id ? body.updates : body;
      if (value.schedule === "nonsense") {
        const message = captured.invalid.error;
        return dashboard ? json(res, 400, { detail: message }) : json(res, 400, { error: message });
      }
      let job = id ? p.jobs.find((j) => j.id === id) : { ...structuredClone(captured.job), id: "job" + (++state.seq), enabled: true, state: "scheduled", next_run_at: "2030-01-01T09:00:00Z" };
      if (!job) return json(res, 404, { error: "Job not found" });
      if (value.name !== undefined) job.name = value.name;
      if (value.prompt !== undefined) job.prompt = value.prompt;
      if (value.schedule !== undefined) setSchedule(job, value.schedule);
      if (!id) p.jobs.push(job);
      return reply(job);
    }
    let job = p.jobs.find((j) => j.id === id);
    if (!job && dashboard) job = [...profiles.values()].flatMap((x) => x.jobs).find((j) => j.id === id);
    if (!job) return json(res, 404, { error: "Job not found" });
    if (req.method === "DELETE") {
      for (const x of profiles.values()) x.jobs = x.jobs.filter((j) => j !== job);
      return json(res, 200, { ok: true });
    }
    if (action === "pause") Object.assign(job, { enabled: false, state: "paused", next_run_at: null });
    else if (action === "resume") Object.assign(job, { enabled: true, state: "scheduled", next_run_at: "2030-01-01T09:00:00Z" });
    else if ((action === "run" && !dashboard) || (action === "trigger" && dashboard)) { p.runs++; job.last_run_at = new Date().toISOString(); job.last_status = "ok"; }
    else return json(res, 405, {});
    return reply(job);
  }

  const upstream = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let raw = "";
      for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : {};
      const dashboard = req.headers["x-hermes-session-token"] === "dashboard-canary-0123456789";
      if (url.pathname === "/v1/health" || /^\/p\/[^/]+\/v1\/health$/.test(url.pathname)) return json(res, 200, { status: "ok", version: "1.1.2" });
      if (dashboard && url.pathname === "/api/profiles") return json(res, 200, { profiles: [...profiles.keys()].map((name) => ({ name, is_default: name === "default" })) });
      if (dashboard && url.pathname === "/api/env/reveal") return json(res, 200, { value: profiles.get(body.profile)?.key });
      const scoped = url.pathname.match(/^\/p\/([^/]+)(\/.*)$/);
      const profile = dashboard ? (url.searchParams.get("profile") || "default") : scoped ? scoped[1] : "default";
      const p = profiles.get(profile);
      const route = !dashboard && scoped ? scoped[2] : url.pathname;
      if (!p) return json(res, 404, { error: "Unknown profile" });
      if (!dashboard && req.headers.authorization !== "Bearer " + p.key) return json(res, 401, { error: "unauthorized" });
      if (req.method !== "GET") state.writes.push({ profile, method: req.method, route, body });
      for (const f of state.failures) {
        const [method, target] = f.split(" ");
        if (req.method === method && route.startsWith(target)) return json(res, 500, { error: "Hermes test failure" });
      }
      if (!dashboard && route.startsWith("/api/jobs")) {
        if (state.fallback) return json(res, 404, { error: "Not found" });
        return jobs(req, res, p, profile, route, body, false);
      }
      if (dashboard && route.startsWith("/api/cron/jobs")) return jobs(req, res, p, profile, route, body, true);
      if (dashboard && route === "/api/skills") return json(res, 200, p.skills.map((s) => ({ ...s, path: "private-home-path" })));
      if (dashboard && route === "/api/skills/toggle") {
        const s = p.skills.find((x) => x.name === body.name);
        if (!s) return json(res, 404, { detail: "Skill not found" });
        s.enabled = body.enabled;
        return json(res, 200, { ok: true, name: s.name, enabled: s.enabled });
      }
      if (!dashboard && route === "/v1/toolsets") return json(res, 200, { object: "list", platform: "api_server", data: p.toolsets });
      if (dashboard && route === "/api/tools/toolsets") return json(res, 200, captured.dashboard);
      if (dashboard && route === "/api/config") {
        if (req.method === "GET") return json(res, 200, p.config);
        for (const [k, v] of Object.entries(body.config)) p.config[k] = { ...(p.config[k] || {}), ...v };
        const selected = p.config.platform_toolsets.api_server;
        for (const tool of p.toolsets) tool.enabled = selected.includes(tool.name);
        return json(res, 200, { ok: true });
      }
      if (route === "/api/sessions") {
        if (req.method === "POST") return json(res, 201, { session_id: "api_" + profile, session: { id: "api_" + profile, title: "Chat" } });
        return json(res, 200, { sessions: [] });
      }
      if (route === "/api/sessions/api_" + profile + "/chat/stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const emit = (event, data) => res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
        const content = "Chat works for " + profile;
        emit("assistant.delta", { delta: content });
        emit("assistant.completed", { content });
        emit("run.completed", { messages: [{ id: 2, role: "assistant", content }] });
        return res.end();
      }
      if (dashboard && route === "/api/profiles/sessions") return json(res, 200, { sessions: [] });
      return json(res, 200, { object: "list", data: [] });
    } catch (e) {
      if (!res.headersSent) json(res, 500, { error: String(e) });
    }
  });
  await listen(upstream);
  const origin = "http://127.0.0.1:" + upstream.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-automation-"));
  const app = createNeyoServer({ hermesBaseUrl: origin, hermesApiKey: profiles.get("default").key, hermesWebappUrl: origin, hermesWebappToken: "dashboard-canary-0123456789", dataDir });
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  const exposed = [];
  t.after(async () => {
    for (const s of [app, upstream]) { s.closeAllConnections?.(); s.close(); }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const api = async (method, route, body) => {
    const r = await fetch(base + route, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    exposed.push(text);
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, text };
  };
  return { state, base, api, exposed };
}
