import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupBots, until, sleep, ENABLED, J, BASE, KEY, TOKEN, HOME } from "./bots-real-harness.mjs";

test("real Hermes scripted 5b: bots, interruption and isolation", { skip: !ENABLED, timeout: 240000 }, async (t) => {
  const h = await setupBots(t, "b");
  const { A, B, C, suffix } = h;
  const sessions = async (p) => {
    const r = await h.dash("GET", "/api/profiles/sessions?profile=" + p + "&limit=100&order=recent");
    assert.equal(r.status, 200, r.text);
    return r.data.sessions;
  };
  const ids = async (p) => (await sessions(p)).map((s) => String(s.id || s.session_id));
  const rows = (xs) => xs.map((m) => ({ role: m.role, content: m.content }));
  const send = async (p, message, expected = null) => {
    const sid = await h.ev("document.documentElement.dataset.bot === " + J(p) + " && document.querySelector('#chat').dataset.mode === 'thread' ? document.querySelector('#messages').dataset.sessionId || '' : ''");
    await h.setValue("#input", message);
    await h.ev("document.querySelector('#composer').requestSubmit()");
    let target = sid;
    await until(async () => {
      for (const id of await ids(p)) {
        const history = await h.history(p, id);
        const i = history.findIndex((m) => m.role === "user" && String(m.content).includes(message));
        if (i >= 0 && history.slice(i + 1).some((m) => m.role === "assistant" && String(m.content || "").trim())) {
          target = id;
          return true;
        }
      }
      return false;
    }, "stored reply for " + message, 30000);
    await until(() => h.ev("document.querySelector('#messages').textContent.includes(" + J(message) + ") && document.querySelector('#chat').dataset.streaming !== 'true' && document.querySelector('#messages').dataset.loading !== 'true' && !document.querySelector('#messages .live-reply')"), "finished UI turn " + message, 30000);
    if (expected) await until(async () => (await h.text()).includes(expected), "UI reply " + expected);
    if (!h.sessions[p]) h.sessions[p] = target;
    return target;
  };
  const openPersona = async (p, value) => {
    await h.closeSettings();
    await h.click("#chat-title");
    await until(() => h.ev("Boolean(document.querySelector('.bot-settings-field')) && (document.querySelector('.settings-content h3')?.textContent === " + J(p) + ")"), "bot settings " + p);
    if (value !== undefined) await until(() => h.ev("document.querySelector('.bot-settings-field')?.value === " + J(value)), "persona value");
  };
  const savePersona = async (p, value) => {
    await openPersona(p);
    await until(() => h.ev("document.querySelector('.bot-settings-field')?.disabled === false"), "persona loaded");
    await h.setValue(".bot-settings-field", value);
    await h.clickText(".bot-settings-actions", "Save");
    await until(async () => (await h.dash("GET", "/api/profiles/" + p + "/soul")).data.content === value, "saved persona");
    await until(() => h.ev("document.querySelector('#settings-layer').hidden || document.querySelector('.bot-settings-actions button:last-child')?.dataset.saved === 'true' "), "save finished");
    await h.closeSettings();
  };

  await t.test("P4-R23 lists actual Hermes profiles and opens the chosen bot chat", async () => {
    await until(() => h.ev("document.querySelectorAll('.bot-row').length > 0"), "bots");
    if (await h.ev("!document.querySelector('#bots-toggle').hidden && document.querySelector('#bots-toggle').textContent === 'Show more'")) await h.click("#bots-toggle");
    const actual = (await h.dash("GET", "/api/profiles")).data.profiles.map((p) => p.name).sort();
    const listed = await h.ev("[...document.querySelectorAll('.bot-row')].map(e=>e.dataset.bot)");
    assert.equal(listed[0], "default");
    assert.deepEqual([...listed].sort(), actual);
    await h.openBot(A);
    await until(async () => (await h.text()).includes("Alpha history marker " + suffix), "A history");
    assert.equal(await h.text("#chat-title-text"), A);
    assert.equal(await h.ev("document.querySelector('#messages').dataset.sessionId"), h.sessions[A]);
    assert.equal(await h.ev("document.querySelector('.bot-row[aria-current=true]').dataset.bot"), A);
    assert.deepEqual(await h.ev("[...document.querySelectorAll('#sessions [data-id]')].map(e=>e.dataset.id)"), await ids(A));
  });

  await t.test("P4-R24 switching bots stores a new message only in the selected bot", async () => {
    await h.openBot(A);
    const before = rows(await h.history(A));
    await h.setValue("#input", "Draft kept by A");
    await h.openBot(B);
    await until(async () => (await h.text()).includes("Beta history marker " + suffix), "B history");
    assert.doesNotMatch(await h.text(), /Alpha history marker/);
    await send(B, "Message sent to B " + suffix);
    assert.deepEqual(rows(await h.history(A)), before);
    assert.ok((await h.history(B)).some((m) => m.role === "user" && String(m.content).includes("Message sent to B " + suffix)));
    await h.openBot(A);
    await until(() => h.ev("document.querySelector('#input').value === 'Draft kept by A'"), "A draft restored");
    assert.doesNotMatch(await h.text(), /Beta history marker|Message sent to B/);
    await h.setValue("#input", "");
  });

  await t.test("P4-R25 creating a bot through the dialog makes one profile that persists after reload", async () => {
    const before = (await h.dash("GET", "/api/profiles")).data.profiles.map((p) => p.name);
    await h.click("#bots-add");
    await h.click("#chat-dialog-confirm");
    assert.equal(await h.text("#chat-dialog-err"), "Enter a bot name.");
    await h.setValue("#chat-dialog-input", "Invalid Bot Name!");
    await h.click("#chat-dialog-confirm");
    await until(() => h.ev("!document.querySelector('#chat-dialog-err').hidden && !document.querySelector('#chat-dialog-confirm').disabled && document.querySelector('#chat-dialog-err').textContent !== 'Enter a bot name.'"), "invalid name rejected");
    assert.equal(await h.ev("document.querySelector('#chat-dialog-input').value"), "Invalid Bot Name!");
    await h.setValue("#chat-dialog-input", C);
    await h.viewport(1920, 1072, "dark");
    await h.capture("5b-create-desktop");
    await h.ev("document.querySelector('#chat-dialog-input').focus()");
    await h.key("Enter");
    await h.ev("(() => { if(!document.querySelector('#chat-dialog-backdrop').hidden) document.querySelector('#chat-dialog-confirm').click(); })()");
    await until(() => h.ev("document.documentElement.dataset.bot === " + J(C) + " && document.querySelector('#chat-dialog-backdrop').hidden"), "created bot opens", 65000);
    const after = (await h.dash("GET", "/api/profiles")).data.profiles.map((p) => p.name);
    assert.deepEqual(after.filter((p) => !before.includes(p)), [C]);
    await h.configure(C);
    await h.reload();
    await h.openBot(C);
    assert.equal(await h.text("#chat-title-text"), C);
    assert.equal(await h.ev("document.querySelector('#chat').dataset.mode"), "home");
  });

  const defaultSoul = (await h.dash("GET", "/api/profiles/default/soul")).data.content;
  const bSoul = (await h.dash("GET", "/api/profiles/" + B + "/soul")).data.content;

  await t.test("P4-R26 personality saved in bot settings affects the reply after reload", async () => {
    await h.openBot(C);
    await send(C, "PERSONA5B initial " + suffix, "Persona none");
    const soul = "Answer briefly. Use PERSONAMARK_FIRST.";
    await savePersona(C, soul);
    assert.equal(fs.readFileSync(path.join(HOME, "profiles", C, "SOUL.md"), "utf8").trim(), soul);
    await h.reload();
    await h.click("#bots-add");
    await h.key("Escape");
    await until(() => h.ev("document.querySelector('#chat-dialog-backdrop').hidden"), "escape closes create dialog");
    await h.openBot(C);
    await h.openBot("default");
    await h.openBot(C);
    // Hermes freezes a session's system prompt; a new chat uses the updated personality.
    await h.click("#new-chat");
    await until(() => h.ev("document.querySelector('#chat').dataset.mode === 'home'"), "new chat");
    await openPersona(C, soul);
    await h.viewport(1920, 1072, "dark");
    await h.capture("5b-settings-desktop");
    await h.viewport(390, 844, "dark");
    await h.capture("5b-settings-mobile");
    await h.viewport(1920, 1072, "dark");
    await h.closeSettings();
    const sid = await send(C, "PERSONA5B saved " + suffix, "PERSONAMARK_FIRST");
    h.sessions[C] = sid;
    assert.ok((await ids(C)).includes(sid));
    assert.equal((await h.dash("GET", "/api/profiles/default/soul")).data.content, defaultSoul);
    assert.equal((await h.dash("GET", "/api/profiles/" + B + "/soul")).data.content, bSoul);
  });

  await t.test("P4-C052 changed personality and instructions affect only their own bot", async () => {
    await h.openBot(C);
    const soul = "Answer in one sentence. Use PERSONAMARK_SECOND.";
    await savePersona(C, soul);
    await h.reload();
    await h.openBot(B);
    await send(B, "PERSONA5B other " + suffix, "Persona none");
    await h.openBot(C);
    await openPersona(C, soul);
    await h.closeSettings();
    await h.click("#new-chat");
    await until(() => h.ev("document.querySelector('#chat').dataset.mode === 'home'"), "new chat");
    await send(C, "PERSONA5B changed " + suffix, "PERSONAMARK_SECOND");
    assert.doesNotMatch(await h.text(), /PERSONAMARK_FIRST/);
    assert.doesNotMatch(J(await h.history(B)), /PERSONAMARK_FIRST|PERSONAMARK_SECOND/);
    assert.equal((await h.dash("GET", "/api/profiles/default/soul")).data.content, defaultSoul);
  });

  await t.test("P4-C051 messages sent after switching among three bots belong to each chosen profile", async () => {
    for (const p of [A, B, C]) {
      await h.openBot(p);
      const message = "Three bot message " + p;
      const sid = await send(p, message);
      assert.ok((await ids(p)).includes(sid));
      const history = await h.history(p, sid);
      const i = history.findIndex((m) => m.role === "user" && String(m.content).includes(message));
      assert.ok(i >= 0 && history.slice(i + 1).some((m) => m.role === "assistant"));
      for (const other of [A, B, C].filter((x) => x !== p)) {
        for (const id of await ids(other)) assert.ok(!J(await h.history(other, id)).includes(message));
      }
      assert.equal(await h.text("#chat-title-text"), p);
    }
  });

  await t.test("P4-RC08 interrupted response recovers only in its original bot and chat", async () => {
    await h.openBot(A);
    const a = await h.ev("document.querySelector('#messages').dataset.sessionId");
    await h.ev("(() => { const original=window.fetch.bind(window); window.__cut={dropped:0,blocked:0,offline:false}; window.__restoreFetch=()=>{window.fetch=original;}; window.fetch=async(input,init)=>{ const u=String(input?.url||input); if(window.__cut.offline && u.includes('/api/chat/events')){window.__cut.blocked++;throw new TypeError('Connection interrupted');} const response=await original(input,init); if(new URL(u,location.href).pathname!=='/api/chat' || !response.body) return response; const reader=response.body.getReader(); let cancelled=false; const body=new ReadableStream({async pull(c){try{const x=await reader.read(); if(cancelled)return; if(x.done){c.close();return;} c.enqueue(x.value); window.__cut.drop=()=>{cancelled=true;window.__cut.dropped++;c.error(new TypeError('Connection interrupted'));reader.cancel().catch(()=>{});};}catch(e){if(!cancelled)c.error(e);}}}); return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers}); }; })()");
    try {
      await h.setValue("#input", "SLOW5B_" + suffix);
      await h.ev("document.querySelector('#composer').requestSubmit()");
      await until(async () => (await h.text()).includes("Partial " + suffix), "partial response in A", 30000);
      await h.openBot(B);
      await until(async () => (await h.text()).includes("Beta history marker " + suffix), "B opened during A");
      await h.setValue("#input", "Unsent draft for B " + suffix);
      const snapshot = () => h.ev("JSON.stringify({bot:document.documentElement.dataset.bot,session:document.querySelector('#messages').dataset.sessionId,history:document.querySelector('#messages').textContent,draft:document.querySelector('#input').value,model:document.querySelector('#active-model').textContent,title:document.querySelector('#model-pill').title,stored:Object.fromEntries(Object.entries(localStorage).filter(([k])=>/model/i.test(k)))})");
      await sleep(300);
      const before = await snapshot();
      const bBefore = [];
      for (const id of await ids(B)) bBefore.push(rows(await h.history(B, id)));
      await h.ev("window.__cut.offline=true;window.__cut.drop();window.dispatchEvent(new Event('offline'))");
      assert.equal(await h.ev("window.__cut.dropped"), 1);
      await sleep(300);
      // Detach the interrupted stream, switch back to A, and make reconnection observable.
      await h.openBot(A);
      await until(() => h.ev("window.__cut.blocked > 0 || document.querySelector('#messages').textContent.includes(" + J("Partial " + suffix) + ")"), "return to A");
      await h.openBot(B);
      await until(() => h.ev("document.querySelector('#input').value === " + J("Unsent draft for B " + suffix)), "B draft");
      await sleep(300);
      const restoredB = await snapshot();
      await h.ev("window.__cut.offline=false;window.dispatchEvent(new Event('online'))");
      const control = await fetch("http://127.0.0.1:19681/release5b", { method: "POST" });
      assert.equal(control.status, 200);
      await until(async () => J(await h.history(A, a)).includes("Recovered " + suffix), "A completed in Hermes", 30000);
      await sleep(1300);
      const afterB = JSON.parse(await snapshot());
      for (const s of [before, restoredB]) {
        const o = JSON.parse(s);
        assert.deepEqual(afterB, o);
      }
      assert.ok(!afterB.history.includes(suffix) || !afterB.history.includes("Recovered " + suffix));
      assert.doesNotMatch(afterB.history, /Partial |Recovered |SLOW5B_/);
      const bAfter = [];
      for (const id of await ids(B)) bAfter.push(rows(await h.history(B, id)));
      assert.deepEqual(bAfter, bBefore);
      for (const id of await ids(B)) assert.doesNotMatch(J(await h.history(B, id)), /Recovered |SLOW5B_/);
      await h.openBot(A);
      await until(async () => (await h.text()).includes("Recovered " + suffix), "A recovered reply", 30000);
      assert.equal(await h.ev("document.querySelector('#messages').dataset.sessionId"), a);
      assert.equal((await h.history(A, a)).filter((m) => m.role === "user" && String(m.content).includes("SLOW5B_" + suffix)).length, 1);
      await send(A, "After interruption " + suffix);
    } finally {
      await fetch("http://127.0.0.1:19681/release5b", { method: "POST" }).catch(() => {});
      await h.ev("window.__restoreFetch()");
    }
  });

  await t.test("P4-S07 bot chats, credentials, memory and tool policies remain isolated", async () => {
    const keyOf = (p) => {
      const text = fs.readFileSync(path.join(HOME, "profiles", p, ".env"), "utf8");
      const m = text.match(/^API_SERVER_KEY\s*=\s*["']?([^\r\n"']+)/m);
      assert.ok(m, "profile has its own API key");
      return m[1];
    };
    const ka = keyOf(A), kb = keyOf(B);
    assert.notEqual(ka, kb);
    for (const key of [ka, KEY]) {
      const denied = await fetch(BASE + "/p/" + B + "/api/sessions/" + h.sessions[B] + "/messages", { headers: { Authorization: "Bearer " + key } });
      assert.ok([401, 403].includes(denied.status), "Hermes rejects another profile's key: " + denied.status);
      await denied.text();
    }
    const allowed = await fetch(BASE + "/p/" + B + "/api/sessions/" + h.sessions[B] + "/messages", { headers: { Authorization: "Bearer " + kb } });
    assert.equal(allowed.status, 200);
    await allowed.text();

    // Hermes exposes per-profile tool policies; connector account policies arrive in chunk 5d.
    const set = await h.dash("PUT", "/api/config?profile=" + A, { profile: A, config: { platform_toolsets: { api_server: ["clarify"] } } });
    assert.equal(set.status, 200, set.text);
    const sidA = await h.newSession(A), sidB = await h.newSession(B);
    const policyA = await h.chat(A, "POLICY5B A " + suffix, sidA);
    const policyB = await h.chat(B, "POLICY5B B " + suffix, sidB);
    const tools = async (p, sid) => {
      const m = (await h.history(p, sid)).filter((x) => x.role === "assistant").map((x) => String(x.content || "")).find((x) => x.startsWith("Tools:"));
      assert.ok(m, "model reported available tools for " + p + " " + (p === A ? policyA : policyB).slice(0, 500));
      return m.slice(6).trim().split(",").filter(Boolean);
    };
    const ta = await tools(A, sidA), tb = await tools(B, sidB);
    assert.ok(ta.includes("clarify"), J(ta));
    assert.ok(!ta.includes("memory"), J(ta));
    assert.ok(tb.includes("memory"), J(tb));
    const beforeA = JSON.stringify([h.stored(A, "memory"), h.stored(A, "user")]);
    await h.chat(A, "MEM5B_memory_DENIED_" + suffix, sidA);
    assert.equal(JSON.stringify([h.stored(A, "memory"), h.stored(A, "user")]), beforeA);
    assert.deepEqual(await h.pending(A), []);

    const bMemory = [h.stored(B, "memory"), h.stored(B, "user")];
    const memB = (await h.api("GET", "/api/bots/" + B + "/memory")).data;
    assert.equal(memB.agent.length, 1);
    assert.equal(memB.user.length, 1);
    await h.chat(B, "MEM5B_memory_RESTRICTED_" + suffix);
    const pending = await h.pending(B);
    assert.equal(pending.length, 1);
    const cross = await h.api("POST", "/api/bots/" + A + "/memory/pending/" + pending[0].id + "/approve", {});
    assert.ok(cross.status >= 400, cross.text);
    await h.api("PUT", "/api/bots/" + A + "/memory", { id: memB.agent[0].id.replace(/^(memory:memory:)\d+/, "$199"), content: "Cross-bot overwrite" });
    assert.deepEqual([h.stored(B, "memory"), h.stored(B, "user")], bMemory);
    assert.equal((await h.pending(B)).length, 1);

    for (const p of [A, B, A]) {
      await h.openBot(p);
      const own = p === A ? "POLICY5B" : "Beta history marker";
      const other = p === A ? "Beta history marker" : "Alpha history marker";
      await until(async () => {
        const visible = await h.text();
        return p === A ? /POLICY5B A |After interruption |Three bot message /.test(visible) : visible.includes(own + " " + suffix);
      }, "own history");
      assert.ok(!(await h.text()).includes(other));
      await h.openMemory(p);
      const visible = (await h.memoryUi()).map((g) => g.items);
      assert.deepEqual(visible, [h.stored(p, "memory"), h.stored(p, "user")]);
      if (p === A) assert.doesNotMatch(await h.text("#settings-layer"), /Agent B private|User B private|Memory RESTRICTED/);
      await h.closeSettings();
    }
    const discard = await h.api("POST", "/api/bots/" + B + "/memory/pending/" + pending[0].id + "/discard", {});
    assert.equal(discard.status, 200, discard.text);
    await h.openBot(A);
    await send(A, "After isolation check " + suffix);

    const browser = await h.ev("JSON.stringify({html:document.documentElement.outerHTML,local:Object.assign({},localStorage),session:Object.assign({},sessionStorage)})");
    const publicFiles = ["/bots.js", "/memory-settings.js", "/bot-settings.js", "/"];
    for (const f of publicFiles) await h.api("GET", f);
    for (const secret of [ka, kb, KEY, TOKEN]) {
      assert.equal(browser.includes(secret), false, "browser must not receive credentials");
      assert.equal(h.exposed.some((x) => x.includes(secret)), false, "responses must not contain credentials");
    }
    const blocked = await h.api("GET", "/hermes/api/env");
    assert.ok(blocked.status >= 400);
    assert.deepEqual(await h.ev("window.__errors"), []);
  });

  await t.test("5b bot screens have no horizontal overflow on mobile, tablet and desktop", async () => {
    for (const [w, height] of [[390, 844], [390, 508], [768, 1024], [1280, 800], [1920, 1072]]) {
      await h.viewport(w, height, "dark");
      await h.openBot(B);
      if (w < 700) await h.click("#sidebar-expand");
      await h.capture(w === 390 && height === 844 ? "5b-list-mobile" : w === 1920 ? "5b-list-desktop" : "");
      const overflow = () => h.ev("document.documentElement.scrollWidth > window.innerWidth");
      assert.equal(await overflow(), false, "sidebar " + w + "x" + height);
      await h.openMemory(B);
      assert.equal(await overflow(), false, "memory " + w + "x" + height);
      await h.closeSettings();
    }
    assert.deepEqual(await h.ev("window.__errors"), []);
  });
});
