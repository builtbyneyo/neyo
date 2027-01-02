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
  menuEl.hidden = true;
  menuEl.replaceChildren();
  if (trigger) trigger.setAttribute("aria-expanded", "false");
  if (menuCleanup) { menuCleanup(); menuCleanup = null; }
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

export function openSessionMenu({ session, trigger, onAction }) {
  if (!menuEl) return;
  const wasSame = activeTrigger === trigger && !menuEl.hidden;
  closeSessionMenu(false);
  if (wasSame) return;

  activeTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  menuEl.replaceChildren();

  const items = [
    { id: "pin", label: session.pinned ? "Unpin" : "Pin" },
    { id: "rename", label: "Rename" },
    { id: "unread", label: session.unread ? "Mark as read" : "Mark as unread" },
    { id: "branch", label: "Branch chat" },
    { id: "save", label: "Save to Hermes" },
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
    btn.textContent = item.label;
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

  menuEl.hidden = false;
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

function runDialog({ title, description, inputValue, confirmLabel, danger, trigger, validate }) {
  return new Promise((resolve) => {
    if (!backdropEl || !dialogEl) return resolve(null);
    titleEl.textContent = title;
    descEl.textContent = description || "";
    descEl.hidden = !description;
    const hasInput = typeof inputValue === "string";
    inputEl.hidden = !hasInput;
    inputEl.value = hasInput ? inputValue : "";
    errEl.hidden = true;
    errEl.textContent = "";
    confirmBtn.textContent = confirmLabel || "Confirm";
    confirmBtn.classList.toggle("danger-btn", Boolean(danger));
    backdropEl.hidden = false;

    const focusables = () => [...dialogEl.querySelectorAll("input:not([hidden]), button:not([hidden])")];
    const finish = (result) => {
      backdropEl.hidden = true;
      cancelBtn.removeEventListener("click", onCancel);
      confirmBtn.removeEventListener("click", onConfirm);
      backdropEl.removeEventListener("click", onBackdrop);
      dialogEl.removeEventListener("keydown", onKeyDown);
      if (trigger && trigger.isConnected) trigger.focus();
      resolve(result);
    };
    const onCancel = () => finish(null);
    const onBackdrop = (e) => { if (e.target === backdropEl) finish(null); };
    const onConfirm = () => {
      if (hasInput) {
        const val = inputEl.value.trim();
        const err = validate ? validate(val) : (!val ? "Please enter a title." : "");
        if (err) {
          errEl.textContent = err;
          errEl.hidden = false;
          inputEl.focus();
          return;
        }
        return finish(val);
      }
      finish(true);
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") { e.preventDefault(); return finish(null); }
      if (e.key === "Enter" && hasInput && document.activeElement === inputEl) { e.preventDefault(); return onConfirm(); }
      if (e.key === "Tab") {
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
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
