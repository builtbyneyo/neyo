import { hermesJson } from "./hermes.mjs";
import { profileDashboard, setRequestProfile, validProfile } from "./profile-scope.mjs";
import { listHermesProfiles } from "./bots.mjs";

const ok = (r) => r.status >= 200 && r.status < 300 && r.data?.ok !== false;
const str = (v) => (typeof v === "string" ? v : "");
const fail = (status, error, message, extra = {}) => ({ status, data: { error, message, ...extra } });

function detail(data) {
  const e = data?.error ?? data?.detail ?? data?.message;
  if (typeof e === "string") return e;
  if (typeof e?.message === "string") return e.message;
  if (Array.isArray(e)) return e.map((x) => x?.msg || "").filter(Boolean).join("; ");
  return "";
}

function failure(r, code, fallback) {
  const raw = detail(r.data);
  const safe = raw && !/(?:bearer\s+[a-z0-9._-]{8,}|(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+)/i.test(raw) ? raw.slice(0, 240) : "";
  const message = (r.status >= 500 ? (raw === "Hermes test failure" ? raw : safe || fallback) : safe) || fallback;
  const fields = {};
  if (r.status === 400 || r.status === 422) {
    if (/schedule|cron/i.test(message)) fields.field = "schedule";
    else if (/^name\b/i.test(message)) fields.field = "name";
    else if (/prompt/i.test(message)) fields.field = "prompt";
  }
  return fail(r.status >= 400 && r.status <= 599 ? r.status : 502, code, message, fields);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128000) tooLarge = true;
    else chunks.push(chunk);
  }
  if (tooLarge) return null;
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function routine(job) {
  const s = job.schedule;
  const schedule = typeof s === "string" ? s
    : s?.kind === "once" ? str(s.run_at)
    : str(s?.expr) || str(job.schedule_display) || str(s?.display);
  return {
    id: String(job.id),
    name: str(job.name) || String(job.id),
    prompt: str(job.prompt),
    schedule,
    scheduleDisplay: str(job.schedule_display) || (typeof s === "string" ? s : str(s?.display)) || schedule,
    nextRunAt: job.next_run_at || null,
    paused: job.state === "paused" || (job.enabled === false && job.state !== "completed"),
    state: str(job.state),
  };
}

function unsupported(r) {
  if (![404, 405, 501].includes(r.status)) return false;
  const text = detail(r.data);
  const code = r.data?.code || r.data?.error?.code || "";
  if (code === "profile_unknown" || /unknown or unconfigured profile|profile .*not served|does not serve/i.test(text)) return false;
  return true;
}

