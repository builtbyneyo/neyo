import fs from "node:fs";
import path from "node:path";

const PER_SESSION = 20;
const GLOBAL = 200;

function fileOf(config) {
  return path.join(config?.dataDir || "data", "neyo-settled-controls.json");
}

function safeLabel(label) {
  const text = String(label || "Settled");
  if (/^Answered:/i.test(text)) return "Answered";
  return text.slice(0, 160);
}

export function attachSettledPersistence(store, config) {
  const cs = store.controls || (store.controls = { pending: new Map(), settled: new Map(), inflight: new Set(), subagents: new Map() });
  if (cs.persistReady) return cs;
  cs.persistReady = true;
  cs.persistConfig = config;
  try {
    const raw = fs.readFileSync(fileOf(config), "utf8");
    const rows = JSON.parse(raw);
    if (Array.isArray(rows)) {
      for (const rec of rows) {
        if (!rec || !rec.sessionId || !rec.promptId) continue;
        cs.settled.set(String(rec.sessionId) + "::" + String(rec.promptId), rec);
      }
    }
  } catch {}
  return cs;
}

function bound(cs) {
  const bySession = new Map();
  for (const rec of cs.settled.values()) {
    const list = bySession.get(rec.sessionId) || [];
    list.push(rec);
    bySession.set(rec.sessionId, list);
  }
  const kept = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => (a.settledAt || 0) - (b.settledAt || 0));
    kept.push(...list.slice(-PER_SESSION));
  }
  kept.sort((a, b) => (a.settledAt || 0) - (b.settledAt || 0));
  const keptRows = kept.slice(-GLOBAL);
  const keepKeys = new Set(keptRows.map((rec) => String(rec.sessionId) + "::" + String(rec.promptId)));
  for (const key of [...cs.settled.keys()]) if (!keepKeys.has(key)) cs.settled.delete(key);
  return keptRows;
}

export function persistSettled(store) {
  const cs = store?.controls;
  if (!cs?.persistConfig) return;
  const rows = bound(cs).map((rec) => ({
    promptId: rec.promptId,
    sessionId: rec.sessionId,
    label: safeLabel(rec.label),
    settledAt: rec.settledAt || Date.now(),
    stopped: Boolean(rec.stopped),
    kind: rec.kind || "",
    command: rec.command || "",
    description: rec.description || "",
    question: rec.question || "",
    userMessage: rec.userMessage || "",
    choice: rec.choice || "",
  }));
  try {
    fs.mkdirSync(path.dirname(fileOf(cs.persistConfig)), { recursive: true });
    const target = fileOf(cs.persistConfig);
    fs.writeFileSync(target + ".writing", JSON.stringify(rows));
    fs.renameSync(target + ".writing", target);
  } catch {}
}

export function forgetSettledSessions(store, sessionIds) {
  const cs = store?.controls;
  if (!cs) return;
  const ids = new Set((sessionIds || []).map(String));
  let changed = false;
  for (const [key, rec] of [...cs.settled.entries()]) {
    if (ids.has(String(rec.sessionId))) { cs.settled.delete(key); changed = true; }
  }
  for (const [key, item] of [...cs.pending.entries()]) {
    if (ids.has(String(item.sessionId))) cs.pending.delete(key);
  }
  if (changed) persistSettled(store);
}

export function publicSettledLabel(label) {
  return safeLabel(label);
}
