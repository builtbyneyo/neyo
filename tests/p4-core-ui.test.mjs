import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchChrome, closeChrome } from "./chrome-helper.mjs";
import { createServer } from "node:http";
import { createNeyoServer } from "../server/index.mjs";
import { attachCdp } from "./cdp-send.mjs";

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
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const close = (server) => new Promise((resolve) => server.close(() => resolve()));

async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(message);
}

function fakeHermes(state) {
  return createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    state.requests.push({ method: req.method, url: req.url, body });
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/v1/health") return json(200, { status: "ok", version: state.version });
    if (url.pathname === "/v1/capabilities") return json(200, { features: { session_chat_streaming: true } });
    if (url.pathname === "/api/model/options") return json(200, { model: "example-cedar", providers: [{ models: ["example-atlas", "example-cedar"] }] });
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return json(200, { data: [...state.sessions.values()].map((s) => ({ ...s, title: s.title, message_count: s.messages.length })) });
    }
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      const id = "sess_" + (++state.created);
      const title = JSON.parse(body || "{}").title || "chat";
      state.sessions.set(id, { id, title, messages: [], model: "example-cedar", input_tokens: 0, output_tokens: 0 });
      return json(201, { session: { id } });
    }
    const m = url.pathname.match(/^\/api\/sessions\/([^/]+)(\/messages|\/chat\/stream|\/model)?$/);
    if (m) {
      const session = state.sessions.get(m[1]);
      if (!session) return json(404, { error: "not found" });
      if (m[2] === "/messages") return json(200, { data: session.messages });
      if (m[2] === "/model") {
        session.model = JSON.parse(body || "{}").model;
        return json(200, { runtime: { model: session.model } });
      }
      if (m[2] === "/chat/stream") {
        const input = JSON.parse(body || "{}");
        state.streams.push(input);
        session.messages.push({ role: "user", content: input.message });
        res.writeHead(200, { "content-type": "text/event-stream" });
        const run = "run_browser" + state.streams.length;
        const send = (event, data) => res.write("event: " + event + "\ndata: " + JSON.stringify({ ...data, run_id: run }) + "\n\n");
        send("run.started", {});
        if (state.tool) {
          send("tool.started", { tool_name: "terminal", preview: "echo hi" });
          send("tool.completed", { tool_name: "terminal", preview: null });
        }
        send("assistant.delta", { delta: "Partial " });
        const finish = () => {
          if (res.writableEnded) return;
          send("assistant.delta", { delta: "answer" });
          const reasoning = "worked it out";
          if (state.tool) session.messages.push({ role: "tool", tool_name: "terminal", content: "hi" });
          session.messages.push({ role: "assistant", content: "Partial answer", reasoning });
          session.input_tokens += 11;
          session.output_tokens += 3;
          send("assistant.completed", { content: "Partial answer" });
          send("run.completed", { messages: session.messages.filter((row) => row.role !== "user") });
          res.end();
        };
        if (state.stall) state.pendingFinish = finish;
        else setTimeout(finish, state.delay || 150);
        return;
      }
      if (!m[2]) return json(200, { session });
    }
    if (req.method === "POST" && /\/stop$/.test(url.pathname)) {
      state.stops++;
      if (state.pendingFinish) {
        const finish = state.pendingFinish;
        state.pendingFinish = null;
        finish();
      }
      return json(200, { status: "stopping" });
    }
    json(404, { error: "not found" });
  });
}

