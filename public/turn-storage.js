import { readPending, writePending } from "./conversation.js";
import { currentBot, newChatKey } from "./bot-scope.js";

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
}
export function movePending(turn) {
  if (!turn.sessionId) return;
  const origin = originOf(turn);
  const pending = readPending(origin);
  if (pending?.turnId === turn.turnId) {
    writePending(origin, null);
    writePending(turn.sessionId, pending);
  }
}
export function learnSession(turn, sessionId) {
  if (!sessionId || !turn) return;
  if (!turn.sessionId || turn.sessionId === sessionId) {
    turn.sessionId = sessionId;
    movePending(turn);
  }
}

