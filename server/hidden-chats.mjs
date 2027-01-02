import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

function hiddenFile(config) {
  return path.join(config.dataDir || "data", "neyo-hidden.json");
}
export function readHidden(config) {
  try { return JSON.parse(readFileSync(hiddenFile(config), "utf8")); } catch { return {}; }
}
export function writeHidden(config, map) {
  mkdirSync(path.dirname(hiddenFile(config)), { recursive: true });
  writeFileSync(hiddenFile(config), JSON.stringify(map));
}
