const key = "neyo.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");
let preference = "system";
try {
  const stored = window.localStorage.getItem(key);
  if (stored === "light" || stored === "dark" || stored === "system") preference = stored;
} catch {
  preference = "system";
}

function applyTheme() {
  if (preference === "dark") document.documentElement.dataset.theme = "dark";
  else if (preference === "light") document.documentElement.dataset.theme = "light";
  else document.documentElement.dataset.theme = media.matches ? "dark" : "light";
  document.querySelectorAll("[data-theme-choice]").forEach((item) => {
    item.setAttribute("aria-checked", item.dataset.themeChoice === preference ? "true" : "false");
  });
}

export function themePreference() {
  return preference;
}

export function setThemePreference(next) {
  if (next !== "light" && next !== "dark" && next !== "system") return;
  preference = next;
  try {
    window.localStorage.setItem(key, preference);
  } catch {
    preference = next;
  }
  applyTheme();
}

export function initTheme() {
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", () => {
      if (preference === "system") applyTheme();
    });
  }
  applyTheme();
}