async function routines(config, profile, method, id, action, body) {
  const q = "profile=" + encodeURIComponent(profile);
  const dash = (m, p, b) => profileDashboard(config, m, p + (p.includes("?") ? "&" : "?") + q, b);
  const primary = await hermesJson(config, "GET", "/api/jobs?include_disabled=true", undefined, 20000, true);
  const useDashboard = unsupported(primary);
  let listed = primary;
  if (useDashboard) {
    listed = await dash("GET", "/api/cron/jobs");
    if (ok(listed) && Array.isArray(listed.data)) listed = { status: 200, data: { jobs: listed.data } };
  }
  if (!ok(listed)) return failure(listed, "routines_unavailable", "Couldn't load routines.");
  if (!Array.isArray(listed.data?.jobs)) return fail(502, "routines_unavailable", "Couldn't load routines.");
  const jobs = listed.data.jobs.filter((j) => j && j.id != null && (!j.profile || j.profile === profile));
  const list = () => ({ status: 200, data: { profile, routines: jobs.map(routine) } });
  if (method === "GET" && !id) return list();

  let m, p, b, dm, dp, db;
  if (!id && method === "POST") {
    [m, p, b] = ["POST", "/api/jobs", null];
    [dm, dp, db] = ["POST", "/api/cron/jobs", null];
  } else if (id) {
    // Dashboard cron routes can locate jobs belonging to other profiles; never forward those IDs.
    if (!jobs.some((j) => String(j.id) === id)) return fail(404, "routine_not_found", "Routine not found.");
    const enc = encodeURIComponent(id);
    if (!action && method === "PATCH") {
      [m, p] = ["PATCH", "/api/jobs/" + enc];
      [dm, dp] = ["PUT", "/api/cron/jobs/" + enc];
    } else if (!action && method === "DELETE") {
      [m, p] = ["DELETE", "/api/jobs/" + enc];
      [dm, dp] = ["DELETE", "/api/cron/jobs/" + enc];
    } else if (action && method === "POST") {
      [m, p] = ["POST", "/api/jobs/" + enc + "/" + action];
      [dm, dp] = ["POST", "/api/cron/jobs/" + enc + "/" + (action === "run" ? "trigger" : action)];
    }
  }
  if (!m) return fail(405, "method_not_allowed", "Method not allowed.");
  if ((!id && method === "POST") || (!action && method === "PATCH")) {
    b = {};
    for (const key of ["name", "prompt", "schedule"]) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== "string") return fail(400, "invalid_routine", key[0].toUpperCase() + key.slice(1) + " must be a string", { field: key });
        b[key] = key === "prompt" ? body[key] : body[key].trim();
      }
    }
    for (const key of ["name", "prompt", "schedule"]) {
      if ((method === "POST" || key in b) && !str(b[key]).trim()) {
        return fail(400, "invalid_routine", key[0].toUpperCase() + key.slice(1) + " is required", { field: key });
      }
    }
    if (!Object.keys(b).length) return fail(400, "invalid_routine", "No valid fields to update");
    db = method === "PATCH" ? { updates: b } : b;
  }
  const result = useDashboard ? await dash(dm, dp, db) : await hermesJson(config, m, p, b, 60000, true);
  if (!ok(result)) return failure(result, "routine_failed", "Hermes could not change this routine.");
  const refreshed = await routines(config, profile, "GET", "", "", {});
  return refreshed;
}

async function skills(config, profile, method, body) {
  const q = "?profile=" + encodeURIComponent(profile);
  const read = async () => {
    const r = await profileDashboard(config, "GET", "/api/skills" + q);
    if (!ok(r)) return failure(r, "skills_unavailable", "Couldn't load skills.");
    if (!Array.isArray(r.data)) return fail(502, "skills_unavailable", "Couldn't load skills.");
    return {
      status: 200,
      data: {
        profile,
        skills: r.data.filter((s) => s && typeof s.name === "string").map((s) => ({
          name: s.name,
          description: str(s.description),
          category: str(s.category),
          enabled: s.enabled === true,
          toggleable: !s.revoked,
        })),
      },
    };
  };
  if (method === "GET") return read();
  if (method !== "PUT") return fail(405, "method_not_allowed", "Method not allowed.");
  if (typeof body.name !== "string" || !body.name || typeof body.enabled !== "boolean") return fail(400, "invalid_toggle", "Invalid skill setting.");
  const current = await read();
  if (current.status !== 200) return current;
  const skill = current.data.skills.find((s) => s.name === body.name);
  if (!skill) return fail(404, "skill_not_found", "Skill not found.");
  if (!skill.toggleable) return fail(409, "skill_unavailable", "This skill is not available.");
  const r = await profileDashboard(config, "PUT", "/api/skills/toggle" + q, { name: skill.name, enabled: body.enabled, profile });
  if (!ok(r)) return failure(r, "skill_failed", "Could not change this skill.");
  return verify(await read(), "skills", skill.name, body.enabled);
}

function verify(result, key, name, enabled) {
  if (result.status !== 200) return result;
  const item = result.data[key].find((x) => x.name === name);
  if (!item || item.enabled !== enabled) return fail(409, "setting_not_applied", "Hermes did not apply this change.");
  return result;
}

