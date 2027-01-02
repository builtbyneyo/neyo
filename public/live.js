import { renderMarkdown } from "./markdown.js";

function toolText(content) {
  const text = String(content || "");
  if (document.documentElement.dataset.toolDetail === "detailed") return text.trim();
  return text.replace(/\s+/g, " ").slice(0, 160);
}

const SPARK = '<svg class="thinking-mark" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0.8c.4 3.6 3.6 6.8 7.2 7.2-3.6.4-6.8 3.6-7.2 7.2C7.6 11.6 4.4 8.4.8 8 4.4 7.6 7.6 4.4 8 .8Z"/></svg>';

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
  thinking.innerHTML = SPARK + "<span>Thinking</span>";
  const tools = document.createElement("div");
  tools.className = "tool-steps";
  const body = document.createElement("div");
  body.className = "message-body";
  article.append(thinking, tools, body);
  messagesEl.appendChild(article);
  const started = Date.now();
  let text = "";
  let frame = 0;
  const toolRows = new Map();

  function paint() {
    frame = 0;
    body.replaceChildren(renderMarkdown(text));
    if (text.trim()) thinking.hidden = true;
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
      if (!text.trim()) thinking.querySelector("span").textContent = "Thinking";
      article.dataset.reasoning = (article.dataset.reasoning || "") + delta;
    },
    tool(kind, data) {
      const key = data.tool_call_id || data.tool_name || "tool";
      let row = toolRows.get(key);
      if (!row) {
        row = document.createElement("div");
        row.className = "tool-step";
        tools.appendChild(row);
        toolRows.set(key, row);
      }
      const name = String(data.tool_name || "tool");
      if (kind === "tool.started") {
        row.dataset.state = "running";
        row.textContent = "Using " + name + (data.preview ? ": " + String(data.preview).slice(0, 120) : "");
      } else if (kind === "tool.failed") {
        row.dataset.state = "failed";
        row.textContent = name + " failed";
      } else {
        row.dataset.state = "done";
        row.textContent = "Used " + name;
      }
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
      if (reasoning && String(reasoning).trim()) addThought(article, String(reasoning), this.seconds());
      if (stopped) article.dataset.stopped = "true";
      for (const row of toolRows.values()) if (row.dataset.state === "running") row.dataset.state = stopped ? "stopped" : "done";
      return article;
    },
    remove() {
      article.remove();
    },
  };
}

export function addThought(article, reasoning, seconds) {
  if (article.querySelector(".thought")) return;
  const details = document.createElement("details");
  details.className = "thought";
  const summary = document.createElement("summary");
  summary.textContent = seconds ? "Thought for " + seconds + "s" : "Thoughts";
  const content = document.createElement("div");
  content.className = "thought-body";
  content.textContent = reasoning;
  details.append(summary, content);
  article.insertBefore(details, article.firstChild);
}

export function addStoredTools(article, steps) {
  if (!steps.length) return;
  const tools = document.createElement("div");
  tools.className = "tool-steps";
  for (const step of steps) {
    const row = document.createElement("div");
    row.className = "tool-step";
    row.dataset.state = "done";
    row.textContent = "Used " + step.name;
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
