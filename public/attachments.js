import { registerOverlay } from "./overlay-stack.js";
import { hideMotion, showMotion } from "./motion.js";
import { clientId, keepAttachmentsActive, positionAttachmentMenu } from "./attach-client.js";
import { ICON_AUDIO, ICON_FILE, attachmentUrl, closeLightbox, clipLightboxImage, extractMessageAttachments, formatBytes, renderSentAttachments, trapLightboxTab } from "./attach-render.js";

export { extractMessageAttachments, renderSentAttachments };
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_COUNT = 10;

function makeDraftScope() {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return "draft_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isMobile() {
  return window.innerWidth <= 700;
}

function shortError(code, fallback) {
  if (code === "empty_file") return "Empty file";
  if (code === "file_too_large") return "Over 10 MB";
  if (code === "unsupported_file_type") return "Unsupported file";
  if (code === "too_many_attachments") return "Max 10 files";
  if (code === "pending_upload_limit") return "Too many unsent files";
  return fallback || "Upload failed";
}

function makeSpinner() {
  const wrap = document.createElement("span");
  wrap.className = "attach-spinner-wrap";
  const disc = document.createElement("span");
  disc.className = "attach-spinner-disc";
  const spin = document.createElement("span");
  spin.className = "attach-spinner";
  disc.appendChild(spin);
  wrap.appendChild(disc);
  return wrap;
}

