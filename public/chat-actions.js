import { showToast } from "./chat-menu.js";

function makeBtn(label, ariaLabel, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "msg-act";
  btn.textContent = label;
  btn.setAttribute("aria-label", ariaLabel);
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
  save.textContent = "Save & send";
  const close = () => {
    box.remove();
    if (trigger && trigger.isConnected) trigger.focus();
  };
  cancel.addEventListener("click", close);
  save.addEventListener("click", async () => {
    const next = ta.value.trim();
    if (!next) return ta.focus();
    save.disabled = true;
    const ok = await onSave(next);
    if (ok) box.remove();
    else save.disabled = false;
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

  bar.appendChild(makeBtn("Clipboard", "Clipboard message", () => writeClipboardText(text)));

  if (role === "user" && handlers?.onEdit) {
    const editBtn = makeBtn("Edit", "Edit message", () => {
      openInlineEdit(article, text, editBtn, (next) => handlers.onEdit(messageId, next));
    });
    bar.appendChild(editBtn);
  }

  if (role === "assistant" && isLastAssistant && handlers?.onRegenerate) {
    bar.appendChild(makeBtn("Regenerate", "Regenerate reply", () => handlers.onRegenerate(messageId)));
  }

  if ((isLastAssistant || isLastUser) && handlers?.onUndo) {
    bar.appendChild(makeBtn("Undo", "Undo last turn", () => handlers.onUndo(messageId)));
  }

  if (handlers?.onBranch) {
    bar.appendChild(makeBtn("Branch", "Branch chat from this message", () => handlers.onBranch(messageId)));
  }

  article.appendChild(bar);
}
