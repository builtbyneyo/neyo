import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAttachmentStore, MAX_PENDING_PER_CLIENT } from "../server/attachments.mjs";

test("Pending upload cap is separate for each client", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "neyo-cap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createAttachmentStore(dir);
  const upload = (client) => store.stage({}, { scope: "api_main", filename: "a.txt", mime: "text/plain", bytes: Buffer.from("hello"), client });
  const first = await upload("client_a");
  assert.equal(first.status, 201);
  const file = path.join(dir, "attachments", "index.json");
  const index = JSON.parse(readFileSync(file, "utf8"));
  const record = index[first.attachment.id];
  for (let i = 1; i < MAX_PENDING_PER_CLIENT; i++) {
    const id = "att_" + i.toString(16).padStart(24, "0");
    index[id] = { ...record, id };
  }
  writeFileSync(file, JSON.stringify(index));
  const blocked = await upload("client_a");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.error, "pending_upload_limit");
  assert.equal((await upload("client_b")).status, 201);
  assert.equal(store.removeOne(first.attachment.id, "api_main").status, 200);
  assert.equal((await upload("client_a")).status, 201);
});
