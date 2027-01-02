import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { localUser } from "./sidebar.mjs";
import { discoverHermesWebapp } from "./hermes-local.mjs";
import { listHermesProfiles } from "./bots.mjs";
import { handleBotRoutes } from "./bots.mjs";
import { handleMemoryRoutes } from "./memory.mjs";
<<<<<<< HEAD
import { currentProfile, rememberSessionProfile, runWithProfileStore, scopedHermes } from "./profile-scope.mjs";
import { scopeRequest } from "./request-scope.mjs";
=======
import { handleAutomationRoutes } from "./automation.mjs";
import { profileForSession, runWithProfileStore, scopedHermes, setRequestProfile, validProfile } from "./profile-scope.mjs";
>>>>>>> 8318811 (Add per-bot routines, skills and toolsets)
import { handleApi } from "./routes.mjs";
import { createTurnStore } from "./turns.mjs";
import { attachSettledPersistence } from "./settled-store.mjs";
import { createDefaults } from "./defaults.mjs";
import { createAttachmentStore } from "./attachments.mjs";
import { redactSecrets, secretList } from "./redact.mjs";
import { guardResponse } from "./response-guard.mjs";
import { pendingBranch, publicResponse, upstreamPath as mapBranchPath } from "./branch-state.mjs";
import { applyPendingTrim } from "./branch-trim.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaults = { host: "127.0.0.1", port: 8795, hermesBaseUrl: "http://127.0.0.1:8642", hermesApiKey: "", hermesWebappUrl: "", hermesHome: "", hermesWebappToken: "" };
const maxBodyBytes = 1024 * 1024;
const sessionId = "[A-Za-z0-9_-]{1,200}";

// Only these Hermes routes are reachable from the browser.
const allowlist = [
  ["GET", /^\/v1\/health$/],
  ["GET", /^\/v1\/models$/],
  ["GET", /^\/v1\/capabilities$/],
  ["GET", /^\/api\/model\/options$/],
  ["GET", /^\/api\/sessions$/],
  ["POST", /^\/api\/sessions$/],
  ["GET", new RegExp("^/api/sessions/" + sessionId + "$")],
  ["GET", new RegExp("^/api/sessions/" + sessionId + "/messages$")],
  ["POST", new RegExp("^/api/sessions/" + sessionId + "/chat$")],
];

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

function readJsonFile(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  return JSON.parse(text);
}

export function loadConfig(options = {}) {
  const config = { ...defaults };
  Object.assign(config, readJsonFile(path.join(rootDir, "config.example.json")));
  Object.assign(config, readJsonFile(path.join(rootDir, "config.json")));
  const env = process.env;
  if (env.NEYO_HOST) config.host = env.NEYO_HOST;
  if (env.NEYO_PORT) config.port = Number(env.NEYO_PORT);
  if (env.HERMES_BASE_URL) config.hermesBaseUrl = env.HERMES_BASE_URL;
  if (env.HERMES_API_KEY) config.hermesApiKey = env.HERMES_API_KEY;
  if (env.HERMES_WEBAPP_URL) config.hermesWebappUrl = env.HERMES_WEBAPP_URL;
  if (env.HERMES_HOME) config.hermesHome = env.HERMES_HOME;
  if (env.HERMES_WEBAPP_TOKEN) config.hermesWebappToken = env.HERMES_WEBAPP_TOKEN;
  for (const key of ["host", "port", "hermesBaseUrl", "hermesApiKey", "hermesWebappUrl", "hermesHome", "hermesWebappToken", "upstreamTimeoutMs", "userLabel"]) {
    if (options[key] !== undefined) config[key] = options[key];
  }
  config.port = Number(config.port);
  config.hermesBaseUrl = String(config.hermesBaseUrl).replace(/\/+$/, "");
  config.hermesApiKey = String(config.hermesApiKey || "");
  config.hermesWebappUrl = String(config.hermesWebappUrl || "").replace(/\/+$/, "");
  config.hermesHome = String(config.hermesHome || "");
  config.hermesWebappToken = String(config.hermesWebappToken || "");
  config.upstreamTimeoutMs = Number(config.upstreamTimeoutMs) || 300000;
  config.publicDir = path.join(rootDir, "public");
  return config;
}

