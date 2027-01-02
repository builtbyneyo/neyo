import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const CHROME_START_TIMEOUT_MS = 25000;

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

export async function closeChrome(chrome, exited) {
  if (!chrome) return;
  if (process.platform !== "win32" && chrome.pid) {
    try { process.kill(-chrome.pid, "SIGKILL"); } catch {}
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      try { process.kill(-chrome.pid, 0); } catch { break; }
      await sleep(50);
    }
  } else {
    try { chrome.kill(); } catch {}
  }
  await Promise.race([exited, sleep(3000)]);
}

async function startOnce(chromePath, prefix) {
  const profile = mkdtempSync(path.join(tmpdir(), prefix));
  const chrome = spawn(chromePath, buildChromeArgs(profile), {
    stdio: ["ignore", "ignore", "pipe"],
    detached: process.platform !== "win32",
  });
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