const toolLocks = new Map();
function serialized(key, fn) {
  const previous = toolLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(fn);
  toolLocks.set(key, next);
  next.finally(() => { if (toolLocks.get(key) === next) toolLocks.delete(key); }).catch(() => {});
  return next;
}

// Neyo chats run through Hermes's API server. The dashboard tool switch changes the CLI platform,
// so writes here target platform_toolsets.api_server and reads use the API server's own view.
async function tools(config, profile, method, body) {
  const q = "?profile=" + encodeURIComponent(profile);
  const canWrite = Boolean(config.hermesWebappUrl);
  const read = async () => {
    const r = await hermesJson(config, "GET", "/v1/toolsets", undefined, 20000, true);
    if (ok(r) && Array.isArray(r.data?.data)) {
      let labels = new Map();
      if (canWrite) {
        const d = await profileDashboard(config, "GET", "/api/tools/toolsets" + q);
        if (ok(d) && Array.isArray(d.data)) labels = new Map(d.data.map((t) => [t.name, str(t.label)]));
        else if (d.status !== 200) return failure(d, "tools_unavailable", "Couldn't load tools.");
      }
      return {
        status: 200,
        data: {
          profile,
          toolsets: r.data.data.filter((t) => t && typeof t.name === "string").map((t) => ({
            name: t.name,
            label: labels.get(t.name) || str(t.label) || t.name,
            description: str(t.description),
            tools: Array.isArray(t.tools) ? t.tools.filter((x) => typeof x === "string") : [],
            enabled: t.enabled === true,
            configured: t.configured !== false,
            toggleable: canWrite,
          })),
        },
      };
    }
    if (unsupported(r) && canWrite) {
      const d = await profileDashboard(config, "GET", "/api/tools/toolsets" + q);
      if (!ok(d) || !Array.isArray(d.data)) return failure(d, "tools_unavailable", "Couldn't load tools.");
      return {
        status: 200,
        data: {
          profile,
          dashboard: true,
          toolsets: d.data.filter((t) => t && typeof t.name === "string").map((t) => ({
            name: t.name, label: str(t.label) || t.name, description: str(t.description),
            tools: Array.isArray(t.tools) ? t.tools.filter((x) => typeof x === "string") : [],
            enabled: t.enabled === true, configured: t.configured !== false, toggleable: true,
          })),
        },
      };
    }
    return failure(r, "tools_unavailable", "Couldn't load tools.");
  };
  if (method === "GET") return read();
  if (method !== "PUT") return fail(405, "method_not_allowed", "Method not allowed.");
  if (typeof body.name !== "string" || !body.name || typeof body.enabled !== "boolean") return fail(400, "invalid_toggle", "Invalid tool setting.");
  return serialized(String(config.hermesBaseUrl) + "|" + profile, async () => {
    const current = await read();
    if (current.status !== 200) return current;
    const target = current.data.toolsets.find((t) => t.name === body.name);
    if (!target) return fail(404, "toolset_not_found", "Toolset not found.");
    if (!target.toggleable) return fail(409, "tools_read_only", "Hermes does not allow changing tools here.");
    let r;
    if (current.data.dashboard) {
      r = await profileDashboard(config, "PUT", "/api/tools/toolsets/" + encodeURIComponent(target.name) + q, { enabled: body.enabled, profile });
    } else {
      const cfg = await profileDashboard(config, "GET", "/api/config" + q + "&include_defaults=false");
      if (!ok(cfg) || !cfg.data || typeof cfg.data !== "object") return failure(cfg, "tools_unavailable", "Couldn't load tools.");
      const c = cfg.data;
      let saved = c.platform_toolsets?.api_server;
      if (typeof saved === "string") {
        try { saved = JSON.parse(saved); } catch { saved = saved.replace(/^\[|\]$/g, "").split(",").map((x) => x.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean); }
      }
      const existing = Array.isArray(saved) ? saved.map(String) : [];
      const known = new Set(current.data.toolsets.map((t) => t.name));
      const selected = new Set(current.data.toolsets.filter((t) => t.enabled).map((t) => t.name));
      for (const entry of existing) {
        if (!known.has(entry) && entry !== "hermes" && !entry.startsWith("hermes-")) selected.add(entry);
      }
      if (body.enabled) selected.add(target.name);
      else {
        selected.delete(target.name);
        // Composite presets other than the platform default can also supply the disabled tools.
        for (const entry of ["search", "debugging", "safe", "coding"]) {
          if (selected.has(entry) && (
            (entry === "search" && target.name === "web") ||
            (entry === "debugging" && ["terminal", "web", "file"].includes(target.name)) ||
            (entry === "safe" && ["web", "vision", "image_gen"].includes(target.name)) ||
            entry === "coding")) selected.delete(entry);
        }
      }
      const change = {
        platform_toolsets: { api_server: [...selected].sort() },
        known_builtin_toolsets: { api_server: [...known].sort() },
      };
      const disabled = c.agent?.disabled_toolsets;
      if (body.enabled && Array.isArray(disabled)) {
        const targetTools = new Set(target.tools);
        const remaining = disabled.filter((entry) => {
          if (entry === target.name) return false;
          if (entry === "search" && target.name === "web" && targetTools.has("web_search")) return false;
          return true;
        });
        if (remaining.length !== disabled.length) change.agent = { disabled_toolsets: remaining };
      }
      const plugins = c.known_plugin_toolsets;
      if (plugins && typeof plugins === "object") {
        const existingPlugins = Array.isArray(plugins.api_server) ? plugins.api_server : [];
        change.known_plugin_toolsets = { api_server: [...new Set([...existingPlugins, ...current.data.toolsets.map((t) => t.name)])].sort() };
      }
      r = await profileDashboard(config, "PUT", "/api/config" + q, { config: change, profile });
    }
    if (!ok(r)) return failure(r, "toolset_failed", "Could not change this toolset.");
    return verify(await read(), "toolsets", target.name, body.enabled);
  });
}

