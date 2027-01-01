import { initTheme } from "./theme.js";
import { initShell } from "./shell.js";

const statusEl = document.querySelector("#status");
const statusDot = document.querySelector("#status-dot");
const modelsEl = document.querySelector("#models");
const modelsToggle = document.querySelector("#models-toggle");
const sessionsEl = document.querySelector("#sessions");
const chatEl = document.querySelector("#chat");
const messagesEl = document.querySelector("#messages");
const errorEl = document.querySelector("#error");
const inputEl = document.querySelector("#input");
const sendBtn = document.querySelector("#send-btn");
const activeModelEl = document.querySelector("#active-model");
const newChatBtn = document.querySelector("#new-chat");

let currentSessionId = null;
let currentModel = "";
let modelList = [];
let modelsExpanded = false;
let sessionList = [];

function showError(text) {
  if (errorEl) errorEl.textContent = text || "";
}
function setConnected(value, label) {
  if (statusDot) statusDot.dataset.connected = value ? "true" : "false";
  if (statusEl) statusEl.textContent = label;
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join("");
  if (content && typeof content === "object") return textOf(content.text ?? content.content ?? "");
  return "";
}
async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && (data.error?.message || data.error);
    throw new Error(typeof detail === "string" ? detail : "Request failed with status " + response.status);
  }
  return data;
}
function flattenModels(payload) {
  const seen = new Set();
  const out = [];
  const providers = Array.isArray(payload?.providers) ? [...payload.providers] : [];
  providers.sort((a, b) => Number(Boolean(b?.is_current)) - Number(Boolean(a?.is_current)));
  for (const provider of providers) {
    for (const entry of provider?.models || []) {
      const id = typeof entry === "string" ? entry : entry?.id || "";
      if (id && !seen.has(id)) { seen.add(id); out.push(id); }
    }
  }
  if (!out.length && Array.isArray(payload?.data)) {
    for (const entry of payload.data) {
      const id = typeof entry === "string" ? entry : entry?.id || "";
      if (id && !seen.has(id)) { seen.add(id); out.push(id); }
    }
  }
  return out;
}
function renderModels() {
  if (!modelsEl) return;
  modelsEl.replaceChildren();
  const list = modelsExpanded || modelList.length <= 4 ? modelList : modelList.slice(0, 4);
  if (!modelsExpanded && currentModel && !list.includes(currentModel) && modelList.includes(currentModel)) {
    list.splice(3, 1, currentModel);
  }
  for (const id of list) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "model-row";
    button.textContent = id;
    if (id === currentModel) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => {
      currentModel = id;
      if (activeModelEl) activeModelEl.textContent = id;
      renderModels();
    });
    modelsEl.appendChild(button);
  }
  if (modelsToggle) {
    modelsToggle.hidden = modelList.length <= 4;
    modelsToggle.textContent = modelsExpanded ? "Show less" : "Show more";
  }
}
async function loadHealth() {
  try {
    const health = await fetchJson("/hermes/v1/health");
    if (health?.status === "ok") {
      setConnected(true, "Connected to Hermes" + (health.version ? " " + health.version : ""));
    } else {
      setConnected(false, "Hermes unavailable");
    }
  } catch {
    setConnected(false, "Hermes unavailable");
  }
}
async function loadModels() {
  try {
    const payload = await fetchJson("/hermes/api/model/options");
    modelList = flattenModels(payload);
    currentModel = payload?.model || modelList[0] || "";
    if (activeModelEl) activeModelEl.textContent = currentModel;
    renderModels();
  } catch (error) {
    showError("Models unavailable: " + error.message);
  }
}
function renderMessage(role, content) {
  if (!messagesEl) return;
  const text = textOf(content);
  if (!text) return;
  const article = document.createElement("article");
  article.className = "message";
  article.dataset.role = role;
  const heading = document.createElement("p");
  heading.className = "message-role";
  heading.textContent = role === "user" ? "You" : "Assistant";
  const body = document.createElement("p");
  body.className = "message-text";
  body.textContent = text;
  article.append(heading, body);
  messagesEl.appendChild(article);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}
function renderSessions() {
  if (!sessionsEl) return;
  sessionsEl.replaceChildren();
  if (!sessionList.length) {
    const empty = document.createElement("p");
    empty.className = "session-empty";
    empty.textContent = "No conversations yet";
    sessionsEl.appendChild(empty);
    return;
  }
  for (const session of sessionList) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-row";
    button.textContent = session.title || session.preview || session.id;
    if (session.id === currentSessionId) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => selectSession(session.id));
    sessionsEl.appendChild(button);
  }
}
async function loadSessions() {
  try {
    const payload = await fetchJson("/hermes/api/sessions");
    sessionList = Array.isArray(payload?.data) ? payload.data : [];
    renderSessions();
  } catch (error) {
    showError("Conversations unavailable: " + error.message);
  }
}
async function selectSession(id) {
  currentSessionId = id;
  showError("");
  const app = document.querySelector("#app");
  if (app) app.dataset.drawer = "closed";
  if (chatEl) chatEl.dataset.mode = "thread";
  if (messagesEl) messagesEl.replaceChildren();
  renderSessions();
  try {
    const payload = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
    for (const msg of payload?.data || []) {
      if (msg.role === "user" || msg.role === "assistant") renderMessage(msg.role, msg.content);
    }
  } catch (error) {
    showError(error.message);
  }
}
function startNewChat() {
  currentSessionId = null;
  showError("");
  const app = document.querySelector("#app");
  if (app) app.dataset.drawer = "closed";
  if (chatEl) chatEl.dataset.mode = "home";
  if (messagesEl) messagesEl.replaceChildren();
  renderSessions();
  if (inputEl) inputEl.focus();
}
async function handleSubmit() {
  if (!inputEl || !sendBtn || sendBtn.disabled) return;
  const text = inputEl.value.trim();
  if (!text) return;
  showError("");
  inputEl.disabled = sendBtn.disabled = true;
  try {
    if (!currentSessionId) {
      const created = await fetchJson("/hermes/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: text.slice(0, 60) }),
      });
      currentSessionId = created?.session?.id;
      if (!currentSessionId) throw new Error("Hermes did not return a conversation id");
      if (messagesEl) messagesEl.replaceChildren();
    }
    if (chatEl) chatEl.dataset.mode = "thread";
    renderMessage("user", text);
    inputEl.value = "";
    inputEl.dispatchEvent(new Event("input"));
    const result = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(currentSessionId) + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    renderMessage(result?.message?.role || "assistant", result?.message?.content);
  } catch (error) {
    showError(error.message);
  } finally {
    inputEl.disabled = sendBtn.disabled = false;
    inputEl.focus();
    await loadSessions();
  }
}

if (modelsToggle) {
  modelsToggle.addEventListener("click", () => {
    modelsExpanded = !modelsExpanded;
    renderModels();
  });
}
if (newChatBtn) newChatBtn.addEventListener("click", startNewChat);

initTheme();
initShell({ onSubmit: handleSubmit });
loadHealth();
loadModels();
loadSessions();
