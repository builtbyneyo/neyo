import { readPending, writePending } from "./conversation.js";
import { currentBot, newChatKey } from "./bot-scope.js";

const PENDING_PREFIX = "neyo.pending.";
const STALE_PENDING_MS = 30 * 60 * 1000;

function pendingKeys() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PENDING_PREFIX)) out.push(k.slice(PENDING_PREFIX.length));
    }
  } catch {}
  return out;
}

export function pruneStalePending(maxAgeMs = STALE_PENDING_MS) {
  const now = Date.now();
  for (const suffix of pendingKeys()) {
    const val = readPending(suffix);
    const ts = Number(val?.savedAt || val?.startedAt || 0);
    if (!val || (ts > 0 && now - ts > maxAgeMs)) writePending(suffix, null);
  }
}

// Moves the pending marker from the bot's new-chat key to the session Hermes created.
export function originOf(turn) {
  return turn?.originKey || newChatKey(turn?.profile || currentBot());
}
export function clearPending(turn, extra = []) {
  const keys = new Set([originOf(turn), turn?.sessionId, ...extra].filter(Boolean));
  for (const key of keys) {
    const pending = readPending(key);
    if (pending && (!turn?.turnId || pending.turnId === turn.turnId)) writePending(key, null);
  }
  if (!turn?.turnId && !turn?.sessionId) return;
  for (const suffix of pendingKeys()) {
    const val = readPending(suffix);
    if (val && ((turn.turnId && val.turnId === turn.turnId) || (turn.sessionId && val.sessionId === turn.sessionId))) writePending(suffix, null);
  }
}
export function movePending(turn) {
  if (!turn.sessionId) return;
  const origin = originOf(turn);
  const pending = readPending(origin);
  if (pending?.turnId === turn.turnId) {
    writePending(origin, null);
    writePending(turn.sessionId, { ...pending, sessionId: turn.sessionId });
  }
}
export function learnSession(turn, sessionId) {
  if (!sessionId || !turn) return;
  if (!turn.sessionId || turn.sessionId === sessionId) {
    turn.sessionId = sessionId;
    movePending(turn);
  }
}
