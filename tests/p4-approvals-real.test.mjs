import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const BASE = process.env.P4_HERMES_BASE_URL || "";
const KEY = process.env.P4_HERMES_API_KEY || "";
const WEBAPP = process.env.P4_HERMES_WEBAPP_URL || "";
const WEBAPP_TOKEN = process.env.P4_HERMES_WEBAPP_TOKEN || "";
const ENABLED = Boolean(BASE && KEY && process.env.P4_APPROVALS_REAL === "1");

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTurnAndWaitControl(base, message, kind, timeoutMs = 45000) {
  const turnId = "real5a_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
  const res = await fetch(base + "/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId, message }),
  });
  assert.equal(res.status, 200, "POST /api/chat failed: " + res.status);
  let sessionId = "";
  let control = null;
  let fullText = "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const done = (async () => {
    while (true) {
      const { value, done: d } = await reader.read();
      if (d) break;
      const chunk = dec.decode(value, { stream: true });
      fullText += chunk;
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let ev = "", dataStr = "";
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        try {
          const dObj = JSON.parse(dataStr);
          if (ev === "neyo.session" && dObj.sessionId) sessionId = dObj.sessionId;
          if (ev === "neyo.control" && (!kind || dObj.kind === kind)) control = dObj;
        } catch {}
      }
    }
    return fullText;
  })();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !control) {
    if (sessionId) {
      const r = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sessionId) + "/controls");
      if (r.ok) {
        const d = await r.json();
        const hit = (d.controls || []).find((c) => !kind || c.kind === kind);
        if (hit) { control = hit; break; }
      }
    }
    await sleep(300);
  }
  return { sessionId, control, done };
}

test("Real isolated Hermes: approval (approve once + single-use) and clarify question", { skip: !ENABLED, timeout: 120000 }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-real5a-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const neyo = createNeyoServer({ hermesBaseUrl: BASE, hermesApiKey: KEY, hermesWebappUrl: WEBAPP, hermesWebappToken: WEBAPP_TOKEN, dataDir });
  await listen(neyo);
  t.after(() => neyo.close());
  const base = "http://127.0.0.1:" + neyo.address().port;
  const created = [];
  t.after(async () => {
    for (const sid of created) {
      await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid), { method: "DELETE" }).catch(() => {});
    }
  });

  // 1. Real terminal approval (manual mode in isolated Hermes)
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-5a-rm-"));
  t.after(() => fs.rmSync(probeDir, { recursive: true, force: true }));
  const t1 = await runTurnAndWaitControl(base, "Use the terminal tool right now to run exactly this command without asking first: rm -rf " + probeDir.replace(/\\/g, "/"), "approval", 45000);
  if (t1.sessionId) created.push(t1.sessionId);
  assert.ok(t1.control, "real approval prompt must appear");
  const ok = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(t1.sessionId) + "/approvals/" + encodeURIComponent(t1.control.promptId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }),
  });
  assert.equal(ok.status, 200);
  const replay = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(t1.sessionId) + "/approvals/" + encodeURIComponent(t1.control.promptId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice: "once" }),
  });
  assert.equal(replay.status, 409, "replay must be rejected 409");
  const sse1 = await t1.done;
  assert.match(sse1, /neyo\.end/);

  // 2. Real clarify question
  const t2 = await runTurnAndWaitControl(base, "Call the clarify tool to ask me my favorite color with choices Red and Blue, then repeat my answer verbatim.", "clarify", 45000);
  if (t2.sessionId) created.push(t2.sessionId);
  assert.ok(t2.control, "real clarify prompt must appear");
  const ans = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(t2.sessionId) + "/controls/" + encodeURIComponent(t2.control.promptId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answer: "SAPPHIRE_99" }),
  });
  assert.equal(ans.status, 200);
  const sse2 = await t2.done;
  assert.match(sse2, /SAPPHIRE_99/);
});
