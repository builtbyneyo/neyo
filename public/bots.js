import { openSessionMenu, showToast } from "./chat-menu.js";
import { registerOverlay } from "./overlay-stack.js";

const botsSection = document.querySelector("#bots-section");
const botsEl = document.querySelector("#bots");
const botsToggle = document.querySelector("#bots-toggle");
const COLLAPSED_BOTS = 3;
const MORE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></svg>';

let bots = [];
let expanded = false;
let activeBot = "default";
let loadError = false;
let hooks = {};
let openSeq = 0;
let loadSeq = 0;

export function activeBotId() {
  return activeBot || "default";
}

function heading() {
  return botsSection?.querySelector(".section-heading");
}

function ensureAddButton() {
  if (!botsSection || document.querySelector("#bots-add")) return;
  const head = document.createElement("div");
  head.className = "bots-head";
  const title = heading();
  if (title) title.replaceWith(head);
  if (title) head.appendChild(title);
  const add = document.createElement("button");
  add.id = "bots-add";
  add.type = "button";
  add.setAttribute("aria-label", "Create bot");
  add.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
  add.addEventListener("click", () => openCreateDialog(add));
  head.appendChild(add);
}

function render() {
  if (!botsEl || !botsSection) return;
  ensureAddButton();
  botsSection.hidden = false;
  botsEl.replaceChildren();
  if (loadError) {
    const box = document.createElement("div");
    box.className = "bots-error";
    const text = document.createElement("p");
    text.textContent = "Couldn't load bots.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => loadBots());
    box.append(text, retry);
    botsEl.appendChild(box);
    if (botsToggle) botsToggle.hidden = true;
    return;
  }
  const list = expanded ? bots : bots.slice(0, COLLAPSED_BOTS);
  list.forEach((bot, index) => {
    const row = document.createElement("div");
    row.className = "bot-row";
    row.dataset.bot = bot.id;
    if (bot.id === activeBot) row.setAttribute("aria-current", "true");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "bot-open";
    open.setAttribute("aria-label", bot.name);
    const avatar = document.createElement("span");
    avatar.className = "bot-avatar";
    avatar.dataset.tone = String(index % 4);
    avatar.textContent = (bot.name || "?").charAt(0).toUpperCase();
    const text = document.createElement("span");
    text.className = "bot-text";
    const name = document.createElement("span");
    name.className = "bot-name";
    name.textContent = bot.name;
    text.appendChild(name);
    if (bot.preview) {
      const preview = document.createElement("span");
      preview.className = "bot-preview";
      preview.textContent = bot.preview;
      text.appendChild(preview);
    }
    open.append(avatar, text);
    open.addEventListener("click", () => openBot(bot.id));
    const more = document.createElement("button");
    more.type = "button";
    more.className = "session-more bot-more";
    more.setAttribute("aria-label", "Bot actions");
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    more.innerHTML = MORE_SVG;
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      openSessionMenu({
        session: { id: bot.id, label: bot.name },
        trigger: more,
        items: [{ id: "bot-settings", label: "Bot settings" }],
        onAction: (action) => { if (action === "bot-settings") hooks.openBotSettings?.(bot); },
      });
    });
    row.append(open, more);
    botsEl.appendChild(row);
  });
  if (botsToggle) {
    botsToggle.hidden = bots.length <= COLLAPSED_BOTS;
    botsToggle.textContent = expanded ? "Show less" : "Show more";
  }
}

export async function loadBots() {
  const seq = ++loadSeq;
  try {
    const response = await fetch("/api/bots");
    const payload = await response.json();
    if (!response.ok) throw new Error("bots");
    if (seq !== loadSeq) return;
    bots = Array.isArray(payload?.bots) ? payload.bots : [];
    loadError = false;
  } catch {
    if (seq !== loadSeq) return;
    bots = [];
    loadError = true;
  }
  render();
}

function setActive(id) {
  activeBot = id || "default";
  document.documentElement.dataset.bot = activeBot;
  const bot = bots.find((item) => item.id === activeBot);
  if (bot) {
    document.documentElement.dataset.botName = bot.name;
    const title = document.querySelector("#chat-title-text");
    const wrap = document.querySelector("#chat-title");
    if (title) title.textContent = bot.name;
    if (wrap) wrap.hidden = false;
  }
  render();
}

