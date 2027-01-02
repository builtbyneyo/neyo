import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createNeyoServer } from "../server/index.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const chromePath = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/google/chrome-next/chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => existsSync(p));

async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(message);
}

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

test("settings interactions and layout", { timeout: 60000 }, async (t) => {
  assert.ok(chromePath, "Chrome or Edge is required; set CHROME_PATH");
  const stub = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === "/v1/health") res.end(JSON.stringify({ status: "ok", version: "1.1.2" }));
    else if (req.url === "/api/model/options") res.end(JSON.stringify({ model: "example-cedar", providers: [{ slug: "local", name: "Local", models: ["example-atlas", "example-cedar"] }] }));
    else res.end(JSON.stringify({ object: "list", data: [] }));
  });
  await listen(stub);
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + stub.address().port, hermesApiKey: "", userLabel: "Alex" });
  await listen(app);
  const profile = mkdtempSync(path.join(tmpdir(), "neyo-settings-"));
  const chrome = spawn(chromePath, ["--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore", detached: process.platform !== "win32" });
  const exited = new Promise((resolve) => { chrome.once("exit", resolve); chrome.once("error", resolve); });
  let ws;
  try {
    const portFile = path.join(profile, "DevToolsActivePort");
    const port = await until(() => {
      if (!existsSync(portFile)) return null;
      return readFileSync(portFile, "utf8").split("\n")[0] || null;
    }, "Chrome did not start");
    const page = await until(async () => (await (await fetch("http://127.0.0.1:" + port + "/json")).json()).find((p) => p.type === "page"), "Chrome page missing");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    async function ev(fn, arg) {
      const expression = "(" + fn.toString() + ")(" + JSON.stringify(arg ?? null) + ")";
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    }
    const viewport = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 768 });
    await send("Page.enable");
    await viewport(1920, 1072);
    await send("Page.navigate", { url: "http://127.0.0.1:" + app.address().port + "/" });
    await until(() => ev(() => Boolean(document.querySelector("#settings-layer"))), "App did not load");
    await sleep(300);

    const click = (selector) => ev((s) => {
      const node = document.querySelector(s);
      if (!node) throw new Error("Missing element: " + s);
      node.click();
    }, selector);
    const state = () => ev(() => ({
      open: !document.querySelector("#settings-layer").hidden,
      menuHidden: document.querySelector("#account-menu").hidden,
      expanded: document.querySelector("#account-btn").getAttribute("aria-expanded"),
      focused: document.activeElement?.id || document.activeElement?.className || "",
      dropdowns: document.querySelectorAll(".settings-options").length,
      dropdownExpanded: document.querySelector(".settings-select")?.getAttribute("aria-expanded") ?? null,
    }));
    const escape = () => ev(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    async function open() {
      if ((await state()).open) await click(".settings-backdrop");
      await click("#account-btn");
      await click("#menu-settings");
    }
    async function holdLive() {
      await ev(() => {
        const original = window.fetch;
        window.heldRequests = [];
        window.releaseRequests = () => {
          window.fetch = original;
          for (const release of window.heldRequests.splice(0)) release();
        };
        window.completedRequests = 0;
        window.fetch = async (...args) => {
          const url = String(args[0]);
          if (!url.endsWith("/api/version")) return original(...args);
          await new Promise((resolve) => window.heldRequests.push(resolve));
          const response = await original(...args);
          const json = response.json.bind(response);
          response.json = async () => {
            const value = await json();
            window.completedRequests++;
            return value;
          };
          return response;
        };
      });
    }
    async function releaseLive() {
      await until(() => ev(() => window.heldRequests.length > 0), "Live request was not held");
      await ev(() => window.releaseRequests());
      await until(() => ev(() => window.completedRequests > 0), "Live request did not finish");
      await sleep(100);
    }

    await t.test("live refresh preserves open dropdowns and rendering resets dropdown state", async () => {
      for (const section of ["appearance", "model"]) {
        await holdLive();
        await open();
        await click('.settings-nav-item[data-section="' + section + '"]');
        await click(".settings-select");
        await ev(() => { window.savedPanel = document.querySelector(".settings-panel"); });
        await releaseLive();
        assert.equal((await state()).dropdowns, 1, section + " dropdown remains open");
        assert.equal(await ev(() => window.savedPanel === document.querySelector(".settings-panel")), true);
        await click(".settings-select");
        assert.equal((await state()).dropdowns, 0);
        await click(".settings-select");
        assert.equal((await state()).dropdowns, 1);
        await ev(() => { window.dispatchEvent(new Event("resize")); });
        assert.equal((await state()).dropdowns, 0);
        await click(".settings-select");
        assert.equal((await state()).dropdowns, 1, "first click after rendering opens dropdown");
        assert.equal((await state()).dropdownExpanded, "true");
      }

      for (const [section, expected] of [["connection", "Connected"], ["about", "0.1.0"]]) {
        await holdLive();
        await open();
        await click('.settings-nav-item[data-section="' + section + '"]');
        await ev(() => { window.savedPanel = document.querySelector(".settings-panel"); });
        await releaseLive();
        const result = await ev(() => ({
          changed: window.savedPanel !== document.querySelector(".settings-panel"),
          text: document.querySelector(".settings-panel").textContent,
        }));
        assert.equal(result.changed, true, section + " renders after live refresh");
        assert.ok(result.text.includes(expected), section + " shows live data");
      }

      await holdLive();
      await open();
      await click('.settings-nav-item[data-section="connection"]');
      await click(".settings-backdrop");
      await until(() => ev(() => document.querySelector("#settings-layer").hidden), "settings did not finish closing");
      await ev(() => { window.savedPanel = document.querySelector(".settings-panel"); });
      await releaseLive();
      assert.equal(await ev(() => window.savedPanel === document.querySelector(".settings-panel")), true, "closed settings do not render");
    });

    await t.test("opening settings resets the account menu expanded state", async () => {
      if ((await state()).open) await click(".settings-backdrop");
      await click("#account-btn");
      assert.equal((await state()).expanded, "true");
      await click("#menu-settings");
      const current = await state();
      assert.equal(current.open, true);
      assert.equal(current.menuHidden, true);
      assert.equal(current.expanded, "false");
      await click(".settings-backdrop");
      assert.equal((await state()).expanded, "false");
    });

    await t.test("closing settings returns focus to the account button", async () => {
      await open();
      await escape();
      await until(() => ev(() => document.querySelector("#settings-layer").hidden), "settings did not finish closing");
      assert.equal((await state()).open, false);
      assert.equal((await state()).focused, "account-btn");

      await open();
      await click(".settings-backdrop");
      await until(() => ev(() => document.querySelector("#settings-layer").hidden), "settings did not finish closing");
      assert.equal((await state()).open, false);
      assert.equal((await state()).focused, "account-btn");

      await viewport(390, 844);
      await click("#sidebar-expand");
      await open();
      await click(".settings-close");
      await until(() => ev(() => document.querySelector("#settings-layer").hidden), "settings did not finish closing");
      assert.equal((await state()).open, false);
      assert.equal((await state()).focused, "account-btn");
      await viewport(1920, 1072);
    });

    await t.test("dialog fits and centers across viewport sizes", async () => {
      await open();
      for (const [width, height] of [[1920, 1072], [1280, 800], [900, 700], [769, 600]]) {
        await viewport(width, height);
        await sleep(100);
        const r = await ev(() => {
          const b = document.querySelector(".settings-dialog").getBoundingClientRect();
          return { left: b.left, top: b.top, width: b.width, height: b.height };
        });
        assert.deepEqual(r, {
          width: Math.min(920, width - 32),
          height: Math.min(720, height - 32),
          left: (width - Math.min(920, width - 32)) / 2,
          top: (height - Math.min(720, height - 32)) / 2,
        }, width + "x" + height);
      }
      for (const [width, height] of [[768, 1024], [390, 844]]) {
        await viewport(width, height);
        await sleep(100);
        const r = await ev(() => {
          const b = document.querySelector(".settings-dialog").getBoundingClientRect();
          return [b.left, b.top, b.width, b.height];
        });
        assert.deepEqual(r, [0, 0, width, height], width + "x" + height);
      }
      await viewport(1920, 1072);
    });

    await t.test("search finds visible settings labels", async () => {
      for (const [term, section] of [["Status", "connection"], ["Hermes", "connection"], ["Theme", "appearance"], ["Default model", "model"], ["Repository", "about"]]) {
        const found = await ev((value) => {
          const search = document.querySelector(".settings-search");
          search.value = value;
          search.dispatchEvent(new Event("input"));
          return [...document.querySelectorAll(".settings-nav-item")].map((node) => node.dataset.section);
        }, term);
        assert.deepEqual(found, [section], term);
      }
    });

    async function setMode(mode) {
      await ev((m) => { window.neyoVoice.close(); document.querySelector("#chat").dataset.mode = m; }, mode);
    }

    await t.test("voice waveform stays before mute at desktop and mobile widths", async () => {
      const cases = [[1920, 1072, "thread"], [1024, 768, "thread"], [900, 700, "thread"], [769, 700, "thread"], [390, 844, "home"], [390, 844, "thread"], [375, 667, "thread"], [320, 568, "home"]];
      for (const [width, height, mode] of cases) {
        await viewport(width, height);
        await setMode(mode);
        for (const status of ["listening", "speaking"]) {
          await sleep(50);
          const r = await ev((st) => {
            window.neyoVoice.open({ status: st });
            const composer = document.querySelector("#composer").getBoundingClientRect();
            const wave = document.querySelector("#voice-wave").getBoundingClientRect();
            const mute = document.querySelector("#voice-mute").getBoundingClientRect();
            const controls = document.querySelector("#voice-controls").getBoundingClientRect();
            const plus = document.querySelector("#attach-btn").getBoundingClientRect();
            return { left: wave.left - controls.left, width: wave.width, beforeMute: wave.right <= mute.left, inside: wave.left >= Math.max(composer.left, plus.right) && wave.right <= composer.right, clip: getComputedStyle(document.querySelector("#voice-wave")).overflow, };
          }, status);
          const label = width + " " + mode + " " + status + " " + JSON.stringify(r);
          assert.ok(r.beforeMute && r.inside && r.width > 0, label);
          assert.equal(r.clip, "hidden", label);
          if (width === 1920) assert.deepEqual([r.left, r.width], [201, 465], label);
          if (width === 390 && mode === "thread") assert.deepEqual([r.left, r.width], [203, 65], label);
        }
      }
      await setMode("home");
    });

    await t.test("voice on home docks like chat and restores home on close", async () => {
      for (const [width, height] of [[1920, 1072], [390, 844], [320, 568]]) {
        await viewport(width, height);
        await sleep(100);
        const r = await ev(() => {
          const chat = document.querySelector("#chat");
          const composer = document.querySelector("#composer");
          const rect = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
          const shown = (el) => { const cs = getComputedStyle(el); return cs.display !== "none" && cs.visibility !== "hidden"; };
          window.neyoVoice.close();
          chat.dataset.mode = "thread";
          const chatRect = rect(composer);
          chat.dataset.mode = "home";
          const before = rect(composer);
          document.querySelector("#voice-btn").click();
          const opened = { composer: rect(composer), header: shown(document.querySelector("#home-header")), suggestions: shown(document.querySelector("#suggestions")) };
          window.neyoVoice.close();
          const after = { composer: rect(composer), header: shown(document.querySelector("#home-header")), suggestions: shown(document.querySelector("#suggestions")) };
          return { chatRect, before, opened, after };
        });
        assert.deepEqual(r.opened.composer, r.chatRect, width + " docked composer");
        assert.equal(r.opened.header, false);
        assert.equal(r.opened.suggestions, false);
        assert.deepEqual(r.after.composer, r.before, width + " restored composer");
        assert.equal(r.after.header, true);
        assert.equal(r.after.suggestions, true);
      }
      await viewport(1920, 1072);
    });

    await t.test("escape closes overlays before closing voice", async () => {
      const voiceOpen = () => ev(() => window.neyoVoice.getState().open);
      await ev(() => { document.querySelector("#voice-btn").focus(); document.querySelector("#voice-btn").click(); });
      await open();
      await escape();
      await until(() => ev(() => document.querySelector("#settings-layer").hidden), "settings did not finish closing");
      assert.equal((await state()).open, false);
      assert.equal(await voiceOpen(), true);

      await click("#account-btn");
      await escape();
      await until(() => ev(() => document.querySelector("#account-menu").hidden), "account menu did not finish closing");
      assert.equal((await state()).menuHidden, true);
      assert.equal(await voiceOpen(), true);

      await viewport(390, 844);
      await until(() => ev(() => innerWidth === 390), "Viewport did not resize");
      await ev(() => { document.querySelector("#app").dataset.drawer = "open"; });
      await escape();
      assert.equal(await ev(() => document.querySelector("#app").dataset.drawer), "closed");
      assert.equal(await voiceOpen(), true);

      await ev(() => { document.querySelector("#model-picker").hidden = false; });
      await escape();
      assert.equal(await voiceOpen(), true);
      await ev(() => { document.querySelector("#model-picker").hidden = true; });

      await escape();
      assert.equal(await voiceOpen(), false);
      await viewport(1920, 1072);
    });
  } finally {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ id: 1000000, method: "Browser.close" }));
      await Promise.race([exited, sleep(3000)]);
    }
    ws?.close();
    if (process.platform !== "win32" && chrome.pid) {
      try { process.kill(-chrome.pid, "SIGKILL"); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
      await until(() => {
        try { process.kill(-chrome.pid, 0); return false; }
        catch (error) {
          if (error.code === "ESRCH") return true;
          if (error.code === "EPERM") return false;
          throw error;
        }
      }, "Chrome processes did not exit").catch(() => {});
    } else {
      chrome.kill();
    }
    await Promise.race([exited, sleep(2000)]);
    app.closeAllConnections?.();
    stub.closeAllConnections?.();
    app.close();
    stub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
