import { initTheme } from "./theme.js";
import { initShell } from "./shell.js";
import { initSidebar, loadSidebar, chatsAreExpanded, collapsedChatCount, updateChatsToggle } from "./sidebar.js";
import { clearMessages, initChat, renderHistory, scrollMessagesToEnd, setChatTitle } from "./chat.js";
import { initModelPicker, selectedModel } from "./model-picker.js";
import { initSettings } from "./settings.js";
import { initVoice } from "./voice.js";
import { addStoredTools, addThought } from "./live.js";
import { createReplyTracker, readDraft, writeDraft } from "./conversation.js";
import { createTurnFlow } from "./turn-flow.js";

const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const sessionsEl = document.querySelector("#sessions");
const chatEl = document.querySelector("#chat");
const messagesEl = document.querySelector("#messages");
const errorEl = document.querySelector("#error");
const inputEl = document.querySelector("#input");
const sendBtn = document.querySelector("#send-btn");
const stopBtn = document.querySelector("#stop-btn");
const bannerEl = document.querySelector("#hermes-banner");
const recoveryEl = document.querySelector("#recovery");
const recoveryText = document.querySelector("#recovery-text");
const retryBtn = document.querySelector("#retry-btn");
const discardBtn = document.querySelector("#discard-btn");
const usageEl = document.querySelector("#token-usage");
const modelPill = document.querySelector("#model-pill");
const activeModelEl = document.querySelector("#active-model");
const newChatBtn = document.querySelector("#new-chat");
const modelPicker = initModelPicker({ pill: modelPill, label: activeModelEl, shortModelName });
initSettings({ modelPicker });
initVoice();
const shell = initShell({ onSubmit: () => flow.handleSubmit() });

let currentSessionId = null;
let sessionList = [];
let hermesState = { supported: true, reachable: true };
let activeTurn = null;
let viewToken = 0;
let newChatModel = "";
const replies = createReplyTracker(messagesEl);
const ctx = {
  get currentSessionId() { return currentSessionId; }, set currentSessionId(v) { currentSessionId = v; },
  get viewToken() { return viewToken; }, set viewToken(v) { viewToken = v; },
  get activeTurn() { return activeTurn; }, set activeTurn(v) { activeTurn = v; },
  get hermesState() { return hermesState; },
  bannerEl, chatEl, inputEl, messagesEl, modelPicker, replies, shell,
  newChatModel: () => newChatModel,
  draftKey, showError, showRecovery, setStreaming, loadHistory, refreshUsage, loadSessions, loadHealth,
};
const flow = createTurnFlow(ctx);
const historyHelpers = { thought: addThought, tools: addStoredTools };

