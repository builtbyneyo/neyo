import { createHash } from "node:crypto";

function accept(key) {
  return createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}
function encodeText(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const head = Buffer.alloc(4);
  head[0] = 0x81; head[1] = 126; head.writeUInt16BE(payload.length, 2);
  return Buffer.concat([head, payload]);
}
function decodeFrames(buffer) {
  const messages = [];
  let closed = false;
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset] & 0x0f;
    const second = buffer[offset + 1];
    const masked = (second & 0x80) !== 0;
    let len = second & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    let payload = buffer.subarray(pos + maskLen, pos + maskLen + len);
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
    }
    if (opcode === 8) { closed = true; offset = pos + maskLen + len; break; }
    if (opcode === 1) messages.push(payload.toString("utf8"));
    offset = pos + maskLen + len;
  }
  return { messages, rest: buffer.subarray(offset), closed };
}

export function attachMutationSocket(server, sessions, messages, hooks = {}) {
  const sockets = new Set();
  server.on("close", () => { for (const sock of sockets) sock.destroy(); sockets.clear(); });
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = req.headers["sec-websocket-key"];
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept(key) + "\r\n\r\n");
    let buf = Buffer.alloc(0);
    const send = (obj) => socket.write(encodeText(JSON.stringify(obj)));
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const decoded = decodeFrames(buf);
      buf = decoded.rest;
      if (decoded.closed) { try { socket.end(Buffer.from([0x88, 0x00])); } catch {} return; }
      for (const raw of decoded.messages) {
        let msg;
        try { msg = JSON.parse(raw); } catch { continue; }
        const sid = msg.params?.session_id;
        if (msg.method === "session.resume") {
          const extra = hooks.onResume ? hooks.onResume(sid) : {};
          send({ id: msg.id, result: { session_id: sid, revision: 1, execution_generation: 1, ...extra } });
        } else if (msg.method === "prompt.resolve_unknown") {
          if (hooks.onResolveUnknown) hooks.onResolveUnknown(msg.params);
          send({ id: msg.id, result: { ok: true } });
        } else if (msg.method === "session.save") {
          if (hooks.onSave) hooks.onSave(sid);
          send({ id: msg.id, result: { saved: true, path: "sessions/saved/" + sid + ".json" } });
        } else if (msg.method === "session.list") {
          send({ id: msg.id, result: { sessions: [...sessions.values()] } });
        } else if (msg.method === "session.mutate" && msg.params.operation === "import") {
          const item = msg.params.payload?.sessions?.[0];
          const next = item?.id;
          if (!next) { send({ id: msg.id, error: { message: "invalid_params" } }); continue; }
          sessions.set(next, { id: next, title: item.title || "branch" });
          messages.set(next, (item.messages || []).map((row, i) => ({ id: i + 1, ...row })));
          send({ id: msg.id, result: { imported_ids: [next] } });
        } else if (msg.method === "session.mutate") {
          const rows = messages.get(sid) || [];
          if (msg.params.operation === "rewind") {
            const target = Number(msg.params.payload?.target_message_id);
            const idx = rows.findIndex((row) => Number(row.id) === target);
            if (idx < 0) { send({ id: msg.id, error: { message: "not_found" } }); continue; }
            messages.set(sid, rows.slice(0, idx));
            send({ id: msg.id, result: { ok: true } });
          } else if (msg.params.operation === "branch") {
            const through = Number(msg.params.payload?.through_message_id);
            const next = sid + "_branch";
            const kept = rows.filter((row) => Number(row.id) <= through);
            sessions.set(next, { ...(sessions.get(sid) || {}), id: next, title: (sessions.get(sid)?.title || "Chat") + " branch" });
            messages.set(next, kept.map((row) => ({ ...row })));
            send({ id: msg.id, result: { branched_session_id: next } });
          } else {
            send({ id: msg.id, result: { ok: true } });
          }
        } else {
          send({ id: msg.id, result: {} });
        }
      }
    });
  });
}
