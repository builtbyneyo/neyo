import { existsSync, readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";

// Hermes keeps one directory per bot profile under its home; the API server has no route that lists them.
export function hermesHome(config) {
  if (config.hermesHome) return path.resolve(config.hermesHome);
  if (process.env.HERMES_HOME) return path.resolve(process.env.HERMES_HOME);
  const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "hermes") : "";
  if (local && existsSync(local)) return local;
  return path.join(os.homedir(), ".hermes");
}

function unquote(value) {
  return value.trim().replace(/^["']|["']$/g, "");
}

function titleCase(id) {
  return id.split(/[-_]+/).filter(Boolean).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function profileName(dir, id) {
  let yaml = "";
  try {
    yaml = readFileSync(path.join(dir, "profile.yaml"), "utf8");
  } catch {
    return titleCase(id);
  }
  const botTitle = yaml.match(/hermes-bots:\s*\n\s*title:\s*(.+)/);
  if (botTitle) return unquote(botTitle[1]);
  const description = yaml.match(/^description:\s*(.+)$/m);
  if (description) {
    const text = unquote(description[1]);
    if (text && text.length <= 32 && !/[\\/]/.test(text)) return text;
  }
  return titleCase(id);
}

function previewText(content) {
  let text = typeof content === "string" ? content : "";
  if (text.startsWith("[")) {
    try {
      const parts = JSON.parse(text);
      if (Array.isArray(parts)) text = parts.map((part) => (typeof part === "string" ? part : part?.text || "")).join(" ");
    } catch {
      text = "";
    }
  }
  return text.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
}

function readProfileActivity(dbPath) {
  if (!existsSync(dbPath)) return { preview: "", lastActive: 0 };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const visible = "coalesce(s.archived, 0) = 0";
    const last = db.prepare("select max(coalesce(s.last_activity_at, s.started_at)) as t from sessions s where " + visible).get();
    const message = db.prepare(
      "select m.content as content from messages m join sessions s on s.id = m.session_id " +
      "where m.role in ('user', 'assistant') and length(trim(m.content)) > 0 and " + visible + " order by m.timestamp desc limit 1"
    ).get();
    return { preview: previewText(message?.content), lastActive: Number(last?.t) || 0 };
  } catch {
    return { preview: "", lastActive: 0 };
  } finally {
    db?.close();
  }
}

export function listBots(config) {
  const profilesDir = path.join(hermesHome(config), "profiles");
  let entries = [];
  try {
    entries = readdirSync(profilesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const bots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(profilesDir, entry.name);
    const activity = readProfileActivity(path.join(dir, "state.db"));
    bots.push({ id: entry.name, name: profileName(dir, entry.name), preview: activity.preview, lastActive: activity.lastActive });
  }
  bots.sort((a, b) => b.lastActive - a.lastActive || a.name.localeCompare(b.name));
  return bots.map(({ lastActive, ...bot }) => bot);
}

export function localUser(config) {
  const label = String(config.userLabel || os.userInfo().username || "Local user").trim();
  return label.charAt(0).toUpperCase() + label.slice(1);
}