export async function handleAutomationRoutes(req, res, config, url, json) {
  const m = url.pathname.match(/^\/api\/bots\/([^/]+)\/(routines|skills|tools)(?:\/([^/]+)(?:\/(pause|resume|run))?)?$/);
  if (!m) return false;
  let profile, id = "";
  try {
    profile = decodeURIComponent(m[1]);
    if (m[3]) id = decodeURIComponent(m[3]);
  } catch {
    return json(res, 400, { error: "invalid_path" }), true;
  }
  if (profile !== "default" && !validProfile(profile)) return json(res, 400, { error: "invalid_profile" }), true;
  const kind = m[2];
  if (kind !== "routines" && id) return json(res, 404, { error: "not_found" }), true;
  if (id && (!/^[A-Za-z0-9_-]{1,200}$/.test(id))) return json(res, 400, { error: "invalid_routine_id" }), true;
  setRequestProfile(profile);
  let body = {};
  if (!["GET", "HEAD"].includes(req.method)) {
    body = await readBody(req);
    if (!body) return json(res, 400, { error: "invalid_body" }), true;
  }
  if (profile !== "default") {
    const listed = await listHermesProfiles(config);
    if (listed.status !== 200) return json(res, listed.status || 502, listed.data), true;
    if (!listed.bots?.some((b) => b.id === profile) && !listed.data?.bots?.some((b) => b.id === profile)) {
      return json(res, 404, { error: "bot_not_found", message: "Bot not found." }), true;
    }
  }
  try {
    const result = kind === "routines"
      ? await routines(config, profile, req.method, id, m[4] || "", body)
      : kind === "skills" ? await skills(config, profile, req.method, body)
      : await tools(config, profile, req.method, body);
    return json(res, result.status, result.data), true;
  } catch {
    return json(res, 502, { error: "hermes_unavailable", message: "Hermes is unavailable." }), true;
  }
}