export function initAttachments(options = {}) {
  const chatEl = document.querySelector("#chat");
  const composer = document.querySelector("#composer");
  const tray = document.querySelector("#attach-tray");
  const attachBtn = document.querySelector("#attach-btn");
  const sendBtn = document.querySelector("#send-btn");
  const menu = document.querySelector("#attach-menu");
  const backdrop = document.querySelector("#attach-backdrop");
  const fileInput = document.querySelector("#attach-file-input");
  const inputEl = document.querySelector("#input");
  const lightbox = document.querySelector("#attach-lightbox");
  const lightboxClose = document.querySelector("#attach-lightbox-close");
  const lightboxClip = document.querySelector("#attach-lightbox-clip");
  const alertEl = document.querySelector("#attach-alert");

  let draftScope = makeDraftScope();
  let items = [];
  let seq = 0;
  let uploadGen = 0;
  const parked = new Map();

  function activeScope() {
    return options.getSessionId?.() || draftScope;
  }

  function announceError(msg) {
    if (alertEl) alertEl.textContent = msg || "";
  }

  function syncSendDisabled() {
    if (!sendBtn) return;
    const blocked = items.some((i) => i.status === "uploading" || i.status === "error");
    sendBtn.disabled = blocked;
  }

  function syncUi() {
    if (!tray || !composer) return;
    tray.replaceChildren();
    for (const item of items) {
      const isImgChip = item.kind === "image" && item.status !== "error";
      const chip = document.createElement("div");
      chip.className = "attach-chip " + (isImgChip ? "attach-chip-image" : "attach-chip-file");
      if (item.status === "uploading") chip.classList.add("attach-chip-uploading");
      if (item.status === "error") chip.classList.add("attach-chip-error");
      chip.dataset.attachStatus = item.status;
      if (item.id) chip.dataset.attachId = item.id;
      if (isImgChip && item.previewUrl) {
        const img = document.createElement("img");
        img.className = "attach-chip-thumb";
        img.src = item.previewUrl;
        img.alt = item.name;
        chip.appendChild(img);
        if (item.status === "uploading") chip.appendChild(makeSpinner());
      } else {
        const badge = document.createElement("span");
        badge.className = "attach-badge" + (item.kind === "pdf" && item.status !== "error" ? " attach-badge-pdf" : "");
        badge.innerHTML = item.kind === "media" ? ICON_AUDIO : ICON_FILE;
        if (item.status === "uploading") badge.appendChild(makeSpinner());
        const meta = document.createElement("span");
        meta.className = "attach-meta";
        const name = document.createElement("span");
        name.className = "attach-name";
        name.textContent = item.name;
        const sub = document.createElement("span");
        sub.className = "attach-sub";
        sub.textContent = item.status === "error"
          ? (item.error || "Upload failed")
          : item.status === "uploading"
            ? "Uploading..."
            : formatBytes(item.size);
        meta.append(name, sub);
        chip.append(badge, meta);
      }
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "attach-remove";
      rm.setAttribute("aria-label", "Remove " + item.name);
      rm.innerHTML = item.kind === "image" && item.status !== "error" ? '<svg viewBox="0 0 12 12" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg>' : '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M2 2l12 12M14 2l-12 12"/></svg>';
      rm.addEventListener("click", () => removeItem(item.localId, true));
      chip.appendChild(rm);
      tray.appendChild(chip);
    }
    const hasAny = items.length > 0;
    tray.hidden = !hasAny;
    if (hasAny) composer.dataset.attachments = "true";
    else delete composer.dataset.attachments;
    options.onChange?.();
    syncSendDisabled();
  }

  function removeItem(localId, moveFocus = false) {
    const idx = items.findIndex((i) => i.localId === localId);
    if (idx < 0) return;
    const [removed] = items.splice(idx, 1);
    if (removed.objectUrl) try { URL.revokeObjectURL(removed.objectUrl); } catch {}
    if (removed.id) {
      fetch(attachmentUrl(removed.id, removed.scope || activeScope()), { method: "DELETE" }).catch(() => {});
    }
    syncUi();
    if (moveFocus) {
      const buttons = [...(tray?.querySelectorAll(".attach-remove") || [])];
      const next = buttons[idx] || buttons[idx - 1];
      if (next) next.focus();
      else inputEl?.focus();
    }
  }

  const positionMenu = () => positionAttachmentMenu(menu, composer, attachBtn, chatEl, isMobile());
  function isMenuOpen() {
    return Boolean(menu && !menu.hidden && !menu.classList.contains("motion-leave"));
  }

  function openMenu() {
    if (!menu || !attachBtn) return;
    positionMenu();
    attachBtn.setAttribute("aria-expanded", "true");
    if (backdrop && isMobile()) showMotion(backdrop);
    showMotion(menu);
    menu.querySelector(".attach-menu-item")?.focus();
  }

  function closeMenu(returnFocus = false) {
    if (!menu || !attachBtn) return;
    attachBtn.setAttribute("aria-expanded", "false");
    hideMotion(menu, isMobile() ? 100 : 40);
    if (backdrop && !backdrop.hidden) hideMotion(backdrop, 100);
    if (returnFocus) attachBtn.focus();
  }

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])].filter(Boolean);
    if (!files.length) return;
    const myGen = uploadGen;
    const scope = activeScope();
    const originChat = options.getSessionId?.() || null;
    const stale = () => myGen !== uploadGen || Boolean(originChat && originChat !== options.getSessionId?.());
    for (const file of files) {
      if (stale()) return;
      const localId = "local_" + (++seq);
      const name = file.name || "pasted-image.png";
      const isImg = String(file.type || "").startsWith("image/");
      const entry = {
        localId,
        id: "",
        scope,
        name,
        mime: file.type || "",
        kind: isImg ? "image" : name.toLowerCase().endsWith(".pdf") ? "pdf" : "text",
        size: file.size || 0,
        status: "uploading",
        error: "",
        previewUrl: "",
        objectUrl: "",
      };
      if (items.filter((i) => i.status !== "error").length >= MAX_COUNT) {
        entry.status = "error";
        entry.error = "Max 10 files";
        items.push(entry);
        syncUi();
        announceError(entry.error);
        continue;
      }
      if (file.size === 0) {
        entry.status = "error";
        entry.error = "Empty file";
        items.push(entry);
        syncUi();
        announceError("Empty file");
        continue;
      }
      if (file.size > MAX_BYTES) {
        entry.status = "error";
        entry.error = "Over 10 MB";
        items.push(entry);
        syncUi();
        announceError("Over 10 MB");
        continue;
      }
      if (isImg) {
        entry.objectUrl = URL.createObjectURL(file);
        entry.previewUrl = entry.objectUrl;
      }
      items.push(entry);
      syncUi();

      try {
        const fd = new FormData();
        fd.append("file", file, name);
        const res = await fetch("/api/chat/attachments?sessionId=" + encodeURIComponent(scope), {
          method: "POST",
          headers: { "X-Neyo-Client": clientId() },
          body: fd,
        });
        const data = await res.json().catch(() => null);
        if (stale() || !items.includes(entry)) {
          if (res.ok && data?.attachment?.id) {
            await fetch(attachmentUrl(data.attachment.id, scope), { method: "DELETE" }).catch(() => {});
          }
          if (stale()) return;
          continue;
        }
        if (!res.ok || !data?.attachment?.id) {
          entry.status = "error";
          entry.error = shortError(data?.error, "Upload failed");
          announceError(entry.error);
        } else {
          entry.id = data.attachment.id;
          entry.name = data.attachment.name;
          entry.mime = data.attachment.mime;
          entry.kind = data.attachment.kind;
          entry.size = data.attachment.size;
          entry.status = "ready";
          if (entry.kind === "image") {
            entry.previewUrl = attachmentUrl(entry.id, scope);
          }
        }
      } catch {
        if (stale()) return;
        if (!items.includes(entry)) continue;
        entry.status = "error";
        entry.error = "Upload failed";
        announceError("Upload failed");
      }
      syncUi();
    }
  }
  if (attachBtn) {
    attachBtn.setAttribute("aria-haspopup", "menu");
    attachBtn.setAttribute("aria-expanded", "false");
    attachBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isMenuOpen()) closeMenu(false);
      else openMenu();
    });
  }
  if (menu) {
    menu.addEventListener("click", (e) => {
      const btn = e.target.closest('[data-attach-action="file"]');
      if (!btn) return;
      closeMenu(false);
      if (fileInput) {
        fileInput.value = "";
        fileInput.click();
      }
    });
  }
  if (fileInput) {
    fileInput.addEventListener("change", () => {
      const picked = [...(fileInput.files || [])];
      fileInput.value = "";
      uploadFiles(picked);
    });
  }
  if (backdrop) backdrop.addEventListener("click", () => closeMenu(true));
  if (inputEl) {
    inputEl.addEventListener("paste", (e) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const files = [];
      for (const item of [...(dt.items || [])]) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (!files.length && dt.files?.length) files.push(...dt.files);
      if (files.length) {
        e.preventDefault();
        uploadFiles(files);
      }
    });
  }
  if (composer) {
    composer.addEventListener("dragover", (e) => { e.preventDefault(); });
    composer.addEventListener("drop", (e) => {
      e.preventDefault();
      if (e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files);
    });
  }

  document.addEventListener("click", (e) => {
    if (!isMenuOpen()) return;
    if (menu.contains(e.target) || attachBtn?.contains(e.target) || e.target.closest?.("#tools-submenu")) return;
    closeMenu(true);
  });

  if (menu) registerOverlay("attach-menu", menu, () => closeMenu(true));
  if (lightbox) registerOverlay("lightbox", lightbox, () => closeLightbox());
  document.addEventListener("keydown", (e) => {
    if (lightbox && !lightbox.hidden) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeLightbox(); return; }
      trapLightboxTab(e);
      return;
    }
    if (e.key === "Escape" && isMenuOpen()) {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    }
  });
  if (lightbox) {
    lightbox.addEventListener("click", (e) => {
      if (e.target === lightbox) closeLightbox();
    });
  }
  if (lightboxClose) lightboxClose.addEventListener("click", closeLightbox);
  if (lightboxClip) lightboxClip.addEventListener("click", clipLightboxImage);
  window.addEventListener("resize", () => { if (isMenuOpen()) positionMenu(); });
  keepAttachmentsActive(() => [...items, ...[...parked.values()].flat()]);
  return {
    reset() {
      uploadGen++;
      const cur = activeScope();
      for (const item of items) {
        if (item.objectUrl) try { URL.revokeObjectURL(item.objectUrl); } catch {}
        if (item.id) fetch(attachmentUrl(item.id, item.scope || cur), { method: "DELETE" }).catch(() => {});
      }
      items = [];
      draftScope = makeDraftScope();
      closeMenu(false);
      syncUi();
    },
    getReady() {
      return items.filter((i) => i.status === "ready" && i.id);
    },
    getBlockingError() {
      if (items.some((i) => i.status === "uploading")) return "Wait for attachments to finish uploading.";
      const failed = items.find((i) => i.status === "error");
      if (failed) return failed.error || "Upload failed";
      return "";
    },
    getDraftScope() {
      return draftScope;
    },
    consumeReady() {
      const ready = items.filter((i) => i.status === "ready" && i.id);
      items = items.filter((i) => i.status !== "ready");
      syncUi();
      return ready;
    },
    restore(sent, originKey, current = true) {
      if (!Array.isArray(sent) || !sent.length) return;
      if (!current) {
        parked.set(originKey, [...(parked.get(originKey) || []), ...sent]);
        return;
      }
      items = [...sent, ...items];
      syncUi();
    },
    enter(key) {
      const saved = parked.get(key);
      if (!saved?.length) return;
      parked.delete(key);
      if (!options.getSessionId?.() && saved[0].scope?.startsWith("draft_")) draftScope = saved[0].scope;
      items = [...saved, ...items];
      syncUi();
    },
    uploadFiles,
  };
}
