import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

test("design tokens cover light and dark themes with exact surface palette", () => {
  const css = read("public/app.css");
  const darkIdx = css.indexOf(':root[data-theme="dark"]');
  assert.ok(darkIdx > 0, "dark theme block exists");
  const light = css.slice(0, darkIdx);
  const dark = css.slice(darkIdx);
  for (const token of ["--bg: #f9f8f7;", "--surface: #fefefc;", "--border: #eae9e8;", "--text: #2c2c2b;", "--accent: #1084fe;", "--sidebar-w: 254px;"]) {
    assert.ok(light.includes(token), "light token " + token);
  }
  for (const token of ["--bg: #1e1d1d;", "--surface: #191919;", "--border: #302f2f;", "--text: #e6e5e3;", "--accent: #1084fe;"]) {
    assert.ok(dark.includes(token), "dark token " + token);
  }
});

test("self-hosted font, Neyo logo, and zero external CDNs or Grok branding", () => {
  const css = read("public/app.css");
  const html = read("public/index.html");
  assert.ok(existsSync(path.join(root, "public/fonts/Inter-Variable.woff2")), "self-hosted Inter font exists");
  assert.ok(existsSync(path.join(root, "public/fonts/OFL.txt")), "Inter OFL license exists");
  assert.ok(existsSync(path.join(root, "public/icon.svg")), "Neyo SVG logo exists");
  assert.ok(css.includes("@font-face") && css.includes("Inter-Variable.woff2"), "CSS loads self-hosted Inter");
  assert.doesNotMatch(css, /https?:\/\//i, "CSS has no external URLs");
  assert.doesNotMatch(html, /https?:\/\//i, "HTML has no external URLs");
  assert.doesNotMatch(html, /grok/i, "HTML has no Grok branding");
  assert.ok(html.includes('href="/icon.svg"'), "HTML links Neyo icon.svg");
});
