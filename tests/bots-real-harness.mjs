import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";
import { openCdpPage } from "./browser-harness.mjs";

export const BASE = process.env.P4_HERMES_BASE_URL || "";
export const KEY = process.env.P4_HERMES_API_KEY || "";
export const WEBAPP = process.env.P4_HERMES_WEBAPP_URL || "";
export const TOKEN = process.env.P4_HERMES_WEBAPP_TOKEN || "";
export const HOME = process.env.P4_HERMES_HOME || "";
export const ENABLED = Boolean(BASE && KEY && WEBAPP && TOKEN && HOME && process.env.P4_SCRIPTED_REAL === "1");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const J = JSON.stringify;

export async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error("Timed out: " + label + (last instanceof Error ? " " + last.message : ""));
}

export async function setupBots(t, prefix) {
  assert.equal(new URL(BASE).port, "8652", "only isolated Hermes may be modified");
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
  const A = "aa-" + prefix + "a-" + suffix, B = "aa-" + prefix + "b-" + suffix, C = "aa-" + prefix + "c-" + suffix, D = "aa-" + prefix + "d-" + suffix;
  const profiles = [A, B, C, D];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-5b-ui-"));
  const app = createNeyoServer({ hermesBaseUrl: BASE, hermesApiKey: KEY, hermesWebappUrl: WEBAPP, hermesWebappToken: TOKEN, dataDir });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const h = { A, B, C, D, suffix, profiles, app, page: null, exposed: [], sessions: {}, base: "http://127.0.0.1:" + app.address().port };
  async function request(origin, method, route, body, headers = {}) {
    const res = await fetch(origin + route, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body !== undefined ? J(body) : undefined,
      signal: AbortSignal.timeout(90000),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { status: res.status, data, text };
  }
  h.dash = (method, route, body) => request(WEBAPP, method, route, body, { "X-Hermes-Session-Token": TOKEN });
  h.api = async (method, route, body) => {
    const r = await request(h.base, method, route, body);
    h.exposed.push(r.text);
    return r;
  };
  t.after(async () => {
    if (h.page) { await h.page.close().catch(() => {}); h.page = null; }
    app.close();
    const failures = [];
    const listed = await h.dash("GET", "/api/profiles");
    for (const p of profiles) {
      if (!(listed.data?.profiles || []).some((x) => x.name === p)) continue;
      const r = await h.dash("DELETE", "/api/profiles/" + encodeURIComponent(p));
      if (r.status < 200 || r.status >= 300) failures.push(p + ":" + r.status);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    assert.deepEqual(failures, []);
  });
  h.configure = async (p) => {
    const r = await h.dash("PUT", "/api/config?profile=" + p, {
      profile: p,
      config: {
        model: { provider: "custom:ninfer", base_url: "http://127.0.0.1:19681/v1", default: "scripted-mock", context_length: 262144, api_mode: "chat_completions" },
        providers: { ninfer: { api: "http://127.0.0.1:19681/v1", name: "ninfer (local)", default_model: "scripted-mock", models: ["scripted-mock"] } },
        memory: { memory_enabled: true, user_profile_enabled: true, write_approval: true },
        platform_toolsets: { api_server: ["hermes-api-server", "clarify", "memory"] },
      },
    });
    assert.equal(r.status, 200, r.text);
  };
  const dir = (p) => path.join(HOME, "profiles", p, "memories");
  h.stored = (p, kind) => {
    const f = path.join(dir(p), kind === "user" ? "USER.md" : "MEMORY.md");
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split(/\r?\n§\r?\n/).map((x) => x.trim()).filter(Boolean) : [];
  };
  for (const p of [A, B]) {
    const r = await h.api("POST", "/api/bots", { name: p });
    assert.equal(r.status, 201, r.text);
    await h.configure(p);
    fs.mkdirSync(dir(p), { recursive: true });
  }
  fs.writeFileSync(path.join(dir(A), "MEMORY.md"), "Agent A keeps the blue notebook.\n§\nAgent A deletes this extra note.");
  fs.writeFileSync(path.join(dir(A), "USER.md"), "User A prefers morning meetings.\n§\nUser A deletes this extra note.");
  fs.writeFileSync(path.join(dir(B), "MEMORY.md"), "Agent B private orange marker.");
  fs.writeFileSync(path.join(dir(B), "USER.md"), "User B private violet marker.");

  h.newSession = async (p) => {
    const r = await h.api("POST", "/api/chat/sessions", { title: "Check " + p, profile: p });
    const id = r.data?.session?.id || r.data?.session_id || r.data?.id;
    assert.ok(id, r.text);
    return id;
  };
  h.chat = async (p, message, sid = h.sessions[p]) => {
    const r = await h.api("POST", "/api/chat", {
      turnId: "ui5b_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
      message, ...(sid ? { sessionId: sid } : { profile: p }),
    });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.doesNotMatch(r.text, /event: neyo\.error/);
    const id = sid || (r.text.match(/"sessionId":"([^"]+)"/) || [])[1];
    assert.ok(id, r.text.slice(0, 600));
    if (!h.sessions[p]) h.sessions[p] = id;
    return r.text;
  };
  h.history = async (p, sid = h.sessions[p]) => {
    const r = await h.api("GET", "/hermes/api/sessions/" + sid + "/messages?order=oldest");
    assert.equal(r.status, 200, r.text);
    return r.data.data || [];
  };
  h.pending = async (p) => {
    const r = await h.dash("GET", "/api/memory/pending?profile=" + p);
    assert.equal(r.status, 200, r.text);
    return r.data.items;
  };
  await h.chat(A, "Alpha history marker " + suffix);
  await h.chat(B, "Beta history marker " + suffix);

  const monitor = "window.__errors=[];addEventListener('error',e=>window.__errors.push(String(e.message)));addEventListener('unhandledrejection',e=>window.__errors.push(String(e.reason)));";
  h.page = await openCdpPage(h.base, 1920, 1072, t, monitor);
  const ev = h.ev = (js) => h.page.evalJs(js);
  h.click = async (selector) => {
    await until(() => ev("Boolean(document.querySelector(" + J(selector) + "))"), "element " + selector);
    await ev("document.querySelector(" + J(selector) + ").click()");
  };
  h.text = (selector = "#messages") => ev("document.querySelector(" + J(selector) + ")?.textContent || ''");
  h.setValue = async (selector, value) => {
    await until(() => ev("Boolean(document.querySelector(" + J(selector) + "))"), "input " + selector);
    await ev("(() => { const e=document.querySelector(" + J(selector) + "); e.value=" + J(value) + "; e.dispatchEvent(new Event('input',{bubbles:true})); })()");
  };
  h.clickText = async (scope, label) => {
    const expr = "(() => { const root=document.querySelector(" + J(scope) + "); return root && [...root.querySelectorAll('button')].find(b=>b.textContent.trim()===" + J(label) + "); })()";
    await until(() => ev("(() => { const b=" + expr + "; return Boolean(b && !b.disabled); })()"), label + " in " + scope);
    await ev(expr + ".click()");
  };
  h.key = async (k) => {
    const info = { Enter: ["Enter", 13], Escape: ["Escape", 27] }[k];
    await h.page.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: info[0], windowsVirtualKeyCode: info[1], ...(k === "Enter" ? { text: "\r" } : {}) });
    await h.page.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: info[0], windowsVirtualKeyCode: info[1] });
  };
  h.viewport = (width, height, theme = "dark") => Promise.all([
    h.page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 }),
    ev("document.documentElement.dataset.theme=" + J(theme)),
  ]);
  h.capture = async (name) => {
    await sleep(150);
    await ev("(async()=>{ await document.fonts.ready; const end=Date.now()+3000; while(Date.now()<end){ const a=document.getAnimations().filter(x=>x.playState==='running' && Number.isFinite(x.effect?.getComputedTiming().endTime)); if(!a.length) break; await Promise.race([Promise.all(a.map(x=>x.finished.catch(()=>{}))),new Promise(r=>setTimeout(r,300))]); } await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); })()");
    if (!process.env.P4_SCREENSHOT_DIR || !name) return;
    const s = await h.page.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(process.env.P4_SCREENSHOT_DIR, name + ".png"), Buffer.from(s.data, "base64"));
  };
  h.openBot = async (p) => {
    await until(() => ev("document.querySelectorAll('.bot-row').length > 0"), "bot list");
    const sel = '.bot-row[data-bot="' + p + '"] .bot-open';
    if (!(await ev("Boolean(document.querySelector(" + J(sel) + "))")) && await ev("!document.querySelector('#bots-toggle').hidden")) await h.click("#bots-toggle");
    const before = await h.ev("document.documentElement.dataset.bot");
    await ev("document.querySelector('#messages').dataset.testOpening='1'");
    await h.click(sel);
    await until(() => ev("document.documentElement.dataset.bot === " + J(p)), "active bot " + p);
    const own = (await h.dash("GET", "/api/profiles/sessions?profile=" + p + "&limit=100&order=recent")).data.sessions || [];
    if (own.length) {
      await until(() => ev("(() => {const m=document.querySelector('#messages');return " + J(own.map((s) => String(s.id || s.session_id))) + ".includes(m.dataset.sessionId) && m.dataset.loading !== 'true';})()"), "open bot " + p);
    } else {
      await until(() => ev("document.querySelector('#chat').dataset.mode === 'home'"), "new chat for " + p);
    }
    await sleep(before === p ? 250 : 150);
  };
  h.reload = async () => {
    await h.page.send("Page.reload", { ignoreCache: true });
    await sleep(300);
    await until(() => ev("document.readyState === 'complete' && document.querySelectorAll('.bot-row').length > 0"), "reload");
  };
  h.closeSettings = async () => {
    if (await ev("Boolean(document.querySelector('#settings-layer') && !document.querySelector('#settings-layer').hidden)")) {
      await h.click(".settings-close");
      await until(() => ev("document.querySelector('#settings-layer').hidden"), "settings closed");
    }
  };
  h.openMemory = async (p) => {
    await h.closeSettings();
    await h.click("#menu-settings");
    await h.click('.settings-nav-item[data-section="memory"]');
    await until(() => ev("document.querySelector('.memory-profile')?.textContent === " + J(p === "default" ? "Neyo" : p) + " && [...document.querySelectorAll('.memory-group')].some(g=>g.textContent.includes('Agent memory'))"), "memory for " + p);
  };
  h.memoryUi = () => ev("[...document.querySelectorAll('.memory-group')].map(g=>({title:g.querySelector('.settings-section-label')?.textContent,items:[...g.querySelectorAll('.memory-text')].map(e=>e.textContent)}))");
  return h;
}
