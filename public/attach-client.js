let memoryClient = "";

export function clientId() {
  try {
    const saved = localStorage.getItem("neyo.uploadClient");
    if (saved && /^[A-Za-z0-9_-]{8,80}$/.test(saved)) return saved;
  } catch {}
  if (!memoryClient) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    memoryClient = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  try { localStorage.setItem("neyo.uploadClient", memoryClient); } catch {}
  return memoryClient;
}

export function keepAttachmentsActive(getItems) {
  const ping = () => {
    const attachments = getItems().filter((i) => i.id).map((i) => ({ id: i.id, scope: i.scope }));
    for (let i = 0; i < attachments.length; i += 100) {
      fetch("/api/chat/attachments/activity", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Neyo-Client": clientId() },
        body: JSON.stringify({ attachments: attachments.slice(i, i + 100) }),
      }).catch(() => {});
    }
  };
  setInterval(ping, 30 * 60 * 1000);
}

export function positionAttachmentMenu(menu, composer, attachBtn, chatEl, mobile) {
  if (!menu || !composer) return;
  if (mobile) {
    menu.style.left = "";
    menu.style.top = "";
    menu.style.bottom = "";
    return;
  }
  const rect = composer.getBoundingClientRect();
  const thread = chatEl?.dataset.mode === "thread";
  menu.style.left = Math.max(8, Math.round(rect.left + 13)) + "px";
  if (thread) {
    menu.style.top = "auto";
    menu.style.bottom = Math.max(8, Math.round(window.innerHeight - (rect.top + 6))) + "px";
  } else {
    menu.style.bottom = "auto";
    menu.style.top = Math.max(8, Math.round(rect.bottom - 6)) + "px";
  }
}

