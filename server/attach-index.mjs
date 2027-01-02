import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export function createAttachmentIndex(dir, indexPath) {
  const snapshots = new WeakMap();
  const reserved = new Set();

  function loadIndex() {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
  }

  function readIndex() {
    const parsed = loadIndex();
    snapshots.set(parsed, new Map(Object.entries(parsed).map(([id, r]) => [id, JSON.stringify(r)])));
    return parsed;
  }

  // Each synchronous read-merge-write transaction completes before another request can write.
  function writeIndex(map) {
    mkdirSync(dir, { recursive: true });
    const before = snapshots.get(map);
    let next = map;
    if (before) {
      next = loadIndex();
      for (const id of new Set([...before.keys(), ...Object.keys(map)])) {
        if (!Object.hasOwn(map, id)) {
          if (before.has(id)) delete next[id];
        } else if (JSON.stringify(map[id]) !== before.get(id)) {
          // A stale snapshot must not resurrect a deleted attachment or unbind a sent one.
          if (before.has(id) && !Object.hasOwn(next, id)) continue;
          next[id] = map[id];
        }
      }
    }
    const staging = indexPath + "." + randomBytes(6).toString("hex");
    try {
      writeFileSync(staging, JSON.stringify(next, null, 2), "utf8");
      renameSync(staging, indexPath);
    } finally {
      rmSync(staging, { force: true });
    }
    snapshots.set(map, new Map(Object.entries(map).map(([id, r]) => [id, JSON.stringify(r)])));
  }

  return { reserved, readIndex, writeIndex };
}
