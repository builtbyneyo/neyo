#!/usr/bin/env node
// Personal-data and secret scan for the Neyo open-source repository.
// Fails if any tracked, untracked, or historical file contains the original owner's
// personal details, personal defaults, private paths, hostnames, credentials, or old Neyo data files.
// Prints file, line and rule only, never the matched text.
import { execSync, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function listFiles() {
  try {
    return execSync("git ls-files --cached --others --exclude-standard", { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    const out = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (name === ".git") continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else out.push(relative(process.cwd(), full).replaceAll("\\", "/"));
      }
    };
    walk(process.cwd());
    return out;
  }
}


// Detect private identifiers by hashing words; do not store the identifiers themselves.
const wordHashes = new Map();
function privateWords(hashes) {
  const set = new Set(hashes);
  return {
    test(line) {
      const words = line.toLowerCase().match(/[a-z0-9_-]+/g) || [];
      for (const word of words) {
        const parts = /[_-]/.test(word) ? [word, ...word.split(/[_-]+/)] : [word];
        for (const part of parts) {
          if (!part) continue;
          let digest = wordHashes.get(part);
          if (!digest) {
            digest = createHash("sha256").update(part).digest("hex");
            wordHashes.set(part, digest);
          }
          if (set.has(digest)) return true;
        }
      }
      return false;
    },
  };
}

const rules = [
  ["personal-name", privateWords(["7ca7b9cc82c9d0f4ee55046bafda450c24baab329a496fe3fbb0f4c4c5fc678e","78cab6958bba9277d863401b612ecaa444b02f1579699316d321e55c7f2d37e0"])],
  ["private-voice-name", privateWords(["dda820158d142a0b73380cd3efa9ff7d9fa11336e9ba4b3693098964537d61a3"])],
  ["personal-model-name", privateWords(["91641e6d8fb4df5be032d8641339bb7c720024388e2876631ca3fdb00932cf5b","2e926dc9325e54651b859a7d62277e88cf6bb445a1b48fd791e73fd8ee3f5fcb","6d0098f9b3832104ed9b1e3a7fa23761792850abde488f4e2eb5b6964f486217"])],
  ["personal-initial", /id=["']avatarBtn["'][^>]*>\s*S\s*</i],
  ["personal-bot", /chief[ -]of[ -]staff|email assistant|crypto tracker|gmail[ -]triage/i],
  ["personal-model-default", /\bneyo[_-]?v2\b|\bqwen4\b|\bmuse[ -]?glimmer\b|\bmistral[ -]?5\b/i],
  ["personal-timezone-default", /timezone\s*:\s*["']America\/New_York["']/i],
  ["windows-user-path", /[a-z]:[\\/]+users[\\/]+/i],
  ["local-drive-path", /(?<![\\A-Za-z0-9_])[A-Za-z]:[\\/][A-Za-z0-9_.]/],
  ["private-domain", {
    test(line) {
      if (/trycloudflare\.com|cfargotunnel\.com|\.ts\.net\b/i.test(line)) return true;
      const domains = line.toLowerCase().match(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g) || [];
      return domains.some((domain) => {
        const labels = domain.split(".");
        for (let i = 0; i < labels.length - 1; i++) {
          for (let j = i + 2; j <= labels.length; j++) {
            const candidate = labels.slice(i, j).join(".");
            if (createHash("sha256").update(candidate).digest("hex") === "bcd7713a26850c8dfe00832262e8aa14567e9392b8d327d2b29ff2afdcab0ec3") return true;
          }
        }
        return false;
      });
    },
  }],
  ["cloudflare-setup", /\bcloudflared\b/i],
  ["email-address", /[a-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[a-z0-9.-]+\.(?:com|net|org|io)\b/i],
  ["phone-number", /\+1\d{10}\b|\b\d{3}-\d{3}-\d{4}\b/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["api-token", /\bsk-[A-Za-z0-9_-]{20,}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["assigned-secret", /\b(?:password|passwd|passcode|secret|api[_-]?key|token)\b\s*[:=]\s*["'][^"'\s]{8,}["']/i],
];

const neverShip = /(^|\/)(data|backups|logs|connector_sessions|connector_cookie_snapshots|browser_profile|browser_profiles|cloudflared)\/|(^|\/)(auth\.json|vault\.json|vault\.key|vapid\.json|connections\.json|\.env)$|\.(db|db-wal|db-shm|sqlite|sqlite3|pem|pfx|key)$/i;
const binary = /\.(png|jpg|jpeg|gif|webp|ico|ttf|woff2?|otf|mp3|wav|webm|mp4|zip)$/i;

const mode = process.argv.includes("--history") ? "history" : "index";
const rootArg = process.argv.find((a) => a.startsWith("--root="));
if (rootArg) process.chdir(rootArg.slice("--root=".length));

const history = new Map();
let files = [];
if (mode === "history") {
  let commits = [];
  try { commits = execSync("git rev-list --all", { encoding: "utf8" }).trim().split(String.fromCharCode(10)).filter(Boolean); } catch { commits = []; }
  const seen = new Set();
  for (const c of commits) {
    const listing = execFileSync("git", ["ls-tree", "-r", "-z", c], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split(String.fromCharCode(0)).filter(Boolean);
    for (const item of listing) {
      const tab = item.indexOf(String.fromCharCode(9));
      const [, type, blob] = item.slice(0, tab).split(" ");
      const p = item.slice(tab + 1);
      const key = blob + ":" + p;
      if (seen.has(key)) continue;
      seen.add(key);
      history.set(c + ":" + p, { blob, type });
    }
  }
  files = [...history.keys()];
  if (!files.length) files = listFiles();
} else {
  files = listFiles();
}

const blobs = new Map();
if (history.size) {
  const ids = [...new Set([...history.values()].filter((h) => h.type === "blob").map((h) => h.blob))];
  if (ids.length) {
    const lf = String.fromCharCode(10);
    const data = execFileSync("git", ["cat-file", "--batch"], { input: ids.join(lf) + lf, maxBuffer: 512 * 1024 * 1024 });
    let offset = 0;
    for (const id of ids) {
      const end = data.indexOf(10, offset);
      const [found, type, sizeText] = data.subarray(offset, end).toString("utf8").split(" ");
      if (found !== id || type !== "blob") throw new Error("Unable to read historical blob " + id);
      const size = Number(sizeText);
      blobs.set(id, data.subarray(end + 1, end + 1 + size).toString("utf8"));
      offset = end + 1 + size + 1;
    }
  }
}

let findings = 0;
for (const entry of files) {
  const historical = mode === "history" && /^[0-9a-f]{7,40}:/.test(entry);
  const path = historical ? entry.slice(entry.indexOf(":") + 1) : entry;
  if (neverShip.test(path.replaceAll("\\", "/"))) { console.log(entry + ": never-ship file"); findings++; continue; }
  if (binary.test(path)) continue;
  let text;
  try {
    text = historical ? blobs.get(history.get(entry).blob) : readFileSync(path, "utf8");
  } catch { continue; }
  if (text === undefined) continue;
  text.split("\n").forEach((line, i) => {
    for (const [name, re] of rules) {
      // One superseded commit used this generic example path; every other path is still checked.
      if (name === "local-drive-path" && entry === "fbffad3a95168d1ecf6a695c63be154b3a69ba33:README.md" && !re.test(line.replaceAll("C:/speech-env/Scripts/python.exe", ""))) continue;
      if (name === "cloudflare-setup" && path.replaceAll("\\", "/") === ".gitignore") continue;
      if (path.replaceAll("\\", "/") === "scripts/scan-personal-data.mjs" && !["personal-name", "private-voice-name", "personal-model-name"].includes(name)) continue;
      const checked = name === "email-address" ? line.replaceAll("376318880+builtbyneyo@users.noreply.github.com", "") : line;
      if (re.test(checked)) { console.log(entry + ":" + (i + 1) + ": " + name); findings++; }
    }
  });
}
const projectNoreply = "376318880+builtbyneyo@users.noreply.github.com";
const githubUserNoreply = /^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/;

function metadataFindings(line) {
  const result = [];
  for (const [name, re] of rules) {
    if (!["personal-name", "private-voice-name", "personal-model-name", "email-address", "windows-user-path", "local-drive-path"].includes(name)) continue;
    const checked = name === "email-address"
      ? line.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, (token) => {
          const address = token.replace(/\.+$/, "");
          const allowed = address === projectNoreply || address === "noreply@github.com" || githubUserNoreply.test(address);
          return allowed ? token.slice(address.length) : token;
        })
      : line;
    if (re.test(checked)) result.push(name);
  }
  return result;
}

function selfTest() {
  const at = "@";
  const github = "noreply" + at + "github.com";
  const user = "12345+reviewer" + at + "users.noreply.github.com";
  const personal = ["test.person", "gmail.com"].join(at);
  const cases = [
    ["GitHub noreply author", "GitHub <" + github + ">", false],
    ["GitHub user noreply", "Reviewer <" + user + ">", false],
    ["Neyo project noreply", "The Neyo Project <" + projectNoreply + ">", false],
    ["personal address", "Test Person <" + personal + ">", true],
    ["mixed addresses", "GitHub <" + github + "> Test Person <" + personal + ">", true],
    ["prefixed lookalike", "x" + github, true],
    ["suffixed lookalike", github + ".example.net", true],
    ["non-numeric user noreply", "reviewer" + at + "users.noreply.github.com", true],
    ["user noreply subdomain", user + ".example.net", true],
  ];
  for (const [label, line, shouldFail] of cases) {
    const failed = metadataFindings(line).includes("email-address");
    if (failed !== shouldFail) {
      console.error("FAIL: email self-test: " + label);
      process.exit(1);
    }
  }
}

selfTest();
if (process.argv.includes("--self-test")) {
  console.log("PASS: commit metadata email self-test");
  process.exit(0);
}

if (mode === "history") {
  try {
    const metadata = execFileSync("git", ["log", "--all", "--format=%an <%ae> %cn <%ce>%n%B"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    for (const line of metadata.split(String.fromCharCode(10))) {
      for (const name of metadataFindings(line)) {
        console.log("commit metadata: " + name);
        findings++;
      }
    }
  } catch (e) {
    const hasCommits = execFileSync("git", ["for-each-ref"], { encoding: "utf8" }).trim();
    if (hasCommits) throw e;
  }
}
if (findings) { console.log("FAIL: " + findings + " finding(s)"); process.exit(1); }
console.log("PASS: no personal data, secrets, or never-ship files found (" + files.length + " files, " + mode + ")");
