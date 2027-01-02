import fs from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

// Expand the route patterns used by Neyo handlers so every alternative can be checked.
export function samples(source) {
  let i = 0;
  const product = (a, b) => {
    const out = [];
    for (const x of a) for (const y of b) out.push(x + y);
    if (out.length > 500) throw new Error("route pattern is too complex");
    return [...new Set(out)];
  };
  function alternatives() {
    let out = sequence();
    while (source[i] === "|") {
      i++;
      out = [...out, ...sequence()];
    }
    return out;
  }
  function sequence() {
    let out = [""];
    while (i < source.length && source[i] !== "|" && source[i] !== ")") {
      let atom;
      const c = source[i++];
      if (c === "^" || c === "$") continue;
      if (c === "(") {
        if (source.startsWith("?:", i)) i += 2;
        atom = alternatives();
        if (source[i++] !== ")") throw new Error("unclosed group");
      } else if (c === "[") {
        while (i < source.length && source[i] !== "]") {
          if (source[i] === "\\") i++;
          i++;
        }
        i++;
        atom = ["sample"];
      } else if (c === "\\") atom = [source[i++]];
      else if (c === ".") atom = ["x"];
      else atom = [c];
      const q = source[i];
      if (q === "?") { i++; atom = ["", ...atom]; }
      else if (q === "+" || q === "*") { i++; if (q === "*") atom = ["", ...atom]; }
      else if (q === "{") {
        const end = source.indexOf("}", i);
        const range = source.slice(i + 1, end);
        i = end + 1;
        const [min, max = min] = range.split(",");
        let repeated = [];
        let current = [""];
        for (let n = 0; n <= Number(max || min); n++) {
          if (n >= Number(min)) repeated.push(...current);
          current = product(current, atom);
        }
        atom = repeated;
      }
      out = product(out, atom);
    }
    return out;
  }
  return alternatives();
}

const prefixAllowed = new Set(["/hermes", "/api/bots/", "/api/hermes/", "/api/chat", "/api/chat/", "/api/speech/", "/hermes/"]);

const storage = {
  "public/theme.js": { key: "global theme" },
  "public/attach-client.js": { '"neyo.uploadClient"': "global upload client id" },
  "public/settings.js": {
    key: "global display preferences",
    '"neyo.theme"': "global theme",
    toolDetailKey: "global tool detail preference",
  },
  "public/model-picker.js": {
    "botStorageKey(effortKey)": "per bot",
    "botStorageKey(storageKey)": "per bot",
  },
  "public/conversation.js": {
    '"neyo.draft." + key': "per session or bot draft",
    '"neyo.pending." + key': "per session or bot recovery",
  },
  "public/agent-card-keep.js": { key: "removes legacy card snapshots" },
};

function firstArg(text, start) {
  let depth = 0;
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "\x60") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return text.slice(start, i).trim();
      depth--;
    } else if (c === "," && depth === 0) return text.slice(start, i).trim();
  }
  return text.slice(start).trim();
}

