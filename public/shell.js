export function initShell(options = {}) {
  const app = document.querySelector("#app");
  const backdrop = document.querySelector("#backdrop");
  const collapseBtn = document.querySelector("#sidebar-collapse");
  const expandBtn = document.querySelector("#sidebar-expand");
  const input = document.querySelector("#input");
  const composer = document.querySelector("#composer");
  const searchButtons = document.querySelectorAll("#sidebar-search, #topbar-search");
  function isMobile() {
    return window.innerWidth <= 768;
  }
  function closeDrawer() {
    if (app) app.dataset.drawer = "closed";
  }
  function toggleSidebar() {
    if (!app) return;
    if (isMobile()) {
      app.dataset.drawer = app.dataset.drawer === "open" ? "closed" : "open";
    } else {
      app.dataset.sidebar = app.dataset.sidebar === "open" ? "collapsed" : "open";
    }
  }
  if (collapseBtn) {
    collapseBtn.addEventListener("click", () => {
      if (isMobile()) {
        closeDrawer();
      } else if (app) {
        app.dataset.sidebar = "collapsed";
      }
    });
  }
  if (expandBtn) expandBtn.addEventListener("click", toggleSidebar);
  if (backdrop) backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isMobile()) closeDrawer();
  });
  searchButtons.forEach((button) => {
    button.addEventListener("click", () => {
      closeDrawer();
      if (input) input.focus();
    });
  });
  function syncComposer() {
    if (!input || !composer) return;
    if (input.value.trim().length > 0) {
      composer.dataset.state = "typed";
    } else if (document.activeElement === input) {
      composer.dataset.state = "focused";
    } else {
      composer.dataset.state = "idle";
    }
  }
  function growInput() {
    if (!input) return;
    input.style.height = "auto";
    const nextHeight = Math.min(input.scrollHeight, 160);
    input.style.height = nextHeight + "px";
    syncComposer();
  }
  if (input) {
    input.addEventListener("input", growInput);
    input.addEventListener("focus", syncComposer);
    input.addEventListener("blur", syncComposer);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (typeof options.onSubmit === "function") {
          options.onSubmit();
        } else if (composer && typeof composer.requestSubmit === "function") {
          composer.requestSubmit();
        }
      }
    });
  }
  if (composer) {
    composer.addEventListener("submit", (event) => {
      event.preventDefault();
      if (typeof options.onSubmit === "function") options.onSubmit();
    });
  }
  document.querySelectorAll(".suggestion").forEach((button) => {
    button.addEventListener("click", () => {
      if (!input) return;
      input.value = button.dataset.prompt || button.textContent.trim();
      growInput();
      input.focus();
    });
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