test("chunk 1 chat UI", { timeout: 120000 }, async (t) => {
  assert.ok(chromePath, "Chrome or Edge is required");
  const state = { version: "1.1.2", requests: [], sessions: new Map(), created: 0, streams: [], stops: 0, stall: false, tool: false };
  const upstream = fakeHermes(state);
  await listen(upstream);
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-p4-ui-"));
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + upstream.address().port, hermesApiKey: "ui-canary-key", dataDir });
  await listen(app);
  const origin = "http://127.0.0.1:" + app.address().port;
  const { chrome, exited, profile, port } = await launchChrome(chromePath, "neyo-p4-ui-");
  let ws;
  try {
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
    const send = attachCdp(ws);
    async function ev(fn, arg) {
      const expression = "(" + fn.toString() + ")(" + JSON.stringify(arg ?? null) + ")";
      let last = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        try {
          const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
          return result.result.value;
        } catch (error) {
          last = error;
          if (!/navigated or closed|Inspected target/i.test(String(error && error.message))) throw error;
          await sleep(80);
        }
      }
      throw last;
    }
    const viewport = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 768 });
    await send("Page.enable");
    await viewport(1280, 800);
    await send("Page.navigate", { url: origin + "/" });
    await until(() => ev(() => Boolean(document.querySelector("#input"))), "App did not load");
    await sleep(400);

    async function typeAndSend(text) {
      await ev((value) => {
        const input = document.querySelector("#input");
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector("#composer").requestSubmit();
      }, text);
    }

    await t.test("P4-R02 P4-R32 streaming text, thinking indicator and stored reasoning", async () => {
      state.delay = 700;
      await typeAndSend("Stream please");
      const thinking = await until(() => ev(() => document.querySelector(".thinking")?.textContent || ""), "thinking indicator missing");
      assert.match(thinking, /Thinking/);
      const partial = await until(() => ev(() => {
        const live = document.querySelector(".live-reply .message-body")?.textContent || "";
        return live.includes("Partial") && !live.includes("answer") ? live : "";
      }), "partial stream not shown before completion");
      assert.match(partial, /Partial/);
      await until(() => ev(() => !document.querySelector(".live-reply") && document.body.innerText.includes("Partial answer")), "reply did not settle");
      const thought = await ev(() => document.querySelector(".thought")?.textContent || "");
      assert.match(thought, /worked it out/);
      assert.equal(state.streams.length, 1);
    });

    await t.test("P4-R39 P4-C038 token usage for the open chat", async () => {
      const usage = await until(() => ev(() => {
        const node = document.querySelector("#token-usage");
        return node && !node.hidden ? node.textContent : "";
      }), "usage not shown");
      assert.match(usage, /Input 11/);
      assert.match(usage, /Output 3/);
    });

    await t.test("P4-R33 P4-C010 tool progress and result", async () => {
      state.tool = true;
      state.delay = 400;
      await typeAndSend("Use a tool");
      const step = await until(() => ev(() => [...document.querySelectorAll(".tool-step")].map((n) => n.textContent).join(" | ")), "tool step missing");
      assert.match(step, /terminal/);
      await until(() => ev(() => !document.querySelector(".live-reply")), "tool reply did not settle");
      const stored = await ev(() => [...document.querySelectorAll(".tool-step")].map((n) => n.textContent).join(" | "));
      assert.match(stored, /terminal/);
      assert.match(stored, /hi/);
      state.tool = false;
    });

    await t.test("P4-C009 reasoning effort is sent with the turn", async () => {
      await ev(() => {
        document.querySelector("#model-pill").click();
        const select = document.querySelector("#reasoning-effort");
        select.value = "low";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await typeAndSend("Effort check");
      await until(() => state.streams.some((s) => s.message === "Effort check"), "effort turn not sent");
      const sent = state.streams.find((s) => s.message === "Effort check");
      assert.deepEqual(sent.model_options, { reasoning: { enabled: true, effort: "low" } });
      await until(() => ev(() => !document.querySelector(".live-reply")), "effort reply did not settle");
    });

    await t.test("P4-R03 stop control is visible while streaming", async () => {
      state.stall = true;
      await typeAndSend("Long answer");
      await until(() => ev(() => !document.querySelector("#stop-btn").hidden), "stop button hidden while streaming");
      const sendHidden = await ev(() => getComputedStyle(document.querySelector("#send-btn")).display === "none" || document.querySelector("#send-btn").hidden);
      assert.equal(sendHidden, true);
      await ev(() => document.querySelector("#stop-btn").click());
      await until(() => state.stops === 1, "stop not requested");
      state.stall = false;
      // stalled fake stream stays open until the test ends it
      state.pendingFinish?.();
    });

    await t.test("P4-R07 P4-C115 unsupported version banner and About version", async () => {
      state.version = "2.0.0";
      await send("Page.reload");
      const banner = await until(() => ev(() => {
        const node = document.querySelector("#hermes-banner");
        return node && !node.hidden ? node.textContent : "";
      }), "unsupported banner missing");
      assert.match(banner, /2\.0\.0/);
      assert.match(banner, /1\.1\.2/);
      state.version = "1.1.2";
      await send("Page.reload");
      await until(() => ev(() => document.querySelector("#hermes-banner")?.hidden), "banner did not clear");
    });

    await t.test("P4-R41 P4-RC01 draft kept when send fails", async () => {
      await close(upstream);
      await sleep(1500);
      await ev(() => {
        const input = document.querySelector("#input");
        input.value = "Keep this draft";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await sleep(200);
      await send("Page.reload");
      const draft = await until(() => ev(() => Object.keys(localStorage).filter((k) => k.startsWith("neyo.draft.")).map((k) => localStorage.getItem(k)).find((v) => v === "Keep this draft") || ""), "draft not kept: " + JSON.stringify(await ev(() => ({ ...localStorage, input: document.querySelector("#input")?.value }))));
      assert.equal(draft, "Keep this draft");
      await until(() => ev(() => document.querySelector("#input")?.value === "Keep this draft"), "draft not shown after reload");
      await typeAndSend("Keep this draft");
      await sleep(500);
      const recovery = await until(() => ev(() => {
        const box = document.querySelector("#recovery");
        return box && !box.hidden ? box.textContent : "";
      }), "recovery message missing " + JSON.stringify(await ev(() => ({ input: document.querySelector("#input").value, banner: document.querySelector("#hermes-banner")?.textContent, bannerHidden: document.querySelector("#hermes-banner")?.hidden, error: document.querySelector("#error")?.textContent, recovery: document.querySelector("#recovery")?.outerHTML, storage: { ...localStorage } }))));
      assert.match(recovery, /unavailable|kept|not sent/i);
      const retryVisible = await ev(() => !document.querySelector("#retry-btn").hidden);
      assert.equal(retryVisible, true);
    });

    await t.test("P4-S01 browser storage has no key", async () => {
      const dump = await ev(() => JSON.stringify({ ...localStorage }) + document.documentElement.outerHTML);
      assert.ok(!dump.includes("ui-canary-key"));
    });
  } finally {
    if (ws) ws.close();
    await closeChrome(chrome, exited);
    if (profile) rmSync(profile, { recursive: true, force: true });
    await close(app);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