export async function checkScopes(root = process.cwd()) {
  const errors = [];
  const { routeScope, managedPath } = await import(pathToFileURL(path.join(root, "server/request-scope.mjs")).href);
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const server = fs.readdirSync(path.join(root, "server")).filter((f) => f.endsWith(".mjs")).map((f) => "server/" + f);
  for (const file of server) {
    const text = read(file);
    // webapp.mjs classifies upstream dashboard paths; all of them are scoped by webappJson.
    if (!["server/request-scope.mjs", "server/webapp.mjs"].includes(file)) {
      const lines = text.split("\n");
      lines.forEach((line, index) => {
        const where = file + ":" + (index + 1);
        const re = /(?:\b(?:p|path|pathname)|url\.pathname|req\.url)(?:\.(match|startsWith)\(\s*|\s*(?:===|!==|==)\s*)(?:"([^"]*)"|'([^']*)'|\x60([^\x60]*)\x60|\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/])+?)\/[a-z]*(?=\s*[,)]))/g;
        const found = [...line.matchAll(re)].map((m) => ({ op: m[1], value: m[2] ?? m[3] ?? m[4], regex: m[5] }));
        for (const m of line.matchAll(/\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\n])+?)\/[a-z]*\.test\(\s*(?:p|path|pathname|url\.pathname)\s*\)/g)) found.push({ regex: m[1] });
        for (const item of found) {
          if (item.op === "startsWith" && prefixAllowed.has(item.value)) continue;
          if (file === "server/index.mjs" && item.value === "/hermes") continue;
          let paths;
          try {
            paths = item.regex !== undefined ? samples(item.regex) : [String(item.value).split("?")[0].replace(/\$\{[^}]+\}/g, "sample")];
          } catch (e) {
            errors.push(where + " cannot check route: " + e.message);
            continue;
          }
          for (const candidate of paths) {
            if (!candidate.startsWith("/api") && !candidate.startsWith("/hermes")) continue;
            if (!routeScope(candidate)) errors.push(where + " route has no bot scope in server/request-scope.mjs: " + candidate);
          }
        }
      });
    }
    if (!["server/profile-scope.mjs", "server/hermes.mjs", "server/webapp.mjs", "server/attach-upstream.mjs", "server/turns.mjs", "server/index.mjs", "server/hermes-local.mjs"].includes(file)) {
      if (/\bfetch\s*\(|new WebSocket\s*\(/.test(text)) errors.push(file + " sends an upstream request outside the bot-scoped transports");
    }
  }
  const index = read("server/index.mjs");
  if (!index.includes("scopeRequest(req, config, turns, url)") || !managedPath("/api/chat/search")) errors.push("server/index.mjs must resolve every request through scopeRequest");
  const allow = index.match(/const allowlist = \[([\s\S]*?)\n\];/);
  if (allow) {
    for (const line of allow[1].split("\n")) {
      const m = line.match(/^\s*\["[A-Z]+",\s*(.*)\]\s*,?\s*$/);
      if (!m) continue;
      const expr = m[1];
      let source;
      if (expr.startsWith("/") && expr.endsWith("/")) source = expr.slice(1, -1);
      else if (expr.startsWith("new RegExp(")) {
        source = expr.slice("new RegExp(".length, -1).split("+").map((part) => {
          const t = part.trim();
          if (t === "sessionId") return "sample";
          try { return JSON.parse(t); } catch { return "?invalid"; }
        }).join("");
      }
      let paths = [];
      try { paths = source === undefined ? ["?invalid"] : samples(source); } catch { paths = ["?invalid"]; }
      for (const p of paths) if (!routeScope("/hermes" + p)) errors.push("server/index.mjs proxy route has no bot scope: /hermes" + p);
    }
  }

  const pub = fs.readdirSync(path.join(root, "public")).filter((f) => f.endsWith(".js")).map((f) => "public/" + f);
  if (!read("public/app.js").startsWith('import "./bot-scope.js";')) errors.push('public/app.js must import "./bot-scope.js" first');
  for (const file of pub) {
    const text = read(file);
    for (const m of text.matchAll(/\b(?:localStorage|sessionStorage)\s*(?:\.\s*(getItem|setItem|removeItem)\s*\(|\[\s*([^\]]+)\])/g)) {
      const key = m[1] ? firstArg(text, m.index + m[0].length) : m[2].trim();
      if (!storage[file] || !Object.hasOwn(storage[file], key)) errors.push(file + " browser storage key is not classified for bot scoping: " + key);
    }
    if (file !== "public/bot-scope.js" && /new\s+(EventSource|WebSocket|XMLHttpRequest)\s*\(|navigator\.sendBeacon\s*\(/.test(text)) {
      errors.push(file + " uses a client transport that bypasses bot scoping");
    }
  }
  return [...new Set(errors)];
}
