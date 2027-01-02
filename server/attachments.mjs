import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { webappConfigured } from "./webapp.mjs";
import { uploadToHermesWebapp } from "./attach-upstream.mjs";
import { createAttachmentIndex } from "./attach-index.mjs";
import { createCarryHelpers } from "./attach-carry.mjs";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_INLINE_TEXT_BYTES = 256 * 1024;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PENDING_PER_CLIENT = 100;
const activity = (r) => r.lastActiveAt || r.createdAt || 0;
const ATT_ID_RE = /^att_[a-f0-9]{24}$/;
const SCOPE_RE = /^(draft_[a-f0-9]{16,32}|[A-Za-z0-9_-]{1,200})$/;

const IMAGE_MIMES = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

const TEXT_MIMES = new Map([
  [".txt", "text/plain"],
  [".md", "text/markdown"],
  [".csv", "text/csv"],
  [".json", "application/json"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".ts", "text/plain"],
  [".py", "text/plain"],
  [".html", "text/html"],
  [".css", "text/css"],
  [".xml", "application/xml"],
  [".yaml", "text/yaml"],
  [".yml", "text/yaml"],
  [".log", "text/plain"],
  [".sql", "text/plain"],
  [".ini", "text/plain"],
  [".toml", "text/plain"],
]);

const MEDIA_MIMES = new Map([
  [".wav", "audio/wav"],
  [".mp3", "audio/mpeg"],
]);

const BLOCKED_EXTS = new Set([
  ".exe", ".dll", ".bat", ".cmd", ".msi", ".com", ".scr", ".vbs", ".ps1",
  ".zip", ".tar", ".gz", ".7z", ".rar", ".svg", ".dmg", ".iso", ".bin",
]);

export function validAttachmentId(id) {
  return typeof id === "string" && ATT_ID_RE.test(id);
}

export function validScope(scope) {
  return typeof scope === "string" && SCOPE_RE.test(scope);
}

export function sanitizeFilename(raw) {
  if (typeof raw !== "string") return "";
  if (raw.includes("\0")) return "";
  const base = raw.split(/[\\/]/).pop() || "";
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/\.+$/, "")
    .trim();
  if (!cleaned) return "attachment";
  return cleaned.slice(0, 120);
}

function sniffImage(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf.subarray(0, 6).toString("ascii").startsWith("GIF8")) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

function sniffPdf(buf) {
  return buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
}

function sniffAudio(buf) {
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") return "audio/wav";
  if (buf.length >= 3 && buf.subarray(0, 3).toString("ascii") === "ID3") return "audio/mpeg";
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return "audio/mpeg";
  return "";
}

function isPlainText(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample);
    return true;
  } catch {
    return false;
  }
}

export function classifyAttachment(name, declaredMime, buf) {
  const ext = path.extname(name).toLowerCase();
  const mime = String(declaredMime || "").split(";")[0].trim().toLowerCase();
  if (BLOCKED_EXTS.has(ext) || mime === "image/svg+xml") {
    return { error: "unsupported_file_type", message: "Unsupported file type: " + (ext || mime || "unknown") + "." };
  }
  const imgMime = sniffImage(buf);
  if (imgMime && (IMAGE_MIMES.has(ext) || mime.startsWith("image/") || !ext)) {
    return { kind: "image", mime: imgMime };
  }
  if (ext === ".pdf" || mime === "application/pdf") {
    if (!sniffPdf(buf)) return { error: "unsupported_file_type", message: "File does not appear to be a valid PDF." };
    return { kind: "pdf", mime: "application/pdf" };
  }
  if (MEDIA_MIMES.has(ext) || mime === "audio/wav" || mime === "audio/mpeg" || mime === "audio/mp3") {
    const audioMime = sniffAudio(buf);
    if (!audioMime) return { error: "unsupported_file_type", message: "Audio file must be a valid WAV or MP3." };
    return { kind: "media", mime: audioMime };
  }
  if (TEXT_MIMES.has(ext) || (mime.startsWith("text/") && mime !== "text/svg+xml") || mime === "application/json") {
    if (!isPlainText(buf)) return { error: "unsupported_file_type", message: "Text attachment must be valid UTF-8 text." };
    return { kind: "text", mime: TEXT_MIMES.get(ext) || (mime.startsWith("text/") ? mime : "text/plain") };
  }
  return {
    error: "unsupported_file_type",
    message: "Unsupported file type. Supported: PNG, JPEG, WEBP, GIF, PDF, WAV, MP3, and plain text/code files.",
  };
}

export function publicAttachment(rec) {
  return {
    id: rec.id,
    name: rec.name,
    mime: rec.mime,
    kind: rec.kind,
    size: rec.size,
    turnId: rec.turnId || null,
    createdAt: rec.createdAt,
  };
}

