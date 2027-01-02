import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createNeyoServer } from "../server/index.mjs";

const hermesUrl = process.env.P4_HERMES_URL || "";
const webappUrl = process.env.P4_WEBAPP_URL || "";
const hermesHome = process.env.P4_HERMES_HOME || "";
const keyFile = process.env.P4_HERMES_KEY_FILE || "";
const skip = !hermesUrl || !keyFile || !webappUrl || !hermesHome || hermesUrl.includes(":8642");

test("P4-R11 P4-C048 real Hermes synthesizes local Piper speech and transcribes two spoken turns", { skip, timeout: 240000 }, async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-voice-real-"));
  const raw = readFileSync(keyFile, "utf8");
  const match = raw.match(/^API_SERVER_KEY=(.+)$/m);
  const key = (match ? match[1] : raw).trim();
  const headers = { "Content-Type": "application/json" };
  const app = createNeyoServer({ hermesBaseUrl: hermesUrl, hermesApiKey: key, hermesWebappUrl: webappUrl, hermesHome, dataDir });
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + app.address().port;
  let sid = "";
  t.after(async () => {
    if (sid) await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid), { method: "DELETE" }).catch(() => {});
    app.closeAllConnections?.();
    await new Promise((r) => app.close(r));
    rmSync(dataDir, { recursive: true, force: true });
  });
  const post = async (route, body) => {
    const r = await fetch(base + route, { method: "POST", headers, body: JSON.stringify(body) });
    return r;
  };
  const synthesize = async (text) => {
    const r = await post("/api/speech/speak", { text });
    const data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data).slice(0, 500));
    assert.equal(data.provider, "local_piper");
    const audio = Buffer.from(data.data_url.split(",")[1], "base64");
    assert.ok(audio.length > 1000, "synthesis returns audible audio data");
    return data;
  };
  const transcribe = async (speech) => {
    const r = await post("/api/speech/transcribe", { data_url: speech.data_url, mime_type: speech.mime_type });
    const data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data).slice(0, 500));
    assert.equal(data.provider, "local_whisper");
    return data.transcript;
  };

  const status = await fetch(base + "/api/speech/status").then((r) => r.json());
  assert.equal(status.available, true);
  assert.equal(status.name, "Neyo Voice");

  for (const [phrase, expected] of [
    ["Please say the word apple. Do not use any tools.", /apple/i],
    ["Please say the word orange. Do not use any tools.", /orange/i],
  ]) {
    const transcript = await transcribe(await synthesize(phrase));
    assert.match(transcript, expected);
    const r = await post("/api/chat", { turnId: "voice_" + randomUUID().replaceAll("-", ""), sessionId: sid || undefined, message: transcript });
    assert.equal(r.status, 200);
    const stream = await r.text();
    for (const line of stream.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const data = JSON.parse(line.slice(5));
        if (!sid && data.sessionId) sid = data.sessionId;
      } catch {}
    }
    assert.ok(sid, "spoken turn creates a chat");
    const stored = await fetch(hermesUrl + "/api/sessions/" + encodeURIComponent(sid) + "/messages?order=oldest", {
      headers: { Authorization: "Bearer " + key },
    }).then((x) => x.json());
    const rows = stored.data || stored.messages || [];
    const user = rows.filter((m) => m.role === "user").at(-1);
    assert.equal(user?.content, transcript);
    const assistant = rows.filter((m) => m.role === "assistant" && typeof m.content === "string" && m.content.trim()).at(-1);
    assert.ok(assistant, stream.slice(-1000));
    assert.match(assistant.content, expected);
    const replyTranscript = await transcribe(await synthesize(assistant.content));
    assert.match(replyTranscript, expected);
  }

  const exported = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid) + "/export").then((r) => r.text());
  assert.match(exported, /apple/i);
  assert.equal(exported.includes(key), false);
  assert.doesNotMatch(exported, /data:audio/);
});
