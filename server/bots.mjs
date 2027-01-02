import { PROFILE_ID, cachedProfileNames, ensureProfileKey, forgetDeletedProfile, profileDashboard, profileForSession, readSessionProfiles, rememberSessionProfile, validProfile } from "./profile-scope.mjs";
import { readHidden, writeHidden } from "./hidden-chats.mjs";
import { hermesJson } from "./hermes.mjs";
import { runWithProfileStore, setRequestProfile } from "./profile-scope.mjs";
import { webappConfigured, webappRpc } from "./webapp.mjs";

function displayName(row) {
  const named = String(row.display_name || row.bot_title || "").trim();
  if (named && !row.display_name_from_machine) return named;
  if (row.name === "default") return "Neyo";
  return String(row.name || "");
}

export async function listHermesProfiles(config) {
  const before = new Map(Object.entries(readSessionProfiles(config)));
  const cachedBefore = new Set(cachedProfileNames());
  const res = await profileDashboard(config, "GET", "/api/profiles");
  if (res.status !== 200 || !Array.isArray(res.data?.profiles)) {
    return { status: res.status === 200 ? 502 : (res.status || 502), data: { error: "bots_unavailable" } };
  }
  const rows = res.data.profiles;
  const complete = rows.every((row) => row && typeof row.name === "string" && row.name.length > 0)
    && rows.some((row) => row.name === "default")
    && !res.data.error && !res.data.partial && !(Array.isArray(res.data.errors) && res.data.errors.length);
  if (complete) {
    const existing = new Set(rows.map((row) => row.name));
    const gone = new Set([...before.values(), ...cachedBefore].filter((p) => p && p !== "default" && !existing.has(p)));
    const confirmations = await Promise.all([...gone].map(async (profile) => {
      if (!validProfile(profile)) return null;
      if (Array.isArray(res.data.unfinished_deletes) && res.data.unfinished_deletes.some((row) => row?.name === profile)) return null;
      // A list can omit profiles (for example after a failed scan). Only Hermes'
      // explicit response for this profile confirms that it no longer exists.
      const check = await profileDashboard(config, "GET", "/api/profiles/" + encodeURIComponent(profile) + "/soul");
      return check.status === 404 && check.data?.detail === "Profile '" + profile + "' does not exist." ? profile : null;
    }));
    for (const profile of confirmations.filter(Boolean)) {
      const removed = forgetDeletedProfile(config, profile, before);
      const hidden = readHidden(config);
      let changed = false;
      for (const id of removed) if (Object.hasOwn(hidden, id)) { delete hidden[id]; changed = true; }
      if (changed) writeHidden(config, hidden);
    }
  }
  const bots = rows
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

const inProfile = (profile, fn) => runWithProfileStore(() => { setRequestProfile(profile); return fn(); });

export async function listProfileSessions(config, profile) {
  const known = await profileExists(config, profile);
  if (known.status !== 200) return known;
  const base = "/api/profiles/sessions?profile=" + encodeURIComponent(profile) + "&order=recent&limit=200";
  const res = await profileDashboard(config, "GET", base + "&archived=include");
  if (res.status !== 200) return { status: res.status || 502, data: { error: "bots_unavailable" } };
  const merged = new Map();
  const add = (rows) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row !== "object") continue;
      if (row.profile && row.profile !== profile) continue;
      const id = String(row.id || row.session_id || "");
      if (!id) continue;
      const owner = profileForSession(config, id);
      if (owner !== "default" && owner !== profile) continue;
      merged.set(id, { ...(merged.get(id) || {}), ...row, id });
    }
  };
  add(res.data?.sessions);
  if (profile !== "default" && webappConfigured(config)) {
    const hidden = await inProfile(profile, () => webappRpc(config, "session.list", { scope: "stored", include_hidden: true, limit: 200 }));
    if (hidden.ok) {
      // This listing only restores chats that the main listing omitted.
      add((Array.isArray(hidden.result?.sessions) ? hidden.result.sessions : []).filter((row) => row?.hidden && !merged.has(String(row.id || row.session_id || ""))));
    }
  }
  const hiddenMap = readHidden(config);
  for (const [id, saved] of Object.entries(hiddenMap)) {
    if (profileForSession(config, id) !== profile) continue;
    if (merged.has(id)) {
      merged.get(id).hidden = true;
      continue;
    }
    const got = await inProfile(profile, () => hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(id)));
    if (got.status === 404) {
      const current = readHidden(config);
      delete current[id];
      writeHidden(config, current);
      continue;
    }
    if (got.status === 200) add([{ ...(got.data?.session || got.data || saved), id, hidden: true }]);
  }
  const sessions = [...merged.values()].map((row) => {
    const id = String(row.id);
    if (id && profile !== "default") rememberSessionProfile(config, id, profile);
    return {
      id,
      session_id: id,
      title: row.title || row.display_name || "New chat",
      preview: row.preview || "",
      message_count: Number(row.message_count || 0),
      started_at: row.started_at || null,
      last_activity_at: row.last_activity_at || row.started_at || null,
      model: typeof row.model === "string" ? row.model : "",
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      hidden: Boolean(row.hidden),
      unread: Boolean(row.unread),
      input_tokens: Number(row.input_tokens || 0),
      output_tokens: Number(row.output_tokens || 0),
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
    if (listed.status === 200) {
      await Promise.all(listed.data.bots.map(async (bot) => {
        try {
          const res = await profileDashboard(config, "GET", "/api/profiles/sessions?profile=" + encodeURIComponent(bot.id) + "&limit=1&order=recent");
          const row = res.status === 200 ? res.data?.sessions?.[0] : null;
          if (row) bot.preview = String(row.preview || row.title || "").replace(/\s+/g, " ").trim().slice(0, 160);
        } catch {
          bot.preview = "";
        }
      }));
    }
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
