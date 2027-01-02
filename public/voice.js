import { motionReduced } from "./motion.js";
const composer = document.querySelector("#composer");
const voiceBtn = document.querySelector("#voice-btn");
const stage = document.querySelector("#voice-stage");
const statusEl = document.querySelector("#voice-status");
const orb = document.querySelector("#voice-orb");
const controls = document.querySelector("#voice-controls");
const muteBtn = document.querySelector("#voice-mute");
const stopBtn = document.querySelector("#voice-stop");
const input = document.querySelector("#input");
const right = document.querySelector(".composer-right");

const listenDots = [[5.8,1.2],[19,1.5],[40.7,5.7],[15,6],[28.5,6],[39,11],[51.5,11],[25.3,11.1],[16,16],[3.2,16.6],[38,21],[25.5,21.5],[12.1,21.9],[48.2,26.4],[35.9,27.1],[22,28],[0.7,31.7],[22.5,36.5],[9.2,37.8],[44.5,41.5],[32.5,43],[19.1,44.1]];
const speakDots = [[26.5,-7.4],[11.1,-2],[35.1,-2],[34.6,0.4],[10.4,2.5],[47.7,2.6],[20.6,4],[2.1,13],[49.1,13],[18.5,14.1],[-0.9,15.5],[49.9,16.8],[26.1,21],[53.6,27.8],[5.9,28.8],[30.1,31],[9.8,33.3],[0.7,33.6],[44.7,36.7],[26.1,42.5],[13.4,45.1],[21.4,46.7],[36.7,47.4]];
const phoneListen = [[15.8,1.4],[2.4,2.1],[37.9,4.6],[25.9,5.6],[12.9,6.1],[49.3,8.5],[37.2,9.6],[23.6,10.6],[1.4,17.9],[23.9,21.1],[11.1,22.5],[46.7,24.6],[34.8,26.1],[21.6,27.8],[-0.1,33.1],[9.4,38.6],[44.4,39.6],[32.4,41.6],[19.6,44.4]];
const phoneSpeak = [[31.9,1.1],[44.6,1.8],[9.4,4.6],[21.7,5.6],[35.3,6.5],[-1.6,8.9],[11.2,10.1],[24.5,11.5],[46.4,17.6],[11.7,19.9],[23.9,21.1],[37.1,22.6],[1.1,24.6],[13.4,26.6],[26.9,28.6],[47.9,32.6],[13.9,34.1],[25.9,36.1],[38.9,38.6],[3.6,40],[15.4,42.1],[29.1,44.6]];
const phoneSpeakDark = [[27.5,-4.3],[8.4,-2.4],[19.8,0],[36.4,2.2],[15.4,3.6],[47.4,9.6],[5.7,12.3],[1.1,14.5],[19.8,15],[6.8,18.2],[50.6,18.9],[37.8,20.2],[23.4,21.1],[42.9,24.1],[-1.4,28.4],[1.9,32.6],[47.4,33.6],[35.5,38.3],[18.2,39.1],[12.9,39.6],[16.4,45.8],[31.4,47.9]];
const speakBars = [4,4,12,12,8,12,12,12,12,12,8,12,12,12,12,12,12,12,12,12,12,12,12,12,12,12,10,12,8,4,4,4,8,12,12,12,4];

const labels = {
  connecting: "",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "",
  muted: "Muted",
  error: "Voice isn't available",
};

const srLabels = {
  connecting: "Connecting",
  speaking: "Speaking",
};

let open = false;
let state = { status: "error", baseStatus: "listening", muted: false, transcript: "", message: "" };
let returnFocus = null;
let controller = null;
let srStatusEl = null;

function ensureSrStatus() {
  if (srStatusEl || !stage) return srStatusEl;
  srStatusEl = document.querySelector("#voice-sr-status");
  if (!srStatusEl) {
    srStatusEl = document.createElement("span");
    srStatusEl.id = "voice-sr-status";
    srStatusEl.className = "sr-only";
    srStatusEl.setAttribute("role", "status");
    srStatusEl.setAttribute("aria-live", "polite");
    stage.appendChild(srStatusEl);
  }
  return srStatusEl;
}

function dotsSvg(points) {
  return points.map(([x, y]) => '<circle cx="' + x + '" cy="' + y + '" r="1.55"/>').join("");
}

function squaresSvg(points) {
  return points.map(([x, y]) => '<rect x="' + (x - 1.3) + '" y="' + (y - 1.3) + '" width="2.6" height="2.6" rx="0.4"/>').join("");
}

function phoneLayout() {
  return matchMedia("(max-width: 768px)").matches;
}

function darkTheme() {
  return document.documentElement.dataset.theme === "dark";
}

function paintOrb(status) {
  if (!orb) return;
  orb.setAttribute("viewBox", "0 0 58 57");
  if (status === "connecting" || status === "error") {
    orb.replaceChildren();
    return;
  }
  const phone = phoneLayout();
  const dark = darkTheme();
  if (status === "muted") {
    orb.innerHTML = phone ? squaresSvg([[24.1, 22.1]]) : dotsSvg([[26.1, 21]]);
    return;
  }
  const speaking = status === "speaking";
  if (phone) {
    const pts = speaking ? (dark ? phoneSpeakDark : phoneSpeak) : phoneListen;
    orb.innerHTML = squaresSvg(pts);
    return;
  }
  orb.innerHTML = dotsSvg(speaking ? speakDots : listenDots);
}

