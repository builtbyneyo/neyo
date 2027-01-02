import { showToast } from "./chat-menu.js";
import { registerOverlay } from "./overlay-stack.js";
import { rememberBotSettingsOpening, button, content, fetchJson, openSettings, showDetail } from "./memory-settings.js";

let botDirty = false;
let allowBotClose = false;

function confirmDiscard() {
  return new Promise((resolve) => {
    const backdrop = document.getElementById("chat-dialog-backdrop");
    const title = document.getElementById("chat-dialog-title");
    const cancel = document.getElementById("chat-dialog-cancel");
    const confirm = document.getElementById("chat-dialog-confirm");
    if (!backdrop || !title || !cancel || !confirm) { resolve(window.confirm("Discard changes?")); return; }
    title.textContent = "Discard changes?";
    document.querySelector("#chat-dialog-input").hidden = true;
    document.querySelector("#chat-dialog-desc").hidden = true;
    document.querySelector("#chat-dialog-err").hidden = true;
    confirm.disabled = false;
    confirm.textContent = "Discard";
    cancel.textContent = "Keep editing";
    backdrop.hidden = false;
    const previous = document.activeElement;
    const done = (value) => {
      backdrop.hidden = true;
      cancel.removeEventListener("click", onCancel);
      confirm.removeEventListener("click", onConfirm);
      backdrop.removeEventListener("keydown", onKey);
      cancel.textContent = "Cancel";
      if (!value && previous?.isConnected) previous.focus();
      resolve(value);
    };
    const onCancel = () => done(false);
    const onConfirm = () => done(true);
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        done(false);
      }
    };
    registerOverlay("chat-dialog", backdrop, () => done(false));
    backdrop.addEventListener("keydown", onKey);
    cancel.addEventListener("click", onCancel);
    confirm.addEventListener("click", onConfirm);
    cancel.focus();
  });
}

async function guardBotClose(event) {
  if (allowBotClose || !botDirty) return;
  const target = event.target.closest?.(".settings-close, .settings-nav-item");
  if (!target || !document.querySelector(".bot-settings-field")) return;
  event.preventDefault();
  event.stopPropagation();
  const ok = await confirmDiscard();
  if (!ok) return;
  botDirty = false;
  allowBotClose = true;
  target.click();
  allowBotClose = false;
}

export function openBotSettings(bot) {
  rememberBotSettingsOpening();
  openSettings();
  renderBotSettings(bot);
}

function renderBotSettings(bot) {
  const pane = content();
  if (!pane) return;
  showDetail(bot.name, "");
  pane.replaceChildren();
  const heading = document.createElement("h3");
  heading.className = "settings-heading";
  heading.textContent = bot.name;
  const label = document.createElement("label");
  label.textContent = "Personality and instructions";
  label.className = "bot-settings-label";
  const area = document.createElement("textarea");
  area.className = "bot-settings-field";
  area.setAttribute("aria-label", "Personality and instructions");
  label.appendChild(area);
  const error = document.createElement("p");
  error.className = "bot-settings-error";
  error.hidden = true;
  const actions = document.createElement("div");
  actions.className = "bot-settings-actions";
  const cancel = button("Cancel");
  const save = button("Save");
  save.disabled = true;
  actions.append(cancel, save);
  pane.append(heading, label, error, actions);
  let original = "";
  area.disabled = true;
  fetchJson("/api/bots/" + encodeURIComponent(bot.id) + "/soul").then((data) => {
    original = data.content || "";
    area.value = original;
    area.disabled = false;
    if (document.activeElement === document.querySelector("#settings-layer .settings-dialog")) area.focus();
  }).catch(() => {
    error.hidden = false;
    error.textContent = "Couldn't load personality and instructions.";
  });
  botDirty = false;
  area.addEventListener("input", () => { delete save.dataset.saved; botDirty = area.value !== original; save.disabled = area.value === original; });
  cancel.addEventListener("click", async () => {
    if (botDirty && !(await confirmDiscard())) return;
    botDirty = false;
    allowBotClose = true;
    document.querySelector(".settings-close")?.click();
    allowBotClose = false;
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const saved = await fetchJson("/api/bots/" + encodeURIComponent(bot.id) + "/soul", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: area.value }),
      });
      original = saved.content ?? area.value;
      botDirty = false;
      area.value = original;
      save.dataset.saved = "true";
      showToast("Saved");
    } catch (err) {
      save.disabled = false;
      error.hidden = false;
      error.textContent = err.message;
    }
  });
}

let confirmingClose = false;
function guardOtherClose(event) {
  if (allowBotClose || !botDirty || !document.querySelector(".settings-content .bot-settings-field")) return;
  const layer = document.querySelector("#settings-layer");
  if (!layer || layer.hidden || !document.querySelector("#chat-dialog-backdrop")?.hidden) return;
  const escape = event.type === "keydown" && event.key === "Escape";
  const backdrop = event.type === "click" && event.target.matches?.(".settings-backdrop");
  const back = event.type === "click" && event.target.closest?.(".settings-back");
  if (!escape && !backdrop && !back) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (confirmingClose) return;
  confirmingClose = true;
  const target = back || (backdrop ? event.target : null);
  confirmDiscard().then((ok) => {
    confirmingClose = false;
    if (!ok) return;
    botDirty = false;
    allowBotClose = true;
    (target || layer.querySelector(".settings-close"))?.click();
    allowBotClose = false;
  });
}

export function initBotSettings() {
  window.addEventListener("keydown", guardOtherClose, true);
  window.addEventListener("click", guardOtherClose, true);
  document.addEventListener("click", guardBotClose, true);
}
