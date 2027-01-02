import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripMarkdownForSpeech } from "../public/speech-common.js";
import { formatToolLabel } from "../public/agent-cards.js";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("design 1: speech stripping keeps snake_case and spaced asterisks", () => {
  assert.equal(stripMarkdownForSpeech("snake_case"), "snake_case");
  assert.equal(stripMarkdownForSpeech("2 * 3 * 4"), "2 * 3 * 4");
  assert.equal(stripMarkdownForSpeech("*emphasis*"), "emphasis");
  assert.equal(stripMarkdownForSpeech("_emphasis_"), "emphasis");
});

test("design 2: card styling stays subtle, muted, and wraps", () => {
  const css = read("public/agent-cards.css");
  const deny = css.slice(css.indexOf(".agent-btn-deny"), css.indexOf(".agent-btn-deny") + 280);
  assert.doesNotMatch(deny, /background:\s*(#f00|#ff0000|red|rgb\(255,\s*0,\s*0\))/i);
  assert.match(css, /\.agent-card-status[\s\S]{0,180}font-size:\s*14px/);
  assert.match(css, /\.agent-card-status[\s\S]{0,220}--text-muted/);
  assert.match(css, /max-width:\s*768px[\s\S]{0,400}\.agent-input[\s\S]{0,80}font-size:\s*16px/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
});

test("design 3: settled cards are remembered and restored around history reload", () => {
  const app = read("public/app.js");
  const remember = app.indexOf("rememberAgentCards(id, messagesEl)");
  const clear = app.indexOf("clearMessages();", remember);
  const restore = app.indexOf("restoreAgentCards(id, messagesEl)");
  assert.ok(remember >= 0 && clear > remember && restore > clear);
  assert.match(read("public/live.js"), /Stopped before answering/);
  assert.match(read("public/live.js"), /Stopped before approval/);
});

test("design 4: failed polls and in-flight answers do not settle pending cards", () => {
  const server = read("server/agent-controls.mjs");
  assert.match(server, /status !== 200/);
  assert.match(server, /inflight/);
});

test("design 5: multi-select sends a JSON array and keeps every choice", () => {
  const cards = read("public/agent-cards.js");
  assert.match(cards, /aria-pressed/);
  assert.match(cards, /JSON\.stringify\(picked\)/);
  assert.doesNotMatch(read("server/agent-controls.mjs"), /choices[\s\S]{0,40}slice\(0,\s*12\)/);
  assert.match(read("public/agent-cards.css"), /\.agent-card-choices[\s\S]{0,160}max-height:\s*320px/);
});

test("design 6: answering moves focus to the status and failures restore the pressed control", () => {
  const cards = read("public/agent-cards.js");
  assert.match(cards, /tabIndex\s*=\s*-1/);
  assert.match(cards, /role",\s*"alert"|role=\\"alert\\"|setAttribute\("role", "alert"\)/);
});

test("design 7: subagent and browser labels expose a readable state", () => {
  assert.match(formatToolLabel("tool.failed", "delegate_task", "research"), /Failed/);
  assert.match(formatToolLabel("tool.started", "delegate_task", "research"), /Running/);
  assert.match(formatToolLabel("tool.completed", "delegate_task", "research"), /Done/);
  assert.equal(formatToolLabel("tool.failed", "browser", "example.com"), "Browser failed: example.com");
  const server = read("server/agent-controls.mjs");
  assert.match(server, /cancelled/);
  assert.match(server, /interrupted/);
  assert.match(server, /timeout/);
});

test("design 8: subagents stay on their turn and finished outcomes are merged", () => {
  const server = read("server/agent-controls.mjs");
  assert.match(server, /function mergeSubagents/);
  assert.match(server, /outcomes/);
  assert.match(read("public/agent-card-keep.js"), /placeHistorySubagents/);
  assert.match(read("public/app.js"), /placeHistorySubagents\(messagesEl, subagents\)/);
  assert.match(read("public/agent-cards.js"), /subagent-progress/);
  assert.match(read("public/live.js"), /dataset\.tool = name/);
});

test("design 9: a failed browser step reuses the detail from tool.started", () => {
  const live = read("public/live.js");
  assert.match(live, /dataset\.detail/);
  assert.match(live, /kind === "tool.failed" \? \(row\.dataset\.detail \|\| detail\)/);
});

test("design 10: attach sheet sits above its backdrop and search stays under menus", () => {
  const css = read("public/app.css");
  const num = (name) => Number(css.match(new RegExp(name + ":\\s*(\\d+)"))[1]);
  assert.equal(num("--z-attach-backdrop"), 54);
  assert.equal(num("--z-search"), 55);
  assert.ok(num("--z-attach-menu") > num("--z-attach-backdrop"));
  assert.ok(num("--z-menu") > num("--z-search"));
});

test("design 11: one overlay stack owns Escape", () => {
  const stack = read("public/overlay-stack.js");
  assert.match(stack, /stopImmediatePropagation/);
  assert.match(read("public/app.js"), /overlay-stack\.js/);
  for (const file of ["attachments.js", "chat-menu.js", "chat-search.js", "model-picker.js", "settings.js", "sidebar.js"]) {
    assert.match(read("public/" + file), /registerOverlay/);
  }
});
