import { setThemePreference, themePreference } from "./theme.js";

const wrapKey = "neyo.wrapCode";
const suggestKey = "neyo.showSuggestions";
const repoUrl = "https://github.com/builtbyneyo/neyo";

const sections = [
  { id: "appearance", label: "Appearance", icon: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none"/>' },
  { id: "model", label: "Model", icon: '<path d="M12 3 4 7.5 12 12l8-4.5L12 3z"/><path d="M4 12.5 12 17l8-4.5"/><path d="M4 16.5 12 21l8-4.5"/>' },
  { id: "connection", label: "Connection", icon: '<path d="M8 12h8"/><path d="M7 8H6a4 4 0 0 0 0 8h1"/><path d="M17 8h1a4 4 0 0 1 0 8h-1"/>' },
  { id: "about", label: "About", icon: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5"/><path d="M12 8h.01"/>' },
];

function readFlag(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    if (value === "true") return true;
    if (value === "false") return false;
  } catch {}
  return fallback;
}

function writeFlag(key, value) {
  try { localStorage.setItem(key, value ? "true" : "false"); } catch {}
}

function storedTheme() {
  try {
    const value = localStorage.getItem("neyo.theme");
    if (value === "light" || value === "dark" || value === "system") return value;
  } catch {}
  return themePreference();
}

function applyFlags() {
  const root = document.documentElement;
  root.dataset.codeWrap = readFlag(wrapKey, false) ? "true" : "false";
  root.dataset.suggestions = readFlag(suggestKey, true) ? "true" : "false";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function initSettings({ modelPicker }) {
  applyFlags();
  const layer = el("div", "settings-layer");
  layer.hidden = true;
  layer.id = "settings-layer";
  const backdrop = el("div", "settings-backdrop");
  const dialog = el("div", "settings-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "Settings");
  const header = el("div", "settings-header");
  const back = el("button", "settings-icon-btn settings-back");
  back.type = "button";
  back.setAttribute("aria-label", "Back");
  back.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5 8 12l7 7"/></svg>';
  const title = el("h2", "settings-title", "Settings");
  const close = el("button", "settings-icon-btn settings-close");
  close.type = "button";
  close.setAttribute("aria-label", "Close settings");
  close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  header.append(back, title, close);
  const body = el("div", "settings-body");
  const nav = el("div", "settings-nav");
  const search = el("input", "settings-search");
  search.type = "search";
  search.placeholder = "Search";
  search.setAttribute("aria-label", "Search settings");
  const navList = el("div", "settings-nav-list");
  const searchWrap = el("div", "settings-search-wrap");
  searchWrap.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>');
  searchWrap.append(search);
  nav.append(searchWrap, navList);
  const content = el("div", "settings-content");
  body.append(nav, content);
  dialog.append(header, body);
  layer.append(backdrop, dialog);
  document.body.appendChild(layer);

  let section = "appearance";
  let page = "main";
  let query = "";
  let openMenu = null;
  let version = "";
  let health = "";

  function phone() {
    return window.matchMedia("(max-width: 768px)").matches;
  }

  function matches(text) {
    return !query || text.toLowerCase().includes(query);
  }

  function closeSelect() {
    if (openMenu) openMenu.remove();
    openMenu = null;
  }

  function selectControl(value, options, onPick, label) {
    const wrap = el("div", "settings-select-wrap");
    const button = el("button", "settings-select");
    button.type = "button";
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", label);
    const shown = options.find((option) => option.value === value)?.label || value || "None";
    const text = el("span", "settings-select-text", shown);
    button.append(text);
    button.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>');
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (openMenu) {
        closeSelect();
        button.setAttribute("aria-expanded", "false");
        return;
      }
      const menu = el("div", "settings-options");
      menu.setAttribute("role", "listbox");
      if (!options.length) menu.append(el("p", "settings-empty", "No models available"));
      for (const option of options) {
        const item = el("button", "settings-option");
        item.type = "button";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", option.value === value ? "true" : "false");
        item.append(el("span", "settings-option-text", option.label));
        if (option.value === value) item.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5 6.2 11.5 13 4.5"/></svg>');
        item.addEventListener("click", (pick) => {
          pick.stopPropagation();
          closeSelect();
          onPick(option.value);
          render();
        });
        menu.append(item);
      }
      wrap.append(menu);
      openMenu = menu;
      button.setAttribute("aria-expanded", "true");
    });
    wrap.append(button);
    return wrap;
  }

  function toggleControl(on, onChange, label) {
    const button = el("button", "settings-toggle");
    button.type = "button";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-checked", on ? "true" : "false");
    button.setAttribute("aria-label", label);
    button.append(el("span", "settings-knob"));
    button.addEventListener("click", () => {
      onChange(!on);
      applyFlags();
      render();
    });
    return button;
  }

  function row(label, control, note) {
    const item = el("div", "settings-row");
    const block = el("div", "settings-text");
    block.append(el("span", "settings-row-label", label));
    if (note) block.append(el("span", "settings-note", note));
    item.append(block);
    if (control) item.append(control);
    return item;
  }

  function panel() {
    const box = el("div", "settings-panel");
    const heading = el("h3", "settings-heading");
    const group = el("div", "settings-group");
    const themeNames = { system: "System", light: "Light", dark: "Dark" };
    if (section === "appearance") {
      heading.textContent = "Appearance";
      box.append(heading, el("p", "settings-section-label", "Appearance"));
      if (matches("Theme") || matches("Appearance")) {
        group.append(row("Theme", selectControl(storedTheme(), [
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
          { value: "system", label: "System" },
        ], setThemePreference, "Theme")));
      }
      if (matches("Wrap long code blocks") || matches("Appearance")) {
        group.append(row("Wrap long code blocks", toggleControl(readFlag(wrapKey, false), (next) => writeFlag(wrapKey, next), "Wrap long code blocks"), "Wrap long lines inside code blocks instead of scrolling sideways."));
      }
      if (matches("Show suggestions") || matches("Appearance")) {
        group.append(row("Show suggestions", toggleControl(readFlag(suggestKey, true), (next) => writeFlag(suggestKey, next), "Show suggestions"), "Starter prompts on new chats."));
      }
    } else if (section === "model") {
      heading.textContent = "Model";
      box.append(heading, el("p", "settings-section-label", "Default model"));
      const ids = modelPicker.list();
      const current = modelPicker.current();
      group.append(row("Default model", selectControl(current, ids.map((id) => ({ value: id, label: id })), (id) => modelPicker.choose(id), "Default model"), "Used for new messages."));
    } else if (section === "connection") {
      heading.textContent = "Connection";
      box.append(heading, el("p", "settings-section-label", "Hermes"));
      group.append(row("Status", el("span", "settings-value", health || "Checking")));
    } else {
      heading.textContent = "About";
      box.append(heading, el("p", "settings-section-label", "About"));
      group.append(row("Version", el("span", "settings-value", version || "—")));
      const link = el("a", "settings-link", "GitHub");
      link.href = repoUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      group.append(row("Repository", link));
    }
    if (group.childElementCount) box.append(group);
    return box;
  }

  function renderNav() {
    navList.replaceChildren();
    for (const item of sections) {
      const hit = matches(item.label) || (item.id === "appearance" && ["theme", "wrap long code blocks", "show suggestions"].some(matches)) || (item.id === "model" && matches("Default model")) || (item.id === "about" && (matches("Version") || matches("Repository")));
      if (!hit) continue;
      const button = el("button", "settings-nav-item");
      button.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + item.icon + '</svg>');
      button.append(el("span", "", item.label));
      button.type = "button";
      button.dataset.section = item.id;
      if (item.id === section && (!phone() || page === "detail")) button.setAttribute("aria-current", "page");
      button.addEventListener("click", () => {
        section = item.id;
        page = "detail";
        closeSelect();
        render();
      });
      navList.append(button);
    }
    if (!navList.childElementCount) navList.append(el("p", "settings-empty", "No results"));
  }

  function render() {
    const mobile = phone();
    layer.dataset.page = mobile && page === "main" ? "main" : "detail";
    title.textContent = mobile && page === "detail" ? sections.find((item) => item.id === section).label : "Settings";
    back.hidden = !(mobile && page === "detail");
    close.hidden = !mobile;
    renderNav();
    content.replaceChildren(panel());
    content.hidden = mobile && page === "main";
    nav.hidden = mobile && page === "detail";
  }

  async function refreshLive() {
    try {
      const response = await fetch("/hermes/v1/health");
      const payload = await response.json();
      health = payload?.status === "ok" ? "Connected" + (payload.version ? " · Hermes " + payload.version : "") : "Hermes unavailable";
    } catch {
      health = "Hermes unavailable";
    }
    try {
      const response = await fetch("/api/version");
      const payload = await response.json();
      version = typeof payload?.version === "string" ? payload.version : "";
    } catch {
      version = "";
    }
    if (!layer.hidden) render();
  }

  function open() {
    layer.hidden = false;
    page = phone() ? "main" : "detail";
    section = "appearance";
    query = "";
    search.value = "";
    render();
    refreshLive();
    dialog.tabIndex = -1;
    dialog.focus();
  }

  function shut() {
    closeSelect();
    layer.hidden = true;
  }

  close.addEventListener("click", shut);
  backdrop.addEventListener("click", shut);
  back.addEventListener("click", () => {
    page = "main";
    closeSelect();
    render();
  });
  search.addEventListener("input", () => {
    query = search.value.trim().toLowerCase();
    closeSelect();
    render();
  });
  layer.addEventListener("click", () => {
    if (!openMenu) return;
    closeSelect();
    render();
  });
  document.addEventListener("keydown", (event) => {
    if (layer.hidden || event.key !== "Escape") return;
    event.preventDefault();
    if (openMenu) {
      closeSelect();
      render();
      return;
    }
    if (phone() && page === "detail") {
      page = "main";
      render();
      return;
    }
    shut();
  });
  window.addEventListener("resize", () => { if (!layer.hidden) render(); });

  const menuSettings = document.querySelector("#menu-settings");
  if (menuSettings) {
    menuSettings.addEventListener("click", () => {
      const menu = document.querySelector("#account-menu");
      if (menu) menu.hidden = true;
      open();
    });
  }
}
