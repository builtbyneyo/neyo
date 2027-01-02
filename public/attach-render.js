import { showToast } from "./chat-menu.js";
export const ICON_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
export const ICON_AUDIO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

export function formatBytes(size) {
  const n = Number(size) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (Math.round((n / 1024) * 10) / 10) + " KB";
  return (Math.round((n / (1024 * 1024)) * 10) / 10) + " MB";
}

export function attachmentUrl(id, scope) {
  return "/api/chat/attachments/" + encodeURIComponent(id) + "?sessionId=" + encodeURIComponent(scope);
}

let lightboxReturn = null;
let lightboxMeta = { src: "", name: "" };

export function openLightbox(src, alt, trigger) {
  const box = document.querySelector("#attach-lightbox");
  const img = document.querySelector("#attach-lightbox-img");
  const cap = document.querySelector("#attach-lightbox-caption");
  const clipBtn = document.querySelector("#attach-lightbox-clip");
  const dlBtn = document.querySelector("#attach-lightbox-download");
  const closeBtn = document.querySelector("#attach-lightbox-close");
  if (!box || !img) return;
  lightboxReturn = trigger || document.activeElement;
  lightboxMeta = { src, name: alt || "image.png" };
  img.src = src;
  img.alt = alt || "Attached image";
  if (cap) cap.textContent = alt || "";
  if (dlBtn) { dlBtn.href = src; dlBtn.download = lightboxMeta.name; }
  if (clipBtn) clipBtn.hidden = !(typeof ClipboardItem !== "undefined" && window.isSecureContext && navigator.clipboard?.write);
  box.hidden = false;
  closeBtn?.focus();
}

export function closeLightbox() {
  const box = document.querySelector("#attach-lightbox");
  const img = document.querySelector("#attach-lightbox-img");
  if (!box || box.hidden) return;
  box.hidden = true;
  if (img) img.removeAttribute("src");
  if (lightboxReturn && typeof lightboxReturn.focus === "function") lightboxReturn.focus();
  lightboxReturn = null;
}

async function imageUrlToPngBlob(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("fetch_failed");
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode_failed"));
      el.src = objUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("encode_failed");
    return png;
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export function clipLightboxImage() {
  if (!lightboxMeta.src || typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    showToast("Couldn't place image on clipboard");
    return;
  }
  const btn = document.querySelector("#attach-lightbox-clip");
  const item = new ClipboardItem({ "image/png": imageUrlToPngBlob(lightboxMeta.src) });
  navigator.clipboard.write([item]).then(() => {
    if (!btn) return;
    const prev = btn.innerHTML;
    btn.dataset.copied = "true";
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
    setTimeout(() => { delete btn.dataset.copied; btn.innerHTML = prev; }, 1500);
  }).catch(() => {
    showToast("Couldn't place image on clipboard");
  });
}

export function trapLightboxTab(e) {
  const box = document.querySelector("#attach-lightbox");
  if (!box || box.hidden || e.key !== "Tab") return;
  const focusable = [...box.querySelectorAll("button:not([hidden]), a[href]:not([hidden])")];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

export function renderSentAttachments(items, scope) {
  if (!Array.isArray(items) || !items.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "message-attachments";
  for (const att of items) {
    const src = att.previewUrl || (att.id && scope ? attachmentUrl(att.id, scope) : "");
    if (att.kind === "image" && src) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sent-attach-img-btn";
      btn.setAttribute("aria-label", "Preview " + (att.name || "image"));
      const img = document.createElement("img");
      img.className = "sent-attach-img";
      img.src = src;
      img.alt = att.name || "Attached image";
      btn.appendChild(img);
      btn.addEventListener("click", () => openLightbox(src, att.name, btn));
      wrap.appendChild(btn);
    } else {
      const link = document.createElement(src ? "a" : "div");
      link.className = "attach-chip attach-chip-file sent-attach-file";
      if (src) { link.href = src; link.download = att.name || "attachment"; }
      const badge = document.createElement("span");
      badge.className = "attach-badge" + (att.kind === "pdf" ? " attach-badge-pdf" : "");
      badge.innerHTML = att.kind === "media" ? ICON_AUDIO : ICON_FILE;
      const meta = document.createElement("span");
      meta.className = "attach-meta";
      const name = document.createElement("span");
      name.className = "attach-name";
      name.textContent = att.name || "attachment";
      meta.appendChild(name);
      if (att.size) {
        const sub = document.createElement("span");
        sub.className = "attach-sub";
        sub.textContent = formatBytes(att.size);
        meta.appendChild(sub);
      }
      link.append(badge, meta);
      wrap.appendChild(link);
    }
  }
  return wrap;
}

export function extractMessageAttachments(rawText, sessionAttachments, cursor) {
  let text = String(rawText || "");
  const matched = [];
  const list = Array.isArray(sessionAttachments) ? sessionAttachments : [];
  const used = cursor.used || (cursor.used = new Set());

  text = text.replace(/\[Attached file: ([^\]\n]+?)(?: \(staged at [^\n]+\))?\]\n[\s\S]*?\n\[\/Attached file\]/g, (_, name) => {
    const found = list.find((a) => !used.has(a.id) && a.name === name);
    if (found) { used.add(found.id); matched.push(found); }
    else matched.push({ name, kind: "text", size: 0 });
    return "";
  });

  text = text.replace(/\[Attached file: ([^\]\n]+?)(?: \(staged at [^\n]+\))?\]/g, (_, name) => {
    const found = list.find((a) => !used.has(a.id) && a.name === name);
    if (found) { used.add(found.id); matched.push(found); }
    else matched.push({ name, kind: name.toLowerCase().endsWith(".pdf") ? "pdf" : "text", size: 0 });
    return "";
  });

  text = text.replace(/\[Image attached at: [^\]\n]+\](?:\r?\n\[screenshot\])?/g, () => {
    const found = list.find((a) => !used.has(a.id) && a.kind === "image");
    if (found) { used.add(found.id); matched.push(found); }
    return "";
  });

  text = text.replace(/\n{3,}/g, "\n\n").trim();
  if (text === "Please inspect the attached file(s)." && matched.length) text = "";
  return { text, attachments: matched };
}
