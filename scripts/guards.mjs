import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { checkScopes } from './scope-guards.mjs';

const TEXT_EXTS = new Set(['.mjs', '.js', '.cjs', '.ts', '.css', '.html', '.json', '.yml', '.yaml', '.md', '.svg']);
const SOURCE_EXTS = new Set(['.mjs', '.js', '.cjs', '.ts', '.css', '.html', '.json']);
const SELF = new Set(['scripts/guards.mjs', 'scripts/scan-personal-data.mjs']);
const isCapturedFixture = (file) => /^tests\/fixtures-[a-z0-9-]+\.json$/.test(file);

function countLines(text) {
  if (text === '') return 0;
  const parts = text.split('\n');
  return text.endsWith('\n') ? parts.length - 1 : parts.length;
}
function isOver400(text) {
  return countLines(text) > 400;
}
function tokens(str) {
  return str
    .replace(/([a-z0-9])([A-Z])/g, '$1\0$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1\0$2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}
function isPatchToken(tok) {
  const t = tok.toLowerCase();
  return /^(fix|fixes|fixed|hotfix|patch|patched|patches|final|old|backup|backups|bak|tmp|temp)\d*$/.test(t)
    || /^copy\d+$/.test(t)
    || /^new\d+$/.test(t)
    || /^v[2-9]\d*$/.test(t)
    || /^(s15|s18|s19|s20|s2412|p14|p16)$/.test(t);
}
function isCopyDupName(name, allowBareCopy) {
  const stem = name.replace(/(?:\.[a-z0-9]+)+$/i, "");
  if (!allowBareCopy && /^copy$/i.test(stem)) return true;
  if (/^copy[-_]?\d+$/i.test(stem)) return true;
  if (/[a-z0-9]Copy(?:[-_]?\d+)?$/.test(stem)) return true;
  if (/[A-Za-z0-9][-_]copy(?:[-_]?\d+)?$/i.test(stem)) return true;
  return false;
}
function isPatchEraName(file) {
  const segs = String(file).split(/[\\/]+/).filter(Boolean);
  if (segs.some((seg) => isCopyDupName(seg, false))) return true;
  return tokens(file).some(isPatchToken);
}
function sourcePatchToken(text, ext) {
  let clean = stripComments(text, ext);
  if (ext === '.css') return patchEraToken(clean.replace(/(^|[;{])(\s*position\s*:\s*)fixed(?=\s*(?:;|}|$))/g, '$1$2'));
  // HTTP PATCH is a standard method. Copying messages and data is a normal app feature.
  clean = clean.replace(/(["']|`)PATCH\1/g, '$1$1');
  // Reject duplicate-source naming such as appCopy, app-copy.js, app_copy, copy2, copy-2.js, copy.js.
  for (const match of clean.matchAll(/[A-Za-z0-9_.-]+/g)) {
    const name = match[0];
    if (/^copy\.[a-z0-9]+$/i.test(name) || isCopyDupName(name, true)) return 'copy';
  }
  return tokens(clean).find(isPatchToken);
}
function patchEraToken(text) {
  return tokens(text).find(isPatchToken);
}
// Drop comments so prose in comments is not mistaken for an identifier.
function stripComments(text, ext) {
  if (ext === ".json") return text;
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") { out += next ?? ""; i++; }
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 1;
      out += " ";
      continue;
    }
    if (ext !== ".css" && c === "/" && next === "/" && text[i - 1] !== ":") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end - 1;
      continue;
    }
    if (c === "<" && text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      i = end === -1 ? text.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    out += c;
  }
  return out;
}

function extOf(file) {
  const i = file.lastIndexOf('.');
  return i >= 0 ? file.slice(i).toLowerCase() : '';
}
function normalizeSelector(sel) {
  return sel.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean).sort().join(', ');
}
function normalizeDecls(block) {
  return block.split(';').map((d) => d.trim().replace(/\s+/g, ' ').replace(/\s*:\s*/, ':')).filter(Boolean).join(';');
}
function cssIssues(cssText) {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const issues = [];
  const seenSelectors = new Map();
  const seenBlocks = new Map();
  let idx = 0;
  const skipWs = () => { while (idx < css.length && /\s/.test(css[idx])) idx++; };
  const parseBlock = (context) => {
    while (true) {
      skipWs();
      if (idx >= css.length) return;
      if (css[idx] === '}') { idx++; return; }
      const start = idx;
      while (idx < css.length && css[idx] !== '{' && css[idx] !== ';' && css[idx] !== '}') idx++;
      const prelude = css.slice(start, idx).trim().replace(/\s+/g, ' ');
      if (idx >= css.length) return;
      if (css[idx] === ';') { idx++; continue; }
      if (css[idx] === '}') { idx++; return; }
      idx++;
      if (prelude.startsWith('@')) {
        parseBlock(context ? `${context} > ${prelude}` : prelude);
      } else if (prelude) {
        const declStart = idx;
        let depth = 1;
        while (idx < css.length && depth > 0) {
          if (css[idx] === '{') depth++;
          else if (css[idx] === '}') depth--;
          if (depth > 0) idx++;
        }
        const declText = css.slice(declStart, idx);
        if (idx < css.length && css[idx] === '}') idx++;
        const normSel = normalizeSelector(prelude);
        const normDecl = normalizeDecls(declText);
        if (normSel) {
          const key = `${context}\0${normSel}`;
          if (seenSelectors.has(key)) issues.push(`duplicate selector: ${normSel}`);
          else seenSelectors.set(key, true);
        }
        if (normDecl) {
          if (seenBlocks.has(normDecl)) issues.push(`duplicate rule block: ${normSel} duplicates ${seenBlocks.get(normDecl)}`);
          else seenBlocks.set(normDecl, normSel);
        }
      } else {
        parseBlock(context);
      }
    }
  };
  parseBlock('');
  return issues;
}

function expandMotionProps(prop) {
  if (prop === "animation") return ["animation", "animation-name", "animation-duration", "animation-timing-function", "animation-delay", "animation-iteration-count", "animation-direction", "animation-fill-mode", "animation-play-state"];
  if (prop === "transition") return ["transition", "transition-property", "transition-duration", "transition-timing-function", "transition-delay"];
  return [prop];
}
function cascadeOverrideIssues(cssText) {
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  let idx = 0;
  const skipWs = () => { while (idx < css.length && /\s/.test(css[idx])) idx++; };
  const parse = (context) => {
    while (true) {
      skipWs();
      if (idx >= css.length) return;
      if (css[idx] === "}") { idx++; return; }
      const start = idx;
      while (idx < css.length && css[idx] !== "{" && css[idx] !== ";" && css[idx] !== "}") idx++;
      const prelude = css.slice(start, idx).trim().replace(/\s+/g, " ");
      if (idx >= css.length) return;
      if (css[idx] === ";") { idx++; continue; }
      if (css[idx] === "}") { idx++; return; }
      idx++;
      if (prelude.startsWith("@")) {
        parse(context ? context + " > " + prelude : prelude);
      } else if (prelude) {
        const declStart = idx;
        let depth = 1;
        while (idx < css.length && depth > 0) {
          if (css[idx] === "{") depth++;
          else if (css[idx] === "}") depth--;
          if (depth > 0) idx++;
        }
        const declText = css.slice(declStart, idx);
        if (idx < css.length && css[idx] === "}") idx++;
        const props = declText.split(";").map((d) => d.split(":")[0].trim().toLowerCase()).filter(Boolean);
        const selectors = prelude.split(",").map((part) => part.trim().replace(/\s+/g, " ")).filter(Boolean);
        rules.push({ context, selectors, props });
      } else parse(context);
    }
  };
  parse("");
  const issues = [];
  const mediaProps = [];
  for (const rule of rules) {
    const inMedia = rule.context.includes("@media");
    if (inMedia) {
      for (const selector of rule.selectors) {
        for (const prop of rule.props) mediaProps.push({ selector, props: expandMotionProps(prop), context: rule.context });
      }
      continue;
    }
    if (rule.context) continue;
    for (const selector of rule.selectors) {
      const later = new Set(rule.props.flatMap(expandMotionProps));
      for (const earlier of mediaProps) {
        if (earlier.selector !== selector) continue;
        const hit = earlier.props.find((prop) => later.has(prop));
        if (hit) issues.push("unscoped rule overrides " + hit + " set earlier in " + earlier.context + " for " + selector);
      }
    }
  }
  return issues;
}

function runSelfTests() {
  const failures = [];
  const check = (name, ok) => { if (!ok) failures.push(name); };
  check('line-count-400', countLines('x\n'.repeat(400)) === 400 && !isOver400('x\n'.repeat(400)));
  check('line-count-401', countLines('x\n'.repeat(401)) === 401 && isOver400('x\n'.repeat(401)));
  check('line-count-trailing', countLines('x\n') === 1 && countLines('') === 0 && countLines('x') === 1);
  check('css-duplicate-selector', cssIssues('.a{color:red}.a{color:blue}').length > 0);
  check('css-duplicate-selector-media', cssIssues('@media (max-width:600px){.a{color:red}.a{color:blue}}').length > 0);
  check('css-duplicate-selector-comma', cssIssues('.a,.b{color:red}.b,.a{color:blue}').length > 0);
  check('css-duplicate-block', cssIssues('.a{color:red}.b{color:red}').length > 0);
  check('css-duplicate-block-whitespace', cssIssues('.a{ color : red ; }.b{color:red}').length > 0);
  check('css-clean', cssIssues('.a{color:red}.b{color:blue}@media (max-width:600px){.a{color:green}}').length === 0);
  check('cascade-later-unscoped', cascadeOverrideIssues('@media (max-width:600px){.a{animation-duration:160ms}}.a{animation:wave 220ms ease-out both}').length > 0);
  check('cascade-base-first', cascadeOverrideIssues('.a{animation:wave 220ms ease-out both}@media (max-width:600px){.a{animation-duration:160ms}}').length === 0);
  check('css-empty-ignored', cssIssues('.a{}.b{}').length === 0);
  for (const n of ['server-fix.mjs', 'app_patch2.js', 'styles.final.css', 'old-server.mjs', 'backup.mjs', 'tmp.js', 'copy.js', 'appNew2.js', 'ui-v2.css', 'chatFix.mjs', 's15.js']) {
    check(`patch-name-fail:${n}`, isPatchEraName(n));
  }
  for (const n of ['prefix.mjs', 'copyright.txt', 'holder.js', 'template.html', 'index.mjs', 'attempt.js', 'server/index.mjs']) {
    check(`patch-name-pass:${n}`, !isPatchEraName(n));
  }
  check('identifier-fix', Boolean(patchEraToken('const chatFix=1')));
  check('identifier-prefix', !patchEraToken('const prefix=1'));
  check('css-position-fixed', !sourcePatchToken('.a{position: fixed; top: 0}', '.css'));
  check('css-other-fixed-name', Boolean(sourcePatchToken('.fixed{position: fixed}', '.css')));
  check('js-fixed-name', Boolean(sourcePatchToken('const fixed = 1;', '.js')));
  check('clipboard-copy-text', !sourcePatchToken('button.textContent = "Copy";', '.js'));
  check('clipboard-copy-html', !sourcePatchToken('<button aria-label="Copy image">Copy</button>', '.html'));
  check('clipboard-copy-identifier', !sourcePatchToken('function copyMessage() {}', '.js'));
  check('duplicate-copy-identifier', Boolean(sourcePatchToken('const appCopy = 1;', '.js')));
  check('duplicate-copy-reference', Boolean(sourcePatchToken('import "./app-copy.js";', '.js')));
  check('http-update-method', !sourcePatchToken('request("PATCH");', '.js'));
  check('patch-identifier-still-fails', Boolean(sourcePatchToken('const chatPatch = 1;', '.js')));
  check('json-patch-still-fails', Boolean(sourcePatchToken('{"tool":"patch"}', '.json')));
  check('captured-fixture-only', isCapturedFixture('tests/fixtures-automation.json') && !isCapturedFixture('package.json') && !isCapturedFixture('server/automation.mjs'));
  return failures;
}
const selfFailures = runSelfTests();
if (selfFailures.length) {
  for (const f of selfFailures) console.log(`FAIL self-test: ${f}`);
  process.exit(1);
}
if (process.argv.includes('--self-test')) {
  console.log('PASS self-test');
  process.exit(0);
}
let files;
try {
  files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch {
  console.log('FAIL git ls-files');
  process.exit(1);
}

function mergedSelectorIssues(cssText) {
  const issues = [];
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = rule.exec(text))) {
    const selector = match[1].trim();
    const body = match[2];
    if (!selector || selector.startsWith("@")) continue;
    const parts = selector.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.some((part) => /[{};]/.test(part) || part.length === 0)) issues.push("malformed selector list: " + selector.slice(0, 80));
    const hasState = parts.some((part) => /:(hover|focus|focus-visible|active)\b/.test(part));
    const hasBase = parts.some((part) => !/:(hover|focus|focus-visible|active|disabled)\b/.test(part) && !/\[aria-expanded/.test(part));
    const layout = /(^|;)\s*(width|height|margin|padding|display|border-radius|box-shadow|flex-shrink)\s*:/.test(body);
    if (hasState && hasBase && layout) issues.push("merged selector list: " + selector.slice(0, 120));
  }
  const lines = cssText.split("\n");
  for (const line of lines) {
    const opens = (line.match(/\{/g) || []).length;
    if (opens > 1) issues.push("multiple rules on one line: " + line.trim().slice(0, 100));
  }
  return issues;
}

const errors = [];
const stylesheets = [];
for (const file of files) {
  if (isPatchEraName(file)) errors.push(`patch-era name: ${file}`);
  if (file.startsWith('src/')) {
    try { if (fs.lstatSync(file).isSymbolicLink()) errors.push(`symlink under src/: ${file}`); } catch {}
  }
  try { fs.lstatSync(file); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
  const ext = extOf(file);
  if (ext === '.css') stylesheets.push(file);
  if (TEXT_EXTS.has(ext)) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (isOver400(text)) errors.push(`over 400 lines: ${file} (${countLines(text)})`);
    if (SOURCE_EXTS.has(ext) && SELF.has(file) === false && !isCapturedFixture(file) && sourcePatchToken(text, ext)) errors.push(`patch-era identifier "${sourcePatchToken(text, ext)}" in ${file}`);
  }
}
const allowedStyles = new Set(["public/app.css", "public/motion.css", "public/chats.css", "public/chat-panels.css", "public/attachments.css", "public/speech.css", "public/agent-cards.css", "public/bots.css", "public/automation.css"]);
if (stylesheets.some((file) => !allowedStyles.has(file)) || stylesheets.length > allowedStyles.size) errors.push("unexpected stylesheets: " + stylesheets.join(", "));
for (const file of stylesheets) {
  try {
    const cssText = fs.readFileSync(file, 'utf8');
    for (const issue of cssIssues(cssText)) errors.push(`${file}: ${issue}`);
    for (const issue of cascadeOverrideIssues(cssText)) errors.push(`${file}: ${issue}`);
    for (const issue of mergedSelectorIssues(cssText)) errors.push(`${file}: ${issue}`);
  } catch {}
}
errors.push(...await checkScopes());
if (errors.length) {
  for (const e of errors) console.log(`FAIL ${e}`);
  process.exit(1);
}
console.log('PASS guards');
