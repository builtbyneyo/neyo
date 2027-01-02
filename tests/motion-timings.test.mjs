import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createNeyoServer } from "../server/index.mjs";
import { launchChrome, closeChrome } from "./chrome-helper.mjs";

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

async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(40);
  }
  throw new Error(message);
}

const easeOut = "cubic-bezier(0.22, 1, 0.36, 1)";
const pop = "cubic-bezier(0.16, 1, 0.3, 1)";

function phone(width) {
  return width <= 768;
}

const ROWS = [
  {
    name: "Desktop sidebar expand",
    setup: "document.querySelector('#app').dataset.sidebar = 'open'; document.querySelector('#app').dataset.drawer = 'closed';",
    selector: "#sidebar",
    kind: "transition",
    expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-in" }
      : { duration: "0.17s, 0.11s, 0s", delay: "0s, 0s, 0s", timing: easeOut + ", ease, linear" },
  },
  {
    name: "Desktop sidebar collapse",
    setup: "document.querySelector('#app').dataset.sidebar = 'collapsed'; document.querySelector('#app').dataset.drawer = 'closed';",
    selector: "#sidebar",
    kind: "transition",
    expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-in" }
      : { duration: "0.09s, 0.08s, 0s", delay: "0s, 0.07s, 0.15s", timing: "ease, ease, linear" },
  },
  {
    name: "iPhone drawer open",
    setup: "document.querySelector('#app').dataset.sidebar = 'open'; document.querySelector('#app').dataset.drawer = 'open';",
    selector: "#sidebar",
    kind: "transition",
    extra: { selector: "#backdrop", kind: "transition", expect: (w) => phone(w)
      ? { duration: "0.13s", delay: "0s", timing: "ease" }
      : { duration: "0s", delay: "0s", timing: "ease" } },
    expect: (w) => phone(w)
      ? { duration: "0.165s", delay: "0.09s", timing: easeOut }
      : { duration: "0.17s, 0.11s, 0s", delay: "0s, 0s, 0s", timing: easeOut + ", ease, linear" },
  },
  {
    name: "iPhone drawer close",
    setup: "document.querySelector('#app').dataset.sidebar = 'open'; document.querySelector('#app').dataset.drawer = 'closed';",
    selector: "#sidebar",
    kind: "transition",
    extra: { selector: "#backdrop", kind: "transition", expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-in" }
      : { duration: "0s", delay: "0s", timing: "ease" } },
    expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-in" }
      : { duration: "0.17s, 0.11s, 0s", delay: "0s, 0s, 0s", timing: easeOut + ", ease, linear" },
  },
  {
    name: "Model picker open",
    setup: "document.querySelector('#model-pill').click(); const p = document.querySelector('#model-picker'); p.classList.remove('motion-leave', 'motion-enter');",
    selector: "#model-picker",
    kind: "transition",
    expect: (w) => w <= 700
      ? { duration: "0.2s, 0.2s", delay: "0s, 0s", timing: easeOut + ", " + easeOut }
      : { duration: "0.12s, 0.12s", delay: "0s, 0s", timing: pop + ", " + pop },
  },
  {
    name: "Model picker close",
    setup: "document.querySelector('#model-pill').setAttribute('aria-expanded', 'true'); const p = document.querySelector('#model-picker'); p.hidden = false; p.classList.add('motion-leave');",
    selector: "#model-picker",
    kind: "transition",
    expect: (w) => w <= 700
      ? { duration: "0.2s, 0.2s", delay: "0s, 0s", timing: easeOut + ", " + easeOut }
      : { duration: "0.05s, 0.05s", delay: "0s, 0s", timing: "ease-in, ease-in" },
  },
  {
    name: "Account menu open",
    setup: "const m = document.querySelector('#account-menu'); m.hidden = false; m.classList.remove('motion-leave');",
    selector: "#account-menu",
    kind: "transition",
    expect: (w) => phone(w)
      ? { duration: "0.12s, 0.12s, 0s", delay: "0s, 0s, 0s", timing: pop + ", " + pop + ", linear" }
      : { duration: "0.03s, 0.03s", delay: "0s, 0s", timing: "linear, linear" },
  },
  {
    name: "Account menu close",
    setup: "const m = document.querySelector('#account-menu'); m.hidden = false; m.classList.add('motion-leave');",
    selector: "#account-menu",
    kind: "transition",
    expect: (w) => phone(w)
      ? { duration: "0.12s, 0.12s, 0s", delay: "0s, 0s, 0s", timing: pop + ", " + pop + ", linear" }
      : { duration: "0.03s, 0.03s", delay: "0s, 0s", timing: "linear, linear" },
  },
  {
    name: "Settings open",
    setup: "const s = document.querySelector('#settings-layer'); s.hidden = false; s.classList.remove('motion-leave');",
    selector: ".settings-layer",
    kind: "transition",
    extra: { selector: ".settings-dialog", kind: "transition", expect: (w) => phone(w)
      ? { duration: "0s", delay: "0s", timing: "ease" }
      : { duration: "0.15s, 0.15s", delay: "0s, 0s", timing: "ease, " + easeOut } },
    expect: (w) => phone(w)
      ? { duration: "0.18s", delay: "0s", timing: "ease-out" }
      : { duration: "0.15s", delay: "0s", timing: pop },
  },
  {
    name: "Settings close",
    setup: "const s = document.querySelector('#settings-layer'); s.hidden = false; s.classList.add('motion-leave');",
    selector: ".settings-layer",
    kind: "transition",
    extra: { selector: ".settings-dialog", kind: "transition", expect: (w) => phone(w)
      ? { duration: "0.2s", delay: "0s", timing: "ease-in" }
      : { duration: "0.1s, 0.1s", delay: "0s, 0s", timing: "ease-in, ease-in" } },
    expect: (w) => phone(w)
      ? { duration: "0.2s", delay: "0s", timing: "ease-in" }
      : { duration: "0.1s, 0.1s", delay: "0s, 0s", timing: "ease-in, ease-in" },
  },
  {
    name: "Composer focus",
    setup: "",
    selector: "#composer",
    kind: "transition",
    expect: () => ({ duration: "0.03s, 0.14s", delay: "0s, 0s", timing: "ease, ease" }),
  },
  {
    name: "Button press",
    setup: "",
    selector: "#sidebar-collapse",
    kind: "transition",
    expect: () => ({ duration: "0.09s", delay: "0s", timing: "ease" }),
  },
  {
    name: "Initial app load",
    setup: "",
    selector: "#app",
    kind: "animation",
    expect: () => ({ duration: "0s", delay: "0s", timing: "ease", name: "none" }),
  },
  {
    name: "Voice mode open stage",
    setup: "document.querySelector('#voice-stage').hidden = false;",
    selector: "#voice-stage",
    kind: "animation",
    expect: (w) => phone(w)
      ? { duration: "0.16s", delay: "0s", timing: "ease-out", name: "voice-in" }
      : { duration: "0.22s", delay: "0s", timing: "ease-out", name: "voice-in" },
  },
  {
    name: "Voice mode open waveform",
    setup: "document.querySelector('#composer').dataset.voice = 'listening';",
    selector: "#voice-wave",
    kind: "animation",
    expect: (w) => phone(w)
      ? { duration: "0.16s", delay: "0s", timing: "ease-out", name: "wave-in" }
      : { duration: "0.22s", delay: "0s", timing: "ease-out", name: "wave-in" },
  },
  {
    name: "Voice mode close",
    setup: "document.querySelector('#chat').classList.add('voice-return');",
    selector: "#home-header",
    kind: "animation",
    extra: { selector: "#suggestions", kind: "animation", expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-out", name: "home-return-phone" }
      : { duration: "0.13s", delay: "0.1s", timing: "ease-out", name: "home-return" } },
    expect: (w) => phone(w)
      ? { duration: "0.1s", delay: "0s", timing: "ease-out", name: "home-return-phone" }
      : { duration: "0.13s", delay: "0.1s", timing: "ease-out", name: "home-return" },
  },
  {
    name: "Voice orb formation",
    setup: "document.querySelector('#voice-stage').dataset.status = 'listening';",
    selector: "#voice-orb",
    kind: "animation",
    expect: () => ({ duration: "0.36s", delay: "0s", timing: easeOut, name: "orb-form" }),
  },
  {
    name: "Voice mute",
    setup: "document.querySelector('#voice-stage').dataset.status = 'muted';",
    selector: "#voice-orb",
    kind: "animation",
    expect: () => ({ duration: "0.16s", delay: "0s", timing: "ease", name: "orb-mute" }),
  },
  {
    name: "Voice speaking waveform",
    setup: "window.neyoVoice?.setState({ status: 'speaking' });",
    selector: "#voice-wave rect",
    kind: "animation",
    expect: () => ({ duration: "0.9s", delay: "0s", timing: "ease-in-out", name: "bar-pulse" }),
  },
];

