import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { hermesHome } from "./sidebar.mjs";

function scalar(value) {
  const text = String(value || "").replace(/\s+#.*$/, "").trim();
  return text.replace(/^(['"])(.*)\1$/, "$2");
}

function webappSettings(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const out = {};
  const start = lines.findIndex((line) => /^webapp\s*:/.test(line));
  if (start < 0) return out;
  const inline = lines[start].replace(/^webapp\s*:/, "").trim();
  if (inline) {
    const flow = inline.replace(/\s+#.*$/, "");
    if (flow.startsWith("{") && flow.endsWith("}")) {
      for (const part of flow.slice(1, -1).split(",")) {
        const i = part.indexOf(":");
        if (i > 0) out[scalar(part.slice(0, i))] = scalar(part.slice(i + 1));
      }
    }
    return out;
  }
  let indent = -1;
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) break;
    const level = line.length - line.trimStart().length;
    if (indent < 0) indent = level;
    if (level !== indent) continue;
    const m = line.trim().match(/^([A-Za-z_]+)\s*:\s*(.*)$/);
    if (m) out[m[1]] = scalar(m[2]);
  }
  return out;
}

// Main-process discovery: the preview and a normal local start need no key entry.
export function discoverHermesWebapp(config) {
  let base;
  try { base = new URL(config.hermesBaseUrl); } catch { return config; }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) return config;
  const explicitHome = Boolean(config.hermesHome || process.env.HERMES_HOME);
  if (!explicitHome && base.port !== "8642") return config;
  const home = config.hermesHome || hermesHome(config);
  if (!existsSync(path.join(home, "webapp", "session-token"))) return config;
  let settings = {};
  try {
    settings = webappSettings(readFileSync(path.join(home, "config.yaml"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!config.hermesHome) config.hermesHome = home;
  if (config.hermesWebappUrl) return config;
  if (!["true", "yes", "on", "1"].includes(String(settings.enabled || "").toLowerCase())) return config;
  const port = settings.port ? Number(settings.port) : 9120;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return config;
  const host = settings.host === "::1" ? "[::1]" : "127.0.0.1";
  config.hermesWebappUrl = "http://" + host + ":" + port;
  return config;
}
