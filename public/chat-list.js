import { closeSessionMenu, openConfirmDialog, openSessionMenu, showToast } from "./chat-menu.js";
import { downloadExport } from "./chat-actions.js";
import { chatsAreExpanded, collapsedChatCount, updateChatsToggle } from "./sidebar.js";
import { beginInlineRename } from "./chat-rename.js";
import { createChatSearch } from "./chat-search.js";
import { botUrl, currentBot } from "./bot-scope.js";
const MORE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.5" cy="8" r="1.25"/></svg>';
const PIN_SVG = '<svg class="session-pin-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 2.5h5l-.8 4.2 2.3 2v1.3h-8v-1.3l2.3-2-.8-4.2z"/><path d="M8 10v3.8"/></svg>';
export function createChatList(opts) {
  const { sessionsEl, fetchJson, onSelect, onDeletedActive, getActiveId } = opts;
  const chatsMore = document.querySelector("#chats-more");

  const selectBtn = null;
  const emptyBtn = null;
  const bulkBar = document.querySelector("#bulk-bar");
  const bulkCount = document.querySelector("#bulk-count");
  const bulkDeleteBtn = document.querySelector("#bulk-delete-btn");
  const bulkCancelBtn = document.querySelector("#bulk-cancel-btn");

  let allSessions = [];

  let selectMode = false;
  let selectedIds = new Set();
  let emptyCount = 0;
  let loadedBot = currentBot();
  const search = createChatSearch({
    fetchJson,
    onRender: () => render(),
    onOpen: () => setSelectMode(false),
  });
  function filtered() {
    const f = search.getFilter();
    const sr = search.getResults();
    const match = (s) => {
      if (f === "archived") return Boolean(s.archived) && !s.hidden;
      if (f === "hidden") return Boolean(s.hidden);
      return !s.archived && !s.hidden;
    };
    if (sr !== null) return sr.filter(match);
    return allSessions.filter(match).sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }
  function updateBulkBar() {
    if (selectBtn) selectBtn.setAttribute("aria-pressed", selectMode ? "true" : "false");
    if (bulkBar) bulkBar.hidden = !selectMode;
    if (bulkCount) bulkCount.textContent = selectedIds.size + " selected";
    if (bulkDeleteBtn) bulkDeleteBtn.disabled = selectedIds.size === 0;
  }
  function setSelectMode(on) {
    selectMode = Boolean(on);
    if (!selectMode) selectedIds.clear();
    updateBulkBar();
    render();
  }
  async function refreshEmptyCount() {
    const bot = currentBot();
    try {
      const data = await fetchJson(botUrl("/api/chat/sessions/empty/count" + (getActiveId() ? "?exclude=" + encodeURIComponent(getActiveId()) : ""), bot));
      if (bot !== currentBot()) return;
      emptyCount = Number(data?.count || 0);
      if (emptyBtn) {
        emptyBtn.hidden = emptyCount <= 0;
        emptyBtn.textContent = "Clean empty (" + emptyCount + ")";
      }
    } catch {
      if (emptyBtn) emptyBtn.hidden = true;
    }
  }
  async function mutateSession(id, changes, okMsg) {
    try {
      await fetchJson("/api/chat/sessions/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      });
      await load();
      await search.refreshQuery();
      if (okMsg) showToast(okMsg);
      return true;
    } catch (err) {
      showToast("Could not update chat: " + err.message);
      return false;
    }
  }
  async function handleMenuAction(action, session, trigger) {
    const id = session.id;
    if (action === "pin") return mutateSession(id, { pinned: !session.pinned }, session.pinned ? "Chat unpinned" : "Chat pinned");
    if (action === "unread") return mutateSession(id, { unread: !session.unread }, session.unread ? "Marked as read" : "Marked as unread");
    if (action === "archive") return mutateSession(id, { archived: !session.archived }, session.archived ? "Chat unarchived" : "Chat archived");
    if (action === "hide") return mutateSession(id, { hidden: !session.hidden }, session.hidden ? "Chat unhidden" : "Chat hidden");
    if (action === "rename") {
      beginInlineRename(trigger?.closest("#chat-search-results, #sessions") || sessionsEl, session, trigger, mutateSession);
      return;
    }
    if (action === "branch") {
      try {
        const res = await fetchJson("/api/chat/sessions/" + encodeURIComponent(id) + "/branch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const nextId = res?.session_id || res?.session?.id || res?.id;
        await load();
        if (search.isOpen()) search.close(false);
        if (nextId) onSelect(nextId);
        showToast("Chat branched");
      } catch (err) {
        showToast("Could not branch chat: " + err.message);
      }
      return;
    }
    if (action === "save") {
      try { await fetchJson("/api/chat/sessions/" + encodeURIComponent(id) + "/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); showToast("Saved to Hermes"); }
      catch (err) { showToast("Could not save chat: " + err.message); }
      return;
    }
    if (action === "export") {
      await downloadExport(id, session.label, fetchJson);
      return;
    }
    if (action === "delete") {
      const ok = await openConfirmDialog({
        title: "Delete chat?",
        description: "This permanently deletes \"" + session.label + "\". This cannot be undone.",
        confirmLabel: "Delete",
        danger: true,
        trigger,
      });
      if (!ok) return;
      try {
        await fetchJson("/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" });
        if (getActiveId() === id) onDeletedActive();
        await load();
        await search.refreshQuery();
        showToast("Chat deleted");
      } catch (err) {
        showToast("Could not delete chat: " + err.message);
      }
    }
  }
  function render() {
    if (!sessionsEl) return;
    sessionsEl.replaceChildren();
    if (search.resultsEl) search.resultsEl.replaceChildren();
    const list = filtered();
    const sr = search.getResults();
    if (search.emptyEl) {
      const searching = sr !== null;
      search.emptyEl.hidden = !(searching && list.length === 0);
      search.emptyEl.textContent = "No chats found.";
    }
    const visible = (search.isOpen() || sr !== null || chatsAreExpanded()) ? list : list.slice(0, collapsedChatCount());
    const activeId = getActiveId();
    for (const session of visible) {
      const row = document.createElement("div");
      row.className = "session-row";
      row.dataset.id = session.id;
      if (session.id === activeId) row.dataset.active = "true";
      if (selectMode) {
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "session-check";
        cb.checked = selectedIds.has(session.id);
        cb.setAttribute("aria-label", "Select " + session.label);
        cb.addEventListener("change", () => {
          if (cb.checked) selectedIds.add(session.id);
          else selectedIds.delete(session.id);
          updateBulkBar();
        });
        row.appendChild(cb);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session";
      btn.title = session.label;
      if (session.id === activeId) btn.setAttribute("aria-current", "true");
      if (session.pinned) {
        const pin = document.createElement("span");
        pin.innerHTML = PIN_SVG;
        btn.appendChild(pin.firstChild);
      }
      const textWrap = document.createElement("span");
      textWrap.className = "session-text";
      const titleSpan = document.createElement("span");
      titleSpan.className = "session-title";
      titleSpan.textContent = session.label;
      textWrap.appendChild(titleSpan);
      if (session.snippet) {
        const snip = document.createElement("span");
        snip.className = "session-snippet";
        snip.textContent = session.snippet;
        textWrap.appendChild(snip);
      }
      btn.appendChild(textWrap);
      if (session.unread) {
        const dot = document.createElement("span");
        dot.className = "session-unread-dot";
        dot.setAttribute("aria-label", "Unread");
        btn.appendChild(dot);
      }
      btn.addEventListener("click", () => {
        if (selectMode) {
          if (selectedIds.has(session.id)) selectedIds.delete(session.id);
          else selectedIds.add(session.id);
          updateBulkBar();
          render();
          return;
        }
        if (search.isOpen()) search.close(false);
        onSelect(session.id);
      });
      const more = document.createElement("button");
      more.type = "button";
      more.className = "session-more";
      more.setAttribute("aria-label", "Actions for " + session.label);
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.innerHTML = MORE_SVG;
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        openSessionMenu({ session, trigger: more, onAction: handleMenuAction });
      });
      row.append(btn, more);
      if (search.isOpen() && search.resultsEl) search.resultsEl.appendChild(row);
      else sessionsEl.appendChild(row);
    }
    updateChatsToggle(search.isOpen() || sr !== null ? 0 : list.length);
  }
  function normalize(raw) {
    const arr = Array.isArray(raw?.sessions) ? raw.sessions : Array.isArray(raw?.data) ? raw.data : [];
    return arr.map((s) => {
      const id = String(s.session_id || s.id || "");
      const label = String(s.title || "").trim() || String(s.preview || "").replace(/\s+/g, " ").trim() || "Untitled chat";
      return {
        id,
        label,
        model: s.model || "",
        pinned: Boolean(s.pinned),
        archived: Boolean(s.archived),
        hidden: Boolean(s.hidden),
        unread: Boolean(s.unread),
        input: Number(s.input_tokens) || 0,
        output: Number(s.output_tokens) || 0,
      };
    }).filter((s) => s.id);
  }
  function syncBot() {
    const bot = currentBot();
    if (bot === loadedBot) return;
    loadedBot = bot;
    allSessions = [];
    emptyCount = 0;
    selectedIds.clear();
    selectMode = false;
    updateBulkBar();
  }
  document.addEventListener?.("neyo:bot", syncBot);
  async function load() {
    syncBot();
    const bot = currentBot();
    if (sessionsEl && !sessionsEl.childElementCount) sessionsEl.dataset.loading = "true";
    try {
      const payload = await fetchJson("/api/chat/sessions?limit=200" + (bot !== "default" ? "&profile=" + encodeURIComponent(bot) : ""));
      if (bot !== (document.documentElement.dataset.bot || "default")) return;
      allSessions = normalize(payload);
      render();
      refreshEmptyCount();
    } catch {
      if (bot !== (document.documentElement.dataset.bot || "default")) return;
      try {
        const fb = await fetchJson("/hermes/api/sessions?limit=100" + (bot !== "default" ? "&profile=" + encodeURIComponent(bot) : ""));
        if (bot !== (document.documentElement.dataset.bot || "default")) return;
        allSessions = normalize(fb);
        render();
      } catch (err) {
        showToast("Conversations unavailable: " + err.message);
      }
    } finally {
      if (sessionsEl) delete sessionsEl.dataset.loading;
    }
  }
  if (chatsMore) chatsMore.addEventListener("click", (e) => { e.stopPropagation(); openChatsMenu(); });
  if (bulkCancelBtn) bulkCancelBtn.addEventListener("click", () => setSelectMode(false));
  if (bulkDeleteBtn) {
    bulkDeleteBtn.addEventListener("click", async () => {
      const ids = [...selectedIds];
      const bot = currentBot();
      if (!ids.length) return;
      const ok = await openConfirmDialog({
        title: "Delete " + ids.length + " selected chat" + (ids.length === 1 ? "" : "s") + "?",
        description: "Only the selected chats will be permanently deleted.",
        confirmLabel: "Delete " + ids.length,
        danger: true,
        trigger: bulkDeleteBtn,
      });
      if (!ok || bot !== currentBot()) return;
      try {
        await fetchJson(botUrl("/api/chat/sessions/bulk-delete", bot), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ session_ids: ids }),
        });
        if (bot !== currentBot()) return;
        if (ids.includes(getActiveId())) onDeletedActive();
        setSelectMode(false);
        await load();
        showToast("Deleted " + ids.length + " chat" + (ids.length === 1 ? "" : "s"));
      } catch (err) {
        showToast("Bulk delete failed: " + err.message);
      }
    });
  }
  async function deleteEmptyChats() {
      const bot = currentBot();
      const active = getActiveId();
      const ok = await openConfirmDialog({
        title: "Delete " + emptyCount + " empty chat" + (emptyCount === 1 ? "" : "s") + "?",
        description: "Only chats with no messages will be removed.",
        confirmLabel: "Delete empty chats",
        danger: true,
        trigger: chatsMore,
      });
      if (!ok || bot !== currentBot()) return;
      try {
        await fetchJson(botUrl("/api/chat/sessions/empty" + (active ? "?exclude=" + encodeURIComponent(active) : ""), bot), { method: "DELETE" });
        await load();
        showToast("Deleted empty chats");
      } catch (err) {
        showToast("Could not delete empty chats: " + err.message);
      }
  }

  function openChatsMenu() {
    if (!chatsMore) return;
    openSessionMenu({
      session: { id: "", label: "Chats" },
      trigger: chatsMore,
      items: [
        { id: "select", label: "Select chats" },
        { id: "empty", label: "Delete empty chats" },
      ],
      onAction: async (action) => {
        if (action === "select") setSelectMode(true);
        if (action === "empty") await deleteEmptyChats();
      },
    });
  }
  return {
    load,
    render,
    find: (id) => allSessions.find((s) => s.id === id) || null,
    markRead: async (id) => {
      const s = allSessions.find((x) => x.id === id);
      if (s && s.unread) await mutateSession(id, { unread: false }, "");
    },
  };
}
