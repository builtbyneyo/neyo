import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const chromePath = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/google/chrome-next/chrome",
].find((p) => existsSync(p));

function profiles() {
  return readdirSync(tmpdir()).filter((name) => name.startsWith("neyo-signal-"));
}

function chromeUsing(profile) {
  if (process.platform === "win32") {
    const listed = spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine"], { encoding: "utf8" });
    return (listed.stdout || "").split(/\r?\n/).filter((line) => line.includes(profile));
  }
  const listed = spawnSync("ps", ["-eo", "args"], { encoding: "utf8" });
  return (listed.stdout || "").split("\n").filter((line) => line.includes(profile));
}

async function interrupt(signal) {
  const before = new Set(profiles());
  const child = spawn(process.execPath, [fileURLToPath(new URL("./chrome-signal-child.mjs", import.meta.url)), chromePath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (chunk) => { out += String(chunk); });
  const started = Date.now();
  while (!out.includes("profile") && Date.now() - started < 40000) await sleep(50);
  assert.match(out, /profile/, "chrome helper child did not start");
  const info = JSON.parse(out.trim().split("\n").pop());
  assert.ok(chromeUsing(info.profile).length > 0, "Chrome was not running before " + signal);
  child.kill(signal);
  const exited = Date.now();
  while (child.exitCode === null && child.signalCode === null && Date.now() - exited < 8000) await sleep(40);
  await sleep(400);
  const leftovers = chromeUsing(info.profile);
  const dirs = profiles().filter((name) => !before.has(name));
  assert.equal(leftovers.length, 0, signal + " left Chrome running: " + leftovers.join(" | "));
  assert.equal(dirs.includes(path.basename(info.profile)), false, signal + " left profile " + info.profile);
}

test("interrupting the Chrome helper does not leak the browser or profile", { timeout: 120000 }, async () => {
  assert.ok(chromePath, "Chrome or Edge is required");
  await interrupt("SIGINT");
  await interrupt("SIGTERM");
});
