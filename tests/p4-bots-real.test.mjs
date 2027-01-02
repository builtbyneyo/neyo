import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { openCdpPage } from "./browser-harness.mjs";

const BASE = process.env.P4_HERMES_BASE_URL || "";
const KEY = process.env.P4_HERMES_API_KEY || "";
const WEBAPP = process.env.P4_HERMES_WEBAPP_URL || "";
const TOKEN = process.env.P4_HERMES_WEBAPP_TOKEN || "";
const ENABLED = Boolean(BASE && KEY && WEBAPP && TOKEN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error("Timed out: " + label + " " + String(last));
}

test("real Hermes 5b: named bot creates, stores its own chats and soul, separates memory, and remains usable", { skip: !ENABLED, timeout: 180000 }, async (t) => {
  const profile = "aaa-5b-" + Date.now().toString(36);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-5b-real-"));
  const config = { hermesBaseUrl: BASE, hermesApiKey: KEY, hermesWebappUrl: WEBAPP, hermesWebappToken: TOKEN, dataDir };
  let app = null;
  let base = "";
  let created = false;
  let page = null;
  const start = async () => {
    app = createNeyoServer(config);
    await new Promise((r) => app.listen(0, "127.0.0.1", r));
    base = "http://127.0.0.1:" + app.address().port;
  };
  const stop = async () => {
    if (!app) return;
    const current = app;
    app = null;
    current.closeAllConnections?.();
    await new Promise((r) => current.close(r));
  };
  const dash = async (method, route, body) => {
    const res = await fetch(WEBAPP + route, {
      method,
      headers: { "X-Hermes-Session-Token": TOKEN, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const api = async (method, route, body) => {
    const res = await fetch(base + route, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  t.after(async () => {
    if (page) { await page.close().catch(() => {}); page = null; }
    await stop();
    if (created) {
      const removed = await dash("DELETE", "/api/profiles/" + encodeURIComponent(profile));
      if (removed.status < 200 || removed.status >= 300) throw new Error("Could not delete test profile " + profile + ": " + removed.status);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await start();
  const defaultSoul = await dash("GET", "/api/profiles/default/soul");
  const make = await api("POST", "/api/bots", { name: profile });
  created = make.status === 201 || make.status === 502;
  assert.equal(make.status, 201, JSON.stringify(make.data));

  await t.test("P4-R23 real Hermes lists profiles with default first", async () => {
    const listed = await api("GET", "/api/bots");
    assert.equal(listed.status, 200);
    assert.equal(listed.data.bots[0].id, "default");
    assert.ok(listed.data.bots.some((b) => b.id === profile));
  });

  const soul = "You are a test assistant for Neyo 5b. Keep every answer short.";
  await t.test("P4-R25 P4-R26 P4-C051 P4-C052 soul is stored only in the chosen profile", async () => {
    const saved = await api("PUT", "/api/bots/" + profile + "/soul", { content: soul });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal((await dash("GET", "/api/profiles/" + profile + "/soul")).data.content, soul);
    assert.equal((await dash("GET", "/api/profiles/default/soul")).data.content, defaultSoul.data.content);
    assert.equal((await api("GET", "/api/bots/missing-5b-bot/soul")).status, 404);
  });

  let sessionId = "";
  const chat = async (message, sid) => {
    const res = await fetch(base + "/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId: "real5b_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), message, ...(sid ? { sessionId: sid } : { profile }) }),
      signal: AbortSignal.timeout(60000),
    });
    const text = await res.text();
    assert.equal(res.status, 200, text.slice(0, 500));
    assert.doesNotMatch(text, /event: neyo\.error/);
    return text;
  };
  const first = "Hello bot 5b first " + profile;
  const second = "Hello bot 5b second " + profile;
  await t.test("P4-R24 P4-S07 named-bot chat is stored only under that profile and survives Neyo restart", async () => {
    const stream = await chat(first);
    sessionId = (stream.match(/"sessionId":"([^"]+)"/) || [])[1] || "";
    assert.ok(sessionId, stream.slice(0, 600));
    const own = await dash("GET", "/api/profiles/sessions?profile=" + profile + "&limit=100");
    assert.ok(own.data.sessions.some((s) => String(s.id || s.session_id) === sessionId));
    const defaults = await api("GET", "/api/bots/default/sessions");
    assert.equal(defaults.status, 200);
    assert.equal(defaults.data.sessions.some((s) => s.id === sessionId), false);
    await stop();
    await start();
    await chat(second, sessionId);
    const history = await api("GET", "/hermes/api/sessions/" + sessionId + "/messages?order=oldest");
    assert.equal(history.status, 200);
    const users = history.data.data.filter((m) => m.role === "user").map((m) => String(m.content));
    assert.ok(users.some((m) => m.includes(first)));
    assert.ok(users.some((m) => m.includes(second)));
    assert.ok(history.data.data.some((m) => m.role === "assistant" && String(m.content || "").trim()));
  });

  await t.test("P4-R27 P4-C056 P4-C057 memory matches Hermes and exposes no profile key", async () => {
    const mem = await api("GET", "/api/bots/" + profile + "/memory");
    assert.equal(mem.status, 200, JSON.stringify(mem.data));
    const graph = await dash("GET", "/api/learning/graph?profile=" + profile);
    const nodes = (graph.data.nodes || []).filter((n) => n.kind === "memory");
    assert.deepEqual(mem.data.agent.map((m) => m.id).sort(), nodes.filter((n) => n.memorySource === "memory").map((n) => n.id).sort());
    assert.deepEqual(mem.data.user.map((m) => m.id).sort(), nodes.filter((n) => n.memorySource === "profile").map((n) => n.id).sort());
    const pending = await api("GET", "/api/bots/" + profile + "/memory/pending");
    const upstream = await dash("GET", "/api/memory/pending?profile=" + profile);
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.data.items.map((i) => i.id), upstream.data.items.map((i) => String(i.id)));
    const listed = await api("GET", "/api/bots");
    const text = JSON.stringify([listed.data, mem.data, pending.data]);
    assert.equal(text.includes(KEY), false);
    assert.equal(text.includes(TOKEN), false);
    const wrong = await fetch(BASE + "/p/" + profile + "/api/sessions?limit=1", { headers: { Authorization: "Bearer " + KEY } });
    assert.equal(wrong.status, 401);
  });

  await t.test("P4-C056 real Hermes browser opens named bot history and bot settings", async () => {
    assert.ok(sessionId);
    page = await openCdpPage(base, 1280, 800, t);
    await until(() => page.evalJs("Boolean(document.querySelector(\"#bots\")) && document.querySelectorAll(\".bot-row\").length > 0"), "bots");
    const selector = ".bot-row[data-bot=\"" + profile + "\"]";
    await until(() => page.evalJs("Boolean(document.querySelector(" + JSON.stringify(selector) + "))"), "named bot row");
    await page.evalJs("document.querySelector(" + JSON.stringify(selector + " .bot-open") + ").click()");
    await until(() => page.evalJs("document.getElementById(\"messages\")?.textContent.includes(" + JSON.stringify(second) + ")"), "named bot history in UI");
    assert.equal(await page.evalJs("document.documentElement.dataset.bot"), profile);
    await page.evalJs("document.querySelector(" + JSON.stringify(selector + " .bot-more") + ").click()");
    await until(() => page.evalJs("[...document.querySelectorAll(\"[role=menuitem]\")].some(e => e.textContent.trim() === \"Bot settings\")"), "bot settings menu");
    await page.evalJs("[...document.querySelectorAll(\"[role=menuitem]\")].find(e => e.textContent.trim() === \"Bot settings\").click()");
    await until(() => page.evalJs("document.querySelector(\".bot-settings-field\")?.value === " + JSON.stringify(soul)), "stored soul in UI");
    if (process.env.P4_SCREENSHOT_DIR) {
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(process.env.P4_SCREENSHOT_DIR, "5b-real-bot-settings-1280.png"), Buffer.from(shot.data, "base64"));
      await page.evalJs("document.querySelector(\".bot-settings-actions button\").click()");
      await sleep(300);
      const side = await page.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(process.env.P4_SCREENSHOT_DIR, "5b-real-named-bot-chat-1280.png"), Buffer.from(side.data, "base64"));
    }
    await page.close();
    page = null;
  });

  await t.test("P4-RC08 deleting the named-bot chat removes it from Hermes", async () => {
    assert.ok(sessionId);
    const del = await api("DELETE", "/api/chat/sessions/" + sessionId);
    assert.ok(del.status >= 200 && del.status < 300, JSON.stringify(del));
    const own = await dash("GET", "/api/profiles/sessions?profile=" + profile + "&limit=100");
    assert.equal(own.data.sessions.some((s) => String(s.id || s.session_id) === sessionId), false);
  });
});
