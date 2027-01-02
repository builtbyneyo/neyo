import { motionReduced } from "./motion.js";
import { setVoiceController } from "./voice.js";
import { showToast } from "./chat-menu.js";
import { createLiveVoice } from "./speech-live.js";
import { CHECK_SVG, X_SVG, STOP_SVG, stopStream, preferredMimeType, blobToDataUrl, insertAtCaret, mapSpeechError, postTranscribe, finishRecording, unlockSharedAudio, stopSharedAudio, speakChunked } from "./speech-common.js";
export { mapSpeechError } from "./speech-common.js";

export function initSpeech(opts = {}) {
  const { flow, showError = () => {}, onDraftChanged = () => {}, shell } = opts;
  const composer = document.querySelector("#composer");
  const input = document.querySelector("#input");
  const micBtn = document.querySelector("#mic-btn");
  const voiceBtn = document.querySelector("#voice-btn");
  const right = document.querySelector(".composer-right");

  let captureToken = 0;
  let activeAudio = null;
  let live = null;
  let readingArticle = null;
  let readAbort = null;

  // Dictation state
  let dictState = "idle"; // idle | recording | transcribing
  let dictStream = null;
  let dictRecorder = null;
  let dictChunks = [];
  let dictAudioCtx = null;
  let dictRaf = 0;
  let dictBar = null;
  let dictAbort = null;
  let savedDraft = "";
  let savedCaret = { start: 0, end: 0 };

  async function requestMic(token, kind) {
    if (!window.isSecureContext) {
      const e = new Error("InsecureContextError");
      e.name = "InsecureContextError";
      throw e;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      const e = new Error("NotFoundError");
      e.name = "NotFoundError";
      throw e;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (token !== captureToken) {
      stopStream(stream);
      return null;
    }
    return stream;
  }

  // ---- Read-aloud ----
  function stopReadAloud() {
    readAbort?.abort();
    readAbort = null;
    stopSharedAudio();
    activeAudio = null;
    if (readingArticle) {
      delete readingArticle.dataset.reading;
      readingArticle.querySelector(".read-aloud-stop")?.remove();
      readingArticle = null;
    }
  }

  function isReadingArticle(article) {
    return Boolean(readingArticle && article && readingArticle === article);
  }

  async function toggleReadAloud({ article, text }) {
    if (!article) return;
    if (isReadingArticle(article)) {
      stopReadAloud();
      return;
    }
    stopAllAudio();
    const clean = String(text || "").trim();
    if (!clean) return;
    unlockSharedAudio();
    readingArticle = article;
    article.dataset.reading = "true";
    const actions = article.querySelector(".message-actions");
    const clip = actions?.querySelector(".message-clipboard");
    if (actions && clip) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "msg-icon read-aloud-stop";
      btn.setAttribute("aria-label", "Stop reading aloud");
      btn.innerHTML = STOP_SVG;
      btn.addEventListener("click", () => stopReadAloud());
      clip.insertAdjacentElement("afterend", btn);
    }
    const ac = new AbortController();
    readAbort = ac;
    try {
      await speakChunked(clean, ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) showToast(mapSpeechError(err, "read_aloud"), 5000);
    } finally {
      if (readAbort === ac) stopReadAloud();
    }
  }

  // ---- Dictation ----
  function releaseDictationMic() {
    stopStream(dictStream);
    dictStream = null;
    if (dictAudioCtx) {
      try { dictAudioCtx.close().catch(() => {}); } catch {}
      dictAudioCtx = null;
    }
  }

  function cleanupDictation() {
    releaseDictationMic();
    cancelAnimationFrame(dictRaf);
    dictRaf = 0;
    dictAbort?.abort();
    dictAbort = null;
    if (dictRecorder && dictRecorder.state !== "inactive") {
      try { dictRecorder.stop(); } catch {}
    }
    dictRecorder = null;
    dictChunks = [];
    dictBar?.remove();
    dictBar = null;
    if (input) input.readOnly = false;
    if (composer) delete composer.dataset.dictation;
    if (voiceBtn) voiceBtn.disabled = false;
    dictState = "idle";
  }

  function cancelDictation(restoreFocus = true) {
    if (dictState === "idle") return;
    captureToken++;
    cleanupDictation();
    if (input) {
      input.value = savedDraft;
      shell?.growInput?.();
      onDraftChanged();
    }
    if (restoreFocus) micBtn?.focus();
  }

  async function finishDictation() {
    if (dictState !== "recording" || !dictRecorder) return;
    dictState = "transcribing";
    if (composer) composer.dataset.dictation = "transcribing";
    cancelAnimationFrame(dictRaf);
    dictRaf = 0;
    const wave = dictBar?.querySelector(".dictation-wave");
    if (wave) {
      const span = document.createElement("span");
      span.className = "dictation-transcribing";
      span.textContent = "Transcribing...";
      wave.replaceWith(span);
    }
    const finBtn = dictBar?.querySelector("#dictation-finish");
    if (finBtn) finBtn.disabled = true;

    const recorder = dictRecorder;
    const chunks = dictChunks;
    const mime = recorder?.mimeType || "audio/webm";
    const ac = new AbortController();
    dictAbort = ac;
    const stream = dictStream;
    const blob = await finishRecording(recorder, chunks, mime, () => stopStream(stream));
    if (ac.signal.aborted) return;
    releaseDictationMic();
    try {
      const transcript = await postTranscribe(blob, ac.signal);
      if (ac.signal.aborted) return;
      cleanupDictation();
      if (!transcript) {
        if (input) {
          input.value = savedDraft;
          shell?.growInput?.();
          input.focus();
        }
        showError("Didn't catch that. Try again.");
        return;
      }
      if (input) {
        input.value = savedDraft;
        insertAtCaret(input, transcript, savedCaret.start, savedCaret.end);
        shell?.growInput?.();
        onDraftChanged();
        input.focus();
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      cleanupDictation();
      if (input) {
        input.value = savedDraft;
        shell?.growInput?.();
      }
      showError(mapSpeechError(err, "dictation"));
    }
  }

  async function startDictation(fromKeyboard = false) {
    if (dictState !== "idle") return;
    stopReadAloud();
    if (live.isLive() || window.neyoVoice?.getState?.().open) window.neyoVoice?.close?.();
    showError("");
    savedDraft = input ? input.value : "";
    savedCaret = { start: input?.selectionStart ?? savedDraft.length, end: input?.selectionEnd ?? savedDraft.length };
    const token = ++captureToken;
    dictState = "recording";
    let stream;
    try {
      stream = await requestMic(token, "dictation");
      if (!stream) return;
    } catch (err) {
      if (token !== captureToken) return;
      cleanupDictation();
      showError(mapSpeechError(err, "dictation"));
      return;
    }
    if (token !== captureToken || dictState !== "recording") {
      stopStream(stream);
      return;
    }
    dictStream = stream;
    if (input) input.readOnly = true;
    if (composer) composer.dataset.dictation = "recording";
    if (voiceBtn) voiceBtn.disabled = true;

    dictBar = document.createElement("div");
    dictBar.id = "dictation-bar";
    const wave = document.createElement("div");
    wave.className = "dictation-wave";
    wave.setAttribute("aria-hidden", "true");
    const dots = [];
    for (let i = 0; i < 16; i++) {
      const dot = document.createElement("span");
      dot.className = "dictation-dot";
      wave.appendChild(dot);
      dots.push(dot);
    }
    const cancelBtn = document.createElement("button");
    cancelBtn.id = "dictation-cancel";
    cancelBtn.type = "button";
    cancelBtn.setAttribute("aria-label", "Cancel dictation");
    cancelBtn.innerHTML = X_SVG;
    cancelBtn.addEventListener("click", () => cancelDictation(true));

    const finishBtn = document.createElement("button");
    finishBtn.id = "dictation-finish";
    finishBtn.type = "button";
    finishBtn.setAttribute("aria-label", "Finish dictation");
    finishBtn.innerHTML = CHECK_SVG;
    finishBtn.addEventListener("click", () => finishDictation());

    dictBar.append(wave, cancelBtn, finishBtn);
    if (voiceBtn && right) right.insertBefore(dictBar, voiceBtn);
    if (fromKeyboard) finishBtn.focus();

    dictChunks = [];
    const chunks = dictChunks;
    const mime = preferredMimeType();
    const failRecording = (err) => {
      if (token !== captureToken || dictState === "idle") return;
      cancelDictation(true);
      showError(mapSpeechError(err, "dictation"));
    };
    let size = 0;
    try {
      dictRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      dictRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
          size += e.data.size;
          if (size >= 8 * 1024 * 1024 && token === captureToken) finishDictation();
        }
      };
      dictRecorder.onerror = (e) => failRecording(e.error || new Error("recording_failed"));
      for (const track of stream.getTracks()) track.addEventListener?.("ended", () => {
        if (dictState === "recording" && dictStream === stream) failRecording("DisconnectError");
      });
      dictRecorder.start(200);
    } catch (err) {
      failRecording(err);
      return;
    }

    try {
      const ACtx = window.AudioContext || window.webkitAudioContext;
      if (ACtx && !motionReduced()) {
        dictAudioCtx = new ACtx();
        const src = dictAudioCtx.createMediaStreamSource(stream);
        const analyser = dictAudioCtx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          if (dictState !== "recording") return;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buf.length);
          const level = Math.min(1, rms * 5.5);
          for (let i = 0; i < dots.length; i++) {
            const shape = 0.55 + 0.45 * Math.sin(performance.now() / 140 + i * 0.65);
            const h = Math.max(2, Math.min(12, Math.round(2 + level * 10 * shape)));
            dots[i].style.height = h + "px";
          }
          dictRaf = requestAnimationFrame(tick);
        };
        dictRaf = requestAnimationFrame(tick);
      }
    } catch {}
  }
  live = createLiveVoice({
    flow, requestMic,
    invalidateCapture: () => { captureToken++; },
    nextCapture: () => ++captureToken,
    currentCapture: () => captureToken,
    stopOtherAudio: () => {
      showError("");
      stopReadAloud();
      if (dictState !== 'idle') cancelDictation(false);
    },
  });
  const { startLiveVoice, stopLiveVoice, handleLiveMute } = live;

  function stopAllAudio() {
    captureToken++;
    stopReadAloud();
    if (dictState !== 'idle') cancelDictation(false);
    stopLiveVoice();
    if (window.neyoVoice?.getState?.().open) window.neyoVoice.close(true);
  }

  setVoiceController({
    onStart: () => startLiveVoice(),
    onClose: () => stopLiveVoice(),
    onMute: (muted) => handleLiveMute(muted),
  });

  if (micBtn) {
    micBtn.addEventListener("click", (e) => startDictation(e.detail === 0));
  }

  const hasOpenOverlay = () => Boolean(document.querySelector('#app[data-drawer="open"]')) || [...document.querySelectorAll('#settings-layer, [role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"], dialog[open]')].some((node) => !node.hidden && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && dictState !== "idle" && !hasOpenOverlay()) {
      event.preventDefault();
      event.stopPropagation();
      cancelDictation(true);
    }
  }, true);

  window.addEventListener("pagehide", stopAllAudio);
  window.addEventListener("beforeunload", stopAllAudio);
  const messages = document.querySelector("#messages");
  if (messages) new MutationObserver(() => {
    if (readingArticle && (!readingArticle.isConnected || readingArticle.dataset.editing === "true")) stopReadAloud();
  }).observe(messages, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-editing"] });

  return {
    toggleReadAloud,
    isReadingArticle,
    stopReadAloud,
    stopAll: stopAllAudio,
    cancelDictation,
  };
}
