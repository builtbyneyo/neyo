import { createStreamRedactor, currentSecretList, redactSecrets, secretList } from "./redact.mjs";

const BINARY_TYPE = /^(image\/|audio\/|video\/|font\/|application\/pdf|application\/octet-stream)/i;

// Single response choke point: redacts configured secrets from every text, JSON,
// export, and SSE stream response, including secrets split across streamed chunks.
export function guardResponse(res, config) {
  let secrets = secretList(config);
  if (!secrets.length && !config?.hermesWebappUrl) return;
  const refresh = () => (secrets = currentSecretList(secrets));
  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  let binary = false;
  let isSse = false;
  let redactor = null;

  function inspectType(headers) {
    if (!headers || typeof headers !== "object") return;
    const entries = Array.isArray(headers) ? [] : Object.entries(headers);
    for (const [k, v] of entries) {
      if (k.toLowerCase() === "content-type") {
        const val = String(v || "");
        binary = BINARY_TYPE.test(val);
        isSse = /^text\/event-stream/i.test(val);
      }
    }
  }

  function stripLength(headers) {
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) return headers;
    const out = {};
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() !== "content-length") out[k] = v;
    }
    return out;
  }

  res.writeHead = (statusCode, statusMessage, headers) => {
    refresh();
    const hdrs = typeof statusMessage === "object" ? statusMessage : headers;
    inspectType(hdrs);
    if (!binary && hdrs && (secrets.length || config?.hermesWebappUrl)) {
      const cleaned = stripLength(hdrs);
      return typeof statusMessage === "object"
        ? origWriteHead(statusCode, cleaned)
        : origWriteHead(statusCode, statusMessage, cleaned);
    }
    return typeof statusMessage === "object"
      ? origWriteHead(statusCode, statusMessage)
      : origWriteHead(statusCode, statusMessage, headers);
  };

  res.write = (chunk, encoding, cb) => {
    if (binary || chunk == null) return origWrite(chunk, encoding, cb);
    if (!secrets.length) refresh();
    if (!secrets.length && !redactor) return origWrite(chunk, encoding, cb);
    if (!redactor) redactor = createStreamRedactor(secrets, refresh);
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    const out = redactor.push("http", text);
    if (!out) {
      if (typeof encoding === "function") encoding();
      else if (typeof cb === "function") cb();
      return true;
    }
    return origWrite(out, "utf8", typeof encoding === "function" ? encoding : cb);
  };

  res.end = (chunk, encoding, cb) => {
    if (binary) return origEnd(chunk, encoding, cb);
    if (redactor) {
      let tail = "";
      if (chunk != null && typeof chunk !== "function") {
        const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
        tail += redactor.push("http", text);
      }
      for (const item of redactor.flushAll()) tail += item.text;
      const doneCb = typeof chunk === "function" ? chunk : typeof encoding === "function" ? encoding : cb;
      if (tail) return origEnd(tail, "utf8", doneCb);
      return origEnd(doneCb);
    }
    refresh();
    if (chunk != null && typeof chunk !== "function") {
      if (!secrets.length) return origEnd(chunk, encoding, cb);
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      const safe = redactSecrets(secrets, text);
      if (res.headersSent === false && res.hasHeader("content-length")) {
        res.setHeader("content-length", Buffer.byteLength(safe, "utf8"));
      }
      return origEnd(safe, "utf8", typeof encoding === "function" ? encoding : cb);
    }
    return origEnd(chunk, encoding, cb);
  };
}
