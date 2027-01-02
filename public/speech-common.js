export const X_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
export const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6.5"/></svg>';
export const STOP_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor"/></svg>';
const SILENT_WAV = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
let sharedEl = null;
let _audioUnlocked = false;

export function sharedAudio() {
  if (!sharedEl) sharedEl = new Audio();
  return sharedEl;
}

export function unlockSharedAudio() {
  const audio = sharedAudio();
  if (_audioUnlocked) return audio;
  _audioUnlocked = true;
  try {
    audio.muted = true;
    audio.src = SILENT_WAV;
    const p = audio.play();
    const done = () => {
      try {
        if (audio.src === SILENT_WAV) {
          audio.pause();
          audio.removeAttribute?.("src");
        }
        audio.muted = false;
      } catch {}
    };
    if (p && typeof p.then === "function") p.then(done, done);
    else done();
  } catch {
    try { audio.muted = false; } catch {}
  }
  return audio;
}

export function stopSharedAudio() {
  if (!sharedEl) return;
  try {
    sharedEl.onended = null;
    sharedEl.onerror = null;
    sharedEl.onplaying = null;
    sharedEl.pause();
    sharedEl.removeAttribute?.("src");
    sharedEl.load?.();
  } catch {}
}

export function mapSpeechError(err, kind = "voice") {
  const name = typeof err === "string" ? err : err?.code || err?.name || "";
  if (name === "playback_failed") {
    return kind === "read_aloud" ? "Couldn't read this message aloud." : "Speech playback failed. Try again.";
  }
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is blocked. Allow it in your browser settings and try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone found. Connect a microphone and try again.";
  }
  if (name === "InsecureContextError") {
    return "Microphone access requires HTTPS or localhost.";
  }
  if (name === "NotReadableError") {
    return "Your microphone is in use by another app.";
  }
  if (name === "DisconnectError") {
    return "Voice connection lost.";
  }
  return kind === "read_aloud" ? "Couldn't read this message aloud." : "Speech service failed. Try again.";
}

export function stopStream(stream) {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch {}
    }
  } catch {}
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}

export function preferredMimeType() {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

export async function postTranscribe(blob, signal) {
  const dataUrl = await blobToDataUrl(blob);
  const res = await fetch("/api/speech/transcribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data_url: dataUrl, mime_type: blob.type || "audio/webm" }),
    signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    const err = new Error(data?.message || "Speech service failed. Try again.");
    err.code = data?.error || "transcribe_failed";
    throw err;
  }
  return String(data.transcript || "").trim();
}

export async function postSpeak(text, signal) {
  const res = await fetch("/api/speech/speak", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    signal,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok || !data.data_url) {
    const err = new Error(data?.message || "Couldn't read this message aloud.");
    err.code = data?.error || "speak_failed";
    throw err;
  }
  return data.data_url;
}

export function stripMarkdownForSpeech(raw) {
  let s = String(raw || "");
  s = s.replace(/\x60\x60\x60[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\x60\x60\x60/g, (_, code) => " " + code.trim() + " ");
  s = s.replace(/\x60([^\x60]+)\x60/g, "$1");
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  s = s.replace(/^\s{0,3}>\s?/gm, "");
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  s = s.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
  s = s.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
  s = s.replace(/(^|[^\w*])([*_])(?=\S)(.+?)(?<=\S)\2(?![\w*])/g, "$1$3");
  return s.replace(/\s+/g, " ").trim();
}

export function splitSpeechChunks(text, maxLen = 600) {
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let cur = "";
  const flush = () => { if (cur) { chunks.push(cur); cur = ""; } };
  for (const part of sentences) {
    let seg = part.trim();
    if (!seg) continue;
    while (seg.length > maxLen) {
      flush();
      let cut = seg.lastIndexOf(" ", maxLen);
      if (cut < Math.floor(maxLen / 2)) cut = maxLen;
      chunks.push(seg.slice(0, cut).trim());
      seg = seg.slice(cut).trim();
    }
    if (!cur) cur = seg;
    else if (cur.length + 1 + seg.length <= maxLen) cur += " " + seg;
    else { flush(); cur = seg; }
  }
  flush();
  return chunks;
}

export function playAudio(audio, signal, onPlaying) {
  return new Promise((resolve, reject) => {
    const fail = () => {
      const err = new Error("playback_failed");
      err.code = "playback_failed";
      return err;
    };
    const done = (error) => {
      signal.removeEventListener("abort", abort);
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      if (error) reject(error); else resolve();
    };
    const abort = () => { stopSharedAudio(); done(); };
    if (signal.aborted) return done();
    signal.addEventListener("abort", abort, { once: true });
    audio.muted = false;
    audio.onended = () => done();
    audio.onerror = () => done(fail());
    audio.onplaying = () => { if (!signal.aborted) onPlaying?.(); };
    try {
      const p = audio.play();
      if (p && typeof p.catch === "function") p.catch(() => done(fail()));
    } catch { done(fail()); }
  });
}

export async function speakChunked(text, signal, onPlaying) {
  const chunks = splitSpeechChunks(text, 600);
  if (!chunks.length) return;
  const audio = sharedAudio();
  let nextFetch = postSpeak(chunks[0], signal);
  for (let i = 0; i < chunks.length; i++) {
    const dataUrl = await nextFetch;
    if (signal.aborted) return;
    nextFetch = i + 1 < chunks.length ? postSpeak(chunks[i + 1], signal) : null;
    if (nextFetch) nextFetch.catch(() => {});
    audio.src = dataUrl;
    await playAudio(audio, signal, i === 0 ? onPlaying : undefined);
    if (signal.aborted) return;
  }
}

export function finishRecording(recorder, chunks, mime, release = () => {}) {
  return new Promise((resolve) => {
    let timer;
    const done = () => { clearTimeout(timer); resolve(new Blob(chunks, { type: mime || "audio/webm" })); };
    try {
      if (!recorder || recorder.state === "inactive") { release(); done(); return; }
      timer = setTimeout(done, 2000);
      recorder.addEventListener("stop", done, { once: true });
      recorder.stop();
      release();
    } catch {
      release();
      done();
    }
  });
}

export function insertAtCaret(input, text, start, end) {
  const cur = input.value;
  const s = Math.max(0, Math.min(start ?? cur.length, cur.length));
  const e = Math.max(s, Math.min(end ?? s, cur.length));
  const before = cur.slice(0, s);
  const after = cur.slice(e);
  const needLead = before.length > 0 && !/\s$/.test(before);
  const needTrail = after.length > 0 && !/^\s/.test(after);
  const piece = (needLead ? " " : "") + text + (needTrail ? " " : "");
  input.value = before + piece + after;
  const pos = (before + piece).length;
  input.setSelectionRange(pos, pos);
}
