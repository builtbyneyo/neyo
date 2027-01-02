import { cachedProfileKeys, scopedHermes } from "./profile-scope.mjs";
import { readFileSync } from "node:fs";
import { publicResponse, rowsOf, translateBody, upstreamPath } from "./branch-state.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
export const TURN_ID = /^[A-Za-z0-9_-]{8,80}$/;
export const RUN_ID = /^run_[A-Za-z0-9]{1,80}$/;
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\/@+-]{0,199}$/;
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"];

// Appended to the system prompt for default-assistant turns so replies read conversationally.
export const DEFAULT_TONE =
  "Conversation style: reply like a thoughtful, friendly person in a chat. Be clear and direct, " +
  "use plain language, match the length to the question, and skip stiff boilerplate, filler openings, " +
  "and unnecessary disclaimers. Use lists or code only when they genuinely help.";

export function supportedVersions() {
  try {
    const data = JSON.parse(readFileSync(path.join(rootDir, "supported-hermes.json"), "utf8"));
    return Array.isArray(data.supported) ? data.supported.map(String) : [];
  } catch {
    return [];
  }
}

export function hermesHeaders(config, extra = {}) {
  const headers = { Accept: "application/json", ...extra };
  if (config.hermesApiKey) headers.Authorization = "Bearer " + config.hermesApiKey;
  return headers;
}

export function redact(config, text) {
  let out = String(text);
  const keys = [config.hermesApiKey, ...cachedProfileKeys()].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const key of keys) out = out.split(key).join("[redacted]");
  return out;
}

export async function hermesJson(config, method, requestPath, body, timeoutMs = 20000, raw = false) {
  const scoped = await scopedHermes(config);
  if (!scoped.ok) return { status: scoped.status || 502, data: { error: scoped.error || "profile_unavailable" } };
  config = scoped.config;
  try {
    const response = await fetch(config.hermesBaseUrl + (raw ? requestPath : upstreamPath(config, requestPath)), {
      method,
      headers: hermesHeaders(config, body === undefined ? {} : { "Content-Type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(raw ? body : translateBody(config, body)),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = redact(config, await response.text());
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!raw) {
      data = publicResponse(config, requestPath, data);
    }
    return { status: response.status, data };
  } catch (error) {
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    return { status: timedOut ? 504 : 502, data: { error: timedOut ? "timeout" : "hermes_unreachable" } };
  }
}

export function versionState(health, supported = supportedVersions()) {
  const list = supported.join(", ");
  if (!health || typeof health !== "object") {
    return { version: null, supported: false, message: "Hermes did not report a version. Neyo supports Hermes " + list + "." };
  }
  const version = typeof health.version === "string" ? health.version.trim() : "";
  if (!version) {
    return { version: null, supported: false, message: "Hermes did not report a version. Neyo supports Hermes " + list + "." };
  }
  if (!/^\d+\.\d+(\.\d+)?([-+][A-Za-z0-9.]+)?$/.test(version)) {
    return { version: version.slice(0, 40), supported: false, message: "Hermes reported an unrecognized version. Neyo supports Hermes " + list + "." };
  }
  if (!supported.includes(version)) {
    return { version, supported: false, message: "Hermes " + version + " is not supported. Neyo supports Hermes " + list + "." };
  }
  return { version, supported: true, message: "" };
}

export async function hermesStatus(config) {
  const health = await hermesJson(config, "GET", "/v1/health", undefined, 8000);
  const supportedList = supportedVersions();
  if (health.status === 401 || health.status === 403) {
    return { reachable: true, authorized: false, version: null, supported: false, supportedVersions: supportedList,
      message: "Hermes rejected the key configured on the Neyo server." };
  }
  if (health.status !== 200 || health.data?.status !== "ok") {
    return { reachable: false, authorized: false, version: null, supported: false, supportedVersions: supportedList,
      message: "Hermes is unavailable. Check that Hermes is running, then retry." };
  }
  const state = versionState(health.data, supportedList);
  // /v1/health does not require the key, so a rejected key is only visible on an authenticated route.
  const auth = await hermesJson(config, "GET", "/api/sessions?limit=1", undefined, 8000);
  if (auth.status === 401 || auth.status === 403) {
    return { reachable: true, authorized: false, version: state.version, supported: false, supportedVersions: supportedList,
      message: "Hermes rejected the key configured on the Neyo server." };
  }
  const caps = await hermesJson(config, "GET", "/v1/capabilities", undefined, 8000);
  const features = caps.status === 200 && caps.data?.features && typeof caps.data.features === "object" ? caps.data.features : {};
  const capabilities = {};
  for (const [name, value] of Object.entries(features)) if (typeof value === "boolean") capabilities[name] = value;
  return { reachable: true, authorized: true, ...state, supportedVersions: supportedList, capabilities };
}

// Single trim-aware accessor for session message history (raw: true only for internal trim/fork).
export async function readSessionMessages(config, sessionId, { order = "", raw = false } = {}) {
  const q = order ? "?order=" + encodeURIComponent(order) : "";
  const res = await hermesJson(config, "GET", "/api/sessions/" + encodeURIComponent(sessionId) + "/messages" + q, undefined, 20000, raw);
  return { status: res.status, data: res.data, messages: res.status === 200 ? rowsOf(res.data) : [] };
}
