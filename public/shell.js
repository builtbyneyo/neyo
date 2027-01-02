export function initShell(options = {}) {
  const app = document.querySelector("#app");
  const backdrop = document.querySelector("#backdrop");
  const collapseBtn = document.querySelector("#sidebar-collapse");
  const expandBtn = document.querySelector("#sidebar-expand");
  const input = document.querySelector("#input");
  const composer = document.querySelector("#composer");
  const voiceBtn = document.querySelector("#voice-btn");
  const sendBtn = document.querySelector("#send-btn");
  const searchButtons = document.querySelectorAll("#sidebar-search, #topbar-search");
  const isMobile = () => window.innerWidth <= 768;
  const closeDrawer = () => {
    if (app) app.dataset.drawer = "closed";
  };
  if (collapseBtn) {
    collapseBtn.addEventListener("click", () => {
      if (isMobile()) closeDrawer();
      else if (app) {
        app.dataset.sidebar = "collapsed";
        document.querySelector("#sidebar-expand")?.focus();
      }
    });
  }
  if (expandBtn) {
    expandBtn.addEventListener("click", () => {
      if (!app) return;
      if (isMobile()) app.dataset.drawer = app.dataset.drawer === "open" ? "closed" : "open";
      else app.dataset.sidebar = app.dataset.sidebar === "open" ? "collapsed" : "open";
    });
  }
  if (backdrop) backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isMobile()) return;
    const topLayer = [...document.querySelectorAll("#settings-layer, #account-menu, #model-picker, #attach-menu, #attach-lightbox")].some((node) => !node.hidden);
    if (topLayer) return;
    closeDrawer();
  });
  searchButtons.forEach((button) => {
    button.addEventListener("click", () => {
      closeDrawer();
      if (input) input.focus();
    });
  });
  function syncComposer() {
    if (!input || !composer) return;
    const typed = input.value.trim().length > 0 || composer.dataset.attachments === "true";
    composer.dataset.state = typed ? "typed" : document.activeElement === input ? "focused" : "idle";
    if (voiceBtn) voiceBtn.hidden = typed;
    if (sendBtn) sendBtn.hidden = !typed;
  }
  function growInput() {
    if (!input) return;
    syncComposer();
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  }
  function fillComposer(text) {
    if (!input) return;
    input.value = text;
    growInput();
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }
  if (input) {
    input.addEventListener("input", growInput);
    input.addEventListener("focus", syncComposer);
    input.addEventListener("blur", syncComposer);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (typeof options.onSubmit === "function") options.onSubmit();
      }
    });
    const syncPlaceholder = () => {
      input.placeholder = isMobile() ? "Ask anything..." : "Ask, create images, or build anything...";
    };
    window.addEventListener("resize", syncPlaceholder);
    syncPlaceholder();
  }
  if (composer) {
    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      if (typeof options.onSubmit === "function") options.onSubmit();
    });
  }
  document.querySelectorAll(".suggestion").forEach((button) => {
    button.addEventListener("click", () => fillComposer(button.dataset.prompt || ""));
  });
  function syncViewport() {
    if (window.visualViewport) {
      document.documentElement.style.setProperty("--app-height", window.visualViewport.height + "px");
    }
  }
  if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
    window.visualViewport.addEventListener("resize", syncViewport);
  }
  window.addEventListener("resize", syncViewport);
  syncViewport();
  syncComposer();
  return { syncComposer, growInput };
}
