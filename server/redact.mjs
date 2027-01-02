import { readWebappToken } from "./webapp.mjs";
import { cachedProfileKeys } from "./profile-scope.mjs";

// One streaming redactor for every turn path. Each channel (text, reasoning, tool)
// keeps its own tail so a secret split across events is never emitted in pieces.
export function secretList(config) {
  const secrets = [];
  if (config?.hermesApiKey) secrets.push(String(config.hermesApiKey));
  const token = readWebappToken(config || {});
  if (token) secrets.push(token);
  secrets.push(...cachedProfileKeys());
  return [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
}

// Refresh in-memory profile keys without rereading the webapp token for every chunk.
export function currentSecretList(initial) {
  const keys = cachedProfileKeys();
  if (keys.every((key) => initial.includes(key))) return initial;
  return [...new Set([...initial, ...keys].filter(Boolean))].sort((a, b) => b.length - a.length);
}

export function redactSecrets(secrets, text) {
  let out = String(text ?? "");
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

function holdLength(text, secrets) {
  let best = 0;
  for (const secret of secrets) {
    const max = Math.min(secret.length - 1, text.length);
    for (let n = max; n > best; n--) {
      if (text.endsWith(secret.slice(0, n))) {
        best = n;
        break;
      }
    }
  }
  return best;
}

export function createStreamRedactor(secrets, refresh = null) {
  let needles = [...new Set((secrets || []).filter((s) => typeof s === "string" && s.length > 0))];
  const tails = new Map();

  function update() {
    if (refresh) needles = [...new Set(refresh().filter((s) => typeof s === "string" && s.length > 0))];
  }

  function push(channel, chunk) {
    update();
    if (!needles.length && !tails.get(channel)) return String(chunk ?? "");
    let pending = (tails.get(channel) || "") + String(chunk ?? "");
    pending = redactSecrets(needles, pending);
    const hold = holdLength(pending, needles);
    const emit = hold ? pending.slice(0, pending.length - hold) : pending;
    tails.set(channel, hold ? pending.slice(pending.length - hold) : "");
    return emit;
  }

  function flush(channel) {
    update();
    const pending = tails.get(channel) || "";
    tails.set(channel, "");
    return redactSecrets(needles, pending);
  }

  function flushAll() {
    const out = [];
    for (const channel of [...tails.keys()]) {
      const text = flush(channel);
      if (text) out.push({ channel, text });
    }
    return out;
  }

  return { push, flush, flushAll };
}

export function redactValue(secrets, value) {
  if (typeof value === "string") return redactSecrets(secrets, value);
  if (Array.isArray(value)) return value.map((item) => redactValue(secrets, item));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = redactValue(secrets, item);
    return out;
  }
  return value;
}
