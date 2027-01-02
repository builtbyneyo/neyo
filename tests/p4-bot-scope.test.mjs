import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startScopeHarness, until } from "./bot-scope-harness.mjs";
import { openCdpPage } from "./browser-harness.mjs";
import { cachedProfileNames } from "../server/profile-scope.mjs";
import { botUrl, botStorageKey } from "../public/bot-scope.js";

test("P4-R24 search and deleting empty chats affect only the chosen bot", { timeout: 30000 }, async (t) => {
  const h = await startScopeHarness(t);
  for (const name of ["default", "alpha", "beta"]) {
    const own = await h.call("GET", "/api/chat/search?q=" + encodeURIComponent(name + " unique") + "&profile=" + name);
    assert.equal(own.status, 200);
    assert.deepEqual(own.data.results.map((r) => r.session_id), [name + "_chat"]);
    if (name !== "default") {
      const other = await h.call("GET", "/api/chat/search?q=" + encodeURIComponent("default unique") + "&profile=" + name);
      assert.deepEqual(other.data.results, []);
    }
    assert.equal((await h.call("GET", "/api/chat/sessions/empty/count?profile=" + name)).data.count, 1);
  }
  const removed = await h.call("DELETE", "/api/chat/sessions/empty?profile=alpha");
  assert.equal(removed.status, 200);
  assert.equal(removed.data.deleted, 1);
  assert.equal(h.state.profiles.get("alpha").sessions.has("alpha_empty"), false);
  assert.equal(h.state.profiles.get("default").sessions.has("default_empty"), true);
  assert.equal(h.state.profiles.get("beta").sessions.has("beta_empty"), true);

  await h.call("GET", "/api/chat/sessions?profile=beta");
  assert.equal((await h.call("DELETE", "/api/chat/sessions/beta_chat?profile=alpha")).status, 409);
  assert.equal((await h.call("POST", "/api/chat/sessions/bulk-delete?profile=alpha", { session_ids: ["beta_chat"] })).status, 409);
  assert.equal(h.state.profiles.get("beta").sessions.has("beta_chat"), true);
  assert.equal((await h.call("GET", "/api/chat/search?q=x&profile=../bad")).status, 400);
  assert.equal((await h.call("GET", "/api/chat/unregistered?profile=alpha")).status, 404);

  const exported = await h.call("GET", "/api/chat/sessions/beta_chat/export");
  assert.equal(exported.status, 200);
  assert.equal(exported.data.session.id, "beta_chat");
  const branch = await h.call("POST", "/api/chat/sessions/beta_chat/branch", {});
  assert.equal(branch.status, 201);
  assert.equal(h.mappings()[branch.data.session_id], "beta");
  const created = await h.call("POST", "/api/chat/sessions?profile=alpha", { title: "From alpha" });
  assert.equal(created.status, 201);
  assert.equal(h.mappings()[created.data.session.id], "alpha");
  const proxied = await h.call("POST", "/hermes/api/sessions?profile=beta", { title: "Proxy beta" });
  assert.equal(h.mappings()[proxied.data.session.id], "beta");

  const form = new FormData();
  form.append("file", new Blob(["hello"], { type: "text/plain" }), "note.txt");
  const upload = await fetch(h.base + "/api/chat/attachments?sessionId=beta_chat", { method: "POST", body: form });
  assert.equal(upload.status, 201);
  assert.ok(h.state.calls.some((c) => c.path === "/api/chat/file-upload" && c.profile === "beta"));

  assert.equal(botUrl("/api/chat/sessions/empty", "alpha"), "/api/chat/sessions/empty?profile=alpha");
  assert.equal(botUrl("/api/chat/search?q=a", "beta"), "/api/chat/search?q=a&profile=beta");
  assert.equal(botUrl("/api/chat/sessions/beta_chat", "alpha"), "/api/chat/sessions/beta_chat");
  assert.equal(botStorageKey("neyo.selectedModel", "alpha"), "neyo.selectedModel.alpha");
});