function send(res, status, type, body) {
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; media-src 'self' data: blob:; font-src 'self'; script-src 'self'; frame-ancestors 'none'",
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function proxy(req, res, config, rawPath, search) {
  // Reject anything that could change the path after decoding or normalization.
  if (/%2f|%5c|%2e/i.test(rawPath) || rawPath.includes("\\") || rawPath.split("/").includes("..")) {
    return sendJson(res, 403, { error: "route_not_allowed" });
  }
  const upstreamPath = rawPath.slice("/hermes".length);
  if (!allowlist.some(([method, pattern]) => method === req.method && pattern.test(upstreamPath))) {
    return sendJson(res, 403, { error: "route_not_allowed" });
  }
  const body = await readBody(req);
  if (body === null) return sendJson(res, 413, { error: "body_too_large" });
  const chat = upstreamPath.match(/^\/api\/sessions\/([^/]+)\/chat$/);
  if (chat && req.method === "POST" && pendingBranch(config, chat[1])) {
    try {
      const parsed = JSON.parse(body.toString("utf8"));
      if (!parsed || typeof parsed.message !== "string" || !parsed.message.trim()) return sendJson(res, 400, { error: "invalid_body" });
    } catch { return sendJson(res, 400, { error: "invalid_body" }); }
    const trim = await applyPendingTrim(config, chat[1]);
    if (!trim.ok) return sendJson(res, 502, { error: "branch_trim_failed" });
  }

  const scoped = await scopedHermes(config);
  if (!scoped.ok) return sendJson(res, scoped.status || 502, { error: scoped.error || "profile_unavailable" });
  const upstreamConfig = scoped.config;
  const headers = { Accept: "application/json" };
  if (upstreamConfig.hermesApiKey) headers.Authorization = "Bearer " + upstreamConfig.hermesApiKey;
  if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
  const hasBody = req.method !== "GET" && body.length > 0;

  let status;
  let type;
  let text;
  const forward = new URLSearchParams(search);
  forward.delete("profile");
  const forwarded = forward.toString() ? "?" + forward.toString() : "";
  try {
    const upstream = await fetch(upstreamConfig.hermesBaseUrl + mapBranchPath(config, upstreamPath) + (new URLSearchParams(search).has("profile") ? forwarded : search), {
      method: req.method,
      headers,
      body: hasBody ? body : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(config.upstreamTimeoutMs),
    });
    status = upstream.status;
    type = upstream.headers.get("content-type") || "application/json; charset=utf-8";
    text = await upstream.text();
  } catch (error) {
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    return sendJson(res, timedOut ? 504 : 502, { error: timedOut ? "timeout" : "hermes_unreachable" });
  }
  text = redactSecrets(secretList(config), text);
  try {
    const parsed = JSON.parse(text);
    if (req.method === "POST" && upstreamPath === "/api/sessions" && status >= 200 && status < 300) {
      const id = parsed?.session?.id || parsed?.session_id || parsed?.id;
      if (id) rememberSessionProfile(config, id, currentProfile());
    }
    const safe = publicResponse(config, upstreamPath, parsed);
    const rewritten = JSON.stringify(safe);
    if (rewritten !== JSON.stringify(parsed)) text = rewritten;
  } catch (error) {
    if (!(error instanceof SyntaxError)) return sendJson(res, 500, { error: "branch_state_unavailable" });
  }
  send(res, status, type, text);
}

async function serveStatic(req, res, config, rawPath) {
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method_not_allowed" });
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return sendJson(res, 404, { error: "not_found" });
  }
  if (pathname === "/") pathname = "/index.html";
  const file = path.resolve(config.publicDir, "." + path.posix.normalize(pathname));
  const type = contentTypes[path.extname(file).toLowerCase()];
  if (!type || !file.startsWith(config.publicDir + path.sep) || pathname.includes("\\") || pathname.includes("\0")) {
    return sendJson(res, 404, { error: "not_found" });
  }
  let data;
  try {
    data = await readFile(file);
  } catch {
    return sendJson(res, 404, { error: "not_found" });
  }
  send(res, 200, type, req.method === "HEAD" ? Buffer.alloc(0) : data);
}

export function createNeyoServer(options = {}) {
  const config = loadConfig(options);
  config.dataDir = options.dataDir || path.join(rootDir, "data");
  const turns = createTurnStore();
  attachSettledPersistence(turns, config);
  turns.defaults = createDefaults(options.dataDir || path.join(rootDir, "data"));
  turns.attachments = createAttachmentStore(config.dataDir);
  const server = createServer((req, res) => runWithProfileStore(() => {
    guardResponse(res, config);
    const url = new URL(req.url || "/", "http://localhost");
    const rejected = scopeRequest(req, config, turns, url);
    if (rejected) {
      sendJson(res, rejected.status, { error: rejected.error });
      return;
    }
    let work;
    if (url.pathname === "/api/version") {
      work = Promise.resolve(req.method === "GET"
        ? sendJson(res, 200, { version: String(readJsonFile(path.join(config.publicDir, "..", "package.json")).version || "") })
        : sendJson(res, 405, { error: "method_not_allowed" }));
    } else if (url.pathname === "/api/sidebar") {
      work = Promise.resolve(req.method === "GET"
        ? listHermesProfiles(config).then((listed) => sendJson(res, 200, { user: localUser(config), bots: listed.status === 200 ? listed.data.bots : [], botsError: listed.status !== 200 }))
        : sendJson(res, 405, { error: "method_not_allowed" }));
    } else if (url.pathname === "/api/bots" || url.pathname.startsWith("/api/bots/")) {
      work = (async () => {
        const handled = await handleAutomationRoutes(req, res, config, url, sendJson) || await handleMemoryRoutes(req, res, config, url, sendJson) || await handleBotRoutes(req, res, config, url, sendJson);
        if (!handled) sendJson(res, 404, { error: "not_found" });
      })();
    } else if (url.pathname.startsWith("/api/hermes/") || url.pathname.startsWith("/api/chat") || url.pathname.startsWith("/api/speech/")) {
      work = handleApi(req, res, config, turns, url);
    } else if (url.pathname === "/hermes" || url.pathname.startsWith("/hermes/")) {
      work = proxy(req, res, config, url.pathname, url.search);
    } else {
      work = serveStatic(req, res, config, url.pathname);
    }
    work.catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
      else res.end();
    });
  }));
  const baseClose = server.close.bind(server);
  server.close = (cb) => {
    server.closeAllConnections?.();
    return baseClose(cb);
  };
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const config = discoverHermesWebapp(loadConfig());
  createNeyoServer({ hermesHome: config.hermesHome, hermesWebappUrl: config.hermesWebappUrl }).listen(config.port, config.host, () => {
    console.log("Neyo listening at http://" + config.host + ":" + config.port);
  });
}
