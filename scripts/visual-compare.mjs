#!/usr/bin/env node
// Renders Neyo app-shell screens in headless Chrome and compares them against
// private reference captures when NEYO_REFERENCE_DIR (and optional NEYO_REFERENCE_MAP) is provided.
// Zero npm dependencies: uses Chrome CDP + node:zlib for PNG decoding/encoding.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { createNeyoServer } from "../server/index.mjs";
import { stubChatResponse, chatFixtures } from "./chat-screens.mjs";

// Optional read-only export of an existing Hermes conversation, kept outside the repo.
if (process.env.NEYO_HISTORY_JSON && existsSync(process.env.NEYO_HISTORY_JSON)) {
  chatFixtures.history = JSON.parse(readFileSync(process.env.NEYO_HISTORY_JSON, "utf8"));
}

const chromePath = process.env.CHROME_PATH || [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/opt/google/chrome-next/chrome",
].find((p) => existsSync(p));

const refDir = process.env.NEYO_REFERENCE_DIR || "";
const refMap = process.env.NEYO_REFERENCE_MAP ? JSON.parse(readFileSync(process.env.NEYO_REFERENCE_MAP, "utf8")) : {};
const outDir = path.resolve(process.env.NEYO_DIFF_DIR || path.join(tmpdir(), "neyo-visual-diffs"));
mkdirSync(outDir, { recursive: true });