test("P4-C051 named bot chats keep pin, archive, hide and unread state", { timeout: 30000 }, async (t) => {
  const h = await startScopeHarness(t);
  const list = async (name) => (await h.call("GET", "/api/chat/sessions?profile=" + name)).data.sessions;
  await list("alpha");
  const change = await h.call("PATCH", "/api/chat/sessions/alpha_chat", { pinned: true, unread: true, archived: true });
  assert.equal(change.status, 200);
  let row = (await list("alpha")).find((s) => s.id === "alpha_chat");
  assert.deepEqual({ pinned: row.pinned, unread: row.unread, archived: row.archived, model: row.model }, { pinned: true, unread: true, archived: true, model: "model-alpha" });
  await h.call("PATCH", "/api/chat/sessions/alpha_chat", { hidden: true });
  await h.call("GET", "/api/chat/sessions?profile=default");
  row = (await list("alpha")).find((s) => s.id === "alpha_chat");
  assert.equal(row.hidden, true);
  await h.call("PATCH", "/api/chat/sessions/alpha_chat", { hidden: false, archived: false });
  row = (await list("alpha")).find((s) => s.id === "alpha_chat");
  assert.equal(row.hidden, false);
  assert.equal(row.archived, false);
  assert.equal((await h.call("GET", "/api/chat/sessions")).data.sessions.some((s) => s.id === "alpha_chat"), false);
  const bots = (await h.call("GET", "/api/bots")).data.bots;
  assert.equal(bots.find((b) => b.id === "alpha").preview, "alpha preview text");
});

test("P4-R23 deleted bot mappings and cached keys are removed only after Hermes confirms deletion", { timeout: 30000 }, async (t) => {
  const h = await startScopeHarness(t);
  await h.call("GET", "/api/chat/sessions?profile=alpha");
  await h.call("GET", "/api/chat/sessions?profile=beta");
  await h.call("GET", "/hermes/api/sessions/alpha_chat");
  assert.equal(h.mappings().alpha_chat, "alpha");
  assert.ok(cachedProfileNames().includes("alpha"));
  const removed = h.state.profiles.get("alpha");
  h.state.profiles.delete("alpha");
  for (const failure of ["error", "malformed", "partial", "invalid-row"]) {
    h.state.listFailure = failure;
    await h.call("GET", "/api/bots");
    await h.call("GET", "/api/bots/alpha/sessions");
    assert.equal(h.mappings().alpha_chat, "alpha", failure);
    assert.ok(cachedProfileNames().includes("alpha"), failure);
  }
  h.state.listFailure = null;
  for (const failure of ["error", "generic404", "exists"]) {
    h.state.confirmFailure = failure;
    await h.call("GET", "/api/bots");
    await h.call("GET", "/api/bots/alpha/sessions");
    assert.equal(h.mappings().alpha_chat, "alpha", failure);
    assert.ok(cachedProfileNames().includes("alpha"), failure);
  }
  h.state.confirmFailure = null;
  assert.equal((await h.call("GET", "/api/bots/alpha/sessions")).status, 404);
  assert.equal(Object.values(h.mappings()).includes("alpha"), false);
  assert.equal(cachedProfileNames().includes("alpha"), false);
  assert.equal(h.mappings().beta_chat, "beta");
  h.state.profiles.set("alpha", removed);
});

test("P4-RC08 stopping and following a turn stays with the turn's bot", { timeout: 30000 }, async (t) => {
  const h = await startScopeHarness(t);
  const turnId = "scope_turn_0001";
  const sending = fetch(h.base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId, profile: "alpha", message: "HOLD this" }) });
  await until(() => h.state.hold, "held turn");
  assert.equal((await h.call("GET", "/api/chat/turn?turnId=" + turnId + "&profile=beta")).status, 409);
  assert.equal((await h.call("GET", "/api/chat/events?turnId=" + turnId + "&profile=beta")).status, 409);
  assert.equal((await h.call("POST", "/api/chat/stop?profile=beta", { turnId })).status, 409);
  assert.equal((await h.call("GET", "/api/chat/turn?turnId=" + turnId + "&profile=alpha")).status, 200);
  h.state.hold();
  h.state.hold = null;
  await (await sending).text();
});

