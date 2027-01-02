import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/motion.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const settings = readFileSync(new URL("../public/settings.js", import.meta.url), "utf8");
const motion = readFileSync(new URL("../public/motion.js", import.meta.url), "utf8");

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

test("measured transitions cover sidebar, drawer, menus, settings, and voice", () => {
  assert.match(css, /width 170ms/);
  assert.match(css, /transform 180ms/);
  assert.match(css, /opacity 120ms/);
  assert.match(css, /transform 200ms/);
  assert.match(css, /settings-dialog/);
  assert.match(css, /orb-form 200ms/);
  assert.match(css, /button:active/);
});

test("motion helpers delay hiding only while a close animation runs", () => {
  assert.match(motion, /export function hideMotion/);
  assert.match(motion, /export function showMotion/);
  assert.match(motion, /motion-leave/);
});
