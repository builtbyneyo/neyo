import { renderMarkdown } from "./markdown.js";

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

function clipboardIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", "9");
  rect.setAttribute("y", "2");
  rect.setAttribute("width", "13");
  rect.setAttribute("height", "13");
  rect.setAttribute("rx", "2");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M5 9H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-1");
  svg.append(rect, path);
  return svg;
}

async function writeClipboard(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    button.dataset.copied = "true";
    button.setAttribute("aria-label", "Copied");
    setTimeout(() => {
      delete button.dataset.copied;
      button.setAttribute("aria-label", "Clipboard");
    }, 1500);
  } catch {
    button.setAttribute("aria-label", "Clipboard");
  }
}

function articleText(button) {
  const body = button.closest(".message")?.querySelector(".message-body");
  if (!body) return "";
  const clone = body.cloneNode(true);
  clone.querySelectorAll(".code-head").forEach((head) => head.remove());
  clone.style.position = "absolute";
  clone.style.left = "-9999px";
  document.body.appendChild(clone);
  const text = clone.innerText;
  clone.remove();
  return text;
}

function actionRow(text) {
  const row = document.createElement("div");
  row.className = "message-actions";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-clipboard";
  button.setAttribute("aria-label", "Clipboard");
  button.appendChild(clipboardIcon());
  button.addEventListener("click", () => writeClipboard(articleText(button), button));
  row.appendChild(button);
  return row;
}

export function setChatTitle(title) {
  const label = String(title || "").trim();
  if (titleText) titleText.textContent = label;
  if (titleEl) titleEl.hidden = !label;
  if (chatEl) chatEl.dataset.thread = label ? "open" : "";
}

export function clearMessages() {
  if (messagesEl) messagesEl.replaceChildren();
  setChatTitle("");
  updateScrollButton();
}

export function renderMessage(role, content) {
  if (!messagesEl) return;
  const text = textOf(content);
  if (!text.trim()) return;
  const article = document.createElement("article");
  article.className = "message";
  article.dataset.role = role;
  if (role === "user") {
    const body = document.createElement("div");
    body.className = "message-bubble";
    body.textContent = text;
    article.appendChild(body);
  } else {
    const body = document.createElement("div");
    body.className = "message-body";
    body.appendChild(renderMarkdown(text));
    article.append(body, actionRow(text));
  }
  messagesEl.appendChild(article);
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
