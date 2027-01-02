import { registerOverlay } from "./overlay-stack.js";
import { hideMotion, showMotion } from "./motion.js";
const menuEl = document.querySelector("#session-menu");
const backdropEl = document.querySelector("#chat-dialog-backdrop");
const dialogEl = document.querySelector("#chat-dialog");
const titleEl = document.querySelector("#chat-dialog-title");
const descEl = document.querySelector("#chat-dialog-desc");
const inputEl = document.querySelector("#chat-dialog-input");
const errEl = document.querySelector("#chat-dialog-err");
const cancelBtn = document.querySelector("#chat-dialog-cancel");
const confirmBtn = document.querySelector("#chat-dialog-confirm");
const toastEl = document.querySelector("#toast");
const srStatusEl = document.querySelector("#sr-status");


const MENU_ICONS = {
  pin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 2.5h5l-.8 4.2 2.3 2v1.3h-8v-1.3l2.3-2-.8-4.2z"/><path d="M8 10v3.8"/></svg>',
  rename: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 3.2l3.6 3.6-7.1 7.1H2.1v-3.6z"/></svg>',
  unread: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="3.2"/></svg>',
  branch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M5 3v6.5A2.5 2.5 0 0 0 7.5 12H12"/><path d="M5 3h0"/><circle cx="5" cy="3" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="5" cy="12.5" r="1.3"/></svg>',
  save: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M3 2.5h8.2L13.5 5v8.5H3z"/><path d="M5.2 2.5v3.2h5.2V1.5"/><path d="M5 13.5V9h6v4.5"/></svg>',
  export: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7"/><path d="M5.2 6.8L8 9.6l2.8-2.8"/><path d="M3 12.5h10"/></svg>',
  archive: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5h11v1.9H2.5z"/><path d="M3.5 6.5v6h9v-6"/><path d="M6.5 9h3"/></svg>',
  hide: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M2 8s2.4-4 6-4 6 4 6 4-2.4 4-6 4-6-4-6-4z"/><circle cx="8" cy="8" r="1.6"/><path d="M3 13L13 3"/></svg>',
  delete: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10"/><path d="M6 4.5V3h4v1.5"/><path d="M4.5 4.5l.6 8.2h5.8l.6-8.2"/></svg>',
  select: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5 8.2l2 2 4-4.2"/></svg>',
  empty: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M3 4.5h10"/><path d="M4.5 4.5l.6 8.2h5.8l.6-8.2"/></svg>',
  regenerate: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M12.5 8A4.5 4.5 0 1 1 11 4.4"/><path d="M12.6 2.8v1.5H10"/></svg>',
  "read-aloud": '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6h3l4-3v10l-4-3H2zM11 5.5a3.5 3.5 0 0 1 0 5M13 3.5a6 6 0 0 1 0 9"/></svg>',
  "bot-settings": '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 2.5v1.6M8 11.9v1.6M2.5 8h1.6M11.9 8h1.6"/></svg>',
  undo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M4 6.5h6a3 3 0 1 1 0 6H7"/><path d="M6.2 4.2L3.8 6.5l2.4 2.3"/></svg>',
};

let toastTimer = 0;
let activeTrigger = null;
let menuCleanup = null;

export function announce(text) {
  if (!srStatusEl) return;
  srStatusEl.textContent = "";
  requestAnimationFrame(() => { srStatusEl.textContent = String(text || ""); });
}

export function showToast(text, duration = 2800) {
  if (!toastEl) return;
  clearTimeout(toastTimer);
  toastEl.textContent = String(text || "");
  toastEl.hidden = false;
  announce(text);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, duration);
}

export function closeSessionMenu(restoreFocus = false) {
  if (!menuEl || menuEl.hidden) return;
  const trigger = activeTrigger;
  activeTrigger = null;
  if (trigger) trigger.setAttribute("aria-expanded", "false");
  if (menuCleanup) { menuCleanup(); menuCleanup = null; }
  hideMotion(menuEl, 40);
  if (restoreFocus && trigger && trigger.isConnected) trigger.focus();
}

function positionMenu(trigger) {
  const rect = trigger.getBoundingClientRect();
  menuEl.style.top = "0px";
  menuEl.style.left = "0px";
  const mRect = menuEl.getBoundingClientRect();
  const top = Math.min(window.innerHeight - mRect.height - 10, Math.max(8, rect.bottom + 4));
  const left = Math.min(window.innerWidth - mRect.width - 10, Math.max(8, rect.right - mRect.width));
  menuEl.style.top = top + "px";
  menuEl.style.left = left + "px";
}

