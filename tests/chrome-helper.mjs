import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const CHROME_START_TIMEOUT_MS = 25000;

const live = new Set();
let hooked = false;

export function buildChromeArgs(profile) {
  const args = [
    "--headless",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
  ];
  if (process.platform === "linux") {
    args.push("--no-sandbox", "--disable-setuid-sandbox");
  }
  args.push("about:blank");
  return args;
}

function killTree(chrome) {
  if (!chrome?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(chrome.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(-chrome.pid, "SIGKILL"); } catch {}
  try { chrome.kill("SIGKILL"); } catch {}
}

function removeProfile(profile) {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function cleanupAll() {
  for (const item of live) {
    killTree(item.chrome);
    removeProfile(item.profile);
  }
  live.clear();
}

function hookSignals() {
  if (hooked) return;
  hooked = true;
  const stop = (code) => {
    cleanupAll();
    process.exit(code);
  };
  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));
  process.on("exit", cleanupAll);
}

export async function closeChrome(chrome, exited) {
  if (chrome?.chrome) { exited = exited || chrome.exited; chrome = chrome.chrome; }
  if (!chrome) return;
  killTree(chrome);
  if (chrome.pid) {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      try { process.kill(process.platform === "win32" ? chrome.pid : -chrome.pid, 0); } catch { break; }
      await sleep(50);
    }
  }
  if (exited) await Promise.race([exited, sleep(3000)]);
  for (const item of [...live]) {
    if (item.chrome === chrome) live.delete(item);
  }
}

function watchParent(chromePid, profile) {
  if (process.platform !== "win32" || !chromePid) return;
  const watcher = spawn(process.execPath, ["-e", `
    const { spawnSync } = require("node:child_process");
    const { rmSync } = require("node:fs");
    const parent = Number(process.argv[1]);
    const chrome = Number(process.argv[2]);
    const profile = process.argv[3];
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const timer = setInterval(() => {
      if (!alive(parent)) {
        spawnSync("taskkill", ["/pid", String(chrome), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        for (let i = 0; i < 30; i++) {
          try { rmSync(profile, { recursive: true, force: true }); break; }
          catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
        }
        clearInterval(timer);
        process.exit(0);
      }
      if (!alive(chrome)) {
        clearInterval(timer);
        process.exit(0);
      }
    }, 200);
  `, String(process.pid), String(chromePid), profile], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  watcher.unref();
}

async function startOnce(chromePath, prefix) {
  hookSignals();
  const profile = mkdtempSync(path.join(tmpdir(), prefix));
  const chrome = spawn(chromePath, buildChromeArgs(profile), {
    stdio: ["ignore", "ignore", "pipe"],
    detached: process.platform !== "win32",
  });
  live.add({ chrome, profile });
  watchParent(chrome.pid, profile);
  let stderr = "";
  let done = false;
  let exitInfo = "";
  chrome.stderr?.on("data", (chunk) => {
    if (stderr.length < 4000) stderr += String(chunk);
  });
  const exited = new Promise((resolve) => {
    chrome.once("exit", (code, signal) => {
      done = true;
      exitInfo = `exit ${code ?? signal ?? "unknown"}`;
      resolve();
    });
    chrome.once("error", (err) => {
      done = true;
      exitInfo = err.message;
      resolve();
    });
  });

  const portFile = path.join(profile, "DevToolsActivePort");
  const deadline = Date.now() + CHROME_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (existsSync(portFile)) {
      const port = readFileSync(portFile, "utf8").split("\n")[0]?.trim();
      if (port) return { chrome, exited, profile, port };
    }
    if (done) {
      live.delete([...live].find((item) => item.chrome === chrome));
      await rm(profile, { recursive: true, force: true }).catch(() => {});
      throw new Error(`Chrome exited before ready (${exitInfo}): ${stderr.trim().slice(0, 400)}`);
    }
    await sleep(50);
  }
  await closeChrome(chrome, exited);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  throw new Error(`Chrome did not start within ${CHROME_START_TIMEOUT_MS}ms: ${stderr.trim().slice(0, 400)}`);
}

export async function launchChrome(chromePath, prefix = "neyo-test-", attempts = 2) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await startOnce(chromePath, prefix);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
