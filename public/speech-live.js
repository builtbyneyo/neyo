import { stopStream, preferredMimeType, blobToDataUrl, mapSpeechError, postTranscribe, finishRecording, unlockSharedAudio, stopSharedAudio, speakChunked } from "./speech-common.js";

export function createLiveVoice({ flow, requestMic, invalidateCapture, nextCapture, currentCapture, stopOtherAudio }) {
  // Live voice state
  let liveActive = false;
  let liveMuted = false;
  let liveIgnoringMic = false;
  let liveStream = null;
  let liveAudioCtx = null;
  let liveAnalyser = null;
  let liveRecorder = null;
  let liveChunks = [];
  let liveVadTimer = 0;
  let liveAbort = null;
  let liveRunToken = 0;
  let activeAudio = null;

  // ---- Live Voice ----
  function releaseLiveResources() {
    clearInterval(liveVadTimer);
    liveVadTimer = 0;
    liveAbort?.abort();
    liveAbort = null;
    if (liveRecorder && liveRecorder.state !== "inactive") {
      try { liveRecorder.stop(); } catch {}
    }
    liveRecorder = null;
    liveChunks = [];
    stopSharedAudio();
    activeAudio = null;
    stopStream(liveStream);
    liveStream = null;
    if (liveAudioCtx) {
      try { liveAudioCtx.close().catch(() => {}); } catch {}
      liveAudioCtx = null;
      liveAnalyser = null;
    }
  }

  function failLive(err) {
    liveActive = false;
    liveRunToken++;
    invalidateCapture();
    releaseLiveResources();
    window.neyoVoice?.setState({ status: "error", message: mapSpeechError(err, "voice") });
  }

  function stopLiveVoice() {
    if (!liveActive) { releaseLiveResources(); return; }
    liveActive = false;
    liveMuted = false;
    liveIgnoringMic = false;
    liveRunToken++;
    invalidateCapture();
    releaseLiveResources();
  }

  function discardRecorder() {
    clearInterval(liveVadTimer);
    liveVadTimer = 0;
    const rec = liveRecorder;
    liveRecorder = null;
    if (rec) {
      rec.ondataavailable = null;
      rec.onerror = null;
      try { if (rec.state !== "inactive") rec.stop(); } catch {}
    }
    liveChunks = [];
  }

  function startUtteranceLoop(token) {
    if (!liveActive || token !== liveRunToken || !liveStream) return;
    try { recordUtterance(token); } catch (err) { failLive(err); }
  }

  function recordUtterance(token) {
    window.neyoVoice?.setState({ status: "listening" });
    liveIgnoringMic = false;
    liveChunks = [];
    const chunks = liveChunks;
    const mime = preferredMimeType();
    const rec = mime ? new MediaRecorder(liveStream, { mimeType: mime }) : new MediaRecorder(liveStream);
    liveRecorder = rec;
    rec.ondataavailable = (e) => {
      if (!liveMuted && e.data && e.data.size > 0) chunks.push(e.data);
    };
    rec.onerror = (e) => { if (liveActive && token === liveRunToken && liveRecorder === rec) failLive(e.error || "DisconnectError"); };
    rec.start(200);

    const startedAt = Date.now();
    let sawSpeech = false;
    let speechStartedAt = 0;
    let lastSpeechAt = 0;
    const buf = liveAnalyser ? new Uint8Array(liveAnalyser.frequencyBinCount) : null;

    clearInterval(liveVadTimer);
    liveVadTimer = setInterval(async () => {
      if (!liveActive || token !== liveRunToken) {
        clearInterval(liveVadTimer);
        return;
      }
      if (liveIgnoringMic) return;
      if (!sawSpeech && Date.now() - startedAt >= 30000) {
        discardRecorder();
        startUtteranceLoop(token);
        return;
      }
      if (liveMuted) return;
      let rms = 0;
      if (liveAnalyser && buf) {
        liveAnalyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        rms = Math.sqrt(sum / buf.length);
      }
      const now = Date.now();
      if (rms > 0.015) {
        if (!sawSpeech) speechStartedAt = now;
        sawSpeech = true;
        lastSpeechAt = now;
      }
      const quietEnough = sawSpeech && now - lastSpeechAt >= 850;
      const maxWindow = sawSpeech && now - speechStartedAt >= 60000;
      if (!quietEnough && !maxWindow) return;

      clearInterval(liveVadTimer);
      liveVadTimer = 0;
      await handleLiveUtterance(token, rec, mime);
    }, 100);
  }

  async function handleLiveUtterance(token, rec, mime) {
    if (!liveActive || token !== liveRunToken) return;
    liveIgnoringMic = true;
    const chunks = liveChunks;
    const blob = await new Promise((resolve) => {
      if (!rec || rec.state === "inactive") {
        resolve(new Blob(chunks, { type: mime || "audio/webm" }));
        return;
      }
      rec.addEventListener("stop", () => resolve(new Blob(chunks, { type: mime || "audio/webm" })), { once: true });
      try { rec.stop(); } catch { resolve(new Blob(chunks, { type: mime || "audio/webm" })); }
    });
    if (!liveActive || token !== liveRunToken) return;
    if (!blob.size) {
      startUtteranceLoop(token);
      return;
    }

    window.neyoVoice?.setState({ status: "thinking" });
    const ac = new AbortController();
    liveAbort = ac;
    let transcript = "";
    try {
      transcript = await postTranscribe(blob, ac.signal);
    } catch (err) {
      if (ac.signal.aborted || !liveActive || token !== liveRunToken) return;
      releaseLiveResources();
      liveActive = false;
      window.neyoVoice?.setState({ status: "error", message: mapSpeechError(err, "voice") });
      return;
    }
    if (!liveActive || token !== liveRunToken) return;
    if (!transcript) {
      startUtteranceLoop(token);
      return;
    }
    window.neyoVoice?.setState({ status: "thinking", transcript });

    let turnResult;
    try { turnResult = await flow?.sendSpoken?.(transcript); } catch { turnResult = null; }
    if (!liveActive || token !== liveRunToken) return;
    if (!turnResult?.ok) {
      releaseLiveResources();
      liveActive = false;
      window.neyoVoice?.setState({ status: "error", message: mapSpeechError("DisconnectError", "voice") });
      return;
    }

    const replyText = String(turnResult.replyText || "").trim();
    if (!replyText) {
      startUtteranceLoop(token);
      return;
    }

    try {
      await speakChunked(replyText, ac.signal, () => window.neyoVoice?.setState({ status: "speaking" }));
    } catch (err) {
      if (ac.signal.aborted || !liveActive || token !== liveRunToken) return;
      releaseLiveResources();
      liveActive = false;
      window.neyoVoice?.setState({ status: "error", message: mapSpeechError(err, "voice") });
      return;
    }
    if (liveActive && token === liveRunToken) startUtteranceLoop(token);
  }

  async function startLiveVoice() {
    if (liveActive) stopLiveVoice();
    releaseLiveResources();
    stopOtherAudio();
    const token = nextCapture();
    const runToken = ++liveRunToken;
    liveActive = true;
    liveMuted = false;
    liveIgnoringMic = false;
    unlockSharedAudio();
    const ACtx = window.AudioContext || window.webkitAudioContext;
    if (ACtx) {
      try { liveAudioCtx = new ACtx(); if (liveAudioCtx.state === "suspended") liveAudioCtx.resume().catch(() => {}); } catch {}
    }
    window.neyoVoice?.open({ status: "connecting" });

    let stream;
    try {
      stream = await requestMic(token, "voice");
      if (!stream) return;
    } catch (err) {
      if (token !== currentCapture() || runToken !== liveRunToken) return;
      failLive(err);
      return;
    }
    if (!liveActive || token !== currentCapture() || runToken !== liveRunToken) {
      stopStream(stream);
      return;
    }
    liveStream = stream;
    try {
      for (const track of stream.getAudioTracks()) {
        track.enabled = !liveMuted;
        track.addEventListener?.("ended", () => {
          if (liveActive && liveStream === stream) failLive("DisconnectError");
        });
      }
      const ACtx2 = window.AudioContext || window.webkitAudioContext;
      if (!liveAudioCtx) {
        if (!ACtx2) throw new Error("audio_unavailable");
        liveAudioCtx = new ACtx2();
      }
      const src = liveAudioCtx.createMediaStreamSource(stream);
      liveAnalyser = liveAudioCtx.createAnalyser();
      liveAnalyser.fftSize = 256;
      src.connect(liveAnalyser);
      if (liveAudioCtx.state === "suspended") await liveAudioCtx.resume();
    } catch (err) {
      if (liveActive && runToken === liveRunToken) failLive(err);
      return;
    }
    startUtteranceLoop(runToken);
  }

  function handleLiveMute(muted) {
    liveMuted = Boolean(muted);
    if (liveStream) {
      for (const track of liveStream.getAudioTracks()) {
        track.enabled = !liveMuted;
      }
    }
    if (liveActive && liveStream && !liveIgnoringMic && liveRecorder) {
      discardRecorder();
      startUtteranceLoop(liveRunToken);
    }
  }
  return { startLiveVoice, stopLiveVoice, handleLiveMute, isLive: () => liveActive };
}
