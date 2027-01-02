import { MAX_PENDING_PER_CLIENT, MAX_UPLOAD_BYTES, validAttachmentId, validScope } from "./attachments.mjs";
import { currentProfile, profileForSession, setRequestProfile } from "./profile-scope.mjs";

const FRAMING_ALLOWANCE = 64 * 1024;

function readBoundedBody(req, limit) {
  const declared = Number(req.headers["content-length"] || 0);
  if (declared > limit) {
    req.resume();
    return Promise.resolve({ error: 413 });
  }
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        req.resume();
        done({ error: 413 });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => done({ buffer: Buffer.concat(chunks) }));
    req.on("error", () => done({ error: 400 }));
  });
}

function parseMultipart(buffer, contentType) {
  const match = String(contentType || "").match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) return null;
  const boundary = Buffer.from("--" + (match[1] || match[2]));
  const start = buffer.indexOf(boundary);
  if (start < 0) return null;
  let offset = start + boundary.length;
  const fields = {};
  let file = null;
  while (offset < buffer.length) {
    if (buffer[offset] === 0x2d && buffer[offset + 1] === 0x2d) break;
    if (buffer[offset] === 0x0d && buffer[offset + 1] === 0x0a) offset += 2;
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), offset);
    if (headerEnd < 0) break;
    const headerText = buffer.subarray(offset, headerEnd).toString("utf8");
    const bodyStart = headerEnd + 4;
    const nextBoundary = buffer.indexOf(boundary, bodyStart);
    if (nextBoundary < 0) break;
    let bodyEnd = nextBoundary;
    if (bodyEnd >= 2 && buffer[bodyEnd - 2] === 0x0d && buffer[bodyEnd - 1] === 0x0a) bodyEnd -= 2;
    const partBody = buffer.subarray(bodyStart, bodyEnd);
    const nameMatch = headerText.match(/name="([^"]+)"/i);
    const fileMatch = headerText.match(/filename="([^"]*)"/i);
    const typeMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);
    if (nameMatch) {
      if (fileMatch) {
        file = {
          field: nameMatch[1],
          filename: fileMatch[1],
          mime: typeMatch ? typeMatch[1].trim() : "",
          bytes: partBody,
        };
      } else {
        fields[nameMatch[1]] = partBody.toString("utf8").trim();
      }
    }
    offset = nextBoundary + boundary.length;
  }
  return { fields, file };
}

function safeDispositionName(name) {
  return String(name || "attachment").replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 100) || "attachment";
}

export async function handleAttachRoutes(req, res, config, store, url, helpers) {
  const { json, query } = helpers;
  const p = url.pathname;
  const header = req.headers["x-neyo-client"];
  const client = typeof header === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(header)
    ? "client_" + header
    : "ip_" + (req.socket?.remoteAddress || "local");

  if (p === "/api/chat/attachments/activity") {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, [])) return json(res, 400, { error: "invalid_query" }), true;
    const raw = await readBoundedBody(req, 64 * 1024);
    if (raw.error) return json(res, raw.error, { error: "invalid_body" }), true;
    let entries;
    try { entries = JSON.parse(raw.buffer.toString("utf8")).attachments; } catch { entries = null; }
    if (!Array.isArray(entries) || entries.length > MAX_PENDING_PER_CLIENT) return json(res, 400, { error: "invalid_request" }), true;
    return json(res, store.attachments.touch(entries).status, { ok: true }), true;
  }

  if (p === "/api/chat/attachments") {
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, ["sessionId", "scope"])) return json(res, 400, { error: "invalid_query" }), true;
    const ct = String(req.headers["content-type"] || "");
    const isMultipart = ct.toLowerCase().includes("multipart/form-data");
    const raw = await readBoundedBody(req, MAX_UPLOAD_BYTES + (isMultipart ? FRAMING_ALLOWANCE : 0));
    if (raw.error === 413) return json(res, 413, { error: "file_too_large", message: "File exceeds the 10 MB upload limit." }), true;
    if (raw.error) return json(res, 400, { error: "invalid_body", message: "Could not read upload." }), true;

    let scope = url.searchParams.get("sessionId") || url.searchParams.get("scope") || String(req.headers["x-session-id"] || "");
    let filename = "";
    let mime = "";
    let bytes = null;

    if (isMultipart) {
      const parsed = parseMultipart(raw.buffer, ct);
      if (!parsed?.file) return json(res, 400, { error: "missing_file", message: "No file was uploaded." }), true;
      scope = scope || parsed.fields.sessionId || parsed.fields.scope || "";
      filename = parsed.file.filename;
      mime = parsed.file.mime;
      bytes = parsed.file.bytes;
    } else {
      const rawName = String(req.headers["x-filename"] || "attachment");
      try { filename = decodeURIComponent(rawName); } catch { filename = rawName; }
      mime = ct.split(";")[0].trim();
      bytes = raw.buffer;
    }

    const owner = profileForSession(config, scope);
    if (owner !== "default") {
      if (url.searchParams.has("profile") && currentProfile() !== owner) return json(res, 409, { error: "profile_mismatch" }), true;
      setRequestProfile(owner);
    }
    const result = await store.attachments.stage(config, { scope, filename, mime, bytes, client });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message }), true;
    json(res, 201, { attachment: result.attachment });
    return true;
  }

  const listMatch = p.match(/^\/api\/chat\/sessions\/([^/]+)\/attachments$/);
  if (listMatch) {
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;
    if (!query(url, [])) return json(res, 400, { error: "invalid_query" }), true;
    const sessionId = decodeURIComponent(listMatch[1]);
    if (!validScope(sessionId)) return json(res, 400, { error: "invalid_session_id" }), true;
    json(res, 200, { attachments: store.attachments.listForSession(sessionId) });
    return true;
  }

  const itemMatch = p.match(/^\/api\/chat\/attachments\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    if (!validAttachmentId(id)) return json(res, 400, { error: "invalid_attachment" }), true;
    if (!query(url, ["sessionId", "scope"])) return json(res, 400, { error: "invalid_query" }), true;
    const scope = url.searchParams.get("sessionId") || url.searchParams.get("scope") || "";
    if (!validScope(scope)) return json(res, 400, { error: "invalid_scope" }), true;

    if (req.method === "DELETE") {
      const del = store.attachments.removeOne(id, scope);
      json(res, del.status, del.error ? { error: del.error } : { deleted: true });
      return true;
    }
    if (req.method !== "GET") return json(res, 405, { error: "method_not_allowed" }), true;

    const found = store.attachments.getForScope(id, scope);
    if (found.error) return json(res, found.status, { error: found.error }), true;
    const disposition = found.rec.kind === "image"
      ? "inline; filename=\"" + safeDispositionName(found.rec.name) + "\""
      : "attachment; filename=\"" + safeDispositionName(found.rec.name) + "\"";
    res.writeHead(200, {
      "Content-Type": found.rec.mime,
      "Content-Length": found.bytes.length,
      "Content-Disposition": disposition,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    });
    res.end(found.bytes);
    return true;
  }

  return false;
}
