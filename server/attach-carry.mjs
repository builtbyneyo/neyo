import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export function createCarryHelpers({ rootDir, readIndex, writeIndex, blobPath }) {
  const carryFile = path.join(rootDir, "rewound.json");

  function readCarry() {
    try {
      const raw = JSON.parse(readFileSync(carryFile, "utf8"));
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }

  function writeCarry(map) {
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(carryFile, JSON.stringify(map, null, 2));
  }

  function stashRewound(sessionId, userOrdinal) {
    if (!sessionId) return [];
    const index = readIndex();
    const bound = Object.values(index)
      .filter((r) => r.sessionId === sessionId && r.turnId)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!bound.length) return [];

    let matched = bound.filter((r) => typeof r.userOrdinal === "number" && r.userOrdinal === userOrdinal);
    if (!matched.length) {
      const lastTurnId = bound[bound.length - 1].turnId;
      matched = bound.filter((r) => r.turnId === lastTurnId && typeof r.userOrdinal !== "number");
    }

    let changed = false;
    for (const r of bound) {
      if (typeof r.userOrdinal === "number" && r.userOrdinal > userOrdinal) {
        delete index[r.id];
        const file = blobPath(r.id);
        if (file) try { rmSync(file, { force: true }); } catch {}
        changed = true;
      }
    }
    if (changed) writeIndex(index);

    const ids = matched.map((r) => r.id);
    const carry = readCarry();
    if (ids.length) carry[sessionId] = ids;
    else delete carry[sessionId];
    writeCarry(carry);
    return ids;
  }

  function peekRewound(sessionId) {
    const ids = sessionId ? readCarry()[sessionId] : [];
    return Array.isArray(ids) ? ids : [];
  }
  function restoreRewound(sessionId, ids) {
    const carry = readCarry();
    if (!(sessionId in carry)) { carry[sessionId] = ids; writeCarry(carry); }
  }
  function consumeRewound(sessionId) {
    if (!sessionId) return [];
    const carry = readCarry();
    const ids = Array.isArray(carry[sessionId]) ? carry[sessionId] : [];
    if (sessionId in carry) {
      delete carry[sessionId];
      writeCarry(carry);
    }
    return ids;
  }

  function clearCarry(sessionId) {
    if (!sessionId) return;
    const carry = readCarry();
    if (sessionId in carry) {
      delete carry[sessionId];
      writeCarry(carry);
    }
  }

  function cloneToSession(fromSessionId, toSessionId, maxUserOrdinal = null) {
    if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) return [];
    const index = readIndex();
    const src = Object.values(index)
      .filter((r) => r.sessionId === fromSessionId && r.turnId)
      .filter((r) => maxUserOrdinal === null || typeof r.userOrdinal !== "number" || r.userOrdinal < maxUserOrdinal)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!src.length) return [];

    mkdirSync(path.join(rootDir, "blobs"), { recursive: true });
    const cloned = [];
    const branchTurn = "branch_" + Date.now().toString(36);
    for (const rec of src) {
      const srcBlob = blobPath(rec.id);
      if (!srcBlob) continue;
      const newId = "att_" + randomBytes(12).toString("hex");
      const newBlob = blobPath(newId);
      try {
        writeFileSync(newBlob, readFileSync(srcBlob));
      } catch {
        continue;
      }
      index[newId] = {
        ...rec,
        id: newId,
        scope: toSessionId,
        sessionId: toSessionId,
        turnId: branchTurn,
        createdAt: Date.now(),
      };
      cloned.push(newId);
    }
    if (cloned.length) writeIndex(index);
    return cloned;
  }

  return { stashRewound, peekRewound, restoreRewound, consumeRewound, clearCarry, cloneToSession };
}