async function openBot(id) {
  const seq = ++openSeq;
  if (hooks.saveDraft) hooks.saveDraft();
  setActive(id);
  try {
    const response = await fetch("/api/bots/" + encodeURIComponent(id) + "/sessions");
    const payload = await response.json();
    if (seq !== openSeq) return;
    if (!response.ok) throw new Error("bots");
    const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
    await hooks.reloadChats?.();
    if (seq !== openSeq) return;
    if (sessions.length) hooks.openSession?.(sessions[0].id);
    else hooks.newChat?.();
  } catch {
    if (seq === openSeq) showToast("Couldn't open bot.");
  }
}

function dialogEls() {
  return {
    backdrop: document.querySelector("#chat-dialog-backdrop"),
    title: document.querySelector("#chat-dialog-title"),
    input: document.querySelector("#chat-dialog-input"),
    err: document.querySelector("#chat-dialog-err"),
    cancel: document.querySelector("#chat-dialog-cancel"),
    confirm: document.querySelector("#chat-dialog-confirm"),
  };
}

function openCreateDialog(trigger) {
  const els = dialogEls();
  if (!els.backdrop || !els.input) return;
  els.title.textContent = "Create bot";
  els.input.hidden = false;
  els.input.value = "";
  els.input.setAttribute("aria-label", "Bot name");
  els.err.hidden = true;
  els.err.textContent = "";
  els.confirm.textContent = "Create";
  els.confirm.disabled = false;
  els.backdrop.hidden = false;
  els.cancel.textContent = "Cancel";
  els.confirm.classList.remove("danger-btn");
  document.querySelector("#chat-dialog-desc").hidden = true;
  els.input.focus();
  let saving = false;
  const clearError = () => { if (!saving) els.err.hidden = true; };
  els.input.addEventListener("input", clearError);
  const close = () => {
    els.input.removeEventListener("input", clearError);
    els.backdrop.hidden = true;
    els.confirm.disabled = false;
    els.confirm.removeEventListener("click", submit);
    els.cancel.removeEventListener("click", cancel);
    els.input.removeEventListener("keydown", onKey);
    if (trigger?.isConnected) trigger.focus();
  };
  const cancel = () => { if (!saving) close(); };
  registerOverlay("chat-dialog", els.backdrop, cancel);
  const submit = async () => {
    if (saving) return;
    const name = els.input.value.trim();
    if (!name) {
      els.err.textContent = "Enter a bot name.";
      els.err.hidden = false;
      els.input.focus();
      return;
    }
    saving = true;
    els.confirm.disabled = true;
    try {
      const response = await fetch("/api/bots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        els.err.textContent = payload.message || "Could not create the bot.";
        els.err.hidden = false;
        saving = false;
        els.confirm.disabled = false;
        return;
      }
      close();
      await loadBots();
      await openBot(payload.bot?.id || name);
    } catch {
      els.err.textContent = "Could not create the bot.";
      els.err.hidden = false;
      saving = false;
      els.confirm.disabled = false;
    }
  };
  const onKey = (event) => {
    if (event.key === "Enter") { event.preventDefault(); submit(); }
    if (event.key === "Escape") { event.preventDefault(); cancel(); }
  };
  els.confirm.addEventListener("click", submit);
  els.cancel.addEventListener("click", cancel);
  els.input.addEventListener("keydown", onKey);
}

export function initBots(nextHooks) {
  hooks = nextHooks || {};
  document.documentElement.dataset.bot = activeBot;
  ensureAddButton();
  if (botsToggle) {
    botsToggle.addEventListener("click", () => {
      expanded = !expanded;
      render();
    });
  }
  const title = document.querySelector("#chat-title");
  if (title) {
    title.setAttribute("role", "button");
    title.tabIndex = 0;
    title.addEventListener("click", () => {
      const bot = bots.find((item) => item.id === activeBot);
      if (bot) hooks.openBotSettings?.(bot);
    });
    title.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        title.click();
      }
    });
  }
  loadBots().then(() => setActive(activeBot));
}

export function noteSessionBot(profile) {
  if (profile) setActive(profile);
}
