import "./overlay-stack.js";
import { initTheme } from "./theme.js";
import { initShell } from "./shell.js";
import { initSidebar, loadSidebar } from "./sidebar.js";
import { clearMessages, initChat, renderHistory, scrollMessagesToEnd, setChatTitle } from "./chat.js";
import { initModelPicker } from "./model-picker.js";
import { initSettings } from "./settings.js";
import { initVoice } from "./voice.js";
import { initSpeech } from "./speech.js";
import { renderControlCard } from "./agent-cards.js";
import { followRunningSubagents, placeHistorySubagents, rememberAgentCards, restoreAgentCards } from "./agent-card-keep.js";
import { initAttachments } from "./attachments.js";
import { addStoredTools, addThought } from "./live.js";
import { createReplyTracker, readDraft, writeDraft } from "./conversation.js";
import { createTurnFlow } from "./turn-flow.js";
import { createChatList } from "./chat-list.js";
import { showToast } from "./chat-menu.js";

const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const sessionsEl = document.querySelector("#sessions");
const chatEl = document.querySelector("#chat");
const messagesEl = document.querySelector("#messages");
const errorEl = document.querySelector("#error");
const inputEl = document.querySelector("#input");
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
const shell = initShell({ onSubmit: () => { if (!document.querySelector("#composer")?.dataset.dictation) flow.handleSubmit(); } });
const attachments = initAttachments({
  getSessionId: () => currentSessionId,
  onChange: () => shell.syncComposer(),
  onError: (msg) => showError(msg),
});

let currentSessionId = null;
let hermesState = { supported: true, reachable: true };
let activeTurn = null;
let viewToken = 0;
let historyLoadSeq = 0;
let newChatModel = "";
const replies = createReplyTracker(messagesEl);

const chatList = createChatList({
  sessionsEl,
  fetchJson,
  onSelect: (id) => selectSession(id),
  onDeletedActive: () => startNewChat(),
  getActiveId: () => currentSessionId,
});

const ctx = {
  get currentSessionId() { return currentSessionId; }, set currentSessionId(v) { currentSessionId = v; },
  get viewToken() { return viewToken; }, set viewToken(v) { viewToken = v; },
  get activeTurn() { return activeTurn; }, set activeTurn(v) { activeTurn = v; },
  get hermesState() { return hermesState; },
  attachments, bannerEl, chatEl, inputEl, messagesEl, modelPicker, replies, shell,
  newChatModel: () => newChatModel,
  draftKey, showError, showRecovery, setStreaming, loadHistory, refreshUsage,
  loadSessions: () => chatList.load(),
  loadHealth,
};
const flow = createTurnFlow(ctx);
const speech = initSpeech({ flow, showError, onDraftChanged: () => saveDraft(), shell });

async function rewindAndOptionallyResend(targetMessageId, replacementText) {
  if (!currentSessionId || activeTurn) return false;
  speech.stopAll();
  const token = viewToken;
  const origin = currentSessionId;
  try {
    const res = await fetchJson("/api/chat/sessions/" + encodeURIComponent(origin) + "/rewind", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(targetMessageId ? { targetMessageId } : {}),
    });
    if (token !== viewToken) {
      if (typeof replacementText === "string") writeDraft(res?.session_id || origin, replacementText);
      await chatList.load();
      return false;
    }
    const nextSessionId = res?.session_id || currentSessionId;
    if (nextSessionId !== currentSessionId) {
      currentSessionId = nextSessionId;
      await chatList.load();
    }
    await loadHistory(currentSessionId);
    if (token !== viewToken) return false;
    const prompt = typeof replacementText === "string" ? replacementText : res?.prompt || "";
    if (typeof replacementText === "string" && prompt) {
      if (inputEl) { inputEl.value = prompt; shell?.growInput?.(); }
      await flow.handleSubmit();
    } else if (replacementText === null && prompt) {
      if (inputEl) { inputEl.value = prompt; shell?.growInput?.(); inputEl.focus(); }
      showToast("Rewound last turn");
    }
    return true;
  } catch (err) {
    showToast("Could not rewind chat: " + err.message);
    return false;
  }
}

const messageHandlers = {
  onEdit: (messageId, nextText) => rewindAndOptionallyResend(messageId, nextText),
  onRegenerate: async () => {
    if (!currentSessionId || activeTurn) return;
    speech.stopAll();
    const token = viewToken;
    try {
      const res = await fetchJson("/api/chat/sessions/" + encodeURIComponent(currentSessionId) + "/rewind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (token !== viewToken) { await chatList.load(); return; }
      const nextSessionId = res?.session_id || currentSessionId;
      if (nextSessionId !== currentSessionId) {
        currentSessionId = nextSessionId;
        await chatList.load();
      }
      await loadHistory(currentSessionId);
      if (token !== viewToken) return;
      if (res?.prompt && inputEl) {
        inputEl.value = res.prompt;
        shell?.growInput?.();
        await flow.handleSubmit();
      }
    } catch (err) {
      showToast("Could not regenerate reply: " + err.message);
    }
  },
  speech: () => speech,
  onUndo: () => rewindAndOptionallyResend(null, null),
  onBranch: async (messageId) => {
    if (!currentSessionId) return;
    const token = viewToken;
    try {
      const res = await fetchJson("/api/chat/sessions/" + encodeURIComponent(currentSessionId) + "/branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(messageId ? { messageId } : {}),
      });
      const nextId = res?.session_id || res?.session?.id || res?.id;
      await chatList.load();
      if (nextId && token === viewToken) await selectSession(nextId);
      showToast("Branched from message");
    } catch (err) {
      showToast("Could not branch chat: " + err.message);
    }
  },
};

