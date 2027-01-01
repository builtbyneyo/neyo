#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";

const lf = String.fromCharCode(10);
const files = [...new Set(
  execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split(String.fromCharCode(0)).filter(Boolean)
)].filter((file) => {
  try { lstatSync(file); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
});

const errors = [];
const binary = /\.(png|jpg|jpeg|gif|webp|avif|ico|ttf|otf|woff2?|eot|mp3|wav|ogg|webm|mp4|zip)$/i;
const patch = /(^|[^a-z0-9])(s15|s18|s19|s20|s2412|fix3|p14|p16)(?![0-9])/i;

function hasPatchName(text) {
  const separated = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return patch.test(separated);
}

for (const file of files) {
  if (!file.startsWith("src/")) continue;
  if (hasPatchName(file)) errors.push(file + ": path contains a patch-era identifier");
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) {
    errors.push(file + ": symbolic link is not allowed under src/; review the target file directly");
    continue;
  }
  if (!stat.isFile() || binary.test(file)) continue;
  const text = readFileSync(file, "utf8");
  const lines = text.length === 0 ? [] : text.split(lf);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > 400) errors.push(file + ": " + lines.length + " lines (maximum 400)");
  lines.forEach((line, i) => {
    if (hasPatchName(line)) errors.push(file + ":" + (i + 1) + ": patch-era identifier");
  });
}

const stylesheets = files.filter((file) => /\.(css|scss|sass|less|styl|stylus|pcss)$/i.test(file));
if (stylesheets.length > 1) {
  errors.push("Only one stylesheet is allowed; found " + stylesheets.length + ": " + stylesheets.join(", "));
}

if (errors.length) {
  for (const error of errors) console.error("FAIL: " + error);
  process.exit(1);
}
console.log("PASS: source size, stylesheet, and identifier guards");
