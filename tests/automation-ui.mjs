import fs from "node:fs";
import path from "node:path";

export const J = JSON.stringify;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error("Timed out: " + label + (last instanceof Error ? " " + last.message : last ? " " + J(last).slice(0, 600) : ""));
}

export const MONITOR = "window.__automationErrors=[];addEventListener('error',e=>window.__automationErrors.push(String(e.message)));addEventListener('unhandledrejection',e=>window.__automationErrors.push(String(e.reason)));";

export function automationUi(page) {
  const ev = (js) => page.evalJs(js);
  const u = { page, ev };
  u.click = async (selector) => {
    await until(() => ev("(() => {const e=document.querySelector(" + J(selector) + ");return Boolean(e && !e.disabled);})()"), "element " + selector);
    await ev("document.querySelector(" + J(selector) + ").click()");
  };
  u.clickText = async (scope, label) => {
    const expr = "(() => {const r=document.querySelector(" + J(scope) + ");return r && [...r.querySelectorAll('button')].find(b=>b.textContent.trim()===" + J(label) + ");})()";
    await until(() => ev("(() => {const b=" + expr + ";return Boolean(b && !b.disabled);})()"), label + " in " + scope);
    await ev(expr + ".click()");
  };
  u.text = (selector = ".automation-page") => ev("document.querySelector(" + J(selector) + ")?.textContent || ''");
  u.set = async (selector, value) => {
    await until(() => ev("Boolean(document.querySelector(" + J(selector) + "))"), "input " + selector);
    await ev("(() => {const e=document.querySelector(" + J(selector) + ");e.focus();e.value=" + J(value) + ";e.dispatchEvent(new Event('input',{bubbles:true}));})()");
  };
  u.key = async (key) => {
    const codes = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, " ": 32, Tab: 9 };
    const base = { key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: codes[key] };
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(key === "Enter" ? { text: "\r" } : key === " " ? { text: " " } : {}) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };
  u.viewport = async (width, height, theme = "light") => {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
    await ev("document.documentElement.dataset.theme=" + J(theme));
    await sleep(150);
  };
  u.close = async () => {
    if (await ev("Boolean(document.querySelector('#settings-layer') && !document.querySelector('#settings-layer').hidden)")) {
      await u.click(".settings-close");
      await until(() => ev("document.querySelector('#settings-layer').hidden"), "settings closed");
    }
  };
  u.open = async (kind) => {
    await u.close();
    await u.click("#menu-settings");
    await u.click('.settings-nav-item[data-section="' + kind + '"]');
    await until(() => ev("document.querySelector('.automation-page')?.dataset.kind === " + J(kind) + " && document.querySelector('.automation-list')?.dataset.loading === 'false'"), "loaded " + kind);
  };
  u.save = async ({ name, prompt, schedule }) => {
    await u.set("#routine-name", name);
    await u.set("#routine-prompt", prompt);
    await u.set("#routine-schedule", schedule);
    await u.click(".routine-form button[type=submit]");
  };
  u.create = async (routine) => {
    await u.open("routines");
    await u.click(".automation-head .automation-button");
    await u.save(routine);
  };
  u.routine = (id) => '.routine-row[data-routine="' + id + '"]';
  u.action = async (id, action) => {
    await u.click(u.routine(id) + " .automation-more");
    await u.click('.smenu-item[data-action="' + action + '"]');
  };
  u.items = (scope = ".automation-page") => ev("[...document.querySelectorAll(" + J(scope + " [data-item]") + ")].map(r=>({name:r.dataset.item,enabled:(r.getAttribute('role')==='menuitemcheckbox'?r:r.querySelector('[role=switch]'))?.getAttribute('aria-checked')==='true'}))");
  u.toggle = async (scope, name) => {
    const sel = scope + ' [data-item="' + name + '"]';
    const target = await ev("(() => {const r=document.querySelector(" + J(sel) + ");return r?.getAttribute('role')==='menuitemcheckbox' ? " + J(sel) + " : " + J(sel + " [role=switch]") + ";})()");
    await u.click(target);
  };
  u.state = (scope, name) => ev("(() => {const r=document.querySelector(" + J(scope + ' [data-item="' + name + '"]') + ");if(!r)return null;const s=r.getAttribute('role')==='menuitemcheckbox'?r:r.querySelector('[role=switch]');return {enabled:s?.getAttribute('aria-checked'),busy:s?.getAttribute('aria-disabled')==='true'};})()");
  u.waitState = (scope, name, enabled) => until(async () => {
    const s = await u.state(scope, name);
    return s && !s.busy && s.enabled === String(enabled);
  }, scope + " " + name + " = " + enabled);
  u.tools = async () => {
    await u.close();
    if (!(await ev("!document.querySelector('#attach-menu').hidden"))) await u.click("#attach-btn");
    if (!(await ev("Boolean(document.querySelector('#tools-submenu') && !document.querySelector('#tools-submenu').hidden)"))) await u.click(".attach-tools-item");
    await until(() => ev("document.querySelector('.tools-menu-list')?.dataset.loading === 'false' && !document.querySelector('#tools-submenu').hidden"), "tools submenu");
  };
  u.closeTools = async () => {
    if (await ev("!document.querySelector('#attach-menu').hidden")) await u.click("#attach-btn");
    await until(() => ev("document.querySelector('#attach-menu').hidden && (document.querySelector('#tools-submenu')?.hidden ?? true)"), "attach menu closed");
  };
  u.reload = async () => {
    await ev("window.__beforeReload=true");
    await page.send("Page.reload", { ignoreCache: true });
    await until(() => ev("!window.__beforeReload && document.readyState==='complete' && Boolean(document.querySelector('#menu-settings')) && Boolean(document.querySelector('#skills-popover'))"), "reload");
    await sleep(250);
  };
  u.capture = async (name) => {
    await sleep(150);
    await ev("(async()=>{await document.fonts.ready;const end=Date.now()+3000;while(Date.now()<end){const a=document.getAnimations().filter(x=>x.playState==='running'&&Number.isFinite(x.effect?.getComputedTiming().endTime));if(!a.length)break;await Promise.race([Promise.all(a.map(x=>x.finished.catch(()=>{}))),new Promise(r=>setTimeout(r,300))]);}await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));})()");
    if (process.env.P4_SCREENSHOT_DIR && name) {
      fs.mkdirSync(process.env.P4_SCREENSHOT_DIR,{recursive:true});
      const s = await page.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(process.env.P4_SCREENSHOT_DIR, name + ".png"), Buffer.from(s.data, "base64"));
    }
  };
  u.layout = async () => {
    const result = await ev("({errors:window.__automationErrors||[],overflow:document.documentElement.scrollWidth>innerWidth,content:(()=>{const c=document.querySelector('.settings-content');return Boolean(c&&!c.hidden&&!document.querySelector('#settings-layer').hidden&&c.scrollWidth>c.clientWidth+1);})()})");
    return result;
  };
  return u;
}