test("computed duration, delay and easing of every TIMINGS.md animation", { timeout: 90000 }, async () => {
  assert.ok(chromePath, "Chrome or Edge is required");
  const stub = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url === "/v1/health") res.end(JSON.stringify({ status: "ok", version: "1.1.2" }));
    else if (req.url === "/api/model/options") res.end(JSON.stringify({ model: "Auto", providers: [{ slug: "local", name: "Local", models: ["Auto", "Fast"] }] }));
    else res.end(JSON.stringify({ object: "list", data: [] }));
  });
  await listen(stub);
  const app = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + stub.address().port, hermesApiKey: "", userLabel: "Alex" });
  await listen(app);
  const launched = await launchChrome(chromePath, "neyo-timings-");
  const { chrome, exited, profile, port } = launched;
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
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const ev = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "evaluate failed");
      return result.result.value;
    };
    await send("Page.enable");
    await send("Page.navigate", { url: "http://127.0.0.1:" + app.address().port + "/" });
    await until(() => ev("document.readyState === 'complete' && !!document.querySelector('#composer')"), "page did not load");
    await sleep(200);

    const failures = [];
    for (const width of [390, 768, 1920]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 1920 ? 1072 : 844, deviceScaleFactor: 1, mobile: false });
      await sleep(60);
      for (const row of ROWS) {
        const checks = [row, row.extra].filter(Boolean);
        if (row.setup) await ev('(() => {' + row.setup + '})()');
        for (const check of checks) {
          const got = await ev(`(() => {
            const el = document.querySelector(${JSON.stringify(check.selector)});
            if (!el) return null;
            const cs = getComputedStyle(el);
            const animation = ${JSON.stringify(check.kind)} === "animation";
            return {
              duration: animation ? cs.animationDuration : cs.transitionDuration,
              delay: animation ? cs.animationDelay : cs.transitionDelay,
              timing: animation ? cs.animationTimingFunction : cs.transitionTimingFunction,
              name: cs.animationName,
              layout: document.querySelector("#model-picker")?.dataset.layout || "",
            };
          })()`);
          const want = check.expect(width);
          const label = width + " " + row.name + " " + check.selector;
          if (!got) failures.push(label + " missing");
          else {
            if (got.duration !== want.duration) failures.push(label + " duration " + got.duration + " != " + want.duration + " layout=" + got.layout);
            if (got.delay !== want.delay) failures.push(label + " delay " + got.delay + " != " + want.delay);
            if (got.timing !== want.timing) failures.push(label + " easing " + got.timing + " != " + want.timing);
            if (want.name && got.name !== want.name) failures.push(label + " name " + got.name + " != " + want.name);
          }
        }
      }
    }
    assert.equal(failures.length, 0, failures.join("\n"));
  } finally {
    ws?.close();
    await closeChrome(chrome, exited);
    app.closeAllConnections?.();
    stub.closeAllConnections?.();
    app.close();
    stub.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
