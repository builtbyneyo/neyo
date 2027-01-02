import { renderMarkdown } from "./markdown.js";
import { attachMessageActions } from "./chat-actions.js";
import { extractMessageAttachments, renderSentAttachments } from "./attachments.js";

const messagesEl = document.querySelector("#messages");
const titleEl = document.querySelector("#chat-title");
const titleText = document.querySelector("#chat-title-text");
const scrollBtn = document.querySelector("#scroll-bottom");
const chatEl = document.querySelector("#chat");

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join("");
  if (content && typeof content === "object") return textOf(content.text ?? content.content ?? "");
  return "";
}

export function setChatTitle(title) {
  const label = String(title || "").trim();
  const bot = document.documentElement.dataset.botName || "";
  if (titleText) titleText.textContent = bot || label;
  if (titleEl) titleEl.hidden = !(bot || label);
  if (chatEl) chatEl.dataset.thread = label ? "open" : "";
}

export function clearMessages() {
  if (messagesEl) messagesEl.replaceChildren();
  setChatTitle("");
  updateScrollButton();
}

export function renderMessage(role, content, extra = {}) {
  if (!messagesEl) return;
  const text = textOf(content);
  const atts = Array.isArray(extra.attachments) ? extra.attachments : [];
  if (!text.trim() && !atts.length) return;
  const article = document.createElement("article");
  article.className = "message";
  article.dataset.role = role;
  if (extra.messageId) article.dataset.messageId = String(extra.messageId);
  if (role === "user") {
    const attWrap = renderSentAttachments(atts, extra.sessionId || "");
    if (attWrap) article.appendChild(attWrap);
    if (text.trim()) {
      const body = document.createElement("div");
      body.className = "message-bubble";
      body.textContent = text;
      article.appendChild(body);
    }
  } else {
    const body = document.createElement("div");
    body.className = "message-body";
    body.appendChild(renderMarkdown(text));
    article.appendChild(body);
  }
  attachMessageActions(article, {
    role,
    text,
    messageId: extra.messageId || null,
    isLastUser: Boolean(extra.isLastUser),
    isLastAssistant: Boolean(extra.isLastAssistant),
    handlers: extra.handlers || null,
  });
  messagesEl.appendChild(article);
  if (extra.reasoning) extra.thought?.(article, extra.reasoning);
  return article;
}

export function isInternalHermesRow(msg) {
  if (msg?.role !== "user") return false;
  const text = textOf(msg.content).trim();
  return /^\[?ASYNC DELEGATION (?:BATCH COMPLETE|TASK FAILED)\b/i.test(text);
}

function flushSteps(steps, lastAssistant, helpers) {
  if (!steps.length) return;
  let host = lastAssistant;
  if (!host && messagesEl) {
    host = document.createElement("article");
    host.className = "message";
    host.dataset.role = "assistant";
    host.innerHTML = '<div class="message-body"></div>';
    messagesEl.appendChild(host);
  }
  if (host) helpers.tools?.(host, steps);
}

// Renders stored Hermes rows. Tool results sit between assistant rows and are shown on the reply that follows them.
export function renderHistory(rows, helpers) {
  const attCursor = { used: new Set() };
  let steps = [];
  let lastAssistant = null;
  let lastUserIdx = -1;
  let lastAssistantIdx = -1;
  rows.forEach((m, i) => {
    if (m.role === "user" && textOf(m.content).trim() && !isInternalHermesRow(m)) lastUserIdx = i;
    if (m.role === "assistant" && textOf(m.content).trim()) lastAssistantIdx = i;
  });
  rows.forEach((msg, idx) => {
    if (msg.role === "tool") {
      steps.push({ name: String(msg.tool_name || "tool"), result: textOf(msg.content) });
      return;
    }
    if (msg.role === "user") {
      if (isInternalHermesRow(msg)) return;
      flushSteps(steps, lastAssistant, helpers);
      steps = [];
      lastAssistant = null;
      const parsed = extractMessageAttachments(textOf(msg.content), helpers.attachments || [], attCursor);
      renderMessage("user", parsed.text, {
        messageId: msg.id || null,
        isLastUser: idx === lastUserIdx,
        handlers: helpers.handlers,
        attachments: parsed.attachments,
        sessionId: helpers.sessionId || "",
      });
      return;
    }
    if (msg.role !== "assistant" || !textOf(msg.content).trim()) return;
    const article = renderMessage("assistant", msg.content, {
      messageId: msg.id || null,
      isLastAssistant: idx === lastAssistantIdx,
      reasoning: msg.reasoning || msg.reasoning_content || "",
      thought: helpers.thought,
      handlers: helpers.handlers,
    });
    if (steps.length && article) {
      helpers.tools?.(article, steps);
      steps = [];
    }
    lastAssistant = article || lastAssistant;
  });
  flushSteps(steps, lastAssistant, helpers);
}

export function scrollMessagesToEnd() {
  if (!messagesEl) return;
  messagesEl.scrollTop = messagesEl.scrollHeight;
  updateScrollButton();
}

function coversText() {
  const box = scrollBtn.getBoundingClientRect();
  const walker = document.createTreeWalker(messagesEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue.trim()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top) return true;
      }
    }
    node = walker.nextNode();
  }
  return false;
}

function updateScrollButton() {
  if (!scrollBtn || !messagesEl) return;
  const thread = chatEl && chatEl.dataset.mode === "thread";
  const gap = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
  const away = !thread || gap < 48;
  scrollBtn.hidden = away;
  if (!away && coversText()) scrollBtn.hidden = true;
}

export function initChat() {
  if (messagesEl) messagesEl.addEventListener("scroll", updateScrollButton, { passive: true });
  if (scrollBtn) {
    scrollBtn.addEventListener("click", () => {
      if (!messagesEl) return;
      messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: "smooth" });
    });
  }
  window.addEventListener("resize", updateScrollButton);
}
