import { currentProfile, profileForSession, setRequestProfile, validProfile } from "./profile-scope.mjs";

const exact = (p) => new RegExp("^" + p.replace(/[.*+?^{}()|[\]\\]/g, "\\$&") + "$");
// Every chat-related route declares how its bot is resolved. Unregistered routes never reach a handler.
export const routeScopes = [
  ...[
    "/api/chat/search", "/api/chat/sessions", "/api/chat/sessions/empty", "/api/chat/sessions/empty/count",
    "/api/chat/sessions/bulk-delete", "/api/chat/default-model", "/api/chat/attachments/activity",
    "/api/speech/status", "/api/speech/transcribe", "/api/speech/speak",
    "/hermes/api/sessions", "/hermes/api/model/options", "/hermes/v1/models", "/hermes/v1/health", "/hermes/v1/capabilities",
  ].map((p) => [p, "profile"]),
  ["/api/chat", "body"],
  ["/api/chat/stop", "stop"],
  ["/api/chat/turn", "turn"],
  ["/api/chat/events", "turn"],
  ["/api/chat/attachments", "attachment"],
  [/\/api\/chat\/attachments\/[^/]+$/, "attachment"],
  [/\/api\/chat\/sessions\/([^/]+)(?:\/(?:model|turn|branch|rewind|save|export|attachments|controls|approvals\/[^/]+|controls\/[^/]+))?$/, "session"],
  [/\/hermes\/api\/sessions\/([^/]+)(?:\/(?:messages|chat))?$/, "session"],
  ["/api/hermes/status", "global"],
  ["/api/version", "global"],
  ["/api/sidebar", "global"],
  ["/api/bots", "global"],
  [/\/api\/bots\/([^/]+)\/(?:memory|routines|skills|tools)(?:\/[^/]+){0,3}$/, "bot"],
  [/\/api\/bots\/([^/]+)(?:\/(?:sessions|soul))?$/, "bot"],
].map(([p, kind]) => [typeof p === "string" ? exact(p) : new RegExp("^" + p.source), kind]);

export function managedPath(p) {
  return p === "/api/chat" || p.startsWith("/api/chat/") || p.startsWith("/api/hermes/") || p.startsWith("/api/speech/") || p.startsWith("/hermes/")
    || p === "/api/bots" || p.startsWith("/api/bots/");
}

export function routeScope(p) {
  for (const [pattern, kind] of routeScopes) {
    const match = p.match(pattern);
    if (match) return { pattern, kind, match };
  }
  return null;
}

export function turnProfile(config, turn) {
  return turn?.profile || profileForSession(config, turn?.sessionId);
}

export function scopeRequest(req, config, store, url) {
  const p = url.pathname;
  if (!managedPath(p)) return null;
  const route = routeScope(p);
  if (!route) {
    if (p.startsWith("/hermes/")) return { status: 403, error: "route_not_allowed" };
    return { status: 404, error: "not_found" };
  }
  const values = url.searchParams.getAll("profile");
  const requested = values[0] || "";
  if (values.length > 1 || (values.length === 1 && !validProfile(requested))) return { status: 400, error: "invalid_profile" };
  let owner = null;
  if (route.kind === "session" || route.kind === "bot") {
    let id;
    try { id = decodeURIComponent(route.match[1]); } catch { return { status: 400, error: "invalid_session_id" }; }
    owner = route.kind === "bot" ? (validProfile(id) ? id : null) : profileForSession(config, id);
  } else if (route.kind === "attachment") {
    const session = url.searchParams.get("sessionId") || url.searchParams.get("scope") || String(req.headers["x-session-id"] || "");
    const mapped = profileForSession(config, session);
    if (mapped !== "default") owner = mapped;
  } else if (route.kind === "turn") {
    const turnId = url.searchParams.get("turnId");
    const turn = turnId ? store.turns.get(turnId) : null;
    if (turn) owner = turnProfile(config, turn);
    else if (!turnId && url.searchParams.get("sessionId")) owner = profileForSession(config, url.searchParams.get("sessionId"));
  }
  if (owner && requested && owner !== requested) return { status: 409, error: "profile_mismatch" };
  setRequestProfile(owner || (route.kind === "global" ? "default" : requested) || "default");
  return null;
}

export function belongsToCurrent(config, row) {
  const id = String(row?.session_id || row?.id || "");
  const owner = profileForSession(config, id);
  // Unmapped sessions reached through a profile's own connection belong to that connection's profile.
  return owner === "default" || owner === currentProfile();
}
