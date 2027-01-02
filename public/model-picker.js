import { registerOverlay } from "./overlay-stack.js";
import { botStorageKey, botUrl, currentBot } from "./bot-scope.js";
import { showMotion, hideMotion, isMotionOpen } from "./motion.js";
const storageKey = "neyo.selectedModel";
const effortKey = "neyo.reasoningEffort";
// Levels Hermes 1.1.2 accepts in model_options.reasoning. Empty means the Hermes default.
const EFFORTS = [["", "Default"], ["none", "None"], ["minimal", "Minimal"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"]];

export function readEffort() {
  try {
    const value = localStorage.getItem(botStorageKey(effortKey)) || "";
    return EFFORTS.some(([id]) => id === value) ? value : "";
  } catch {
    return "";
  }
}
function writeEffort(value) {
  try {
    if (value) localStorage.setItem(botStorageKey(effortKey), value);
    else localStorage.removeItem(botStorageKey(effortKey));
  } catch {}
}

function modelId(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object" && typeof value.id === "string") return value.id.trim();
  return "";
}

function collectModels(payload) {
  const rows = [];
  const seen = new Set();
  const providers = Array.isArray(payload?.providers) ? payload.providers : [];
  for (const provider of providers) {
    const unavailable = new Set(Array.isArray(provider?.unavailable_models) ? provider.unavailable_models : []);
    const models = Array.isArray(provider?.models) ? provider.models : [];
    for (const entry of models) {
      const id = modelId(entry);
      if (!id || unavailable.has(id) || seen.has(id)) continue;
      seen.add(id);
      rows.push({ id, provider: typeof provider?.name === "string" ? provider.name : "" });
    }
  }
  return rows;
}

function readStored() {
  try { return localStorage.getItem(botStorageKey(storageKey)) || ""; } catch { return ""; }
}

function writeStored(id) {
  try { localStorage.setItem(botStorageKey(storageKey), id); } catch {}
}

export function selectedModel() {
  return readStored();
}

export function initModelPicker({ pill, label, shortModelName }) {
  if (!pill) return { setCatalog() {} };
  const menu = document.createElement("div");
  menu.id = "model-picker";
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  const backdrop = document.createElement("div");
  backdrop.id = "model-picker-backdrop";
  backdrop.hidden = true;
  document.body.append(backdrop, menu);
  pill.setAttribute("aria-haspopup", "menu");
  pill.setAttribute("aria-expanded", "false");
  pill.setAttribute("aria-controls", "model-picker");

  let models = [];
  let current = "";
  let reported = "";

  function applyLabel() {
    const text = shortModelName(current);
    if (label) label.textContent = text || "Model";
    pill.hidden = !text && models.length !== 0;
    pill.title = current || "";
  }

  function chooseCurrent() {
    const stored = readStored();
    if (stored && models.some((row) => row.id === stored)) current = stored;
    else if (reported && models.some((row) => row.id === reported)) current = reported;
    else current = reported || models[0]?.id || "";
    applyLabel();
  }

  function checkIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 12");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("model-check");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M1.5 6.2 5.6 10.2 14.4 1.6");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.7");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    return svg;
  }

  function renderRows() {
    menu.replaceChildren();
    const handle = document.createElement("div");
    handle.className = "model-picker-handle";
    handle.setAttribute("aria-hidden", "true");
    const list = document.createElement("div");
    list.className = "model-picker-list";
    menu.append(handle, list);
    if (!models.length) {
      const empty = document.createElement("p");
      empty.className = "model-picker-empty";
      empty.textContent = "No models available";
      list.appendChild(empty);
    }
    for (const row of models) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "model-option";
      button.setAttribute("role", "menuitemradio");
      button.dataset.model = row.id;
      button.title = row.id;
      const text = document.createElement("span");
      text.className = "model-option-text";
      const name = document.createElement("span");
      name.className = "model-option-name";
      name.textContent = row.id;
      text.appendChild(name);
      if (row.provider) {
        const provider = document.createElement("span");
        provider.className = "model-option-provider";
        provider.textContent = row.provider;
        text.appendChild(provider);
      }
      button.appendChild(text);
      const checked = row.id === current;
      button.setAttribute("aria-checked", checked ? "true" : "false");
      if (checked) button.appendChild(checkIcon());
      button.addEventListener("click", () => select(row.id));
      list.appendChild(button);
    }
    const effort = document.createElement("label");
    effort.className = "model-effort";
    const caption = document.createElement("span");
    caption.textContent = "Reasoning effort";
    const select = document.createElement("select");
    select.id = "reasoning-effort";
    select.setAttribute("aria-label", "Reasoning effort");
    for (const [value, text] of EFFORTS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    }
    select.value = readEffort();
    select.addEventListener("change", () => writeEffort(select.value));
    select.addEventListener("click", (event) => event.stopPropagation());
    effort.append(caption, select);
    menu.appendChild(effort);
  }

  function place() {
    const mobile = window.matchMedia("(max-width: 700px)").matches;
    menu.dataset.layout = mobile ? "sheet" : "popover";
    backdrop.hidden = !mobile || menu.hidden;
    if (mobile) {
      menu.style.left = "";
      menu.style.top = "";
      menu.style.bottom = "";
      return;
    }
    menu.style.top = "0px";
    menu.style.left = "0px";
    const rect = pill.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const gap = 3;
    let left = rect.right - width;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    const below = rect.bottom + gap;
    const above = rect.top - gap - height;
    const top = below + height <= window.innerHeight - 8 || above < 8 ? below : above;
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  }

  function setOpen(open) {
    const mobile = window.matchMedia("(max-width: 700px)").matches;
    pill.setAttribute("aria-expanded", open ? "true" : "false");
    pill.dataset.open = open ? "true" : "false";
    if (open) {
      showMotion(menu);
      renderRows();
      place();
      if (mobile) showMotion(backdrop);
    } else {
      hideMotion(menu, mobile ? 200 : 50);
      hideMotion(backdrop, 200);
    }
  }

  function select(id) {
    current = id;
    writeStored(id);
    document.dispatchEvent(new CustomEvent("neyo:model", { detail: id }));
    applyLabel();
    setOpen(false);
    pill.focus();
  }

  function move(step) {
    const options = [...menu.querySelectorAll(".model-option")];
    if (!options.length) return;
    const index = options.indexOf(document.activeElement);
    const next = step === "home" ? 0 : step === "end" ? options.length - 1 : (index + step + options.length) % options.length;
    options[next].focus();
  }

  pill.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(!isMotionOpen(menu));
  });
  backdrop.addEventListener("click", () => setOpen(false));
  document.addEventListener("click", (event) => {
    if (menu.hidden) return;
    if (menu.contains(event.target) || pill.contains(event.target)) return;
    setOpen(false);
  });
  registerOverlay("model-picker", menu, () => { setOpen(false); pill.focus(); });
  document.addEventListener("keydown", (event) => {
    if (menu.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      pill.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      move("home");
    } else if (event.key === "End") {
      event.preventDefault();
      move("end");
    }
  });
  window.addEventListener("resize", () => { if (!menu.hidden) place(); });

  let catalogSeq = 0;
  document.addEventListener("neyo:bot", async () => {
    const seq = ++catalogSeq;
    const bot = currentBot();
    current = readStored();
    reported = "";
    applyLabel();
    try {
      const get = async (url) => {
        const res = await fetch(botUrl(url, bot));
        if (!res.ok) throw new Error("models");
        return res.json();
      };
      const [catalog, defaults] = await Promise.all([get("/hermes/api/model/options"), get("/api/chat/default-model").catch(() => null)]);
      if (seq !== catalogSeq || bot !== currentBot()) return;
      reported = typeof catalog?.model === "string" ? catalog.model : "";
      if (defaults?.model) reported = defaults.model;
      models = collectModels(catalog);
      if (reported && !models.some((row) => row.id === reported)) models.unshift({ id: reported, provider: "" });
      chooseCurrent();
      if (!menu.hidden) renderRows();
    } catch {}
  });

  return {
    list() {
      return models.map((row) => row.id);
    },
    current() {
      return current;
    },
    choose(id) {
      if (!models.some((row) => row.id === id)) return;
      current = id;
      writeStored(id);
      applyLabel();
    },
    effort() {
      return readEffort();
    },
    setCatalog(payload) {
      reported = typeof payload?.model === "string" ? payload.model : "";
      models = collectModels(payload);
      if (reported && !models.some((row) => row.id === reported)) {
        models.unshift({ id: reported, provider: "" });
      }
      chooseCurrent();
      if (!menu.hidden) {
        renderRows();
        place();
      }
    },
  };
}
