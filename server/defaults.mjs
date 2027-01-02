import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MODEL_ID, hermesJson } from "./hermes.mjs";

// The default model for new chats lives on the Neyo server (data/ is gitignored), so every browser sees the same default.
// Hermes 1.1.2 only changes its own configured default through the dashboard server, which is not part of the API server.
export function createDefaults(dataDir) {
  const file = path.join(dataDir, "neyo-defaults.json");
  function read() {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      return typeof data.model === "string" && MODEL_ID.test(data.model) ? data.model : "";
    } catch {
      return "";
    }
  }
  function write(model) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify({ model }) + "\n");
  }
  return { read, write };
}

export async function hermesDefaultModel(config) {
  const options = await hermesJson(config, "GET", "/api/model/options");
  return options.status === 200 && typeof options.data?.model === "string" ? options.data.model : "";
}

export async function knownModels(config) {
  const options = await hermesJson(config, "GET", "/api/model/options");
  const ids = new Set();
  for (const provider of Array.isArray(options.data?.providers) ? options.data.providers : []) {
    for (const id of Array.isArray(provider.models) ? provider.models : []) if (typeof id === "string") ids.add(id);
  }
  if (typeof options.data?.model === "string") ids.add(options.data.model);
  return ids;
}
