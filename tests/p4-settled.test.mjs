import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTurnStore } from "../server/turns.mjs";
import { settleControl, ensureControls } from "../server/agent-controls.mjs";
import { attachSettledPersistence, forgetSettledSessions } from "../server/settled-store.mjs";

test("settled controls persist server-side without typed clarify answers and are deleted with the chat", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-settled-"));
  const config = { dataDir };
  const store = createTurnStore();
  attachSettledPersistence(store, config);
  const cs = ensureControls(store, config);
  cs.pending.set("s1::p1", { promptId: "p1", sessionId: "s1", kind: "clarify", question: "Name?" });
  settleControl(store, "s1", "p1", "Answered: CANARY_FAKE_SECRET_ANSWER_8834");
  const file = path.join(dataDir, "neyo-settled-controls.json");
  const saved = fs.readFileSync(file, "utf8");
  assert.equal(saved.includes("CANARY_FAKE_SECRET_ANSWER_8834"), false);
  assert.match(saved, /"label":"Answered"/);

  const restarted = createTurnStore();
  attachSettledPersistence(restarted, config);
  const again = ensureControls(restarted, config);
  assert.equal(again.settled.get("s1::p1")?.label, "Answered");

  forgetSettledSessions(restarted, ["s1"]);
  const after = fs.readFileSync(file, "utf8");
  assert.equal(after.includes("s1"), false);
  fs.rmSync(dataDir, { recursive: true, force: true });
});