const historyHelpers = { thought: addThought, tools: addStoredTools, handlers: messageHandlers };

function draftKey() { return currentSessionId || "new"; }
function showError(text) { if (errorEl) errorEl.textContent = text || ""; }
function setConnected(value, label) {
  if (statusDot) statusDot.dataset.connected = value ? "true" : "false";
  if (statusText) statusText.textContent = label;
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
function applyCapabilities(status) {
  const caps = status?.capabilities || {};
  const root = document.documentElement;
  root.dataset.capStop = caps.run_stop === false ? "off" : "on";
  root.dataset.capModel = caps.session_model_lock === false ? "off" : "on";
  root.dataset.capTools = caps.tool_progress_events === false ? "off" : "on";
  root.dataset.webapp = status?.webapp ? "on" : "off";
  if (modelPill && caps.session_model_lock === false) modelPill.hidden = true;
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
    applyCapabilities(status);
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
    const catalog = await fetchJson("/hermes/api/model/options");
    modelPicker.setCatalog(catalog);
    if (!modelPicker.list().length) showError("No models are currently available in Hermes.");
    await applyDefaultModel();
  } catch (error) {
    showError("Models unavailable: " + error.message);
  }
}
function closeDrawer() {
  const app = document.querySelector("#app");
  if (app) app.dataset.drawer = "closed";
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
  const historyToken = viewToken;
  const loadSeq = ++historyLoadSeq;
  const [payload, attData, ctrlResult] = await Promise.all([
    fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest"),
    fetchJson("/api/chat/sessions/" + encodeURIComponent(id) + "/attachments").catch(() => ({ attachments: [] })),
    fetchJson("/api/chat/sessions/" + encodeURIComponent(id) + "/controls").then((data) => ({ ok: true, data }), (error) => ({ ok: false, error })),
  ]);
  if (historyToken !== viewToken || id !== currentSessionId || loadSeq !== historyLoadSeq) return;
  rememberAgentCards(id, messagesEl);
  const live = messagesEl.querySelector(".live-reply");
  if (live) live.remove();
  clearMessages();
  if (messagesEl) messagesEl.dataset.sessionId = id;
  renderHistory(payload?.data || [], { ...historyHelpers, sessionId: id, attachments: attData?.attachments || [] });
  const ctrlData = ctrlResult.ok ? ctrlResult.data : { controls: [], subagents: [] };
  const controls = Array.isArray(ctrlData?.controls) ? ctrlData.controls : [];
  const subagents = Array.isArray(ctrlData?.subagents) ? ctrlData.subagents : [];
  if (!ctrlResult.ok) showError("Could not load approvals and subagents: " + (ctrlResult.error?.message || "request failed"));
  if (controls.length || subagents.length) {
    let host = [...messagesEl.querySelectorAll('.message[data-role="assistant"]')].at(-1);
    if (!host) {
      host = document.createElement("article");
      host.className = "message";
      host.dataset.role = "assistant";
      host.innerHTML = '<div class="tool-steps"></div><div class="agent-cards"></div><div class="message-body"></div>';
      messagesEl.appendChild(host);
    }
    if (subagents.length) placeHistorySubagents(messagesEl, subagents);
    if (controls.length) {
      let cards = host.querySelector(".agent-cards");
      if (!cards) { cards = document.createElement("div"); cards.className = "agent-cards"; host.insertBefore(cards, host.querySelector(".message-body")); }
      for (const ctrl of controls) renderControlCard(cards, ctrl);
    }
  }
  restoreAgentCards(id, messagesEl);
  if (live) messagesEl.appendChild(live);
  followRunningSubagents(id, messagesEl, subagents, () => id === currentSessionId && historyToken === viewToken && loadSeq === historyLoadSeq);
  scrollMessagesToEnd();
}
async function selectSession(id) {
  speech.stopAll();
  if (inputEl) saveDraft();
  currentSessionId = id;
  attachments.reset();
  attachments.enter(id);
  const token = ++viewToken;
  activeTurn = null;
  setStreaming(false);
  showError("");
  showRecovery("");
  closeDrawer();
  if (chatEl) chatEl.dataset.mode = "thread";
  clearMessages();
  if (messagesEl) messagesEl.dataset.loading = "true";
  chatList.render();
  restoreDraft();
  try {
    const session = chatList.find(id);
    setChatTitle(session?.label || "");
    await loadHistory(id);
    if (token !== viewToken) return;
    showUsage(session);
    await refreshUsage(id);
    chatList.markRead(id);
    await flow.resumeTurn(id, token);
  } catch (error) {
    if (token !== viewToken) return;
    showError("Chat unavailable: " + error.message);
    chatList.load();
  } finally {
    if (messagesEl && token === viewToken) delete messagesEl.dataset.loading;
  }
}
function startNewChat() {
  speech.stopAll();
  if (inputEl) saveDraft();
  currentSessionId = null;
  attachments.reset();
  attachments.enter("new");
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
  chatList.render();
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
initSidebar(() => chatList.render());
loadHealth();
loadModels();
loadSidebar(fetchJson);
chatList.load();
restoreDraft();
flow.recoverPending();
setInterval(loadHealth, 15000);