export function createAttachmentStore(dataDir) {
  const dir = path.join(dataDir, "attachments");
  const indexPath = path.join(dir, "index.json");
  mkdirSync(dir, { recursive: true });

  const { reserved, readIndex, writeIndex } = createAttachmentIndex(dir, indexPath);

  function blobPath(id) {
    if (!validAttachmentId(id)) return "";
    const resolved = path.resolve(dir, id + ".bin");
    const root = path.resolve(dir) + path.sep;
    return resolved.startsWith(root) ? resolved : "";
  }

  function pruneExpired(index) {
    const now = Date.now();
    let changed = false;
    for (const [id, r] of Object.entries(index)) {
      if (!r.turnId && !reserved.has(id) && now - activity(r) > DRAFT_TTL_MS) {
        delete index[id];
        const f = blobPath(id); if (f) try { rmSync(f, { force: true }); } catch {}
        changed = true;
      }
    }
    if (changed) writeIndex(index);
  }
  function atCapacity(index, client) {
    const pending = Object.values(index).filter((r) => !r.turnId && (r.client || "local") === client).length;
    return pending + (inflight.get(client) || 0) >= MAX_PENDING_PER_CLIENT;
  }
  const inflight = new Map();
  const capacityError = () => ({ status: 429, error: "pending_upload_limit", message: "Too many unsent files. Remove some files or wait for unused uploads to expire." });

  function touch(entries) {
    if (!Array.isArray(entries)) return { status: 400, error: "invalid_request" };
    const index = readIndex();
    let changed = false;
    for (const entry of entries.slice(0, MAX_PENDING_PER_CLIENT)) {
      const r = entry && validAttachmentId(entry.id) ? index[entry.id] : null;
      if (!r || r.turnId || (r.scope !== entry.scope && r.sessionId !== entry.scope)) continue;
      r.lastActiveAt = Date.now();
      changed = true;
    }
    if (changed) writeIndex(index);
    return { status: 200 };
  }

  async function stage(config, { scope, filename, mime, bytes, client = "local" }) {
    if (!validScope(scope)) return { status: 400, error: "invalid_scope", message: "Invalid chat scope." };
    if (typeof filename === "string" && filename.includes("\0")) {
      return { status: 400, error: "invalid_filename", message: "Filename contains invalid characters." };
    }
    const name = sanitizeFilename(filename || "attachment");
    if (!name) return { status: 400, error: "invalid_filename", message: "Invalid filename." };
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
      return { status: 400, error: "empty_file", message: "Empty file" };
    }
    if (bytes.length > MAX_UPLOAD_BYTES) {
      return { status: 413, error: "file_too_large", message: "File exceeds the 10 MB upload limit." };
    }
    const classified = classifyAttachment(name, mime, bytes);
    if (classified.error) return { status: 415, error: classified.error, message: classified.message };

    const initial = readIndex();
    pruneExpired(initial);
    if (atCapacity(initial, client)) return capacityError();
    inflight.set(client, (inflight.get(client) || 0) + 1);
    try {
      return await storeUpload(config, { scope, name, bytes, classified, client });
    } finally {
      const remaining = (inflight.get(client) || 1) - 1;
      if (remaining) inflight.set(client, remaining); else inflight.delete(client);
    }
  }

  async function storeUpload(config, { scope, name, bytes, classified, client }) {
    let stagedPath = "";
    if (classified.kind !== "image") {
      if (webappConfigured(config)) {
        const up = await uploadToHermesWebapp(config, name, classified.mime, bytes);
        if (!up.ok) {
          return { status: up.status === 413 ? 413 : 502, error: "upstream_upload_failed", message: up.message || "Could not upload file to Hermes." };
        }
        stagedPath = up.stagedPath;
      } else if (classified.kind === "pdf" || classified.kind === "media") {
        return {
          status: 415,
          error: "unsupported_file_type",
          message: classified.kind.toUpperCase() + " attachments require the Hermes web app upload endpoint, which is not configured.",
        };
      }
    }

    const id = "att_" + randomBytes(12).toString("hex");
    const target = blobPath(id);
    if (!target) return { status: 500, error: "storage_error", message: "Could not store attachment." };
    writeFileSync(target, bytes);

    const record = {
      id,
      scope,

      client,
      sessionId: scope.startsWith("draft_") ? "" : scope,
      name,
      mime: classified.mime,
      kind: classified.kind,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      stagedPath,
      turnId: "",
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    };
    const index = readIndex();
    pruneExpired(index);
    for (const r of Object.values(index)) {
      if (!r.turnId && !reserved.has(r.id) && r.client === client) r.lastActiveAt = record.createdAt;
    }
    index[id] = record;
    writeIndex(index);
    return { status: 201, attachment: publicAttachment(record) };
  }

  function resolveForTurn(ids, { sessionId, draftScope }) {
    if (!Array.isArray(ids) || !ids.length) return { ok: true, items: [] };
    if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      return { ok: false, status: 400, error: "too_many_attachments", message: "You can attach at most 10 files per message." };
    }
    const index = readIndex();
    pruneExpired(index);
    const seen = new Set();
    const items = [];
    for (const rawId of ids) {
      if (!validAttachmentId(rawId) || seen.has(rawId)) {
        return { ok: false, status: 400, error: "invalid_attachment", message: "Invalid attachment identifier." };
      }
      seen.add(rawId);
      const rec = index[rawId];
      if (!rec) return { ok: false, status: 400, error: "invalid_attachment", message: "Attachment not found." };
      const allowed = (sessionId && (rec.sessionId === sessionId || rec.scope === sessionId))
        || (draftScope && rec.scope === draftScope && !rec.sessionId);
      if (!allowed) {
        return { ok: false, status: 403, error: "attachment_scope_mismatch", message: "Attachment belongs to another chat." };
      }
      const file = blobPath(rec.id);
      let bytes;
      try { bytes = readFileSync(file); } catch {
        return { ok: false, status: 400, error: "invalid_attachment", message: "Attachment file is missing." };
      }
      let textContent = "";
      if (rec.kind === "text") {
        textContent = bytes.subarray(0, MAX_INLINE_TEXT_BYTES).toString("utf8");
      }
      items.push({ ...rec, bytes, textContent });
    }
    return { ok: true, items };
  }

  function bindToSession(ids, sessionId, turnId, userOrdinal = null) {
    if (!Array.isArray(ids) || !ids.length || !sessionId) return;
    const index = readIndex();
    let changed = false;
    for (const id of ids) {
      const rec = index[id];
      if (!rec) continue;
      rec.sessionId = sessionId;
      rec.scope = sessionId;
      rec.turnId = turnId || rec.turnId;
      if (typeof userOrdinal === "number") rec.userOrdinal = userOrdinal;
      changed = true;
    }
    if (changed) writeIndex(index);
    for (const id of ids) reserved.delete(id);
  }

  function listForSession(sessionId) {
    if (!validScope(sessionId)) return [];
    const index = readIndex();
    return Object.values(index)
      .filter((r) => r.sessionId === sessionId && r.turnId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(publicAttachment);
  }

  function getForScope(id, scope) {
    if (!validAttachmentId(id) || !validScope(scope)) return { status: 400, error: "invalid_request" };
    const index = readIndex();
    const rec = index[id];
    if (!rec) return { status: 404, error: "not_found" };
    if (rec.sessionId !== scope && rec.scope !== scope) return { status: 403, error: "attachment_scope_mismatch" };
    const file = blobPath(id);
    if (!file) return { status: 404, error: "not_found" };
    try {
      const bytes = readFileSync(file);
      return { status: 200, rec, bytes };
    } catch {
      return { status: 404, error: "not_found" };
    }
  }

  function removeOne(id, scope) {
    if (!validAttachmentId(id) || !validScope(scope)) return { status: 400, error: "invalid_request" };
    const index = readIndex();
    const rec = index[id];
    if (!rec) return { status: 404, error: "not_found" };
    if (rec.sessionId !== scope && rec.scope !== scope) return { status: 403, error: "attachment_scope_mismatch" };
    if (rec.turnId || reserved.has(id)) return { status: 409, error: "attachment_in_use" };
    delete index[id];
    writeIndex(index);
    const file = blobPath(id);
    if (file) try { rmSync(file, { force: true }); } catch {}
    return { status: 200, deleted: true };
  }

  function deleteForSession(sessionId) {
    if (!sessionId) return;
    const index = readIndex();
    let changed = false;
    for (const [id, rec] of Object.entries(index)) {
      if (rec.sessionId === sessionId || rec.scope === sessionId) {
        delete index[id];
        const file = blobPath(id);
        if (file) try { rmSync(file, { force: true }); } catch {}
        changed = true;
      }
    }
    if (changed) writeIndex(index);
  }

  const carry = createCarryHelpers({ rootDir: dir, readIndex, writeIndex, blobPath });
  const origDelete = deleteForSession;
  function deleteWithCarry(sessionId) { carry.clearCarry(sessionId); return origDelete(sessionId); }
  function reserve(ids) { for (const id of ids || []) reserved.add(id); }
  function release(ids) { for (const id of ids || []) reserved.delete(id); }
  function cleanupExpired() { pruneExpired(readIndex()); }

  return { stage, touch, reserve, release, cleanupExpired, resolveForTurn, bindToSession, listForSession, getForScope, removeOne, deleteForSession: deleteWithCarry, ...carry };
}
