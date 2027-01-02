import { registerOverlay } from "./overlay-stack.js";
import { botUrl, currentBot } from "./bot-scope.js";
import { closeSessionMenu, showToast } from "./chat-menu.js";

export function createChatSearch(opts) {
  const { fetchJson, onRender, onOpen, onClose } = opts;
  const backdrop = document.querySelector("#chat-search-backdrop");
  const resultsEl = document.querySelector("#chat-search-results");
  const closeBtn = document.querySelector("#chat-search-close");
  const input = document.querySelector("#chat-search");
  const clearBtn = document.querySelector("#chat-search-clear");
  const emptyEl = document.querySelector("#chat-search-empty");
  const filterTabs = [...document.querySelectorAll("#chats-filter .filter-tab")];
  const sidebarBtn = document.querySelector("#sidebar-search");
  const topbarBtn = document.querySelector("#topbar-search");

  let results = null;
  let filter = "active";
  let timer = 0;
  let reqSeq = 0;
  let opener = null;

  function isOpen() {
    return Boolean(backdrop && !backdrop.hidden);
  }

  function queryText() {
    return input ? input.value.trim() : "";
  }

  function setFilter(next) {
    filter = next || "active";
    filterTabs.forEach((t) => t.setAttribute("aria-selected", t.dataset.filter === filter ? "true" : "false"));
  }

  async function runSearch(q) {
    const trimmed = String(q || "").trim();
    const mySeq = ++reqSeq;
    if (clearBtn) clearBtn.hidden = !trimmed;
    if (!trimmed) {
      results = null;
      onRender();
      return;
    }
    const bot = currentBot();
    try {
      const data = await fetchJson(botUrl("/api/chat/search?q=" + encodeURIComponent(trimmed), bot));
      if (mySeq !== reqSeq || !isOpen() || bot !== currentBot()) return;
      const rows = Array.isArray(data?.results) ? data.results : [];
      results = rows.map((r) => ({
        id: String(r.session_id || r.id || ""),
        label: String(r.title || "").trim() || "Untitled chat",
        snippet: String(r.snippet || "").trim(),
        pinned: Boolean(r.pinned),
        archived: Boolean(r.archived),
        hidden: Boolean(r.hidden),
        unread: Boolean(r.unread),
      })).filter((r) => r.id);
      onRender();
    } catch (err) {
      if (mySeq !== reqSeq || !isOpen() || bot !== currentBot()) return;
      showToast("Search failed: " + err.message);
    }
  }

  function open(trigger) {
    opener = trigger || document.activeElement;
    onOpen?.();
    if (backdrop) backdrop.hidden = false;
    onRender();
    if (input) input.focus();
  }

  function close(restoreFocus = false) {
    clearTimeout(timer);
    reqSeq++;
    if (backdrop) backdrop.hidden = true;
    if (input) input.value = "";
    if (clearBtn) clearBtn.hidden = true;
    results = null;
    setFilter("active");
    closeSessionMenu(false);
    onClose?.();
    onRender();
    const target = opener;
    opener = null;
    if (restoreFocus && target && typeof target.focus === "function") target.focus();
  }

  if (sidebarBtn) sidebarBtn.addEventListener("click", () => open(sidebarBtn));
  if (topbarBtn) topbarBtn.addEventListener("click", () => open(topbarBtn));
  if (input) {
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => runSearch(input.value), 160);
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (input) { input.value = ""; input.focus(); }
      clearTimeout(timer);
      runSearch("");
    });
  }
  if (closeBtn) closeBtn.addEventListener("click", () => close(true));
  if (backdrop) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close(true);
    });
  }
  if (backdrop) registerOverlay("search", backdrop, () => close(true));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isOpen() || e.defaultPrevented) return;
    e.preventDefault();
    close(true);
  });
  filterTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      setFilter(tab.dataset.filter || "active");
      closeSessionMenu(false);
      onRender();
    });
  });

  document.addEventListener?.("neyo:bot", () => {
    clearTimeout(timer);
    reqSeq++;
    results = null;
  });

  return {
    isOpen,
    open,
    close,
    resultsEl,
    emptyEl,
    getFilter: () => filter,
    getResults: () => results,
    hasQuery: () => Boolean(queryText()),
    refreshQuery: () => (isOpen() && queryText() ? runSearch(input.value) : Promise.resolve()),
  };
}
