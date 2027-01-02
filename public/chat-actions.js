import { showToast } from "./chat-menu.js";

const CLIP_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.6" y="0.6" width="8.8" height="8.8" rx="1.5"/><path d="M8.1 11.2H1.4Q0.6 11.2 0.6 10.4V 3.7"/></svg>';
const EDIT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 3.2l3.6 3.6-7.1 7.1H2.1v-3.6z"/></svg>';
const MORE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></svg>';

function iconBtn(className, label, svg, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = svg;
  btn.addEventListener("click", onClick);
  return btn;
}

export async function writeClipboardText(text) {
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      throw new Error("clipboard_unavailable");
    }
    await navigator.clipboard.writeText(String(text || ""));
    showToast("Copied to clipboard");
    return true;
  } catch {
    showToast("Could not write to clipboard.");
    return false;
  }
}

export async function downloadExport(sessionId, title, fetchJson) {
  try {
    const data = await fetchJson("/api/chat/sessions/" + encodeURIComponent(sessionId) + "/export");
    const jsonText = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safe = String(title || "neyo-chat").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "neyo-chat";
    link.href = url;
    link.download = safe + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Chat exported");
    return true;
  } catch {
    showToast("Could not export chat.");
    return false;
  }
}

function openInlineEdit(article, currentText, trigger, onSave) {
  if (article.querySelector(".edit-box")) return;
  const box = document.createElement("div");
  box.className = "edit-box";
  const ta = document.createElement("textarea");
  ta.className = "edit-textarea";
  ta.setAttribute("aria-label", "Edit message");
  ta.value = currentText;
  const btns = document.createElement("div");
  btns.className = "edit-btns";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "Cancel";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "edit-save";
  save.textContent = "Send";
  article.dataset.editing = "true";
  const close = () => {
    delete article.dataset.editing;
    box.remove();
    if (trigger && trigger.isConnected) trigger.focus();
  };
  cancel.addEventListener("click", close);
  save.addEventListener("click", async () => {
    const next = ta.value.trim();
    if (!next) return ta.focus();
    save.disabled = true;
    const ok = await onSave(next);
    if (ok) {
      delete article.dataset.editing;
      box.remove();
    } else save.disabled = false;
  });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save.click(); }
  });
  btns.append(cancel, save);
  box.append(ta, btns);
  article.appendChild(box);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

export function attachMessageActions(article, opts) {
  if (!article || article.querySelector(".message-actions")) return;
  const { role, text, messageId, isLastAssistant, isLastUser, handlers } = opts;
  const bar = document.createElement("div");
  bar.className = "message-actions";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Message actions");

  if (role === "user" && handlers?.onEdit) {
    const editBtn = iconBtn("msg-icon", "Edit message", EDIT_SVG, () => {
      openInlineEdit(article, text, editBtn, (next) => handlers.onEdit(messageId, next));
    });
    bar.appendChild(editBtn);
  }

  const clipBtn = iconBtn("msg-icon message-clipboard", "Clipboard", CLIP_SVG, async () => {
    const ok = await writeClipboardText(text);
    if (!ok) return;
    clipBtn.dataset.copied = "true";
    clipBtn.setAttribute("aria-label", "Copied");
    setTimeout(() => {
      delete clipBtn.dataset.copied;
      clipBtn.setAttribute("aria-label", "Clipboard");
    }, 1500);
  });
  bar.appendChild(clipBtn);

  if (role === "assistant") {
    const more = iconBtn("msg-icon", "More message actions", MORE_SVG, (event) => {
      event.stopPropagation();
      openMessageMenu(more, { messageId, isLastAssistant, isLastUser, handlers });
    });
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-expanded", "false");
    bar.appendChild(more);
  }

  article.appendChild(bar);
}

function openMessageMenu(trigger, opts) {
  const menu = document.querySelector("#session-menu");
  if (!menu) return;
  const items = [];
  if (opts.isLastAssistant && opts.handlers?.onRegenerate) items.push({ id: "regenerate", label: "Regenerate", run: () => opts.handlers.onRegenerate(opts.messageId) });
  if (opts.handlers?.onBranch) items.push({ id: "branch", label: "Branch in new chat", run: () => opts.handlers.onBranch(opts.messageId) });
  if ((opts.isLastAssistant || opts.isLastUser) && opts.handlers?.onUndo) items.push({ id: "undo", label: "Undo last turn", run: () => opts.handlers.onUndo(opts.messageId) });
  if (!items.length) return;
  menu.replaceChildren();
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "smenu-item";
    btn.setAttribute("role", "menuitem");
    btn.textContent = item.label;
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      menu.hidden = true;
      item.run();
    });
    menu.appendChild(btn);
  }
  const rect = trigger.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = Math.min(window.innerHeight - menu.offsetHeight - 8, rect.bottom + 4) + "px";
  menu.style.left = Math.min(window.innerWidth - menu.offsetWidth - 8, Math.max(8, rect.left)) + "px";
  trigger.setAttribute("aria-expanded", "true");
}
