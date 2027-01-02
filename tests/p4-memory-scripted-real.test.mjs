import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setupBots, until, ENABLED, J } from "./bots-real-harness.mjs";

test("real Hermes scripted 5b: populated memory and pending writes", { skip: !ENABLED, timeout: 180000 }, async (t) => {
  const h = await setupBots(t, "m");
  const { A, B, suffix } = h;
  const both = (p) => [h.stored(p, "memory"), h.stored(p, "user")];
  const idx = (kind) => kind === "user" ? 1 : 0;

  await t.test("P4-R27 populated agent and user memory can be viewed and edited and persist after reload", async () => {
    await h.openBot(A);
    await h.openMemory(A);
    const initial = await h.memoryUi();
    assert.deepEqual(initial, [
      { title: "Agent memory", items: h.stored(A, "memory") },
      { title: "User memory", items: h.stored(A, "user") },
    ]);
    assert.deepEqual(initial.map((g) => g.items.length), [2, 2]);
    for (const [kind, value] of [["memory", "Agent A keeps the green notebook."], ["user", "User A prefers afternoon meetings."]]) {
      const other = kind === "user" ? "memory" : "user";
      const untouched = h.stored(A, other);
      await h.ev("document.querySelectorAll('.memory-group')[" + idx(kind) + "].querySelector('.memory-actions button').click()");
      await h.setValue(".memory-edit-field", value);
      await h.ev("[...document.querySelector('.memory-edit-field').nextElementSibling.querySelectorAll('button')].find(b=>b.textContent==='Save').click()");
      await until(async () => !(await h.ev("Boolean(document.querySelector('.memory-edit-field'))")) && (await h.memoryUi())[idx(kind)]?.items.includes(value), "saved " + value);
      assert.equal(h.stored(A, kind)[0], value);
      assert.deepEqual(h.stored(A, other), untouched);
    }
    await h.reload();
    await h.openBot(A);
    await h.openMemory(A);
    assert.deepEqual((await h.memoryUi()).map((g) => g.items), both(A));
    await h.closeSettings();
  });

  await t.test("P4-C056 confirmed deletion changes only the selected memory entry and bot", async () => {
    await h.openBot(A);
    await h.openMemory(A);
    for (const kind of ["memory", "user"]) {
      const other = kind === "user" ? "memory" : "user";
      const untouched = h.stored(A, other);
      await h.ev("document.querySelectorAll('.memory-group')[" + idx(kind) + "].querySelectorAll('.memory-actions')[1].querySelector('.danger-btn').click()");
      await until(() => h.ev("!document.querySelector('#chat-dialog-backdrop').hidden"), "delete confirmation");
      assert.equal(await h.text("#chat-dialog-title"), "Delete memory?");
      await h.click("#chat-dialog-confirm");
      await until(() => h.stored(A, kind).length === 1, "deleted " + kind);
      assert.deepEqual(h.stored(A, other), untouched);
      await until(async () => (await h.memoryUi())[idx(kind)]?.items.length === 1, "entry removed from UI");
    }
    await h.reload();
    await h.openBot(A);
    await h.openMemory(A);
    assert.deepEqual((await h.memoryUi()).map((g) => g.items), both(A));
    await h.closeSettings();
    await h.openBot(B);
    await h.openMemory(B);
    assert.deepEqual((await h.memoryUi()).map((g) => g.items), [["Agent B private orange marker."], ["User B private violet marker."]]);
    await h.closeSettings();
  });

  await t.test("P4-C057 Hermes pending writes are approved and discarded from chat and settings", async () => {
    for (const m of ["memory_APPROVE_one", "user_DISCARD_two", "user_SETTINGS_three", "memory_REJECT_four"]) await h.chat(A, "MEM5B_" + m + suffix);
    const items = await h.pending(A);
    assert.equal(items.length, 4, J({ items, history: (await h.history(A)).slice(-8).map((m) => [m.role, m.content]) }));
    const find = (word) => {
      const item = items.find((i) => J(i).includes("Memory " + word + " "));
      assert.ok(item, word);
      return String(item.id);
    };
    const ids = { APPROVE: find("APPROVE"), DISCARD: find("DISCARD"), SETTINGS: find("SETTINGS"), REJECT: find("REJECT") };
    assert.ok(!h.stored(A, "memory").includes("Memory APPROVE one" + suffix));
    if (process.env.P4_FIXTURE_FILE) {
      const graph = (await h.dash("GET", "/api/learning/graph?profile=" + A)).data;
      fs.writeFileSync(process.env.P4_FIXTURE_FILE, J({
        pending: (await h.dash("GET", "/api/memory/pending?profile=" + A)).data,
        nodes: (graph.nodes || []).filter((n) => n.kind === "memory"),
        memory: graph.memory || [],
      }, null, 2));
    }
    await h.openBot(A);
    await until(() => h.ev("document.querySelectorAll('#messages .memory-write-card[data-state=pending]').length === 4"), "four pending cards");
    const card = (id) => '#messages .memory-write-card[data-pending-id="' + id + '"]';
    assert.equal(await h.text(card(ids.APPROVE) + " .agent-card-desc"), "Memory APPROVE one" + suffix);
    await h.ev("document.querySelector(" + J(card(ids.APPROVE)) + ").scrollIntoView({block:'center'})");
    await h.viewport(1920, 1072, "dark");
    await h.capture("5b-chat-pending-desktop");
    await h.viewport(390, 844, "dark");
    await h.ev("document.querySelector(" + J(card(ids.APPROVE)) + ").scrollIntoView({block:'center'})");
    await h.capture("5b-chat-pending-mobile");
    await h.viewport(1920, 1072, "dark");

    await h.clickText(card(ids.APPROVE), "Approve");
    await until(() => h.stored(A, "memory").includes("Memory APPROVE one" + suffix), "approved write stored");
    await until(() => h.ev("document.querySelector(" + J(card(ids.APPROVE)) + ")?.dataset.state === 'settled'"), "approved card settled");
    assert.equal(await h.text(card(ids.APPROVE) + " .agent-card-status"), "Saved to memory");
    await h.clickText(card(ids.DISCARD), "Discard");
    await until(async () => !(await h.pending(A)).some((i) => String(i.id) === ids.DISCARD), "discarded write removed");
    assert.ok(!h.stored(A, "user").includes("Memory DISCARD two" + suffix));

    await h.openMemory(A);
    assert.equal(await h.ev("document.querySelectorAll('.memory-pending-item').length"), 2);
    assert.doesNotMatch(await h.text(".memory-pending"), /Memory APPROVE|Memory DISCARD/);
    await h.viewport(1920, 1072, "light");
    await h.capture("5b-memory-desktop");
    await h.viewport(390, 844, "light");
    await until(() => h.ev("document.querySelector('#settings-layer .settings-title')?.textContent === 'Memory' && document.querySelectorAll('.memory-pending-item').length === 2"), "mobile memory remains after resize");
    await h.capture("5b-memory-mobile");
    await h.viewport(1920, 1072, "dark");
    await until(() => h.ev("document.querySelector('.settings-content .settings-heading')?.textContent === 'Memory' && document.querySelectorAll('.memory-pending-item').length === 2"), "desktop memory remains after resize");
    for (const [word, action] of [["SETTINGS", "Approve"], ["REJECT", "Discard"]]) {
      await until(async () => {
        const exists = (await h.pending(A)).some((i) => String(i.id) === ids[word]);
        return !exists || h.ev("[...document.querySelectorAll('.memory-pending-item button')].some(b=>!b.disabled)");
      }, "pending settings row");
      const ok = await h.ev("(() => { const row=[...document.querySelectorAll('.memory-pending-item')].find(e=>e.textContent.includes(" + J("Memory " + word) + ")); const b=row && [...row.querySelectorAll('button')].find(e=>e.textContent===" + J(action) + "); if(!b)return false; b.click(); return true; })()");
      assert.equal(ok, true, word);
      await until(async () => !(await h.pending(A)).some((i) => String(i.id) === ids[word]), action + " in settings");
    }
    assert.ok(h.stored(A, "user").includes("Memory SETTINGS three" + suffix));
    assert.ok(!h.stored(A, "memory").includes("Memory REJECT four" + suffix));
    await h.closeSettings();
    await until(() => h.ev("document.querySelectorAll('#messages .memory-write-card[data-state=pending]').length === 0"), "settings resolution removes chat cards");
    const replay = await h.api("POST", "/api/bots/" + A + "/memory/pending/" + ids.APPROVE + "/approve", {});
    assert.ok(replay.status >= 400, "resolved write cannot be replayed");
    assert.equal(h.stored(A, "memory").filter((x) => x === "Memory APPROVE one" + suffix).length, 1);
    await h.chat(A, "Follow-up after memory changes");
    const rows = await h.history(A);
    const last = rows.findIndex((m) => m.role === "user" && String(m.content).includes("Follow-up after memory changes"));
    assert.ok(last >= 0);
    assert.ok(rows.slice(last + 1).some((m) => m.role === "assistant" && String(m.content || "").trim()));
    assert.deepEqual(await h.ev("window.__errors"), []);
  });
});
