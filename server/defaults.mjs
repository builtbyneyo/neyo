import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MODEL_ID, hermesJson } from "./hermes.mjs";
import { currentProfile } from "./profile-scope.mjs";
import { webappConfigured, webappJson } from "./webapp.mjs";

// Default-model policy:
// 1. When Hermes's own supported setting (POST /api/model/set on its webapp server) is reachable,
//    explicit user changes call that Hermes API (never editing config.yaml directly).
// 2. Otherwise Neyo keeps a Neyo-side default in data/neyo-defaults.json applied per chat through Hermes.
export function createDefaults(dataDir) {
  const file = path.join(dataDir, "neyo-defaults.json");
  function load() {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  }
  function read() {
    const data = load();
    const profile = currentProfile();
    const model = profile === "default" ? data.model : data.profiles?.[profile];
    return typeof model === "string" && MODEL_ID.test(model) ? model : "";
  }
  function write(model) {
    const data = load();
    const profile = currentProfile();
    mkdirSync(dataDir, { recursive: true });
    if (profile === "default") {
      const next = data.profiles ? { model, profiles: data.profiles } : { model };
      writeFileSync(file, JSON.stringify(next) + "\n");
    } else {
      data.profiles = { ...(data.profiles || {}), [profile]: model };
      writeFileSync(file, JSON.stringify(data) + "\n");
    }
  }
  return { read, write };
}

export async function modelOptions(config) {
  const options = await hermesJson(config, "GET", "/api/model/options");
  return options.status === 200 && options.data ? options.data : null;
}

export async function hermesDefaultModel(config) {
  const data = await modelOptions(config);
  return typeof data?.model === "string" ? data.model : "";
}

export async function knownModels(config) {
  const data = await modelOptions(config);
  const ids = new Set();
  for (const provider of Array.isArray(data?.providers) ? data.providers : []) {
    for (const id of Array.isArray(provider.models) ? provider.models : []) if (typeof id === "string") ids.add(id);
  }
  if (typeof data?.model === "string") ids.add(data.model);
  return ids;
}

export async function setDefaultModel(config, defaultsStore, model) {
  const data = await modelOptions(config);
  const providers = Array.isArray(data?.providers) ? data.providers : [];
  let providerName = "";
  for (const p of providers) {
    if (Array.isArray(p.models) && p.models.includes(model)) {
      providerName = String(p.id || p.provider || p.name || "");
      break;
    }
  }
  if (webappConfigured(config) && providerName) {
    const res = await webappJson(config, "POST", "/api/model/set", {
      scope: "main",
      provider: providerName,
      model,
      confirm_expensive_model: true,
    });
    if (res.status >= 200 && res.status < 300) {
      defaultsStore?.write("");
      return { ok: true, model, source: "hermes" };
    }
  }
  defaultsStore?.write(model);
  return { ok: true, model, source: "neyo" };
}
