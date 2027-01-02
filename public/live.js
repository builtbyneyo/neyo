import { renderMarkdown } from "./markdown.js";
import { formatToolLabel, renderControlCard, renderSubagents, settleAllPendingCards, settleControlCard } from "./agent-cards.js";

function toolText(content) {
  const text = String(content || "");
  if (document.documentElement.dataset.toolDetail === "detailed") return text.trim();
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
      row.textContent = formatToolLabel(kind, name, data.preview || data.args?.url || data.args?.task || data.args?.goal || "");
      if (text.trim()) thinking.hidden = true;
    },
    toolResult(name, content) {
      for (const row of toolRows.values()) {
        if (row.dataset.state !== "running" && !row.dataset.result && row.textContent.includes(name)) {
          row.dataset.result = "true";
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
    subagents(list) { renderSubagents(tools, list); },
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
      if (stopped) { article.dataset.stopped = "true"; settleAllPendingCards(cards, "Stopped before approval"); }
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

export function addStoredTools(article, steps) {
  if (!steps.length) return;
  const tools = document.createElement("div");
  tools.className = "tool-steps";
  for (const step of steps) {
    const row = document.createElement("div");
    row.className = "tool-step";
    row.dataset.state = "done";
    row.textContent = formatToolLabel("tool.completed", step.name, "");
    if (step.result) {
      const detail = document.createElement("span");
      detail.className = "tool-result";
      detail.textContent = " " + toolText(step.result);
      row.appendChild(detail);
    }
    tools.appendChild(row);
  }
  const body = article.querySelector(".message-body");
  article.insertBefore(tools, body);
}

export { textOf };