test("P4-R24 deployment guard rejects routes and browser storage without a declared scope", async (t) => {
  const { checkScopes } = await import("../scripts/scope-guards.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "neyo-scope-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  for (const dir of ["server", "public"]) fs.cpSync(path.join(repo, dir), path.join(root, dir), { recursive: true });
  assert.deepEqual(await checkScopes(root), []);
  fs.writeFileSync(path.join(root, "server/extra.mjs"), 'export function handle(p) {\n  if (p === "/api/chat/another") return 1;\n  return p.match(/^\\/api\\/chat\\/sessions\\/([^/]+)\\/export-all$/);\n}\n');
  fs.appendFileSync(path.join(root, "public/chat.js"), '\ntry { localStorage.setItem("neyo.sharedDraft", "x"); } catch {}\n');
  const errors = await checkScopes(root);
  assert.ok(errors.some((e) => e.includes("/api/chat/another")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("export-all")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("neyo.sharedDraft")), errors.join("\n"));
});

test("P4-R24 P4-RC08 browser keeps drafts, recovery, memory cards and dialogs with each bot", { timeout: 60000 }, async (t) => {
  const h = await startScopeHarness(t);
  const alpha = h.state.profiles.get("alpha");
  alpha.sessions.get("alpha_chat").messages = [
    { id: 1, role: "user", content: "Remember tea" },
    { id: 2, role: "tool", tool_name: "memory", content: JSON.stringify({ staged: true, pending_id: "abcd1234" }) },
    { id: 3, role: "assistant", content: "Proposed tea memory" },
    { id: 4, role: "user", content: "Later question" },
    { id: 5, role: "assistant", content: "Later answer" },
  ];
  alpha.pending = [{ id: "abcd1234", target: "memory", action: "add", summary: "Likes tea", operations: [{ action: "add", after: "Likes tea" }] }];
  alpha.sessions = new Map([["alpha_archived", { id: "alpha_archived", title: "Archived alpha", archived: true, message_count: 1, messages: [] }], ...alpha.sessions]);
  const page = await openCdpPage(h.base, 1280, 800, t);
  const ev = page.evalJs;
  const bot = () => ev("document.documentElement.dataset.bot");
  const open = async (name) => {
    await until(() => ev("Boolean(document.querySelector('.bot-row[data-bot=\"" + name + "\"] .bot-open'))"), "bot row " + name);
    await ev("document.querySelector('.bot-row[data-bot=\"" + name + "\"] .bot-open').click()");
    await until(async () => (await bot()) === name, "open " + name);
  };
  const type = (value) => ev("(() => { const i = document.querySelector('#input'); i.value = " + JSON.stringify(value) + "; i.dispatchEvent(new Event('input', { bubbles: true })); })()");

  await t.test("draft switching and failed bot loading", async () => {
    await ev("document.querySelector('#new-chat').click()");
    await type("default draft");
    h.state.failOpen = "alpha";
    await until(() => ev("Boolean(document.querySelector('.bot-row[data-bot=\"alpha\"]'))"), "bots");
    await ev("document.querySelector('.bot-row[data-bot=\"alpha\"] .bot-open').click()");
    await until(() => ev("document.body.textContent.includes(\"Couldn't open bot.\")"), "failed open");
    assert.equal(await bot(), "default");
    assert.equal(await ev("document.querySelector('#input').value"), "default draft");
    h.state.failOpen = null;
    await open("alpha");
    await until(() => ev("document.querySelector('#messages').dataset.sessionId === 'alpha_chat' && document.querySelector('#messages').textContent.includes('Later answer')"), "first visible alpha chat");
    await ev("document.querySelector('#new-chat').click()");
    assert.equal(await ev("document.querySelector('#input').value"), "");
    await type("alpha draft");
    await open("beta");
    await ev("document.querySelector('#new-chat').click()");
    assert.equal(await ev("document.querySelector('#input').value"), "");
    await open("default");
    await ev("document.querySelector('#new-chat').click()");
    assert.equal(await ev("document.querySelector('#input').value"), "default draft");
  });

  await t.test("search and empty deletion from the sidebar", async () => {
    await open("beta");
    h.state.calls.length = 0;
    await ev("document.querySelector('#sidebar-search').click()");
    await ev("(() => { const s = document.querySelector('#chat-search'); s.value = 'unique marker'; s.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await until(() => ev("Boolean(document.querySelector('#chat-search-results [data-id=\"beta_chat\"]')) || document.querySelector('#chat-search-results').textContent.includes('beta chat')"), "beta search");
    assert.equal(await ev("document.querySelector('#chat-search-results').textContent.includes('default chat')"), false);
    await ev("document.querySelector('#chat-search-close').click()");
    await ev("document.querySelector('#chats-more').click()");
    await until(() => ev("[...document.querySelectorAll('button,[role=menuitem]')].some(e => e.textContent.trim() === 'Delete empty chats')"), "empty menu");
    await ev("[...document.querySelectorAll('button,[role=menuitem]')].find(e => e.textContent.trim() === 'Delete empty chats').click()");
    await until(() => ev("!document.querySelector('#chat-dialog-backdrop').hidden"), "confirm delete");
    await ev("document.querySelector('#chat-dialog-confirm').click()");
    await until(() => !h.state.profiles.get("beta").sessions.has("beta_empty"), "beta empty deleted");
    assert.ok(h.state.profiles.get("default").sessions.has("default_empty"));
    assert.ok(h.state.profiles.get("alpha").sessions.has("alpha_empty"));
  });

  await t.test("a turn started in one bot does not overwrite another bot's recovery or draft", async () => {
    await open("beta");
    await ev("document.querySelector('#new-chat').click()");
    await type("HOLD beta message");
    await ev("document.querySelector('#send-btn').click()");
    await until(() => h.state.hold, "beta held");
    await open("default");
    await ev("document.querySelector('#new-chat').click()");
    await type("keep default text");
    h.state.hold();
    h.state.hold = null;
    await until(async () => ev("!JSON.stringify(Object.values(localStorage)).includes('HOLD beta message')"), "beta pending cleared");
    assert.equal(await bot(), "default");
    assert.equal(await ev("document.querySelector('#input').value"), "keep default text");
    const stored = await ev("Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('neyo.draft.')).map(k => [k, localStorage.getItem(k)]))");
    assert.equal(stored["neyo.draft.new"], "keep default text");
  });

  await t.test("memory card follows its turn and keeps keyboard focus", async () => {
    await open("alpha");
    await until(() => ev("document.querySelector('#messages').dataset.sessionId"), "alpha session");
    if (await ev("document.querySelector('#messages').dataset.sessionId") !== "alpha_chat") {
      await until(() => ev("Boolean(document.querySelector('#sessions [data-id=\"alpha_chat\"] .session'))"), "alpha row");
      await ev("document.querySelector('#sessions [data-id=\"alpha_chat\"] .session').click()");
    }
    await until(() => ev("Boolean(document.querySelector('#messages .memory-write-card'))"), "memory card");
    const place = await ev("(() => { const c = document.querySelector('#messages .memory-write-card'); return { label: c.getAttribute('aria-label'), before: c.previousElementSibling?.textContent, after: c.nextElementSibling?.textContent, alert: c.querySelector('.memory-write-card .agent-card-error, .agent-card-error')?.getAttribute('role') }; })()");
    assert.equal(place.label, "Save to memory?");
    assert.match(place.before, /Proposed tea memory/);
    assert.match(place.after, /Later question/);
    assert.equal(place.alert, "alert");
    h.state.memoryFailure = true;
    await ev("(() => { const b = [...document.querySelectorAll('.memory-write-card button')].find(b => b.textContent === 'Approve'); b.focus(); b.click(); })()");
    await until(() => ev("!document.querySelector('.memory-write-card .agent-card-error').hidden"), "memory error");
    assert.equal(await ev("document.activeElement.textContent"), "Approve");
    h.state.memoryFailure = false;
    await ev("(() => { const b = [...document.querySelectorAll('.memory-write-card button')].find(b => b.textContent === 'Approve'); b.focus(); b.click(); })()");
    await until(() => ev("document.activeElement?.textContent === 'Saved to memory'"), "saved memory focus");
  });

  await t.test("create bot uses the shared keyboard dialog", async () => {
    await ev("document.querySelector('#bots-add').click()");
    assert.equal(await ev("document.querySelector('#chat-dialog-input').placeholder"), "Bot name");
    assert.equal(await ev("getComputedStyle(document.querySelector('#chat-dialog-input')).height"), "36px");
    await ev("document.querySelector('#chat-dialog-confirm').focus(); document.querySelector('#chat-dialog').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))");
    assert.equal(await ev("document.activeElement.id"), "chat-dialog-input");
    await ev("document.querySelector('#chat-dialog-confirm').click()");
    assert.equal(await ev("document.querySelector('#chat-dialog-err').textContent"), "Enter a bot name.");
    await ev("(() => { const i = document.querySelector('#chat-dialog-input'); i.value = 'gamma'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()");
    await until(async () => (await bot()) === "gamma", "created gamma");
    assert.equal(await ev("document.querySelector('#chat-dialog-backdrop').hidden"), true);
    await ev("document.documentElement.dataset.theme = 'dark'");
    assert.equal(await ev("getComputedStyle(document.documentElement).colorScheme"), "dark");
  });
});
