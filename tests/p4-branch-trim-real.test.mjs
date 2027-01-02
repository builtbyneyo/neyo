import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNeyoServer } from "../server/index.mjs";

const hermesUrl = process.env.P4_HERMES_URL || "";
const webappUrl = process.env.P4_WEBAPP_URL || "";
const hermesHome = process.env.P4_HERMES_HOME || "";
const keyFile = process.env.P4_HERMES_KEY_FILE || "";
const json = { "Content-Type": "application/json" };

function readKey() {
  if (!keyFile) return "";
  const raw = readFileSync(keyFile, "utf8");
  const m = raw.match(/^API_SERVER_KEY=(.+)$/m);
  return (m ? m[1] : raw).trim();
}

function rowsOf(data) {
  const arr = Array.isArray(data?.data) ? data.data : Array.isArray(data?.messages) ? data.messages : [];
  return arr.filter((r) => r && (r.role === "user" || r.role === "assistant"));
}

const skip = !hermesUrl || !keyFile || !webappUrl || !hermesHome || hermesUrl.includes(":8642");

test("P4-C005 real Hermes branch from earlier message stores exact trimmed history and stays continuable", { skip, timeout: 180000 }, async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "neyo-branch-real-"));
  const app = createNeyoServer({
    hermesBaseUrl: hermesUrl,
    hermesApiKey: readKey(),
    hermesWebappUrl: webappUrl,
    hermesHome,
    dataDir,
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + app.address().port;
  const created = [];
  t.after(async () => {
    for (const id of created) {
      await fetch(base + "/api/chat/sessions/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
    }
    await new Promise((resolve) => app.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });

  const made = await fetch(base + "/api/chat/sessions", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ title: "Trim Branch Real " + Date.now() }),
  }).then((r) => r.json());
  const sid = made.session?.id || made.session_id;
  assert.ok(sid);
  created.push(sid);

  for (const [n, text] of [["1", "Reply with only: ALPHA"], ["2", "Reply with only: BETA"]]) {
    const r = await fetch(base + "/api/chat", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ turnId: "trim_src_" + n + "_" + Date.now(), sessionId: sid, message: text }),
    });
    assert.equal(r.status, 200);
    await r.text();
  }

  const srcMsgs = rowsOf(await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(sid) + "/messages?order=oldest").then((r) => r.json()));
  assert.equal(srcMsgs.length, 4, "source has 2 turns (4 visible rows)");
  const cutId = srcMsgs[1].id;

  const brRes = await fetch(base + "/api/chat/sessions/" + encodeURIComponent(sid) + "/branch", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ messageId: cutId }),
  });
  const br = await brRes.json();
  assert.equal(brRes.status, 201, JSON.stringify(br));
  assert.equal(br.trimmed, true);
  const bid = br.session_id;
  assert.ok(bid && bid !== sid);
  created.push(bid);

  const branchBefore = rowsOf(await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(bid) + "/messages?order=oldest").then((r) => r.json()));
  assert.equal(branchBefore.length, 2, "stored branch history trimmed to exact 2 rows: " + JSON.stringify(branchBefore.map((m) => [m.role, m.content])));
  assert.match(String(branchBefore[0].content), /ALPHA/);
  assert.equal(branchBefore.some((m) => /BETA/.test(String(m.content))), false);

  const cont = await fetch(base + "/api/chat", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ turnId: "trim_cont_" + Date.now(), sessionId: bid, message: "Reply with only: GAMMA" }),
  });
  assert.equal(cont.status, 200);
  await cont.text();

  const branchAfter = rowsOf(await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(bid) + "/messages?order=oldest").then((r) => r.json()));
  assert.equal(branchAfter.length, 4, "continued branch has 4 rows: " + JSON.stringify(branchAfter.map((m) => [m.role, m.content])));
  assert.match(String(branchAfter[0].content), /ALPHA/);
  assert.match(String(branchAfter[2].content), /GAMMA/);
  assert.equal(branchAfter.some((m) => /BETA/.test(String(m.content))), false);

  const srcAfter = rowsOf(await fetch(base + "/hermes/api/sessions/" + encodeURIComponent(sid) + "/messages?order=oldest").then((r) => r.json()));
  assert.equal(srcAfter.length, 4, "source chat untouched");
});
