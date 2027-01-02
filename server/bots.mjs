import { PROFILE_ID, ensureProfileKey, profileDashboard, rememberSessionProfile, validProfile } from "./profile-scope.mjs";

function displayName(row) {
  const named = String(row.display_name || row.bot_title || "").trim();
  if (named && !row.display_name_from_machine) return named;
  if (row.name === "default") return "Neyo";
  return String(row.name || "");
}

export async function listHermesProfiles(config) {
  const res = await profileDashboard(config, "GET", "/api/profiles");
  if (res.status !== 200 || !Array.isArray(res.data?.profiles)) {
    return { status: res.status === 200 ? 502 : (res.status || 502), data: { error: "bots_unavailable" } };
  }
  const bots = res.data.profiles
    .filter((row) => row && typeof row.name === "string" && (row.name === "default" || validProfile(row.name)))
    .map((row) => ({
      id: row.name,
      name: displayName(row),
      isDefault: Boolean(row.is_default) || row.name === "default",
      preview: "",
    }));
  bots.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  return { status: 200, data: { bots } };
}

async function profileExists(config, profile) {
  const listed = await listHermesProfiles(config);
  if (listed.status !== 200) return listed;
  const bot = listed.data.bots.find((item) => item.id === profile);
  if (!bot) return { status: 404, data: { error: "bot_not_found" } };
  return { status: 200, bot };
}

export async function listProfileSessions(config, profile) {
  const known = await profileExists(config, profile);
  if (known.status !== 200) return known;
  const res = await profileDashboard(config, "GET", "/api/profiles/sessions?profile=" + encodeURIComponent(profile) + "&limit=100&order=recent");
  if (res.status !== 200) return { status: res.status || 502, data: { error: "bots_unavailable" } };
  const rows = Array.isArray(res.data?.sessions) ? res.data.sessions : [];
  const sessions = rows.map((row) => {
    const id = String(row.id || row.session_id || "");
    if (id && profile !== "default") rememberSessionProfile(config, id, profile);
    return {
      id,
      session_id: id,
      title: row.title || row.display_name || "New chat",
      preview: row.preview || "",
      message_count: Number(row.message_count || 0),
      started_at: row.started_at || null,
      last_activity_at: row.last_activity_at || row.started_at || null,
      profile,
    };
  }).filter((row) => row.id);
  return { status: 200, data: { profile, sessions } };
}

function createError(status, data) {
  const detail = typeof data?.detail === "string" ? data.detail : typeof data?.error === "string" ? data.error : "";
  if (status === 400 || status === 409) return { status, data: { error: "invalid_bot_name", message: detail || "Hermes rejected that bot name." } };
  return { status: status || 502, data: { error: "bot_create_failed", message: detail || "Could not create the bot." } };
}

export async function createHermesProfile(config, name) {
  const clean = String(name || "").trim();
  if (!clean) return { status: 400, data: { error: "invalid_bot_name", message: "Enter a bot name." } };
  if (!PROFILE_ID.test(clean) || clean === "default") {
    return { status: 400, data: { error: "invalid_bot_name", message: "Use lowercase letters, numbers, hyphens, or underscores." } };
  }
  const created = await profileDashboard(config, "POST", "/api/profiles", { name: clean });
  if (created.status !== 200 && created.status !== 201) return createError(created.status, created.data);
  const key = await ensureProfileKey(config, clean);
  if (!key.ok) {
    return { status: 502, data: { error: key.error || "profile_not_provisioned", message: "The bot was created, but Neyo could not prepare it for chat." } };
  }
  return { status: 201, data: { bot: { id: clean, name: clean, isDefault: false } } };
}

export async function readSoul(config, profile) {
  const known = await profileExists(config, profile);
  if (known.status !== 200) return known;
  const res = await profileDashboard(config, "GET", "/api/profiles/" + encodeURIComponent(profile) + "/soul");
  if (res.status !== 200) return { status: res.status || 502, data: { error: "soul_unavailable" } };
  return { status: 200, data: { profile, content: String(res.data?.content || ""), exists: Boolean(res.data?.exists) } };
}

export async function writeSoul(config, profile, content) {
  const known = await profileExists(config, profile);
  if (known.status !== 200) return known;
  if (typeof content !== "string" || content.length > 32000) {
    return { status: 400, data: { error: "invalid_soul", message: "Personality and instructions are too long." } };
  }
  const res = await profileDashboard(config, "PUT", "/api/profiles/" + encodeURIComponent(profile) + "/soul", { content });
  if (res.status !== 200) return { status: res.status || 502, data: { error: "soul_save_failed", message: "Could not save personality and instructions." } };
  const again = await readSoul(config, profile);
  if (again.status !== 200) return again;
  return { status: 200, data: { ok: true, profile, content: again.data.content } };
}

export async function handleBotRoutes(req, res, config, url, json) {
  const p = url.pathname;
  if (p === "/api/bots" && req.method === "GET") {
    const listed = await listHermesProfiles(config);
    return json(res, listed.status, listed.data), true;
  }
  if (p === "/api/bots" && req.method === "POST") {
    const body = await readBody(req);
    if (body.error) return json(res, 400, { error: "invalid_body" }), true;
    const created = await createHermesProfile(config, body.value?.name);
    return json(res, created.status, created.data), true;
  }
  const m = p.match(/^\/api\/bots\/([^/]+)(?:\/(sessions|soul))?$/);
  if (!m) return false;
  const profile = decodeURIComponent(m[1]);
  if (profile !== "default" && !validProfile(profile)) return json(res, 400, { error: "invalid_profile" }), true;
  if (!m[2] && req.method === "GET") {
    const known = await profileExists(config, profile);
    return json(res, known.status, known.status === 200 ? { bot: known.bot } : known.data), true;
  }
  if (m[2] === "sessions" && req.method === "GET") {
    const listed = await listProfileSessions(config, profile);
    return json(res, listed.status, listed.data), true;
  }
  if (m[2] === "soul" && req.method === "GET") {
    const soul = await readSoul(config, profile);
    return json(res, soul.status, soul.data), true;
  }
  if (m[2] === "soul" && req.method === "PUT") {
    const body = await readBody(req);
    if (body.error) return json(res, 400, { error: "invalid_body" }), true;
    const saved = await writeSoul(config, profile, body.value?.content);
    return json(res, saved.status, saved.data), true;
  }
  return json(res, 405, { error: "method_not_allowed" }), true;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64000) return { error: true };
    chunks.push(chunk);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") };
  } catch {
    return { error: true };
  }
}
