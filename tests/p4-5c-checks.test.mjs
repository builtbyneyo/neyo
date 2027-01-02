import test from "node:test";
import assert from "node:assert/strict";
import { automationFixture, captured } from "./automation-fixture.mjs";
import { openCdpPage } from "./browser-harness.mjs";
import { automationUi, MONITOR, sleep, until } from "./automation-ui.mjs";

test("5c automation checks", { timeout: 120000 }, async (t) => {
  const f = await automationFixture(t);
  const d = f.state.profiles.get("default");
  const a = f.state.profiles.get("ci-alpha");
  const page = await openCdpPage(f.base, 1280, 900, t, MONITOR);
  const u = automationUi(page);
  await until(() => u.ev("Boolean(document.querySelector('#skills-popover')) && document.querySelectorAll('.bot-row').length>0"), "Neyo loaded");

  await t.test("P4-R28 creates a routine through the UI and runs it in Hermes", async () => {
    await u.open("routines");
    assert.match(await u.text(), /No routines yet\./);
    const nav = await u.ev("[...document.querySelectorAll('.settings-nav-item')].map(n=>n.dataset.section)");
    assert.deepEqual(nav.slice(nav.indexOf("memory"), nav.indexOf("memory") + 4), ["memory", "routines", "skills", "tools"]);
    await u.close();
    await u.create({ name: "Daily report", prompt: "Summarize the day", schedule: "nonsense" });
    await until(async () => (await u.text("#routine-schedule-error")).includes("Invalid schedule"), "schedule validation");
    assert.equal(d.jobs.length, 0);
    assert.equal(await u.ev("document.querySelector('#routine-name').value"), "Daily report");
    await u.save({ name: "Daily report", prompt: "Summarize the day", schedule: "0 9 * * *" });
    await until(() => u.ev("Boolean(document.querySelector('.routine-row'))"), "created routine");
    assert.equal(d.jobs.length, 1);
    assert.equal(d.jobs[0].prompt, "Summarize the day");
    assert.match(await u.text(), /Daily report.*0 9 \* \* \*.*Next run/);
    await u.action(d.jobs[0].id, "run");
    await until(async () => (await u.text("#toast")) === "Routine started", "run toast");
    assert.equal(d.runs, 1);
  });

  await t.test("P4-C069 edits, pauses, resumes and deletes routines without affecting another bot", async () => {
    const id = d.jobs[0].id;
    await u.open("routines");
    await u.action(id, "edit");
    assert.equal(await u.ev("document.querySelector('#routine-prompt').value"), "Summarize the day");
    await u.save({ name: "Weekly report", prompt: "Summarize the week", schedule: "every 30m" });
    await until(async () => (await u.text()).includes("Weekly report") && !(await u.ev("Boolean(document.querySelector('.routine-form'))")), "edited routine");
    assert.equal(d.jobs[0].prompt, "Summarize the week");
    assert.equal(d.jobs[0].schedule_display, "every 30m");

    const foreign = await f.api("DELETE", "/api/bots/ci-alpha/routines/" + id);
    assert.equal(foreign.status, 404);
    assert.equal(d.jobs.length, 1);

    await u.clickText(u.routine(id), "Pause");
    await until(async () => (await u.text(u.routine(id))).includes("Paused"), "paused");
    assert.equal(d.jobs[0].enabled, false);
    await u.reload();
    await u.open("routines");
    assert.match(await u.text(u.routine(id)), /Paused/);
    await u.clickText(u.routine(id), "Resume");
    await until(async () => !(await u.text(u.routine(id))).includes("Paused"), "resumed");
    assert.equal(d.jobs[0].enabled, true);

    f.state.failures.add("POST /api/jobs/" + id + "/run");
    await u.action(id, "run");
    await until(async () => (await u.text("#toast")) === "Hermes test failure", "run failure");
    f.state.failures.clear();
    assert.equal(d.runs, 1);

    await u.action(id, "delete");
    await until(async () => (await u.text("#chat-dialog-title")) === "Delete routine?", "delete dialog");
    await u.click("#chat-dialog-cancel");
    assert.equal(d.jobs.length, 1);
    await u.action(id, "delete");
    await u.click("#chat-dialog-confirm");
    await until(async () => (await u.text()).includes("No routines yet."), "deleted routine");
    assert.equal(d.jobs.length, 0);
  });

  await t.test("P4-R29 browses and searches skills and persists disable and enable", async () => {
    const [one, two] = d.skills;
    await u.open("skills");
    assert.deepEqual((await u.items()).map((x) => x.name), d.skills.map((s) => s.name));
    await u.set('.automation-search input', two.description.slice(0, 12).toUpperCase());
    assert.ok((await u.items()).some((x) => x.name === two.name));
    await u.set(".automation-search input", one.name);
    assert.deepEqual(await u.items(), [{ name: one.name, enabled: true }]);
    await u.toggle(".automation-page", one.name);
    await u.waitState(".automation-page", one.name, false);
    assert.equal(one.enabled, false);
    assert.equal(a.skills[0].enabled, true);
    await u.reload();
    await u.open("skills");
    await u.waitState(".automation-page", one.name, false);
    await u.ev("document.querySelector(" + JSON.stringify('.automation-page [data-item="' + one.name + '"] [role=switch]') + ").focus()");
    await u.key(" ");
    await u.waitState(".automation-page", one.name, true);
    assert.equal(one.enabled, true);
    await u.set(".automation-search input", "zzzz-no-skill");
    assert.equal((await u.text(".automation-list")).trim(), "No skills found.");
  });

  await t.test("P4-C060 slash menu toggles the same skills and preserves the draft and focus", async () => {
    await u.close();
    await u.set("#input", "/");
    await sleep(150);
    assert.equal(await u.ev("document.querySelector('#skills-popover').hidden"), true);
    // Hermes skill names and descriptions are both searchable.
    await u.set("#input", "/e");
    await until(() => u.ev("!document.querySelector('#skills-popover').hidden"), "slash menu");
    const shown = await u.items("#skills-popover");
    assert.ok(shown.length >= 1);
    const name = shown[0].name;
    const skill = d.skills.find((s) => s.name === name);
    assert.equal(await u.ev("document.querySelector('#skills-popover').getAttribute('role')"), "menu");
    assert.equal(await u.ev("document.querySelector('.slash-skill').getAttribute('role')"), "menuitemcheckbox");
    if (shown.length > 1) {
      await u.key("ArrowDown");
      assert.equal(await u.ev("document.querySelector('.slash-skill[data-active=true]').dataset.item"), shown[1].name);
      await u.key("ArrowUp");
    }
    await u.key("Enter");
    await until(() => !skill.enabled, "disabled from slash menu");
    await u.waitState("#skills-popover", name, false);
    assert.equal(await u.ev("document.querySelector('#input').value"), "/e");
    assert.equal(await u.ev("document.activeElement.id"), "input");
    await u.key("Enter");
    await until(() => skill.enabled, "enabled from slash menu");
    await u.waitState("#skills-popover", name, true);

    f.state.failures.add("PUT /api/skills/toggle");
    await u.toggle("#skills-popover", name);
    await until(async () => (await u.text("#toast")) === "Hermes test failure", "toggle failure");
    await u.waitState("#skills-popover", name, true);
    assert.equal(skill.enabled, true);
    f.state.failures.clear();

    await u.key("Escape");
    await until(() => u.ev("document.querySelector('#skills-popover').hidden"), "slash closed");
    assert.equal(await u.ev("document.querySelector('#input').value"), "/e");
    await u.set("#input", "/zzzz-no-skill");
    await sleep(200);
    assert.equal(await u.ev("document.querySelector('#skills-popover').hidden"), true);
    await u.set("#input", "/e more");
    assert.equal(await u.ev("document.querySelector('#skills-popover').hidden"), true);
    await u.set("#input", "");
  });

  await t.test("P4-R30 lists toolsets in Settings and the composer and changes the chat toolsets", async () => {
    await u.tools();
    const expected = () => d.toolsets.map((x) => ({ name: x.name, enabled: x.enabled }));
    assert.deepEqual(await u.items("#tools-submenu"), expected());
    const before = d.toolsets.find((x) => x.name === "web").enabled;
    await u.toggle("#tools-submenu", "web");
    await u.waitState("#tools-submenu", "web", !before);
    assert.equal(d.toolsets.find((x) => x.name === "web").enabled, !before);
    assert.ok(d.config.platform_toolsets.api_server.includes("no_mcp"), "MCP restriction is preserved");
    assert.equal(d.config.platform_toolsets.cli, undefined);
    assert.equal(a.toolsets.find((x) => x.name === "web").enabled, before);
    await u.click(".tools-manage");
    await until(() => u.ev("document.querySelector('.automation-page')?.dataset.kind==='tools' && document.querySelector('.automation-list').dataset.loading==='false'"), "manage tools");
    assert.deepEqual(await u.items(), expected());
    assert.match(await u.text(), /web_extract, web_search/);
    await u.toggle(".automation-page", "web");
    await u.waitState(".automation-page", "web", before);

    f.state.failures.add("PUT /api/config");
    await u.toggle(".automation-page", "file");
    await until(async () => (await u.text("#toast")) === "Hermes test failure", "tool failure");
    await u.waitState(".automation-page", "file", d.toolsets.find((x) => x.name === "file").enabled);
    f.state.failures.clear();
  });

  await t.test("P4-C067 reloads toolsets changed directly in Hermes and keeps both views consistent", async () => {
    const todo = d.toolsets.find((x) => x.name === "todo");
    todo.enabled = !todo.enabled;
    await u.reload();
    await u.open("tools");
    await u.waitState(".automation-page", "todo", todo.enabled);
    await u.tools();
    assert.deepEqual(await u.items("#tools-submenu"), d.toolsets.map((x) => ({ name: x.name, enabled: x.enabled })));
    await u.viewport(390, 844);
    assert.equal(await u.ev("document.querySelector('#tools-submenu').parentElement.id"), "attach-menu");
    await u.click(".tools-back");
    await until(() => u.ev("document.querySelector('#tools-submenu').hidden"), "mobile tools back");
    assert.equal(await u.ev("document.querySelector('#attach-menu').hidden"), false);
    await u.click(".attach-tools-item");
    await until(() => u.ev("document.querySelector('.tools-menu-list').dataset.loading==='false'"), "mobile tools");
    for (const [w, h] of [[390, 844], [390, 508], [768, 1024], [1280, 900], [1920, 1072]]) {
      await u.viewport(w, h);
      for (const kind of ["routines", "skills", "tools"]) {
        await u.closeTools().catch(() => {});
        await u.open(kind);
        assert.deepEqual(await u.layout(), { errors: [], overflow: false, content: false }, kind + " at " + w + "x" + h);
      }
      await u.viewport(w, Math.max(h, 508));
    }
    await u.viewport(390, 844);
    await u.open("skills");
    await u.click(".settings-back");
    assert.equal(await u.ev("document.querySelector('#settings-layer').dataset.page"), "main");
    await u.close();
    await u.viewport(1280, 900);
  });

  await t.test("Automation load errors offer Retry and routines search appears above eight routines", async () => {
    for (const [kind, route] of [["routines", "/api/jobs"], ["skills", "/api/skills"], ["tools", "/v1/toolsets"]]) {
      f.state.failures.add("GET " + route);
      await u.open(kind);
      assert.match(await u.text(), new RegExp("Couldn't load " + kind + "\\."));
      f.state.failures.clear();
      await u.clickText(".automation-page", "Retry");
      await until(async () => !(await u.ev("Boolean(document.querySelector('.automation-error'))")) && await u.ev("document.querySelector('.automation-list').dataset.loading==='false'"), "retry " + kind);
    }
    for (let i = 0; i < 9; i++) {
      const r = await f.api("POST", "/api/bots/default/routines", { name: "Routine " + i, prompt: "Reply", schedule: "every 2h" });
      assert.equal(r.status, 200, r.text);
    }
    await u.open("routines");
    await u.set(".automation-search input", "Routine 8");
    assert.equal(await u.ev("document.querySelectorAll('.routine-row').length"), 1);
  });

  await t.test("Dashboard cron fallback stays scoped to the selected bot and failures do not fall back", async () => {
    f.state.fallback = true;
    const created = await f.api("POST", "/api/bots/ci-alpha/routines", { name: "Fallback", prompt: "Reply", schedule: "0 8 * * *" });
    assert.equal(created.status, 200, created.text);
    const id = a.jobs[0].id;
    for (const [method, action] of [["POST", "run"], ["POST", "pause"], ["POST", "resume"]]) {
      const r = await f.api(method, "/api/bots/ci-alpha/routines/" + id + "/" + action, {});
      assert.equal(r.status, 200, r.text);
    }
    const edited = await f.api("PATCH", "/api/bots/ci-alpha/routines/" + id, { name: "Fallback edited" });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(a.jobs[0].name, "Fallback edited");
    assert.equal(a.runs, 1);
    assert.equal((await f.api("DELETE", "/api/bots/ci-beta/routines/" + id)).status, 404);
    assert.equal(a.jobs.length, 1);
    assert.equal((await f.api("DELETE", "/api/bots/ci-alpha/routines/" + id)).status, 200);
    assert.equal(a.jobs.length, 0);
    f.state.fallback = false;
    f.state.failures.add("GET /api/jobs");
    const count = f.state.writes.length;
    assert.equal((await f.api("POST", "/api/bots/ci-alpha/routines", { name: "No", prompt: "No", schedule: "every 30m" })).status, 500);
    assert.equal(f.state.writes.length, count);
    f.state.failures.clear();
    assert.equal((await f.api("GET", "/api/bots/missing-bot/skills")).status, 404);
    const chat = await f.api("POST", "/api/chat", { turnId: "automation_chat_1", message: "hello", profile: "ci-alpha" });
    assert.equal(chat.status, 200, chat.text);
    assert.match(chat.text, /Chat works for ci-alpha/);
    const all = f.exposed.join("\n") + await u.ev("document.documentElement.outerHTML");
    assert.doesNotMatch(all, /profile-canary|dashboard-canary|private-home-path/);
    assert.deepEqual(await u.ev("window.__automationErrors"), []);
    assert.ok(captured.job.id);
  });
});
