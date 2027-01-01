export function initTheme() {
  const key = "neyo.theme";
  const toggle = document.querySelector("#theme-toggle");
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let preference = "system";
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === "light" || stored === "dark" || stored === "system") {
      preference = stored;
    }
  } catch {
    preference = "system";
  }
  function resolveTheme() {
    if (preference === "dark") return "dark";
    if (preference === "light") return "light";
    return media.matches ? "dark" : "light";
  }
  function applyTheme() {
    document.documentElement.dataset.theme = resolveTheme();
    if (toggle) {
      toggle.dataset.preference = preference;
      toggle.setAttribute("aria-label", "Theme: " + preference);
      toggle.title = "Theme: " + preference;
    }
  }
  if (toggle) {
    toggle.addEventListener("click", () => {
      preference = preference === "system" ? "light" : preference === "light" ? "dark" : "system";
      try {
        window.localStorage.setItem(key, preference);
      } catch {
        preference = preference;
      }
      applyTheme();
    });
  }
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", () => {
      if (preference === "system") applyTheme();
    });
  }
  applyTheme();
}
