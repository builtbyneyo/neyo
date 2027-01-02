import { initSkillsTools } from "./skills-tools.js";
import { openConfirmDialog, showToast } from "./chat-menu.js";
import { initBotSettings } from "./bot-settings.js";

let profile = "default";
let profileName = "Neyo";
let memorySeq = 0;
let detailAnchor = null;

export function content() {
  return document.querySelector(".settings-content");
}

function navList() {
  return document.querySelector(".settings-nav-list");
}

export function button(label, className) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
  if (className) node.className = className;
  return node;
}

export async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || payload.error || "Request failed");
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function openSettings() {
  document.querySelector("#menu-settings")?.click();
}

function ensureMemoryNav() {
  const list = navList();
  if (!list || list.querySelector('[data-section="memory"]')) return;
  const item = document.createElement("button");
  item.type = "button";
  item.className = "settings-nav-item";
  item.dataset.section = "memory";
  item.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a2 2 0 0 1 2 2v16l-8-4-8 4V5a2 2 0 0 1 2-2z"/></svg><span>Memory</span>';
  item.addEventListener("click", () => {

    const active = document.documentElement.dataset.bot || "default";
    profile = active;
    profileName = document.documentElement.dataset.botName || (active === "default" ? "Neyo" : active);
    showDetail("Memory", "memory");
    renderMemory();
  });
  const about = list.querySelector('[data-section="about"]');
  const connection = list.querySelector('[data-section="connection"]');
  if (connection?.nextSibling) list.insertBefore(item, connection.nextSibling);
  else if (about) list.insertBefore(item, about);
  else list.appendChild(item);
}

export function showDetail(label, section) {
  const layer = document.querySelector("#settings-layer");
  if (!layer) return;
  detailAnchor = { label, section, pane: content() };
  if (detailAnchor.pane) detailAnchor.pane.dataset.botPage = "true";
  const mobile = window.innerWidth <= 768;
  layer.dataset.page = "detail";
  const pane = content();
  const nav = layer.querySelector(".settings-nav");
  if (pane) pane.hidden = false;
  if (nav) nav.hidden = mobile;
  const back = layer.querySelector(".settings-back");
  const close = layer.querySelector(".settings-close");
  const title = layer.querySelector(".settings-title");
  if (back) back.hidden = !mobile;
  if (close) close.hidden = !mobile;
  if (title) title.textContent = mobile ? label : "Settings";
  for (const item of layer.querySelectorAll(".settings-nav-item")) {
    if (item.dataset.section === section) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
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
  const owner = profile;
  for (const item of items) {
    const text = document.createElement("div");
    text.className = "memory-text";
    text.textContent = item.text;
    box.appendChild(text);
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const edit = button("Edit");
    const del = button("Delete", "danger-btn");
    edit.setAttribute("aria-label", "Edit " + title.toLowerCase());
    del.setAttribute("aria-label", "Delete " + title.toLowerCase());
    edit.addEventListener("click", () => beginEdit(text, item, reload));
    del.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "Delete memory?", confirmLabel: "Delete", danger: true, trigger: del });
      if (!ok) return;
      try {
        await fetchJson("/api/bots/" + encodeURIComponent(owner) + "/memory", {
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
  const owner = profile;
  const area = document.createElement("textarea");
  area.className = "bot-settings-field memory-edit-field";
  area.setAttribute("aria-label", "Memory text");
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
      await fetchJson("/api/bots/" + encodeURIComponent(owner) + "/memory", {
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
  const owner = profile;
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
        await fetchJson("/api/bots/" + encodeURIComponent(owner) + "/memory/pending/" + encodeURIComponent(item.id) + "/" + action, { method: "POST" });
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
  return loadMemoryView(false);
}

async function refreshMemory() {
  return loadMemoryView(true);
}

async function loadMemoryView(refresh) {
  const pane = content();
  if (!pane) return;
  const seq = ++memorySeq;
  const owner = profile;
  let anchor = pane.querySelector(".memory-profile");
  if (refresh && anchor) {
    for (const g of pane.querySelectorAll(".memory-group")) g.dataset.loading = "true";
  } else {
    refresh = false;
  }
  const heading = document.createElement("h3");
  heading.className = "settings-heading";
  heading.textContent = "Memory";
  const who = document.createElement("p");
  who.className = "memory-profile";
  who.textContent = profileName;
  if (!refresh) {
    const loading = document.createElement("div");
    loading.className = "memory-loading";
    loading.textContent = "Loading...";
    pane.replaceChildren(heading, who, loading);
    anchor = who;
  }
  const current = () => seq === memorySeq && anchor.isConnected;
  try {
    const data = await fetchJson("/api/bots/" + encodeURIComponent(owner) + "/memory");
    if (!current()) return;
    pane.replaceChildren(heading, who);
    if (data.pending?.length) pane.appendChild(pendingBlock(data.pending, refreshMemory));
    pane.appendChild(group("Agent memory", data.agent || [], refreshMemory));
    pane.appendChild(group("User memory", data.user || [], refreshMemory));
    if (data.pendingError) {
      const err = document.createElement("div");
      err.className = "memory-error";
      err.textContent = "Couldn't load pending memory writes.";
      const retry = button("Retry", "memory-retry");
      retry.addEventListener("click", refreshMemory);
      pane.insertBefore(retry, who.nextSibling);
      pane.insertBefore(err, retry);
    }
  } catch {
    if (!current()) return;
    const err = document.createElement("div");
    err.className = "memory-error";
    err.textContent = "Couldn't load memory.";
    const retry = button("Retry", "memory-retry");
    retry.addEventListener("click", renderMemory);
    pane.replaceChildren(heading, who, err, retry);
  }
}

export function rememberBotSettingsOpening() {
  memorySeq++;
}

export function initMemorySettings() {
  document.addEventListener("neyo:settings-resize", (event) => {
    const pane = content();
    if (!detailAnchor || pane?.dataset.botPage !== "true") return;
    event.preventDefault();
    event.detail();
    ensureMemoryNav();
    showDetail(detailAnchor.label, detailAnchor.section);
  });
  const observer = new MutationObserver(() => ensureMemoryNav());
  observer.observe(document.body, { childList: true, subtree: true });
  initBotSettings();
  initSkillsTools();
}
