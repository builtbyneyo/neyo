import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readWebappToken } from "./webapp.mjs";

export const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const scope = new AsyncLocalStorage();
const keyCache = new Map();
const inflight = new Map();

export function runWithProfileStore(fn) {
  return scope.run({ profile: "default" }, fn);
}

export function setRequestProfile(profile) {
  const store = scope.getStore();
  if (store) store.profile = profile || "default";
}

export function currentProfile() {
  return scope.getStore()?.profile || "default";
}

export function validProfile(name) {
  return typeof name === "string" && PROFILE_ID.test(name);
}

function mapFile(config) {
  return path.join(config.dataDir || "data", "neyo-session-profiles.json");
}

export function readSessionProfiles(config) {
  try {
    const data = JSON.parse(readFileSync(mapFile(config), "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

export function profileForSession(config, sessionId) {
  if (!sessionId) return "default";
  const map = readSessionProfiles(config);
  const profile = map[sessionId];
  return validProfile(profile) ? profile : "default";
}

export function rememberSessionProfile(config, sessionId, profile) {
  if (!sessionId || !validProfile(profile) || profile === "default") return;
  const map = readSessionProfiles(config);
  if (map[sessionId] === profile) return;
  map[sessionId] = profile;
  mkdirSync(path.dirname(mapFile(config)), { recursive: true });
  writeFileSync(mapFile(config), JSON.stringify(map));
}

export function forgetSessionProfile(config, sessionId) {
  const map = readSessionProfiles(config);
  if (!Object.hasOwn(map, sessionId)) return;
  delete map[sessionId];
  writeFileSync(mapFile(config), JSON.stringify(map));
}

async function dashboard(config, method, requestPath, body) {
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token) return { status: 0, data: null };
  try {
    const headers = { Accept: "application/json", "X-Hermes-Session-Token": token };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(config.hermesWebappUrl + requestPath, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(method === "POST" && requestPath === "/api/profiles" ? 60000 : 15000),
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: response.status, data };
  } catch {
    return { status: 502, data: { error: "hermes_unreachable" } };
  }
}

export { dashboard as profileDashboard };

async function probeProfile(config, profile, key) {
  try {
    const response = await fetch(config.hermesBaseUrl + "/p/" + encodeURIComponent(profile) + "/api/sessions?limit=1", {
      headers: { Accept: "application/json", Authorization: "Bearer " + key },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    return response.status;
  } catch {
    return 502;
  }
}

async function loadProfileKey(config, profile) {
  const revealed = await dashboard(config, "POST", "/api/env/reveal", { key: "API_SERVER_KEY", profile });
  if (revealed.status === 200 && typeof revealed.data?.value === "string" && revealed.data.value.length >= 16) {
    const status = await probeProfile(config, profile, revealed.data.value);
    if (status === 200) return { ok: true, key: revealed.data.value };
    if (status !== 401) return { ok: false, status, error: "profile_unavailable" };
    return { ok: false, status: 502, error: "profile_key_rejected" };
  } else if (revealed.status === 429) {
    return { ok: false, status: 429, error: "profile_key_busy" };
  } else if (revealed.status !== 404 && revealed.status !== 200) {
    return { ok: false, status: revealed.status || 502, error: "profile_key_unavailable" };
  }
  const generated = randomBytes(32).toString("hex");
  const saved = await dashboard(config, "PUT", "/api/env?profile=" + encodeURIComponent(profile), {
    key: "API_SERVER_KEY",
    value: generated,
    profile,
  });
  if (saved.status !== 200) return { ok: false, status: saved.status || 502, error: "profile_key_unavailable" };
  const status = await probeProfile(config, profile, generated);
  if (status !== 200) return { ok: false, status, error: "profile_not_provisioned" };
  return { ok: true, key: generated };
}

export async function ensureProfileKey(config, profile) {
  if (!profile || profile === "default") return { ok: true, key: config.hermesApiKey || "" };
  if (!validProfile(profile)) return { ok: false, status: 400, error: "invalid_profile" };
  if (keyCache.has(profile)) return { ok: true, key: keyCache.get(profile) };
  if (inflight.has(profile)) return inflight.get(profile);
  const pending = loadProfileKey(config, profile).then((result) => {
    inflight.delete(profile);
    if (result.ok) keyCache.set(profile, result.key);
    return result;
  }, (error) => {
    inflight.delete(profile);
    throw error;
  });
  inflight.set(profile, pending);
  return pending;
}

export function forgetProfileKey(profile) {
  keyCache.delete(profile);
}

export function cachedProfileNames() {
  return [...keyCache.keys()];
}

export function forgetDeletedProfile(config, profile, before) {
  const map = readSessionProfiles(config);
  const removed = [];
  for (const [id, owner] of Object.entries(map)) {
    if (owner === profile && before.get(id) === profile) {
      delete map[id];
      removed.push(id);
    }
  }
  if (removed.length) writeFileSync(mapFile(config), JSON.stringify(map));
  forgetProfileKey(profile);
  return removed;
}

export function cachedProfileKeys() {
  return [...keyCache.values()];
}

export async function scopedHermes(config) {
  const profile = currentProfile();
  if (!profile || profile === "default") return { ok: true, config, profile: "default" };
  const key = await ensureProfileKey(config, profile);
  if (!key.ok) return key;
  return {
    ok: true,
    profile,
    config: {
      ...config,
      hermesBaseUrl: String(config.hermesBaseUrl || "").replace(/\/+$/, "") + "/p/" + encodeURIComponent(profile),
      hermesApiKey: key.key,
    },
  };
}
