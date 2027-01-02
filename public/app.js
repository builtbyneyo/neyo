import { initTheme } from "./theme.js";
import { initShell } from "./shell.js";
import { initSidebar, loadSidebar, chatsAreExpanded, collapsedChatCount, updateChatsToggle } from "./sidebar.js";
import { clearMessages, initChat, renderMessage, scrollMessagesToEnd, setChatTitle } from "./chat.js";
import { initModelPicker, selectedModel } from "./model-picker.js";
import { initSettings } from "./settings.js";
import { initVoice } from "./voice.js";

const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const sessionsEl = document.querySelector("#sessions");
const chatEl = document.querySelector("#chat");
const messagesEl = document.querySelector("#messages");
const errorEl = document.querySelector("#error");
const inputEl = document.querySelector("#input");
const sendBtn = document.querySelector("#send-btn");
const modelPill = document.querySelector("#model-pill");
const activeModelEl = document.querySelector("#active-model");
const newChatBtn = document.querySelector("#new-chat");
const modelPicker = initModelPicker({ pill: modelPill, label: activeModelEl, shortModelName });
initSettings({ modelPicker });
initVoice();

let currentSessionId = null;
let sessionList = [];

function showError(text) {
  if (errorEl) errorEl.textContent = text || "";
}
function setConnected(value, label) {
  if (statusDot) statusDot.dataset.connected = value ? "true" : "false";
  if (statusText) statusText.textContent = label;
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
function shortModelName(id) {
  const base = String(id || "").split("/").pop() || "";
  const word = base.split(/[-_:@]/)[0] || "";
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : "";
}
async function loadHealth() {
  try {
    const health = await fetchJson("/hermes/v1/health");
    if (health?.status === "ok") setConnected(true, "Connected to Hermes" + (health.version ? " " + health.version : ""));
    else setConnected(false, "Hermes unavailable");
  } catch {
    setConnected(false, "Hermes unavailable");
  }
}
async function loadModels() {
  try {
    const payload = await fetchJson("/hermes/api/model/options");
    modelPicker.setCatalog(payload);
  } catch (error) {
    showError("Models unavailable: " + error.message);
  }
}
function closeDrawer() {
  const app = document.querySelector("#app");
  if (app) app.dataset.drawer = "closed";
}
function renderSessions() {
  if (!sessionsEl) return;
  sessionsEl.replaceChildren();
  const visible = chatsAreExpanded() ? sessionList : sessionList.slice(0, collapsedChatCount());
  for (const session of visible) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "session-row";
    button.textContent = session.label;
    button.title = session.label;
    if (session.id === currentSessionId) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => selectSession(session.id));
    sessionsEl.appendChild(button);
  }
  updateChatsToggle(sessionList.length);
}
async function firstUserMessage(id) {
  try {
    const payload = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
    const first = (payload?.data || []).find((msg) => msg.role === "user");
    return textOf(first?.content).replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}
async function labelSessions(sessions) {
  const labeled = [];
  for (const session of sessions) {
    if (session.hidden || session.archived) continue;
    let label = String(session.title || "").trim() || String(session.preview || "").replace(/\s+/g, " ").trim();
    if (!label && Number(session.message_count) > 0) label = await firstUserMessage(session.id);
    if (!label) continue;
    labeled.push({ id: session.id, label });
  }
  return labeled;
}
async function loadSessions() {
  try {
    const payload = await fetchJson("/hermes/api/sessions?limit=100");
    sessionList = await labelSessions(Array.isArray(payload?.data) ? payload.data : []);
    renderSessions();
  } catch (error) {
    showError("Conversations unavailable: " + error.message);
  }
}
async function selectSession(id) {
  currentSessionId = id;
  showError("");
  closeDrawer();
  if (chatEl) chatEl.dataset.mode = "thread";
  clearMessages();
  renderSessions();
  try {
    const payload = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
    const session = sessionList.find((item) => item.id === id);
    setChatTitle(session?.label || "");
    for (const msg of payload?.data || []) {
      if (msg.role === "user" || msg.role === "assistant") renderMessage(msg.role, msg.content);
    }
    scrollMessagesToEnd();
  } catch (error) {
    showError(error.message);
  }
}
function startNewChat() {
  currentSessionId = null;
  showError("");
  closeDrawer();
  if (chatEl) chatEl.dataset.mode = "home";
  clearMessages();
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
      clearMessages();
    }
    if (chatEl) chatEl.dataset.mode = "thread";
    renderMessage("user", text);
    setChatTitle(sessionList.find((item) => item.id === currentSessionId)?.label || text.slice(0, 60));
    inputEl.value = "";
    inputEl.dispatchEvent(new Event("input"));
    const result = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(currentSessionId) + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(selectedModel() ? { message: text, model: selectedModel() } : { message: text }),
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

if (newChatBtn) newChatBtn.addEventListener("click", startNewChat);

initTheme();
initChat();
initShell({ onSubmit: handleSubmit });
initSidebar(renderSessions);
loadHealth();
loadModels();
loadSidebar(fetchJson);
loadSessions();