function paintWave(status) {
  const wave = document.querySelector("#voice-wave");
  if (!wave) return;
  const bars = status === "speaking";
  wave.dataset.kind = bars ? "bars" : "dots";
  if (!bars) {
    wave.replaceChildren();
    return;
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 466 16");
  svg.setAttribute("preserveAspectRatio", "xMinYMid meet");
  for (let i = 0; i < 117; i++) {
    const h = speakBars[i] || 3;
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", String(i * 4));
    rect.setAttribute("y", String((16 - h) / 2));
    rect.setAttribute("width", "2");
    rect.setAttribute("height", String(h));
    rect.setAttribute("rx", "1");
    svg.appendChild(rect);
  }
  wave.replaceChildren(svg);
}

function apply() {
  if (!composer || !stage || !controls) return;
  const status = state.muted && state.status !== "error" ? "muted" : state.status;
  composer.dataset.voice = open ? status : "";
  if (!open) delete composer.dataset.voice;
  stage.hidden = !open;
  controls.hidden = !open;
  if (input) input.hidden = open;
  if (right) right.hidden = open;
  stage.dataset.status = status;
  if (statusEl) {
    statusEl.textContent = status === "error" ? (state.message || labels.error) : (labels[status] || "");
  }
  const sr = ensureSrStatus();
  if (sr) sr.textContent = open && srLabels[status] ? srLabels[status] : "";
  paintOrb(status);
  paintWave(status);
  const live = status === "connecting" || status === "listening" || status === "thinking" || status === "speaking" || status === "muted";
  if (muteBtn) {
    muteBtn.hidden = !live;
    muteBtn.setAttribute("aria-pressed", status === "muted" ? "true" : "false");
    muteBtn.setAttribute("aria-label", status === "muted" ? "Unmute" : "Mute");
  }
  if (voiceBtn) voiceBtn.setAttribute("aria-expanded", open ? "true" : "false");
  stage.dataset.transcript = state.transcript || "";
}

function setState(next = {}) {
  const incomingStatus = next.status || state.status;
  const isBase = incomingStatus === "connecting" || incomingStatus === "listening" || incomingStatus === "thinking" || incomingStatus === "speaking";
  const baseStatus = isBase ? incomingStatus : state.baseStatus;
  const muted = next.muted != null ? Boolean(next.muted) : (incomingStatus === "muted" ? true : (isBase ? state.muted : false));
  const status = next.error ? "error" : (incomingStatus === "muted" ? baseStatus : incomingStatus);
  const message = next.message != null ? String(next.message) : (status === "error" ? state.message : "");
  state = {
    status,
    baseStatus,
    muted: status === "error" ? false : muted,
    transcript: next.transcript != null ? String(next.transcript) : state.transcript,
    message,
  };
  apply();
  return getState();
}

function getState() {
  const effective = state.muted && state.status !== "error" ? "muted" : state.status;
  return { ...state, status: effective, open };
}

function openVoice(next) {
  if (!voiceBtn || open) {
    if (next) setState(next);
    return getState();
  }
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : voiceBtn;
  open = true;
  state = { status: "connecting", baseStatus: "connecting", muted: false, transcript: "", message: "" };
  if (next) setState(next);
  else apply();
  stopBtn?.focus();
  return getState();
}

function closeVoice(fromController = false) {
  if (!open) return getState();
  open = false;
  state = { status: "error", baseStatus: "listening", muted: false, transcript: "", message: "" };
  apply();
  if (!fromController) controller?.onClose?.();
  const chat = document.querySelector("#chat");
  if (chat && chat.dataset.mode === "home" && !motionReduced()) {
    chat.classList.remove("voice-return");
    void chat.offsetWidth;
    chat.classList.add("voice-return");
    const clear = () => {
      chat.classList.remove("voice-return");
      chat.removeEventListener("animationend", clear);
    };
    chat.addEventListener("animationend", clear);
  }
  const canFocus = (el) => el && document.contains(el) && !el.hidden && getComputedStyle(el).display !== "none";
  const target = canFocus(voiceBtn) ? voiceBtn : (canFocus(returnFocus) ? returnFocus : input);
  target?.focus();
  returnFocus = null;
  return getState();
}

export function setVoiceController(ctrl) {
  controller = ctrl;
}

export function initVoice() {
  if (!composer || !voiceBtn) return null;
  stage?.setAttribute("aria-label", "Neyo Voice");
  voiceBtn.setAttribute("aria-label", "Neyo Voice");
  voiceBtn.setAttribute("aria-expanded", "false");
  voiceBtn.setAttribute("aria-controls", "voice-controls");
  voiceBtn.addEventListener("click", () => {
    if (controller?.onStart) controller.onStart();
    else openVoice({ status: "connecting" });
  });
  stopBtn?.addEventListener("click", () => closeVoice());
  muteBtn?.addEventListener("click", () => {
    if (muteBtn.hidden) return;
    const muted = !state.muted;
    setState({ muted });
    controller?.onMute?.(muted);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open) {
      const overlay = document.querySelector('#app[data-drawer="open"]') || [...document.querySelectorAll('#settings-layer, [role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"], dialog[open]')].some((node) => !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
      if (overlay) return;
      event.preventDefault();
      event.stopPropagation();
      closeVoice();
    }
  }, true);
  apply();
  matchMedia("(max-width: 768px)").addEventListener("change", () => { if (open) apply(); });
  new MutationObserver(() => { if (open) apply(); }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const api = { open: openVoice, close: closeVoice, setState, getState, setController: setVoiceController };
  window.neyoVoice = api;
  return api;
}
