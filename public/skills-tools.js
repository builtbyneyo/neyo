import { showToast } from "./chat-menu.js";
import { button, content, openSettings } from "./memory-settings.js";
import { hideMotion, isMotionOpen, showMotion } from "./motion.js";
import { registerOverlay } from "./overlay-stack.js";
import { bot, el, isPhone, openRoutines } from "./routines.js";
import { controller, enabledState, isPending, matches, openSkillsTools, renderList, switchControl, toggle } from "./automation-controls.js";
export { openSkillsTools } from "./automation-controls.js";

const sections = [
  { id: "routines", label: "Routines", icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', open: openRoutines },
  { id: "skills", label: "Skills", icon: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5M3 17l9 5 9-5"/>', open: () => openSkillsTools("skills") },
  { id: "tools", label: "Tools", icon: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-3 3-3-3 3-3Z"/>', open: () => openSkillsTools("tools") },
];

function ensureNav() {
  const list = document.querySelector(".settings-nav-list");
  const memory = list?.querySelector('[data-section="memory"]');
  if (!list || !memory) return;
  const query = (document.querySelector(".settings-nav .settings-search")?.value || "").trim().toLowerCase();
  let previous = memory;
  for (const section of sections) {
    let item = list.querySelector('[data-section="' + section.id + '"]');
    const visible = !query || section.label.toLowerCase().includes(query);
    if (!visible) { item?.remove(); continue; }
    if (!item) {
      item = el("button", "settings-nav-item");
      item.type = "button";
      item.dataset.section = section.id;
      item.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + section.icon + "</svg>";
      item.append(el("span", "", section.label));
      item.addEventListener("click", section.open);
      const active = content()?.querySelector(":scope > .automation-page");
      if (active?.dataset.kind === section.id) item.setAttribute("aria-current", "page");
    }
    if (previous.nextElementSibling !== item) previous.after(item);
    previous = item;
  }
}

export function initSkillsTools() {
  const input = document.querySelector("#input");
  const composer = document.querySelector("#composer");
  const attach = document.querySelector("#attach-menu");
  const attachButton = document.querySelector("#attach-btn");

  let navList = null;
  const navObserver = new MutationObserver(ensureNav);
  const bindNav = () => {
    const list = document.querySelector(".settings-nav-list");
    if (list && list !== navList) {
      navObserver.disconnect();
      navList = list;
      navObserver.observe(list, { childList: true });
    }
    ensureNav();
  };
  bindNav();

  // Composer slash menu toggles skills without changing the draft.
  const slash = el("div", "skills-popover");
  slash.id = "skills-popover";
  slash.setAttribute("role", "menu");
  slash.setAttribute("aria-label", "Skills");
  slash.hidden = true;
  document.body.append(slash);
  let slashCtl = null;
  let slashProfile = "";
  let active = 0;
  let dismissed = false;
  let slashRows = [];

  const slashMatch = () => input && /^\/\S+$/.test(input.value);
  function closeSlash() {
    if (!slash.hidden) hideMotion(slash, 40);
    input?.removeAttribute("aria-activedescendant");
  }
  function positionSlash() {
    if (!composer) return;
    const r = composer.getBoundingClientRect();
    const width = isPhone() ? r.width : Math.min(320, window.innerWidth - 16);
    slash.style.width = Math.round(width) + "px";
    slash.style.left = Math.round(Math.max(0, Math.min(r.left, window.innerWidth - width))) + "px";
    slash.style.bottom = Math.round(window.innerHeight - r.top + 6) + "px";
    slash.style.maxHeight = Math.max(40, Math.min(280, Math.round(r.top - 14))) + "px";
  }
  function markActive() {
    slashRows.forEach((row, i) => {
      row.dataset.active = String(i === active);
      row.tabIndex = -1;
    });
    const row = slashRows[active];
    if (row && isMotionOpen(slash)) {
      input.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    }
  }
  function drawSlash() {
    if (!slashMatch() || dismissed || !slashCtl || slashProfile !== bot()) { closeSlash(); return; }
    if (slashCtl.state === "error") { closeSlash(); return; }
    const query = input.value.slice(1).toLowerCase();
    const items = slashCtl.items.filter((s) => matches(s, query));
    if (!items.length) { slashRows = []; closeSlash(); return; }
    active = Math.max(0, Math.min(active, items.length - 1));
    const scroll = slash.scrollTop;
    slashRows = items.map((skill, i) => {
      const row = el("button", "slash-skill");
      row.type = "button";
      row.id = "slash-skill-" + i;
      row.setAttribute("role", "menuitemcheckbox");
      row.setAttribute("aria-checked", String(enabledState(slashProfile, "skills", skill)));
      row.dataset.item = skill.name;
      if (!skill.toggleable) row.disabled = true;
      if (isPending(slashProfile, "skills", skill)) row.setAttribute("aria-disabled", "true");
      row.append(el("span", "slash-skill-name", skill.name), switchControl(slashProfile, "skills", skill, true));
      row.addEventListener("pointerdown", (e) => e.preventDefault());
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        active = i;
        toggle(slashProfile, "skills", skill);
        input.focus({ preventScroll: true });
      });
      return row;
    });
    if (slashRows[active]?.disabled) {
      const first = slashRows.findIndex((r) => !r.disabled);
      if (first >= 0) active = first;
    }
    slash.replaceChildren(...slashRows);
    positionSlash();
    if (!isMotionOpen(slash)) showMotion(slash);
    slash.scrollTop = scroll;
    markActive();
  }
  function updateSlash(refresh = false) {
    if (!slashMatch()) {
      dismissed = false;
      closeSlash();
      slashCtl?.dispose();
      slashCtl = null;
      return;
    }
    active = 0;
    if (refresh || !slashCtl || slashProfile !== bot()) {
      slashCtl?.dispose();
      slashProfile = bot();
      const mine = controller(slashProfile, "skills", (items, state) => {
        if (slashCtl !== mine) return;
        if (state === "error") {
          showToast("Couldn't load skills.");
          closeSlash();
        } else if (state === "ready") drawSlash();
      }, () => Boolean(input?.isConnected));
      slashCtl = mine;
      mine.load();
    } else drawSlash();
  }

  registerOverlay("skills-popover", slash, () => {
    dismissed = true;
    closeSlash();
    input?.focus({ preventScroll: true });
  });

  if (input) {
    input.addEventListener("input", () => {
      const refresh = !slashCtl;
      dismissed = false;
      updateSlash(refresh);
    });
    input.addEventListener("keydown", (e) => {
      if (!isMotionOpen(slash) || e.isComposing || !slashRows.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.key === "ArrowDown" ? 1 : -1;
        for (let i = 0; i < slashRows.length; i++) {
          active = (active + step + slashRows.length) % slashRows.length;
          if (!slashRows[active].disabled) break;
        }
        markActive();
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        slashRows[active]?.click();
      }
    }, true);
  }
  document.addEventListener("click", (e) => {
    if (isMotionOpen(slash) && !e.composedPath().includes(slash) && !slash.contains(e.target) && e.target !== input) closeSlash();
  });
  // Clear dismissed state when the composer sends and clears the draft programmatically.
  composer?.addEventListener("submit", () => setTimeout(() => updateSlash(), 0));
  input?.addEventListener("focus", () => { if (slashMatch() && !isMotionOpen(slash) && !dismissed) updateSlash(true); });

  // Tools submenu of the attach menu.
  let toolsCtl = null;
  const sub = el("div", "tools-submenu");
  sub.id = "tools-submenu";
  sub.setAttribute("role", "menu");
  sub.setAttribute("aria-label", "Tools");
  sub.hidden = true;

  function closeTools(returnFocus = false) {
    toolsCtl?.dispose();
    toolsCtl = null;
    if (isMotionOpen(sub)) hideMotion(sub, isPhone() ? 100 : 40);
    if (attach?.classList.contains("tools-open")) attach.classList.remove("tools-open");
    toolsButton.setAttribute("aria-expanded", "false");
    if (returnFocus && toolsButton.isConnected) toolsButton.focus();
  }

  const toolsButton = el("button", "attach-tools-item");
  toolsButton.type = "button";
  toolsButton.setAttribute("role", "menuitem");
  toolsButton.setAttribute("aria-haspopup", "menu");
  toolsButton.setAttribute("aria-expanded", "false");
  toolsButton.setAttribute("aria-controls", "tools-submenu");
  toolsButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-3 3-3-3 3-3Z"/></svg><span>Tools</span><svg class="attach-tools-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

  const back = button("Back", "tools-back");
  back.addEventListener("click", () => closeTools(true));
  const toolsList = el("div", "tools-menu-list");
  const manage = button("Manage tools", "tools-manage");
  manage.setAttribute("role", "menuitem");
  sub.append(back, toolsList, manage);

  function positionTools() {
    if (!attach) return;
    if (isPhone()) {
      sub.style.left = sub.style.top = sub.style.bottom = "";
      return;
    }
    const a = attach.getBoundingClientRect();
    let left = a.right + 6;
    if (left + 280 > window.innerWidth - 8) left = a.left - 286;
    if (left < 8) left = Math.max(8, Math.min(a.left, window.innerWidth - 288));
    sub.style.left = Math.round(left) + "px";
    const height = Math.min(360, window.innerHeight - 16);
    const chat = document.querySelector("#chat");
    if (chat?.dataset.mode === "thread") {
      sub.style.top = "auto";
      sub.style.bottom = Math.round(Math.max(8, Math.min(window.innerHeight - a.bottom, window.innerHeight - height - 8))) + "px";
    } else {
      sub.style.bottom = "auto";
      sub.style.top = Math.round(Math.max(8, Math.min(a.top, window.innerHeight - height - 8))) + "px";
    }
  }

  function openTools() {
    toolsCtl?.dispose();
    const profile = bot();
    if (isPhone()) {
      attach.append(sub);
      attach.classList.add("tools-open");
    } else {
      attach.classList.remove("tools-open");
      document.body.append(sub);
    }
    let mine;
    mine = controller(profile, "tools", (items, state) => {
      if (toolsCtl !== mine) return;
      renderList(toolsList, profile, "tools", items, state, () => mine.load());
      positionTools();
    }, () => toolsCtl === mine);
    toolsCtl = mine;
    toolsButton.setAttribute("aria-expanded", "true");
    positionTools();
    showMotion(sub);
    mine.load();
    (isPhone() ? back : manage).focus({ preventScroll: true });
  }

  if (attach) {
    attach.querySelector('[data-attach-action="file"]')?.after(toolsButton);
    toolsButton.addEventListener("click", () => {
      if (isMotionOpen(sub)) closeTools(true);
      else openTools();
    });
    toolsButton.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); openTools(); }
    });
    new MutationObserver(() => {
      if (attach.hidden || attach.classList.contains("motion-leave")) {
        if (toolsCtl || isMotionOpen(sub)) closeTools(false);
      }
    }).observe(attach, { attributes: true, attributeFilter: ["hidden", "class"] });
    attach.addEventListener("keydown", (e) => {
      if (sub.contains(e.target)) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [...attach.querySelectorAll(':scope > [role="menuitem"]')].filter((n) => !n.hidden);
        const i = items.indexOf(document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }
    });
  }
  sub.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      if (e.key === "ArrowLeft") { e.preventDefault(); closeTools(true); return; }
      const items = [...sub.querySelectorAll('button:not(:disabled)')].filter((n) => n.getClientRects().length);
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      let next = i;
      if (e.key === "Home") next = 0;
      else if (e.key === "End") next = items.length - 1;
      else if (e.key === "ArrowDown") next = (i + 1) % items.length;
      else next = i <= 0 ? items.length - 1 : i - 1;
      items[next].focus();
    }
  });
  registerOverlay("tools-submenu", sub, () => closeTools(true));
  manage.addEventListener("click", () => {
    closeTools(false);
    if (attach && isMotionOpen(attach)) attachButton?.click();
    openSettings();
    ensureNav();
    openSkillsTools("tools");
  });

  let currentBot = bot();
  new MutationObserver(() => {
    if (currentBot === bot()) return;
    currentBot = bot();
    closeTools(false);
    closeSlash();
    slashCtl?.dispose();
    slashCtl = null;
    dismissed = false;
    const activePage = content()?.querySelector(":scope > .automation-page");
    const layer = document.querySelector("#settings-layer");
    if (activePage && layer && !layer.hidden) sections.find((s) => s.id === activePage.dataset.kind)?.open();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-bot"] });

  window.addEventListener("resize", () => {
    if (isMotionOpen(slash)) positionSlash();
    if (isMotionOpen(sub)) {
      const parent = isPhone() ? attach : document.body;
      if (sub.parentElement !== parent) {
        parent.append(sub);
        attach?.classList.toggle("tools-open", isPhone());
      }
      positionTools();
    }
  });
  bindNav();
}