const screens = [
  { name: "desktop-light-home", w: 1920, h: 1072, theme: "light" },
  { name: "desktop-dark-home", w: 1920, h: 1072, theme: "dark" },
  { name: "desktop-light-collapsed", w: 1920, h: 1072, theme: "light", collapse: true },
  { name: "desktop-dark-collapsed", w: 1920, h: 1072, theme: "dark", collapse: true },
  { name: "desktop-light-typed", w: 1920, h: 1072, theme: "light", typed: "Write a short Python function that reverses a string, with a one-paragraph explanation." },
  { name: "desktop-dark-typed", w: 1920, h: 1072, theme: "dark", typed: "Write a short Python function that reverses a string, with a one-paragraph explanation." },
  { name: "iphone-light-home", w: 390, h: 844, theme: "light" },
  { name: "iphone-dark-home", w: 390, h: 844, theme: "dark" },
  { name: "iphone-light-drawer", w: 390, h: 844, theme: "light", drawer: true },
  { name: "iphone-dark-drawer", w: 390, h: 844, theme: "dark", drawer: true },
  { name: "desktop-light-focused", w: 1920, h: 1072, theme: "light", focus: true },
  { name: "desktop-dark-focused", w: 1920, h: 1072, theme: "dark", focus: true },
  { name: "iphone-light-focused", w: 390, h: 844, theme: "light", focus: true },
  { name: "iphone-dark-focused", w: 390, h: 844, theme: "dark", focus: true },
  { name: "iphone-light-keyboard", w: 390, h: 508, theme: "light", focus: true },
  { name: "iphone-dark-keyboard", w: 390, h: 508, theme: "dark", focus: true },
  { name: "iphone-light-typed", w: 390, h: 844, theme: "light", typed: "Write a short Python function that reverses a string, with a one-paragraph explanation." },
  { name: "iphone-dark-typed", w: 390, h: 844, theme: "dark", typed: "Write a short Python function that reverses a string, with a one-paragraph explanation." },
  { name: "desktop-light-account-menu", w: 1920, h: 1072, theme: "light", account: true },
  { name: "desktop-dark-account-menu", w: 1920, h: 1072, theme: "dark", account: true },
  { name: "iphone-light-account-menu", w: 390, h: 844, theme: "light", drawer: true, account: true },
  { name: "iphone-dark-account-menu", w: 390, h: 844, theme: "dark", drawer: true, account: true },
  { name: "desktop-light-chat", w: 1920, h: 1072, theme: "light", chat: "code-desktop" },
  { name: "desktop-dark-chat", w: 1920, h: 1072, theme: "dark", chat: "code-desktop" },
  { name: "iphone-light-chat", w: 390, h: 844, theme: "light", chat: "code-phone" },
  { name: "iphone-dark-chat", w: 390, h: 844, theme: "dark", chat: "code-phone" },
  { name: "desktop-light-chat-table", w: 1920, h: 1072, theme: "light", chat: "table" },
  { name: "desktop-dark-chat-table", w: 1920, h: 1072, theme: "dark", chat: "table" },
  { name: "iphone-light-chat-table", w: 390, h: 844, theme: "light", chat: "table" },
  { name: "iphone-dark-chat-table", w: 390, h: 844, theme: "dark", chat: "table" },
  { name: "desktop-light-chat-markdown", w: 1920, h: 1072, theme: "light", chat: "markdown" },
  { name: "desktop-dark-chat-markdown", w: 1920, h: 1072, theme: "dark", chat: "markdown" },
  { name: "iphone-light-chat-markdown", w: 390, h: 844, theme: "light", chat: "markdown" },
  { name: "iphone-dark-chat-markdown", w: 390, h: 844, theme: "dark", chat: "markdown" },
  { name: "desktop-light-chat-long", w: 1920, h: 1072, theme: "light", chat: "long", scrollUp: true },
  { name: "desktop-dark-chat-long", w: 1920, h: 1072, theme: "dark", chat: "long", scrollUp: true },
  { name: "iphone-light-chat-long", w: 390, h: 844, theme: "light", chat: "long", scrollUp: true },
  { name: "iphone-dark-chat-long", w: 390, h: 844, theme: "dark", chat: "long", scrollUp: true },
  { name: "desktop-light-chat-history", w: 1920, h: 1072, theme: "light", chat: "history" },
  { name: "iphone-light-chat-history", w: 390, h: 844, theme: "light", chat: "history" },
  { name: "desktop-light-model-picker", w: 1920, h: 1072, theme: "light", picker: true },
  { name: "desktop-dark-model-picker", w: 1920, h: 1072, theme: "dark", picker: true },
  { name: "desktop-light-model-picker-chat", w: 1920, h: 1072, theme: "light", chat: "code-desktop", picker: true },
  { name: "desktop-dark-model-picker-chat", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", picker: true },
  { name: "iphone-light-model-picker", w: 390, h: 844, theme: "light", picker: true },
  { name: "iphone-dark-model-picker", w: 390, h: 844, theme: "dark", picker: true },
  { name: "iphone-light-model-picker-chat", w: 390, h: 844, theme: "light", chat: "code-phone", picker: true },
  { name: "iphone-dark-model-picker-chat", w: 390, h: 844, theme: "dark", chat: "code-phone", picker: true },
  { name: "desktop-light-settings", w: 1920, h: 1072, theme: "light", settings: "appearance" },
  { name: "desktop-dark-settings", w: 1920, h: 1072, theme: "dark", settings: "appearance" },
  { name: "iphone-light-settings", w: 390, h: 844, theme: "light", settings: "main" },
  { name: "iphone-dark-settings", w: 390, h: 844, theme: "dark", settings: "main" },
  { name: "iphone-light-settings-appearance", w: 390, h: 844, theme: "light", settings: "appearance" },
  { name: "iphone-dark-settings-appearance", w: 390, h: 844, theme: "dark", settings: "appearance" },
  { name: "desktop-light-settings-model", w: 1920, h: 1072, theme: "light", settings: "model" },
  { name: "desktop-dark-settings-model", w: 1920, h: 1072, theme: "dark", settings: "model" },
  { name: "desktop-light-settings-connection", w: 1920, h: 1072, theme: "light", settings: "connection" },
  { name: "desktop-dark-settings-connection", w: 1920, h: 1072, theme: "dark", settings: "connection" },
  { name: "desktop-light-settings-about", w: 1920, h: 1072, theme: "light", settings: "about" },
  { name: "desktop-dark-settings-about", w: 1920, h: 1072, theme: "dark", settings: "about" },
  { name: "iphone-light-settings-model", w: 390, h: 844, theme: "light", settings: "model" },
  { name: "iphone-dark-settings-model", w: 390, h: 844, theme: "dark", settings: "model" },
  { name: "iphone-light-settings-connection", w: 390, h: 844, theme: "light", settings: "connection" },
  { name: "iphone-dark-settings-connection", w: 390, h: 844, theme: "dark", settings: "connection" },
  { name: "iphone-light-settings-about", w: 390, h: 844, theme: "light", settings: "about" },
  { name: "iphone-dark-settings-about", w: 390, h: 844, theme: "dark", settings: "about" },
  { name: "desktop-light-voice-connecting", w: 1920, h: 1072, theme: "light", chat: "code-desktop", voice: "connecting" },
  { name: "desktop-dark-voice-connecting", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", voice: "connecting" },
  { name: "iphone-light-voice-connecting", w: 390, h: 844, theme: "light", chat: "code-phone", voice: "connecting" },
  { name: "iphone-dark-voice-connecting", w: 390, h: 844, theme: "dark", chat: "code-phone", voice: "connecting" },
  { name: "desktop-light-voice-listening", w: 1920, h: 1072, theme: "light", chat: "code-desktop", voice: "listening" },
  { name: "desktop-dark-voice-listening", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", voice: "listening" },
  { name: "iphone-light-voice-listening", w: 390, h: 844, theme: "light", chat: "code-phone", voice: "listening" },
  { name: "iphone-dark-voice-listening", w: 390, h: 844, theme: "dark", chat: "code-phone", voice: "listening" },
  { name: "desktop-light-voice-speaking", w: 1920, h: 1072, theme: "light", chat: "code-desktop", voice: "speaking" },
  { name: "desktop-dark-voice-speaking", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", voice: "speaking" },
  { name: "iphone-light-voice-speaking", w: 390, h: 844, theme: "light", chat: "code-phone", voice: "speaking" },
  { name: "iphone-dark-voice-speaking", w: 390, h: 844, theme: "dark", chat: "code-phone", voice: "speaking" },
  { name: "desktop-light-voice-muted", w: 1920, h: 1072, theme: "light", chat: "code-desktop", voice: "muted" },
  { name: "desktop-dark-voice-muted", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", voice: "muted" },
  { name: "iphone-light-voice-muted", w: 390, h: 844, theme: "light", chat: "code-phone", voice: "muted" },
  { name: "iphone-dark-voice-muted", w: 390, h: 844, theme: "dark", chat: "code-phone", voice: "muted" },
  { name: "desktop-light-voice-error", w: 1920, h: 1072, theme: "light", chat: "code-desktop", voice: "error" },
  { name: "desktop-dark-voice-error", w: 1920, h: 1072, theme: "dark", chat: "code-desktop", voice: "error" },
  { name: "iphone-light-voice-error", w: 390, h: 844, theme: "light", chat: "code-phone", voice: "error" },
  { name: "iphone-dark-voice-error", w: 390, h: 844, theme: "dark", chat: "code-phone", voice: "error" },
];

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function decodePng(buf) {
  let width = 0, height = 0, colorType = 0;
  const idat = [];
  for (let o = 8; o < buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("ascii", o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]; }
    else if (type === "IDAT") idat.push(data);
    o += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error("Unsupported PNG color type " + colorType);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rgb = Buffer.alloc(width * height * 3);
  const prev = Buffer.alloc(stride);
  const curr = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowOff = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowOff + x];
      const a = x >= bpp ? curr[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      curr[x] = (filter === 0 ? v : filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      rgb[(y * width + x) * 3] = curr[x * bpp];
      rgb[(y * width + x) * 3 + 1] = curr[x * bpp + 1];
      rgb[(y * width + x) * 3 + 2] = curr[x * bpp + 2];
    }
    prev.set(curr);
  }
  return { width, height, rgb };
}
function chunk(type, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, 4, "ascii");
  b.set(data, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
}
function encodeRgbPng(width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function comparePng(aBuf, bBuf) {
  const a = decodePng(aBuf), b = decodePng(bBuf);
  const w = Math.min(a.width, b.width), h = Math.min(a.height, b.height);
  const diff = Buffer.alloc(w * h * 3);
  let mismatched = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ia = (y * a.width + x) * 3, ib = (y * b.width + x) * 3, io = (y * w + x) * 3;
      const d = Math.max(Math.abs(a.rgb[ia] - b.rgb[ib]), Math.abs(a.rgb[ia+1] - b.rgb[ib+1]), Math.abs(a.rgb[ia+2] - b.rgb[ib+2]));
      if (d > 14) { mismatched++; diff[io] = 235; diff[io+1] = 45; diff[io+2] = 65; }
      else { diff[io] = a.rgb[ia] >> 1; diff[io+1] = a.rgb[ia+1] >> 1; diff[io+2] = a.rgb[ia+2] >> 1; }
    }
  }
  return { pct: Math.round((mismatched / (w * h)) * 10000) / 100, diffPng: encodeRgbPng(w, h, diff) };
}


function sideBySide(aBuf, bBuf) {
  const a = decodePng(aBuf), b = decodePng(bBuf);
  const h = Math.max(a.height, b.height);
  const w = a.width + b.width;
  const rgb = Buffer.alloc(w * h * 3, 255);
  for (let y = 0; y < a.height; y++) rgb.set(a.rgb.subarray(y * a.width * 3, (y + 1) * a.width * 3), y * w * 3);
  for (let y = 0; y < b.height; y++) rgb.set(b.rgb.subarray(y * b.width * 3, (y + 1) * b.width * 3), (y * w + a.width) * 3);
  return encodeRgbPng(w, h, rgb);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function run() {
  if (!chromePath) throw new Error("Chrome not found; set CHROME_PATH");
  let baseUrl = process.env.NEYO_URL || "";
  let appServer = null, stubServer = null, stubOrigin = "";
  let activeChat = "";
  let activePicker = false;
  if (!baseUrl) {
    stubServer = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if ((req.url || "").startsWith("/__chat/")) { activeChat = decodeURIComponent((req.url || "").slice(8)); res.end("{}"); return; }
      const chat = stubChatResponse(req.url || "", activeChat);
      if (chat) res.end(JSON.stringify(chat));
      else if (req.url === "/v1/health") res.end(JSON.stringify({ status: "ok", version: "1.1.2" }));
      else if (req.url === "/api/model/options") res.end(JSON.stringify(activePicker
        ? { model: "example-cedar", providers: [{ slug: "local", name: "Local", models: ["example-atlas", "example-beacon", "example-cedar", "example-delta", "example-ember"] }] }
        : { model: "default-model", providers: [{ slug: "local", name: "Local", models: ["default-model"] }] }));
      else res.end(JSON.stringify({ object: "list", data: [] }));
    });
    await new Promise((r) => stubServer.listen(0, "127.0.0.1", r));
    stubOrigin = "http://127.0.0.1:" + stubServer.address().port;
    appServer = createNeyoServer({ hermesBaseUrl: "http://127.0.0.1:" + stubServer.address().port, hermesApiKey: "", userLabel: "Alex" });
    await new Promise((r) => appServer.listen(0, "127.0.0.1", r));
    baseUrl = "http://127.0.0.1:" + appServer.address().port;
  }
  const profile = mkdtempSync(path.join(tmpdir(), "neyo-vis-"));
  const dbgPort = 9341;
  const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=" + dbgPort, "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });
  try {
    let page;
    for (let i = 0; i < 50; i++) {
      try { page = (await (await fetch("http://127.0.0.1:" + dbgPort + "/json")).json()).find((t) => t.type === "page"); if (page) break; } catch {}
      await sleep(200);
    }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener("open", r));
    let seq = 0;
    const wait = new Map();
    ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } });
    const send = (method, params = {}) => new Promise((r) => { const i = ++seq; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    await send("Page.enable"); await send("Runtime.enable"); await send("Emulation.enable");

    const results = [];
    for (const s of screens) {
      await send("Emulation.setDeviceMetricsOverride", { width: s.w, height: s.h, deviceScaleFactor: 1, mobile: s.w <= 500 });
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: s.theme }] });
      activePicker = Boolean(s.picker || s.settings);
      if (stubOrigin) await fetch(stubOrigin + "/__chat/" + (s.chat || ""));
      await send("Page.navigate", { url: baseUrl + "/" });
      await sleep(900);
      if (s.chat) {
        await send("Runtime.evaluate", { expression: 'document.querySelector("#sessions .session-row")?.click()' });
        await sleep(500);
        if (s.scrollUp) {
          await send("Runtime.evaluate", { expression: '(() => { const el = document.querySelector("#messages"); if (el) { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); } })()' });
          await sleep(200);
        }
      }
      await send("Runtime.evaluate", { expression: `(() => {
        localStorage.setItem("neyo.theme", ${JSON.stringify(s.theme)});
        localStorage.removeItem("neyo.selectedModel");
        document.documentElement.dataset.theme = ${JSON.stringify(s.theme)};
        if (${Boolean(s.collapse)}) document.querySelector("#sidebar-collapse")?.click();
        if (${Boolean(s.drawer)}) document.querySelector("#sidebar-expand")?.click();
        if (${Boolean(s.account)}) document.querySelector("#account-btn")?.click();
        if (${Boolean(s.picker)}) document.querySelector("#model-pill")?.click();
        if (${JSON.stringify(s.voice || "")}) {
          document.querySelector("#voice-btn")?.click();
          window.neyoVoice?.setState({ status: ${JSON.stringify(s.voice || "")}, muted: ${JSON.stringify(s.voice || "")} === "muted" });
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }
        if (${JSON.stringify(s.settings || "")}) {
          document.querySelector("#account-btn")?.click();
          document.querySelector("#menu-settings")?.click();
          if (${JSON.stringify(s.settings || "")} !== "main") document.querySelector(".settings-nav-item[data-section=${s.settings}]")?.click();
        }
      })()` });
      if (s.focus || s.typed) {
        const box = await send("Runtime.evaluate", { expression: '(() => { const r = document.querySelector("#input").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()', returnByValue: true });
        const point = box.result.result.value;
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
        if (s.typed) {
          await send("Runtime.evaluate", { expression: `(() => { const el = document.querySelector("#input"); el.value = ${JSON.stringify(s.typed)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()` });
        }
      }
      await sleep(400);
      const shot = await send("Page.captureScreenshot", { format: "png" });
      const png = Buffer.from(shot.result.data, "base64");
      writeFileSync(path.join(outDir, s.name + ".png"), png);
      let pct = null;
      const refRel = refMap[s.name] || (s.name + ".png");
      const refPath = refDir ? path.join(refDir, refRel) : "";
      if (refPath && existsSync(refPath)) {
        const cmp = comparePng(png, readFileSync(refPath));
        pct = cmp.pct;
        writeFileSync(path.join(outDir, s.name + "-diff.png"), cmp.diffPng);
        writeFileSync(path.join(outDir, s.name + "-side.png"), sideBySide(png, readFileSync(refPath)));
      }
      results.push({ name: s.name, size: s.w + "x" + s.h, theme: s.theme, mismatchPct: pct });
    }
    console.log(JSON.stringify(results, null, 2));
    ws.close();
  } finally {
    chrome.kill();
    await sleep(500);
    rmSync(profile, { recursive: true, force: true });
    if (appServer) appServer.close();
    if (stubServer) stubServer.close();
  }
}
run().catch((e) => { console.error(e); process.exit(1); });
