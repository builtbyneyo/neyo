import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildChromeArgs, CHROME_START_TIMEOUT_MS } from "./chrome-helper.mjs";

const css = readFileSync(new URL("../public/motion.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const settings = readFileSync(new URL("../public/settings.js", import.meta.url), "utf8");
const picker = readFileSync(new URL("../public/model-picker.js", import.meta.url), "utf8");
const motion = readFileSync(new URL("../public/motion.js", import.meta.url), "utf8");
const settingsTest = readFileSync(new URL("./settings.test.mjs", import.meta.url), "utf8");
const chromeHelper = readFileSync(new URL("./chrome-helper.mjs", import.meta.url), "utf8");

test("motion stylesheet is linked after the base stylesheet", () => {
  const base = html.indexOf('href="/app.css"');
  const motionLink = html.indexOf('href="/motion.css"');
  assert.ok(base >= 0 && motionLink > base);
});

test("reduced motion disables transitions and animations", () => {
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /data-reduce-motion="true"/);
  assert.match(css, /transition-duration:\s*0\.01ms/);
  assert.match(css, /animation-duration:\s*0\.01ms/);
  assert.match(motion, /prefers-reduced-motion: reduce/);
  assert.match(motion, /dataset\.reduceMotion === "true"/);
});

test("appearance includes the reduce motion switch", () => {
  assert.match(settings, /Reduce motion/);
  assert.match(settings, /neyo\.reduceMotion/);
  assert.match(settings, /dataset\.reduceMotion/);
});

test("open and close transitions match measured values separately", () => {
  assert.match(css, /#sidebar\s*\{\s*transition:\s*transform 100ms ease-in;/);
  assert.match(css, /#app\[data-drawer="open"\]\s*#sidebar\s*\{\s*transition:\s*transform 165ms cubic-bezier\(0\.22, 1, 0\.36, 1\) 90ms/);
  assert.match(css, /#model-picker\[data-layout="popover"\]\.motion-leave\s*\{[^}]*opacity 50ms ease-in/);
  assert.match(picker, /hideMotion\(menu,\s*mobile \? 200 : 50\)/);
  assert.match(css, /\.settings-layer\.motion-leave,[\s\S]*?opacity 100ms ease-in/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*?\.settings-layer\.motion-leave,[\s\S]*?opacity 200ms ease-in/);
  assert.match(settings, /hideMotion\(layer,\s*phone\(\) \? 200 : 100\)/);
  assert.match(css, /width 170ms/);
  assert.match(css, /orb-form 360ms/);
  assert.match(css, /button:active/);
});

test("motion helpers delay hiding only while a close animation runs", () => {
  assert.match(motion, /export function hideMotion/);
  assert.match(motion, /export function showMotion/);
  assert.match(motion, /motion-leave/);
});

test("CI Chrome startup helper enforces robust flags, stderr capture, timeout, and retry", () => {
  assert.ok(CHROME_START_TIMEOUT_MS >= 20000);
  const args = buildChromeArgs("/var/cache/profile");
  assert.ok(args.includes("--headless"));
  assert.ok(args.includes("--disable-dev-shm-usage"));
  assert.ok(args.includes("--no-default-browser-check"));
  assert.match(chromeHelper, /--no-sandbox/);
  assert.match(chromeHelper, /chrome\.stderr/);
  assert.match(chromeHelper, /attempts = 2/);
  assert.match(settingsTest, /launchChrome/);
});
