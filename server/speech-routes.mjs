import { redactValue } from "./redact.mjs";
import { webappConfigured, webappJson } from "./webapp.mjs";

export const MAX_AUDIO_BODY_BYTES = 12 * 1024 * 1024;
const MAX_SPEAK_CHARS = 12000;
const AUDIO_DATA_URL_RE = /^data:(audio\/[a-z0-9.+-]+|video\/webm)(?:;[^,]*)?;base64,[A-Za-z0-9+/=\s]+$/i;

function secretsFor(config) {
  return [config.hermesApiKey, config.hermesWebappToken].filter(Boolean);
}

async function readBoundedJson(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) return { ok: false, status: 413, error: "audio_too_large" };
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return { ok: false, status: 400, error: "invalid_json" };
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, status: 400, error: "invalid_json" };
    return { ok: true, value };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

export async function handleSpeechRoutes(req, res, config, url, helpers) {
  const p = url.pathname;
  if (!p.startsWith("/api/speech/")) return false;
  const { json, readJson } = helpers;
  const secrets = secretsFor(config);

  if (p === "/api/speech/status" && req.method === "GET") {
    if (!webappConfigured(config)) {
      return json(res, 200, { ok: false, available: false, name: "Neyo Voice", error: "speech_unavailable" }), true;
    }
    const r = await webappJson(config, "GET", "/api/audio/voice-config", undefined, 10000);
    if (r.status !== 200 || !r.data) {
      return json(res, 200, { ok: false, available: false, name: "Neyo Voice", error: "speech_unavailable" }), true;
    }
    const summary = (v) => ({ mode: "relay", provider: String(v?.provider || ""), available: v?.available !== false });
    return json(res, 200, redactValue(secrets, {
      ok: true,
      available: true,
      name: "Neyo Voice",
      stt: summary(r.data.stt),
      tts: summary(r.data.tts),
    })), true;
  }

  if (p === "/api/speech/transcribe" && req.method === "POST") {
    if (!webappConfigured(config)) {
      return json(res, 502, { error: "speech_unavailable", message: "Speech service failed. Try again." }), true;
    }
    const body = await readBoundedJson(req, MAX_AUDIO_BODY_BYTES);
    if (!body.ok) {
      const msg = body.status === 413 ? "Audio recording is too large." : "Invalid audio payload.";
      return json(res, body.status, { error: body.error, message: msg }), true;
    }
    const dataUrl = typeof body.value.data_url === "string" ? body.value.data_url.trim() : "";
    const mimeType = typeof body.value.mime_type === "string" ? body.value.mime_type.trim() : "";
    if (!AUDIO_DATA_URL_RE.test(dataUrl)) {
      return json(res, 400, { error: "invalid_audio", message: "Invalid audio payload." }), true;
    }
    const payload = { data_url: dataUrl };
    if (mimeType) payload.mime_type = mimeType.slice(0, 80);
    const up = await webappJson(config, "POST", "/api/audio/transcribe", payload, 60000);
    if (up.unavailable || up.status === 0 || up.status >= 500) {
      return json(res, 502, { error: "speech_unavailable", message: "Speech service failed. Try again." }), true;
    }
    if (up.status !== 200 || !up.data?.ok) {
      const detail = typeof up.data?.detail === "string" ? up.data.detail : "Speech service failed. Try again.";
      return json(res, up.status >= 400 ? up.status : 502, redactValue(secrets, { error: "transcribe_failed", message: detail })), true;
    }
    return json(res, 200, redactValue(secrets, {
      ok: true,
      transcript: String(up.data.transcript || "").trim(),
      provider: String(up.data.provider || ""),
    })), true;
  }

  if (p === "/api/speech/speak" && req.method === "POST") {
    if (!webappConfigured(config)) {
      return json(res, 502, { error: "speech_unavailable", message: "Couldn't read this message aloud." }), true;
    }
    const body = await readJson(req, 64 * 1024);
    if (body.error) return json(res, body.error, { error: "invalid_json", message: "Invalid speech request." }), true;
    const text = typeof body.value.text === "string" ? body.value.text.trim() : "";
    if (!text) return json(res, 400, { error: "empty_text", message: "Text is required." }), true;
    if (text.length > MAX_SPEAK_CHARS) {
      return json(res, 400, { error: "text_too_long", message: "Message is too long to read aloud." }), true;
    }
    const up = await webappJson(config, "POST", "/api/audio/speak", { text }, 45000);
    if (up.unavailable || up.status === 0 || up.status >= 500) {
      return json(res, 502, { error: "speech_unavailable", message: "Couldn't read this message aloud." }), true;
    }
    const dataUrl = typeof up.data?.data_url === "string" ? up.data.data_url.trim() : "";
    if (up.status !== 200 || !up.data?.ok || !AUDIO_DATA_URL_RE.test(dataUrl)) {
      return json(res, 502, { error: "speak_failed", message: "Couldn't read this message aloud." }), true;
    }
    return json(res, 200, redactValue(secrets, {
      ok: true,
      data_url: dataUrl,
      mime_type: String(up.data.mime_type || "audio/wav"),
      provider: String(up.data.provider || ""),
    })), true;
  }

  return false;
}
