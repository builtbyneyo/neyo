import test from "node:test";
import assert from "node:assert/strict";
import { ENABLED, setupBots } from "./bots-real-harness.mjs";
import { automationUi, until } from "./automation-ui.mjs";

test("real Hermes 5c automation checks", { skip: !ENABLED, timeout: 240000 }, async (t) => {
  const h = await setupBots(t, "5c");
  const enc = encodeURIComponent;
  const u = automationUi(h.page);
  await u.viewport(1280, 900, "light");
  await until(() => u.ev("Boolean(document.querySelector('#skills-popover')) && document.querySelectorAll('.bot-row').length > 0"), "Neyo loaded");
  await h.openBot(h.A);

  const list = async (profile, kind) => {
    const r = await h.api("GET", "/api/bots/" + enc(profile) + "/" + kind);
    assert.equal(r.status, 200, r.text);
    return kind === "routines" ? r.data.routines : kind === "skills" ? r.data.skills : r.data.toolsets;
  };
  const createdIds = [];
  t.after(async () => {
    for (const id of createdIds) await h.api("DELETE", "/api/bots/" + enc(h.A) + "/routines/" + enc(id)).catch(() => {});
  });

  await t.test("P4-R28 creates a routine through the UI and runs it on real isolated Hermes", async () => {
    const name = "Real R28 " + h.suffix;
    await u.create({ name, prompt: "Reply with OK only.", schedule: "0 9 * * *" });
    await until(async () => (await u.text()).includes(name) && !(await u.ev("Boolean(document.querySelector('.routine-form'))")), "routine created");
    const rowsA = await list(h.A, "routines");
    const row = rowsA.find((r) => r.name === name);
    assert.ok(row, "routine stored in Hermes for bot A");
    createdIds.push(row.id);
    const rowsB = await list(h.B, "routines");
    assert.ok(!rowsB.some((r) => r.id === row.id), "routine isolated from bot B");
    await u.capture("desktop-light-routines");
    await u.action(row.id, "run");
    await until(async () => (await u.text("#toast")).length > 0, "run toast");
    const toast = await u.text("#toast");
    assert.equal(toast, "Routine started", "unexpected run toast: " + toast);
  });

  await t.test("P4-C069 edits, pauses, resumes and deletes a routine on real isolated Hermes", async () => {
    const id = createdIds[0];
    assert.ok(id, "routine id from P4-R28");
    const renamed = "Real C069 " + h.suffix;
    await u.open("routines");
    await u.action(id, "edit");
    await u.save({ name: renamed, prompt: "Reply with DONE only.", schedule: "every 30m" });
    await until(async () => (await u.text()).includes(renamed) && !(await u.ev("Boolean(document.querySelector('.routine-form'))")), "routine edited");
    assert.equal((await list(h.A, "routines")).find((r) => r.id === id)?.name, renamed);

    assert.equal((await h.api("DELETE", "/api/bots/" + enc(h.B) + "/routines/" + enc(id))).status, 404, "foreign delete blocked");
    await u.clickText(u.routine(id), "Pause");
    await until(async () => (await u.text(u.routine(id))).includes("Paused"), "routine paused");
    assert.equal((await list(h.A, "routines")).find((r) => r.id === id)?.paused, true);

    await u.reload();
    await h.openBot(h.A);
    await u.open("routines");
    assert.match(await u.text(u.routine(id)), /Paused/);
    await u.clickText(u.routine(id), "Resume");
    await until(async () => !(await u.text(u.routine(id))).includes("Paused"), "routine resumed");
    assert.equal((await list(h.A, "routines")).find((r) => r.id === id)?.paused, false);

    await u.action(id, "delete");
    await until(async () => (await u.text("#chat-dialog-title")) === "Delete routine?", "delete dialog");
    await u.click("#chat-dialog-confirm");
    await until(async () => !(await list(h.A, "routines")).some((r) => r.id === id), "routine deleted");
  });

  await t.test("P4-R29 browses, searches and toggles skills with persistence on real isolated Hermes", async () => {
    const skillsA = await list(h.A, "skills");
    const target = skillsA.find((s) => s.toggleable);
    assert.ok(target, "at least one toggleable skill in isolated Hermes");
    const orig = target.enabled;
    const bOrig = (await list(h.B, "skills")).find((s) => s.name === target.name)?.enabled;
    t.after(async () => { await h.api("PUT", "/api/bots/" + enc(h.A) + "/skills", { name: target.name, enabled: orig }).catch(() => {}); });

    await u.open("skills");
    await u.capture("desktop-light-skills");
    await u.set(".automation-search input", target.name);
    assert.ok((await u.items()).some((x) => x.name === target.name));
    await u.toggle(".automation-page", target.name);
    await u.waitState(".automation-page", target.name, !orig);
    assert.equal((await list(h.A, "skills")).find((s) => s.name === target.name)?.enabled, !orig);
    assert.equal((await list(h.B, "skills")).find((s) => s.name === target.name)?.enabled, bOrig, "bot B skill unchanged");

    await u.reload();
    await h.openBot(h.A);
    await u.open("skills");
    await u.waitState(".automation-page", target.name, !orig);
    await u.toggle(".automation-page", target.name);
    await u.waitState(".automation-page", target.name, orig);
  });

  await t.test("P4-C060 slash menu toggles skills and preserves draft and focus on real isolated Hermes", async () => {
    const target = (await list(h.A, "skills")).find((s) => s.toggleable);
    assert.ok(target);
    const orig = target.enabled;
    t.after(async () => { await h.api("PUT", "/api/bots/" + enc(h.A) + "/skills", { name: target.name, enabled: orig }).catch(() => {}); });

    await u.close();
    const query = "/" + target.name.slice(0, Math.min(6, target.name.length));
    await u.set("#input", query);
    await until(() => u.ev("!document.querySelector('#skills-popover').hidden"), "slash menu opened");
    await u.capture("desktop-light-slash");
    const first = (await u.items("#skills-popover"))[0];
    assert.ok(first);
    const firstOrig = first.enabled;
    await u.key("Enter");
    await u.waitState("#skills-popover", first.name, !firstOrig);
    assert.equal(await u.ev("document.querySelector('#input').value"), query);
    assert.equal(await u.ev("document.activeElement.id"), "input");
    await u.key("Enter");
    await u.waitState("#skills-popover", first.name, firstOrig);
    await u.key("Escape");
    await until(() => u.ev("document.querySelector('#skills-popover').hidden"), "slash closed");
    assert.equal(await u.ev("document.querySelector('#input').value"), query);
    await u.set("#input", "");
  });

  await t.test("P4-R30 lists and toggles toolsets in Settings and composer on real isolated Hermes", async () => {
    const toolsA = await list(h.A, "tools");
    const target = toolsA.find((x) => x.toggleable && x.name === "web") || toolsA.find((x) => x.toggleable);
    assert.ok(target, "at least one toggleable toolset");
    const orig = target.enabled;
    const bOrig = (await list(h.B, "tools")).find((x) => x.name === target.name)?.enabled;
    t.after(async () => { await h.api("PUT", "/api/bots/" + enc(h.A) + "/tools", { name: target.name, enabled: orig }).catch(() => {}); });

    await u.tools();
    await u.capture("desktop-light-tools-menu");
    assert.deepEqual(await u.items("#tools-submenu"), toolsA.map((x) => ({ name: x.name, enabled: x.enabled })));
    await u.toggle("#tools-submenu", target.name);
    await u.waitState("#tools-submenu", target.name, !orig);
    assert.equal((await list(h.A, "tools")).find((x) => x.name === target.name)?.enabled, !orig);
    assert.equal((await list(h.B, "tools")).find((x) => x.name === target.name)?.enabled, bOrig, "bot B toolset unchanged");
    await u.click(".tools-manage");
    await until(() => u.ev("document.querySelector('.automation-page')?.dataset.kind === 'tools' && document.querySelector('.automation-list').dataset.loading === 'false'"), "manage tools");
    await u.capture("desktop-light-tools-settings");
    await u.waitState(".automation-page", target.name, !orig);
    await u.toggle(".automation-page", target.name);
    await u.waitState(".automation-page", target.name, orig);
  });

  await t.test("P4-C067 reloads toolsets and keeps mobile/desktop layouts clean on real isolated Hermes", async () => {
    const toolsA = await list(h.A, "tools");
    const target = toolsA.find((x) => x.toggleable && x.name === "todo") || toolsA.find((x) => x.toggleable);
    assert.ok(target);
    const orig = target.enabled;
    t.after(async () => { await h.api("PUT", "/api/bots/" + enc(h.A) + "/tools", { name: target.name, enabled: orig }).catch(() => {}); });
    assert.equal((await h.api("PUT", "/api/bots/" + enc(h.A) + "/tools", { name: target.name, enabled: !orig })).status, 200);
    await u.reload();
    await h.openBot(h.A);
    await u.open("tools");
    await u.waitState(".automation-page", target.name, !orig);
    await u.tools();
    await u.waitState("#tools-submenu", target.name, !orig);
    await u.closeTools();
    await u.viewport(390, 844, "light");
    await u.open("routines");
    await u.capture("iphone-light-routines");
    assert.deepEqual(await u.layout(), { errors: [], overflow: false, content: false });
    await u.open("skills");
    await u.capture("iphone-light-skills");
    assert.deepEqual(await u.layout(), { errors: [], overflow: false, content: false });
    await u.tools();
    await u.capture("iphone-light-tools-menu");
    await u.closeTools();
    await u.viewport(390, 844, "dark");
    await u.open("routines");
    await u.capture("iphone-dark-routines");
    assert.deepEqual(await u.layout(), { errors: [], overflow: false, content: false });
    await u.close();
    await u.viewport(1280, 900, "light");
    assert.deepEqual(await u.ev("window.__errors || []"), []);
  });
});
