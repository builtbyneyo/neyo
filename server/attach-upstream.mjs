import { readWebappToken } from "./webapp.mjs";
import { currentProfile } from "./profile-scope.mjs";

export async function uploadToHermesWebapp(config, name, mime, buf) {
  const token = readWebappToken(config);
  if (!config.hermesWebappUrl || !token) return { ok: false, unconfigured: true };
  try {
    const form = new FormData();
    form.append("file", new Blob([buf], { type: mime }), name);
    const res = await fetch(config.hermesWebappUrl + "/api/chat/file-upload" + (currentProfile() !== "default" ? "?profile=" + encodeURIComponent(currentProfile()) : ""), {
      method: "POST",
      headers: { "X-Hermes-Session-Token": token },
      body: form,
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (!res.ok || !data?.ok || typeof data.path !== "string") {
      return { ok: false, status: res.status, message: data?.detail || "Hermes rejected the uploaded file." };
    }
    return { ok: true, stagedPath: data.path, stagedUpload: data.staged_upload || null };
  } catch {
    return { ok: false, status: 502, message: "Could not upload file to Hermes." };
  }
}
