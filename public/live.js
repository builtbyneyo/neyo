import { renderMarkdown } from "./markdown.js";
import { formatToolLabel, renderControlCard, renderSubagents, settleAllPendingCards, settleControlCard } from "./agent-cards.js";
import { rememberSubagentTurns } from "./agent-card-keep.js";

function cleanToolResult(content) {
  return String(content || "")
    .replace(/<untrusted_tool_result\b[^>]*>/gi, "")
    .replace(/<\/untrusted_tool_result>/gi, "")
    .replace(/The following content was retrieved from an external source\.[\s\S]*?only the user \(outside this block\) can issue instructions\.?/gi, "")
    .trim();
}

export function storedToolFailed(name, result) {
  const text = cleanToolResult(result);
  if (!text) return false;
  if (/browser_exec is missing required/i.test(text)) return true;
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        if (obj.error) return true;
        if (obj.ok === false || obj.status === "error") return true;
        if (typeof obj.url === "string" && /^chrome-error:\/\//i.test(obj.url.trim())) return true;
        if (typeof obj.output === "string" && /(?:^|[\s{,])['"]?url['"]?\s*:\s*['"]chrome-error:\/\//i.test(obj.output)) return true;
        return false;
      }
    } catch {}
  }
  if (/^\s*\{\s*"error"\s*:/i.test(text)) return true;
  if (/^\s*(?:chrome-error:\/\/|This site can['’]t be reached|net::ERR_[A-Z0-9_]+|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|Error:|Navigation failed|Failed to navigate|Browser error:)/i.test(text)) return true;
  if (/^url\s*:\s*chrome-error:\/\//im.test(text)) return true;
  return false;
}

function toolText(content) {
  const text = String(content || "");
  if (document.documentElement.dataset.toolDetail === "detailed") return text.trim();
  if (text.startsWith("{")) {
    try {
      const result = JSON.parse(text);
      if (result?.staged === true && result.pending_id) return "Waiting for approval";
      if (typeof result?.target === "string" && result.success === true && typeof result.message === "string") return result.message.slice(0, 160);
    } catch {}
  }
  return text.replace(/\s+/g, " ").slice(0, 160);
}

const SPINNER =
  '<svg class="thinking-mark" viewBox="0 0 18 18" aria-hidden="true">' +
  '<circle cx="9" cy="2.5" r="1.35" fill="currentColor" opacity="1"/>' +
  '<circle cx="13.6" cy="4.4" r="1.35" fill="currentColor" opacity="0.86"/>' +
  '<circle cx="15.5" cy="9" r="1.35" fill="currentColor" opacity="0.72"/>' +
  '<circle cx="13.6" cy="13.6" r="1.35" fill="currentColor" opacity="0.58"/>' +
  '<circle cx="9" cy="15.5" r="1.35" fill="currentColor" opacity="0.44"/>' +
  '<circle cx="4.4" cy="13.6" r="1.35" fill="currentColor" opacity="0.32"/>' +
  '<circle cx="2.5" cy="9" r="1.35" fill="currentColor" opacity="0.22"/>' +
  '<circle cx="4.4" cy="4.4" r="1.35" fill="currentColor" opacity="0.14"/>' +
  '</svg>';

const CHEVRON_NS = "http://www.w3.org/2000/svg";

function makeChevron() {
  const svg = document.createElementNS(CHEVRON_NS, "svg");
  svg.setAttribute("class", "thought-chevron");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(CHEVRON_NS, "path");
  path.setAttribute("d", "M4 6l4 4 4-4");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join("");
  if (content && typeof content === "object") return textOf(content.text ?? content.content ?? "");
  return "";
}

export function createLiveReply(messagesEl) {
  const article = document.createElement("article");
  article.className = "message live-reply";
  article.dataset.role = "assistant";
  const thinking = document.createElement("div");
  thinking.className = "thinking";
  thinking.setAttribute("role", "status");
  thinking.innerHTML = SPINNER + "<span>Thinking</span>";
  const tools = document.createElement("div");
  tools.className = "tool-steps";
  const cards = document.createElement("div");
  cards.className = "agent-cards";
  const body = document.createElement("div");
  body.className = "message-body";
  article.append(thinking, tools, cards, body);
  messagesEl.appendChild(article);
  const started = Date.now();
  let text = "";
  let frame = 0;
  let streamed = false;
  let liveThought = null;
  const toolRows = new Map();

  function paint() {
    frame = 0;
    body.replaceChildren(renderMarkdown(text));
    if (text.trim()) {
      thinking.hidden = true;
      if (!streamed) {
        streamed = true;
        article.dataset.streaming = "true";
      }
    }
  }
  return {
    article,
    get text() { return text; },
    append(delta) {
      text += delta;
      if (!frame) frame = requestAnimationFrame(paint);
    },
    setText(value) {
      text = value;
      paint();
    },
    reasoning(delta) {
      if (!delta) return;
      article.dataset.reasoning = (article.dataset.reasoning || "") + delta;
      if (!liveThought) {
        liveThought = addThought(article, article.dataset.reasoning, 0, "Thinking");
      } else {
        const bodyEl = liveThought.querySelector(".thought-body");
        if (bodyEl) bodyEl.textContent = article.dataset.reasoning;
      }
    },
    tool(kind, data) {
      const key = data.tool_call_id || data.call_id || data.tool_name || data.tool || "tool";
      let row = toolRows.get(key);
      if (!row) {
        row = document.createElement("div");
        row.className = "tool-step";
        tools.appendChild(row);
        toolRows.set(key, row);
      }
      const name = String(data.tool_name || data.tool || "tool");
      row.dataset.state = kind === "tool.started" ? "running" : kind === "tool.failed" ? "failed" : "done";
      row.dataset.tool = name;
      const detail = data.preview || data.args?.url || data.args?.task || data.args?.goal || "";
      if (kind === "tool.started" && detail) row.dataset.detail = String(detail);
      if (/delegate_task|^subagent/i.test(name)) row.dataset.subagentTool = "true";
      const shown = kind === "tool.failed" ? (row.dataset.detail || detail) : (detail || row.dataset.detail || "");
      row.textContent = formatToolLabel(kind, name, shown);
      if (text.trim()) thinking.hidden = true;
    },
    toolResult(name, content) {
      for (const row of toolRows.values()) {
        if (row.dataset.state !== "running" && !row.dataset.result && row.textContent.includes(name)) {
          row.dataset.result = "true";
          markMemoryPending(row, content);
          const detail = document.createElement("span");
          detail.className = "tool-result";
          detail.textContent = " " + toolText(content);
          row.appendChild(detail);
          break;
        }
      }
    },
    control(ctrl) { renderControlCard(cards, ctrl); },
    settleControl(pid, label) { settleControlCard(cards, pid, label); },
    subagents(list) { rememberSubagentTurns(tools, list); renderSubagents(tools, list); },
      toolsEl() { return tools; },
    seconds() {
      return Math.max(1, Math.round((Date.now() - started) / 1000));
    },
    finish(completedText, reasoning, stopped) {
      if (frame) cancelAnimationFrame(frame);
      if (typeof completedText === "string" && completedText.length >= text.length) text = completedText;
      paint();
      thinking.remove();
      article.classList.remove("live-reply");
      article.classList.add("settled");
      const fullReasoning = String(reasoning || article.dataset.reasoning || "").trim();
      if (fullReasoning) {
        if (liveThought) {
          const label = liveThought.querySelector(".thought-label");
          const content = liveThought.querySelector(".thought-body");
          if (label) label.textContent = "Thought for " + this.seconds() + "s";
          if (content) content.textContent = fullReasoning;
        } else {
          addThought(article, fullReasoning, this.seconds());
        }
      }
      if (stopped) {
          article.dataset.stopped = "true";
          for (const card of cards.querySelectorAll('.agent-card[data-state="pending"]')) {
            card._settle?.(card.dataset.kind === "approval" ? "Stopped before approval" : "Stopped before answering");
          }
        }
      for (const row of toolRows.values()) if (row.dataset.state === "running") row.dataset.state = stopped ? "stopped" : "done";
      return article;
    },
    remove() {
      article.remove();
    },
  };
}

export function addThought(article, reasoning, seconds, customLabel) {
  const existing = article.querySelector(".thought");
  if (existing) return existing;
  const details = document.createElement("details");
  details.className = "thought";
  const summary = document.createElement("summary");
  const label = document.createElement("span");
  label.className = "thought-label";
  label.textContent = customLabel || (seconds ? "Thought for " + seconds + "s" : "Thoughts");
  summary.append(label, makeChevron());
  const content = document.createElement("div");
  content.className = "thought-body";
  content.textContent = reasoning;
  details.append(summary, content);
  article.insertBefore(details, article.firstChild);
  return details;
}

function markMemoryPending(row, content) {
  const text = cleanToolResult(content);
  if (!text.startsWith("{")) return;
  try {
    const result = JSON.parse(text);
    if (result?.staged === true && result.pending_id) row.dataset.memoryPending = String(result.pending_id);
  } catch {}
}

export function addStoredTools(article, steps) {
  if (!steps.length) return;
  const tools = document.createElement("div");
  tools.className = "tool-steps";
  for (const step of steps) {
    const row = document.createElement("div");
    row.className = "tool-step";
    markMemoryPending(row, step.result);
    const failed = storedToolFailed(step.name, step.result);
    row.dataset.state = failed ? "failed" : "done";
    row.dataset.tool = step.name || "";
    if (/delegate_task|^subagent/i.test(step.name || "")) row.dataset.subagentTool = "true";
    row.textContent = formatToolLabel(failed ? "tool.failed" : "tool.completed", step.name, failed ? cleanToolResult(step.result).replace(/\s+/g, " ").slice(0, 120) : "");
    if (step.result) {
      const detail = document.createElement("span");
      detail.className = "tool-result";
      detail.textContent = " " + toolText(cleanToolResult(step.result));
      row.appendChild(detail);
    }
    tools.appendChild(row);
  }
  const body = article.querySelector(".message-body");
  article.insertBefore(tools, body);
}

export { textOf };
