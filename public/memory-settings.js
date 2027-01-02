import { openConfirmDialog, showToast } from "./chat-menu.js";

let profile = "default";
let profileName = "Neyo";
let botPage = null;

function content() {
  return document.querySelector(".settings-content");
}

function navList() {
  return document.querySelector(".settings-nav-list");
}

function button(label, className) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  if (className) node.className = className;
  return node;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || payload.error || "Request failed");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function openSettings() {
  document.querySelector("#menu-settings")?.click();
}

function ensureMemoryNav() {
  const list = navList();
  if (!list || list.querySelector('[data-section="memory"]')) return;
  const item = document.createElement("button");
  item.type = "button";
  item.className = "settings-nav-item";
  item.dataset.section = "memory";
  item.textContent = "Memory";
  item.addEventListener("click", () => {
    botPage = null;
    renderMemory();
  });
  const about = list.querySelector('[data-section="about"]');
  const connection = list.querySelector('[data-section="connection"]');
  if (connection?.nextSibling) list.insertBefore(item, connection.nextSibling);
  else if (about) list.insertBefore(item, about);
  else list.appendChild(item);
}

function group(title, items, reload) {
  const box = document.createElement("section");
  box.className = "settings-group memory-group";
  const label = document.createElement("p");
  label.className = "settings-section-label";
  label.textContent = title;
  box.appendChild(label);
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "memory-empty";
    empty.textContent = "No memory saved yet.";
    box.appendChild(empty);
    return box;
  }
  for (const item of items) {
    const text = document.createElement("div");
    text.className = "memory-text";
    text.textContent = item.text;
    box.appendChild(text);
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const edit = button("Edit");
    const del = button("Delete", "danger-btn");
    edit.addEventListener("click", () => beginEdit(text, item, reload));
    del.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "Delete memory?", confirmLabel: "Delete", danger: true, trigger: del });
      if (!ok) return;
      try {
        await fetchJson("/api/bots/" + encodeURIComponent(profile) + "/memory", {
          method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id }),
        });
        reload();
      } catch (error) {
        showToast(error.message);
      }
    });
    actions.append(edit, del);
    box.appendChild(actions);
  }
  return box;
}

function beginEdit(text, item, reload) {
  const area = document.createElement("textarea");
  area.className = "bot-settings-field";
  area.value = item.text;
  text.replaceWith(area);
  const actions = area.nextElementSibling;
  actions.replaceChildren();
  const cancel = button("Cancel");
  const save = button("Save");
  cancel.addEventListener("click", () => reload());
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await fetchJson("/api/bots/" + encodeURIComponent(profile) + "/memory", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, content: area.value }),
      });
      reload();
    } catch (error) {
      save.disabled = false;
      showToast(error.message);
    }
  });
  actions.append(cancel, save);
  area.focus();
}

function pendingBlock(items, reload) {
  const box = document.createElement("section");
  box.className = "settings-group memory-pending";
  const label = document.createElement("p");
  label.className = "settings-section-label";
  label.textContent = "Pending";
  box.appendChild(label);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "memory-pending-item";
    const text = document.createElement("div");
    text.className = "memory-text";
    text.textContent = item.text || item.summary;
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const discard = button("Discard");
    const approve = button("Approve");
    const resolve = async (action) => {
      discard.disabled = true;
      approve.disabled = true;
      try {
        await fetchJson("/api/bots/" + encodeURIComponent(profile) + "/memory/pending/" + encodeURIComponent(item.id) + "/" + action, { method: "POST" });
        showToast(action === "approve" ? "Saved to memory" : "Discarded");
        reload();
        document.dispatchEvent(new CustomEvent("neyo:memory-pending"));
      } catch (error) {
        discard.disabled = false;
        approve.disabled = false;
        showToast(error.message);
      }
    };
    discard.addEventListener("click", () => resolve("discard"));
    approve.addEventListener("click", () => resolve("approve"));
    actions.append(discard, approve);
    row.append(text, actions);
    box.appendChild(row);
  }
  return box;
}

async function renderMemory() {
  const pane = content();
  if (!pane) return;
  pane.replaceChildren();
  const heading = document.createElement("h3");
  heading.className = "settings-heading";
  heading.textContent = "Memory";
  const who = document.createElement("p");
  who.className = "memory-profile";
  who.textContent = profileName;
  const loading = document.createElement("div");
  loading.className = "settings-group memory-group";
  loading.dataset.loading = "true";
  loading.textContent = "Loading...";
  pane.append(heading, who, loading);
  try {
    const data = await fetchJson("/api/bots/" + encodeURIComponent(profile) + "/memory");
    pane.replaceChildren(heading, who);
    if (data.pending?.length) pane.appendChild(pendingBlock(data.pending, renderMemory));
    pane.appendChild(group("Agent memory", data.agent || [], renderMemory));
    pane.appendChild(group("User memory", data.user || [], renderMemory));
  } catch {
    const err = document.createElement("div");
    err.className = "memory-error";
    err.textContent = "Couldn't load memory.";
    const retry = button("Retry");
    retry.addEventListener("click", () => renderMemory());
    pane.replaceChildren(heading, who, err, retry);
  }
}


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
    confirm.textContent = "Discard";
    cancel.textContent = "Keep editing";
    backdrop.hidden = false;
    const done = (value) => {
      backdrop.hidden = true;
      cancel.removeEventListener("click", onCancel);
      confirm.removeEventListener("click", onConfirm);
      resolve(value);
    };
    const onCancel = () => done(false);
    const onConfirm = () => done(true);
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
  profile = bot.id;
  profileName = bot.name;
  botPage = bot;
  openSettings();
  setTimeout(() => renderBotSettings(bot), 0);
}

function renderBotSettings(bot) {
  const pane = content();
  if (!pane) return;
  pane.replaceChildren();
  const heading = document.createElement("h3");
  heading.className = "settings-heading";
  heading.textContent = bot.name;
  const label = document.createElement("label");
  label.textContent = "Personality and instructions";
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
  fetchJson("/api/bots/" + encodeURIComponent(bot.id) + "/soul").then((data) => {
    original = data.content || "";
    area.value = original;
  }).catch(() => {
    error.hidden = false;
    error.textContent = "Couldn't load personality and instructions.";
  });
  botDirty = false;
  area.addEventListener("input", () => { botDirty = area.value !== original; save.disabled = area.value === original; });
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
      showToast("Saved");
    } catch (err) {
      save.disabled = false;
      error.hidden = false;
      error.textContent = err.message;
    }
  });
}

export function setMemoryProfile(id, name) {
  profile = id || "default";
  profileName = name || id || "Neyo";
}

export function initMemorySettings() {
  const observer = new MutationObserver(() => ensureMemoryNav());
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("click", guardBotClose, true);
  document.addEventListener("click", (event) => {
    const nav = event.target.closest?.(".settings-nav-item");
    if (nav && nav.dataset.section !== "memory") botPage = null;
  });
}
