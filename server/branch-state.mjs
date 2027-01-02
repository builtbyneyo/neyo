import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

function file(config) { return path.join(config.dataDir || "data", "neyo-branches.json"); }

export function readBranches(config) {
  try {
    const data = JSON.parse(readFileSync(file(config), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid branch state");
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}
export function branchState(config, id) {
  const all = readBranches(config);
  return Object.hasOwn(all, String(id)) ? all[String(id)] : null;
}
export function setBranchState(config, id, value) {
  const all = readBranches(config);
  if (value) all[String(id)] = value;
  else delete all[String(id)];
  const f = file(config);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f + ".writing", JSON.stringify(all), { mode: 0o600 });
  renameSync(f + ".writing", f);
}
export function pendingBranch(config, id) {
  const s = branchState(config, id);
  return s && !s.replacement ? s : null;
}
export function upstreamId(config, id) {
  if (id === undefined || id === null) return id;
  return branchState(config, id)?.replacement || id;
}
export function upstreamMessageId(config, sessionId, messageId) {
  const map = branchState(config, sessionId)?.messageMap;
  if (!map || messageId === undefined || messageId === null) return messageId;
  return Object.hasOwn(map, String(messageId)) ? map[String(messageId)] : messageId;
}
export function upstreamPath(config, p) {
  return String(p).replace(/(\/api\/sessions\/)([^/?#]+)/, (whole, prefix, encoded) => {
    let id = encoded;
    try { id = decodeURIComponent(encoded); } catch {}
    const replacement = branchState(config, id)?.replacement;
    return replacement ? prefix + encodeURIComponent(replacement) : whole;
  });
}
export function rowsOf(data) {
  return Array.isArray(data?.data) ? data.data : Array.isArray(data?.messages) ? data.messages : Array.isArray(data) ? data : [];
}
export function visibleRows(config, id, rows) {
  const s = pendingBranch(config, id);
  if (!s) return rows;
  const kept = new Set(s.kept.map(Number));
  return rows.filter((m) => m && kept.has(Number(m.id)));
}

export function publicData(config, value) {
  const all = readBranches(config);
  if (!Object.keys(all).length || value === null || value === undefined) return value;
  const reverse = new Map();
  for (const [id, s] of Object.entries(all)) if (s.replacement) reverse.set(s.replacement, id);
  const mapId = (v) => typeof v === "string" && reverse.has(v) ? reverse.get(v) : v;

  function walk(v) {
    if (Array.isArray(v)) {
      return v.filter((x) => {
        if (!x || typeof x !== "object" || x.role) return true;
        const id = x.session_id || x.id;
        return !(typeof id === "string" && Object.hasOwn(all, id) && all[id].replacement);
      }).map(walk);
    }
    if (!v || typeof v !== "object") return v;
    const out = { ...v };
    for (const k of ["session_id", "parent_session_id", "branched_session_id", "stored_session_id"]) {
      if (typeof out[k] === "string") out[k] = mapId(out[k]);
    }
    if (typeof v.role === "string") return out;
    if (typeof v.id === "string") out.id = mapId(v.id);
    const sid = typeof out.session_id === "string" ? out.session_id : typeof out.id === "string" ? out.id : null;
    for (const [k, child] of Object.entries(out)) {
      if (!child || typeof child !== "object") continue;
      if (["content", "tool_calls", "model_config", "display_metadata"].includes(k)) continue;
      out[k] = walk(child);
      if (sid && Array.isArray(out[k]) && (k === "messages" || (k === "data" && child.every((m) => m && typeof m.role === "string")))) {
        out[k] = visibleRows(config, sid, out[k]);
      }
    }
    if (sid && Object.hasOwn(all, sid) && typeof v.id === "string") {
      const s = all[sid];
      if (!s.replacement) {
        if ("message_count" in out) out.message_count = s.kept.length;
        if ("preview" in out) out.preview = s.preview;
        if ("last_message" in out) delete out.last_message;
      } else if (s.parent) {
        out.parent_session_id = mapId(s.parent);
      }
    }
    return out;
  }
  return walk(value);
}

export function publicResponse(config, requestPath, data) {
  const out = publicData(config, data);
  const m = String(requestPath).match(/^\/api\/sessions\/([^/?#]+)\/(messages|export)(?:\?|$)/);
  if (!m || !out || typeof out !== "object") return out;
  const id = decodeURIComponent(m[1]);
  if (!pendingBranch(config, id)) return out;
  if (Array.isArray(out)) return visibleRows(config, id, out);
  const result = { ...out };
  for (const k of ["data", "messages", "session"]) {
    if (Array.isArray(result[k])) result[k] = visibleRows(config, id, result[k]);
  }
  if (result.pagination && typeof result.pagination === "object" && Array.isArray(result.data)) {
    result.pagination = { ...result.pagination, returned: result.data.length };
  }
  return result;
}

export function translateBody(config, body) {
  if (!body || typeof body !== "object") return body;
  const out = { ...body };
  if (typeof out.session_id === "string") out.session_id = upstreamId(config, out.session_id);
  if (Array.isArray(out.session_ids)) out.session_ids = out.session_ids.map((id) => upstreamId(config, id));
  return out;
}

