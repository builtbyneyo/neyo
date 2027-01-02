import { showMotion, hideMotion, isMotionOpen } from "./motion.js";
import { registerOverlay } from "./overlay-stack.js";
const chatsToggle = document.querySelector("#chats-toggle");
const accountBtn = document.querySelector("#account-btn");
const accountGrid = document.querySelector("#account-grid");
const accountMenu = document.querySelector("#account-menu");
const COLLAPSED_ROWS = 5;

let chatsExpanded = false;
let renderChats = () => {};

function setMenu(open) {
  if (!accountMenu) return;
  if (open) showMotion(accountMenu);
  else hideMotion(accountMenu, window.matchMedia("(max-width: 768px)").matches ? 120 : 30);
  for (const button of [accountBtn, accountGrid]) {
    if (button) button.setAttribute("aria-expanded", open ? "true" : "false");
  }
}

function toggleMenu() {
  setMenu(accountMenu ? !isMotionOpen(accountMenu) : false);
}

export function chatsAreExpanded() {
  return chatsExpanded;
}

export function collapsedChatCount() {
  return COLLAPSED_ROWS;
}

export function updateChatsToggle(total) {
  if (!chatsToggle) return;
  chatsToggle.hidden = total <= COLLAPSED_ROWS;
  chatsToggle.textContent = chatsExpanded ? "Show less" : "Show more";
}

export async function loadSidebar(fetchJson) {
  try {
    const payload = await fetchJson("/api/sidebar");
    const label = String(payload?.user || "").trim();
    const nameEl = document.querySelector("#account-name");
    const menuName = document.querySelector("#menu-name");
    const avatar = document.querySelector("#account-avatar");
    if (nameEl) nameEl.textContent = label;
    if (menuName) menuName.textContent = label;
    if (avatar) avatar.textContent = label.charAt(0).toUpperCase();
  } catch {}
}

export function initSidebar(onChatsToggle) {
  renderChats = onChatsToggle;
  if (chatsToggle) {
    chatsToggle.addEventListener("click", () => {
      chatsExpanded = !chatsExpanded;
      renderChats();
    });
  }
  if (accountBtn) accountBtn.addEventListener("click", toggleMenu);
  if (accountGrid) accountGrid.addEventListener("click", toggleMenu);
  const helpItem = document.querySelector("#menu-help");
  if (helpItem) {
    helpItem.addEventListener("click", () => {
      window.open("https://github.com/builtbyneyo/neyo#readme", "_blank", "noopener,noreferrer");
      setMenu(false);
    });
  }
  document.addEventListener("click", (event) => {
    if (!accountMenu || accountMenu.hidden) return;
    const target = event.target;
    if (accountMenu.contains(target) || accountBtn?.contains(target) || accountGrid?.contains(target)) return;
    setMenu(false);
  });
  if (accountMenu) registerOverlay("account-menu", accountMenu, () => setMenu(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) setMenu(false);
  });
}