export function openSessionMenu({ session, trigger, onAction, items: customItems }) {
  if (!menuEl) return;
  const wasSame = activeTrigger === trigger && !menuEl.hidden;
  closeSessionMenu(false);
  if (wasSame) return;

  activeTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  menuEl.replaceChildren();

  const items = customItems || [
    { id: "pin", label: session.pinned ? "Unpin" : "Pin" },
    { id: "rename", label: "Rename" },
    { id: "unread", label: session.unread ? "Mark as read" : "Mark as unread" },
    { id: "branch", label: "Branch chat" },
    ...(document.documentElement.dataset.webapp === "on" ? [{ id: "save", label: "Save to Hermes" }] : []),
    { id: "export", label: "Export JSON" },
    { id: "archive", label: session.archived ? "Unarchive" : "Archive" },
    { id: "hide", label: session.hidden ? "Unhide" : "Hide" },
    { sep: true },
    { id: "delete", label: "Delete", danger: true },
  ];

  const buttons = [];
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "smenu-sep";
      sep.setAttribute("role", "separator");
      menuEl.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "smenu-item" + (item.danger ? " danger" : "");
    btn.setAttribute("role", "menuitem");
    btn.dataset.action = item.id;
    btn.tabIndex = buttons.length === 0 ? 0 : -1;
    btn.innerHTML = MENU_ICONS[item.id] || "";
    const label = document.createElement("span");
    label.textContent = item.label;
    btn.appendChild(label);
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const chosen = item.id;
      closeSessionMenu(chosen !== "delete" && chosen !== "rename");
      onAction(chosen, session, trigger);
    });
    menuEl.appendChild(btn);
    buttons.push(btn);
  }

  let focusIdx = 0;
  function setFocus(idx) {
    focusIdx = (idx + buttons.length) % buttons.length;
    buttons.forEach((b, i) => { b.tabIndex = i === focusIdx ? 0 : -1; });
    buttons[focusIdx].focus();
  }

  registerOverlay("session-menu", menuEl, () => closeSessionMenu(true));
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSessionMenu(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocus(focusIdx + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocus(focusIdx - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setFocus(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setFocus(buttons.length - 1);
    } else if (event.key === "Tab") {
      closeSessionMenu(false);
    }
  };

  const onDocClick = (event) => {
    if (!menuEl.contains(event.target) && event.target !== trigger) closeSessionMenu(false);
  };

  showMotion(menuEl);
  positionMenu(trigger);
  announce("Chat actions menu opened");
  if (buttons[0]) buttons[0].focus();

  menuEl.addEventListener("keydown", onKeyDown);
  document.addEventListener("click", onDocClick);
  window.addEventListener("resize", closeSessionMenu);
  menuCleanup = () => {
    menuEl.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("click", onDocClick);
    window.removeEventListener("resize", closeSessionMenu);
  };
}

export function runDialog({ title, description, inputValue, inputLabel, confirmLabel, danger, trigger, validate, onSubmit }) {
  return new Promise((resolve) => {
    if (!backdropEl || !dialogEl) return resolve(null);
    titleEl.textContent = title;
    descEl.textContent = description || "";
    descEl.hidden = !description;
    const hasInput = typeof inputValue === "string";
    inputEl.hidden = !hasInput;
    inputEl.value = hasInput ? inputValue : "";
    inputEl.placeholder = inputLabel || "";
    inputEl.readOnly = false;
    if (inputLabel || hasInput) inputEl.setAttribute("aria-label", inputLabel || title || "Title");
    else inputEl.removeAttribute("aria-label");
    errEl.hidden = true;
    errEl.textContent = "";
    confirmBtn.textContent = confirmLabel || "Confirm";
    confirmBtn.disabled = false;
    cancelBtn.textContent = "Cancel";
    confirmBtn.classList.toggle("danger-btn", Boolean(danger));
    backdropEl.hidden = false;
    let busy = false;

    const focusables = () => [...dialogEl.querySelectorAll("input:not([hidden]):not(:disabled), button:not([hidden]):not(:disabled)")];
    const finish = (result) => {
      backdropEl.hidden = true;
      confirmBtn.disabled = false;
      inputEl.readOnly = false;
      cancelBtn.removeEventListener("click", onCancel);
      confirmBtn.removeEventListener("click", onConfirm);
      backdropEl.removeEventListener("click", onBackdrop);
      dialogEl.removeEventListener("keydown", onKeyDown);
      if (trigger && trigger.isConnected) trigger.focus();
      resolve(result);
    };
    const onCancel = () => { if (!busy) finish(null); };
    const onBackdrop = (e) => { if (e.target === backdropEl) onCancel(); };
    const showError = (message) => {
      errEl.textContent = message;
      errEl.hidden = false;
      if (hasInput) inputEl.focus();
    };
    const onConfirm = async () => {
      if (busy) return;
      const val = hasInput ? inputEl.value.trim() : true;
      if (hasInput) {
        const err = validate ? validate(val) : (!val ? "Please enter a title." : "");
        if (err) return showError(err);
      }
      if (!onSubmit) return finish(val);
      busy = true;
      confirmBtn.disabled = true;
      inputEl.readOnly = true;
      errEl.hidden = true;
      errEl.textContent = "";
      try {
        await onSubmit(val);
      } catch (error) {
        busy = false;
        confirmBtn.disabled = false;
        inputEl.readOnly = false;
        showError(error?.message || "Could not save.");
        return;
      }
      busy = false;
      finish(val);
    };
    registerOverlay("chat-dialog", backdropEl, onCancel);
    const onKeyDown = (e) => {
      if (e.key === "Escape") { e.preventDefault(); return onCancel(); }
      if (e.key === "Enter" && hasInput && document.activeElement === inputEl) { e.preventDefault(); return onConfirm(); }
      if (e.key === "Tab") {
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (!list.includes(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };

    cancelBtn.addEventListener("click", onCancel);
    confirmBtn.addEventListener("click", onConfirm);
    backdropEl.addEventListener("click", onBackdrop);
    dialogEl.addEventListener("keydown", onKeyDown);
    if (hasInput) { inputEl.focus(); inputEl.select(); }
    else cancelBtn.focus();
  });
}

export async function openConfirmDialog(opts) {
  return Boolean(await runDialog(opts));
}

export async function openRenameDialog({ currentTitle, trigger }) {
  return runDialog({
    title: "Rename chat",
    description: "",
    inputValue: String(currentTitle || ""),
    confirmLabel: "Save",
    danger: false,
    trigger,
    validate: (v) => (!v ? "Chat title cannot be empty." : v.length > 200 ? "Title is too long." : ""),
  });
}