function draftKey() { return currentSessionId || "new"; }
function showError(text) { if (errorEl) errorEl.textContent = text || ""; }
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
    const detail = data && (data.message || data.error?.message || data.error);
    throw new Error(typeof detail === "string" ? detail : "Request failed with status " + response.status);
  }
  return data;
}
function shortModelName(id) {
  const base = String(id || "").split("/").pop() || "";
  const word = base.split(/[-_:@]/)[0] || "";
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : "";
}
function setStreaming(on) {
  if (chatEl) chatEl.dataset.streaming = on ? "true" : "false";
  if (stopBtn) stopBtn.hidden = !on;
}
function showBanner(text) {
  if (!bannerEl) return;
  bannerEl.textContent = text || "";
  bannerEl.hidden = !text;
}
function showRecovery(text, options = {}) {
  if (!recoveryEl) return;
  recoveryEl.hidden = !text;
  if (recoveryText) recoveryText.textContent = text || "";
  if (discardBtn) discardBtn.hidden = !options.discard;
  if (retryBtn) retryBtn.hidden = options.retry === false;
}
async function loadHealth() {
  try {
    const status = await fetchJson("/api/hermes/status");
    hermesState = status;
    if (!status.reachable) setConnected(false, "Hermes unavailable");
    else if (!status.authorized) setConnected(false, "Hermes key rejected");
    else setConnected(status.supported, "Connected to Hermes" + (status.version ? " " + status.version : ""));
    if (!status.reachable || !status.authorized || !status.supported) showBanner(status.message);
    else showBanner("");
  } catch {
    hermesState = { reachable: false, supported: false };
    setConnected(false, "Hermes unavailable");
    showBanner("Hermes is unavailable. Check that Hermes is running, then retry.");
  }
}
async function applyDefaultModel() {
  if (currentSessionId || newChatModel) return;
  try {
    const payload = await fetchJson("/api/chat/default-model");
    if (!currentSessionId && !newChatModel && payload?.model && modelPicker.list().includes(payload.model)) modelPicker.choose(payload.model);
  } catch {}
}
async function loadModels() {
  try {
    modelPicker.setCatalog(await fetchJson("/hermes/api/model/options"));
    await applyDefaultModel();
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
    labeled.push({ id: session.id, label, model: session.model || "", input: Number(session.input_tokens) || 0, output: Number(session.output_tokens) || 0 });
  }
  return labeled;
}
async function loadSessions() {
  if (sessionsEl && !sessionsEl.childElementCount) sessionsEl.dataset.loading = "true";
  try {
    const payload = await fetchJson("/hermes/api/sessions?limit=100");
    sessionList = await labelSessions(Array.isArray(payload?.data) ? payload.data : []);
    renderSessions();
  } catch (error) {
    showError("Conversations unavailable: " + error.message);
  } finally {
    if (sessionsEl) delete sessionsEl.dataset.loading;
  }
}
function showUsage(session) {
  if (!usageEl) return;
  if (!session || (!session.input && !session.output)) {
    usageEl.hidden = true;
    usageEl.textContent = "";
    return;
  }
  usageEl.hidden = false;
  usageEl.textContent = "Input " + session.input.toLocaleString() + " · Output " + session.output.toLocaleString() + " tokens";
}
async function refreshUsage(id) {
  try {
    const payload = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id));
    const row = payload?.session || payload;
    if (id !== currentSessionId) return;
    showUsage({ input: Number(row?.input_tokens) || 0, output: Number(row?.output_tokens) || 0 });
    if (row?.model && modelPicker.list().includes(row.model)) modelPicker.choose(row.model);
  } catch {}
}
function saveDraft() {
  if (inputEl) writeDraft(draftKey(), inputEl.value);
}
function restoreDraft() {
  if (!inputEl) return;
  inputEl.value = readDraft(draftKey());
  shell?.growInput?.();
}
async function loadHistory(id) {
  const payload = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
  clearMessages();
  renderHistory(payload?.data || [], historyHelpers);
  scrollMessagesToEnd();
}
async function selectSession(id) {
  if (inputEl) saveDraft();
  currentSessionId = id;
  const token = ++viewToken;
  activeTurn = null;
  setStreaming(false);
  showError("");
  showRecovery("");
  closeDrawer();
  if (chatEl) chatEl.dataset.mode = "thread";
  clearMessages();
  if (messagesEl) messagesEl.dataset.loading = "true";
  renderSessions();
  restoreDraft();
  try {
    const session = sessionList.find((item) => item.id === id);
    setChatTitle(session?.label || "");
    await loadHistory(id);
    if (token !== viewToken) return;
    showUsage(session);
    await refreshUsage(id);
    await flow.resumeTurn(id, token);
  } catch (error) {
    showError(error.message);
  } finally {
    if (messagesEl) delete messagesEl.dataset.loading;
  }
}
function startNewChat() {
  if (inputEl) saveDraft();
  currentSessionId = null;
  viewToken++;
  activeTurn = null;
  showError("");
  showRecovery("");
  closeDrawer();
  if (chatEl) chatEl.dataset.mode = "home";
  clearMessages();
  showUsage(null);
  setStreaming(false);
  newChatModel = "";
  renderSessions();
  restoreDraft();
  applyDefaultModel();
  flow.recoverPending();
  if (inputEl) inputEl.focus();
}
if (newChatBtn) newChatBtn.addEventListener("click", startNewChat);
if (stopBtn) stopBtn.addEventListener("click", () => flow.stopResponse());
if (retryBtn) retryBtn.addEventListener("click", () => flow.retryRecovery());
if (discardBtn) discardBtn.addEventListener("click", () => flow.discardRecovery());
if (inputEl) inputEl.addEventListener("input", saveDraft);
document.addEventListener("neyo:model", async (event) => {
  const model = event.detail;
  if (!model) return;
  if (!currentSessionId) {
    newChatModel = model;
    return;
  }
  try {
    await fetch("/api/chat/sessions/" + encodeURIComponent(currentSessionId) + "/model", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }),
    });
  } catch {}
});

initTheme();
initChat();
initSidebar(renderSessions);
loadHealth();
loadModels();
loadSidebar(fetchJson);
loadSessions();
restoreDraft();
flow.recoverPending();
setInterval(loadHealth, 15000);
