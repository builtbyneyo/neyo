import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openCdpPage, startUiHarness } from "./browser-harness.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label) {
  let last;
  for (let i = 0; i < 200; i++) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " (" + String(last) + ")");
}

const INIT = [
  "window.control={holdImages:false,holdSend:false,releases:[]};",
  "const originalFetch=window.fetch.bind(window);",
  "window.fetch=async(u,o={})=>{const url=String(u);",
  "if(url==='/api/chat'&&window.control.holdSend){window.control.sendWaiting=true;await new Promise(r=>window.control.releases.push(r));if(window.control.network)throw new TypeError('offline');return new Response(JSON.stringify({message:'Send failed'}),{status:502,headers:{'Content-Type':'application/json'}});}",
  "const response=await originalFetch(u,o);",
  "if(url.startsWith('/api/chat/attachments?')&&o.method==='POST'&&window.control.holdImages){await new Promise(r=>window.control.releases.push(r));}",
  "return response;};",
].join("");

async function setup(t) {
  const h = await startUiHarness();
  t.after(() => h.close());
  const second = h.sessions.get("api_arch");
  second.archived = false;
  second.title = "Second Chat";
  const c = await openCdpPage(h.baseUrl, 1280, 800, t, INIT);
  const ev = c.evalJs;
  const file = path.join(h.dataDir, "attachments", "index.json");
  const index = () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const names = () => Object.values(index()).map((r) => r.name).sort();
  const open = async (id) => {
    await until(() => ev('Boolean(document.querySelector(\'.session-row[data-id="' + id + '"] .session\'))'), "session " + id);
    await ev('(document.querySelector(\'.session-row[data-id="' + id + '"] .session\').click(),true)');
    await until(() => ev('document.querySelector(\'.session-row[data-id="' + id + '"]\')?.dataset.active === "true" && !document.querySelector("#messages").dataset.loading && document.querySelector("#messages").textContent.length > 0'), "open " + id);
  };
  const fresh = async () => { await ev("(document.querySelector('#new-chat').click(),true)"); };
  const add = async (files) => {
    await ev('(() => { const dt=new DataTransfer(); for (const f of ' + JSON.stringify(files) + ') { if(f==="image"){const cv=document.createElement("canvas");cv.width=800;cv.height=600;const data=atob(cv.toDataURL("image/png").split(",")[1]);dt.items.add(new File([Uint8Array.from(data,ch=>ch.charCodeAt(0))],"picture.png",{type:"image/png"}));}else dt.items.add(new File(["content"],f,{type:"text/plain"}));} const input=document.querySelector("#attach-file-input");input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));return true;})()');
  };
  const chips = () => ev('[...document.querySelectorAll("#attach-tray .attach-chip")].map(e=>({status:e.dataset.attachStatus,id:e.dataset.attachId||"",name:e.querySelector(".attach-remove").getAttribute("aria-label").replace(/^Remove /,""),error:e.dataset.attachStatus==="error"?e.textContent:""}))');
  const ready = async (count) => until(async () => {
    const list = await chips();
    return list.length === count && list.every((x) => x.status === "ready") && list;
  }, "ready chips " + count);
  const send = async (text) => ev('(() => {const i=document.querySelector("#input");i.value=' + JSON.stringify(text) + ';i.dispatchEvent(new Event("input",{bubbles:true}));document.querySelector("#composer").requestSubmit();return true;})()');
  return { h, c, ev, file, index, names, open, fresh, add, chips, ready, send };
}

test("Reload and switching leave orphaned uploads from blocking new attachments; 11 files are rejected at send", { timeout: 60000 }, async (t) => {
  const x = await setup(t);
  await x.open("api_main");
  await x.add(Array.from({ length: 10 }, (_, i) => "abandoned" + i + ".txt"));
  const abandoned = await x.ready(10);
  // Reload without navigating away in the app leaves the previous composer's uploads on disk.
  await x.c.send("Page.navigate", { url: x.h.baseUrl + "/?reloaded=1" });
  await until(() => x.ev('location.search === "?reloaded=1" && Boolean(document.querySelector("#sessions .session-row"))'), "reload");
  await x.open("api_main");
  assert.equal((await x.chips()).length, 0);
  assert.equal(x.names().length, 10);
  await x.add(["after-reload.txt"]);
  await x.ready(1);
  assert.equal(x.names().length, 11);

  const ids = abandoned.map((a) => a.id);
  const extra = Object.values(x.index()).find((r) => r.name === "after-reload.txt").id;
  const post = (attachmentIds, turnId) => fetch(x.h.baseUrl + "/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turnId, sessionId: "api_main", message: "limit check", attachmentIds }),
  });
  const tooMany = await post([...ids, extra], "limit_eleven");
  assert.equal(tooMany.status, 400);
  assert.equal((await tooMany.json()).error, "too_many_attachments");
  assert.equal((await x.ev('(window.control.releases.length)')), 0);
  await x.send("send after reload");
  await until(() => Object.values(x.index()).find((r) => r.name === "after-reload.txt")?.turnId, "remaining attachment sent");

  const ten = await post(ids, "limit_ten");
  assert.equal(ten.status, 200);
  await ten.text();
});

test("Switching chats during an upload and removing an uploading chip delete only the abandoned uploads", { timeout: 60000 }, async (t) => {
  const x = await setup(t);
  await x.open("api_main");
  await x.add(["finished.txt"]);
  await x.ready(1);
  x.h.control.holdUpload = true;
  await x.add(["delayed.txt", "never-started.txt"]);
  await until(() => x.h.control.uploadWaiters.length === 1, "upload held");
  await x.open("api_arch");
  assert.deepEqual(await x.chips(), []);
  await until(() => !x.names().includes("finished.txt"), "finished upload deleted");
  // A second upload runs while the first remains in flight.
  x.h.control.holdUpload = false;
  await x.add(["image"]);
  await x.ready(1);
  x.h.control.releaseUpload();
  await sleep(300);
  await until(() => JSON.stringify(x.names()) === JSON.stringify(["picture.png"]), "only chat B upload remains");
  assert.deepEqual((await x.chips()).map((a) => a.name), ["picture.png"]);

  x.h.control.holdUpload = true;
  await x.add(["removed.txt"]);
  await until(() => x.h.control.uploadWaiters.length === 1, "second upload held");
  await x.ev('(document.querySelector(\'[aria-label="Remove removed.txt"]\').click(),true)');
  x.h.control.releaseUpload();
  await sleep(300);
  await until(() => JSON.stringify(x.names()) === JSON.stringify(["picture.png"]), "removed upload deleted");
  assert.deepEqual((await x.chips()).map((a) => a.name), ["picture.png"]);
});

for (const mode of ["response", "network"]) {
  test("Failed send (" + mode + ") after switching chats keeps its text and attachments in the original chat", { timeout: 60000 }, async (t) => {
    const x = await setup(t);
    await x.open("api_main");
    await x.add(["image", "keep.txt"]);
    await x.ready(2);
    await x.ev('(Object.assign(window.control,{holdSend:true,network:' + (mode === "network") + '}),true)');
    await x.send("message from A");
    await until(() => x.ev("window.control.sendWaiting"), "send held");
    await x.open("api_arch");
    await x.add(["chat-b.txt"]);
    await x.ready(1);
    await x.ev('(() => {const i=document.querySelector("#input");i.value="draft B";i.dispatchEvent(new Event("input",{bubbles:true}));window.control.holdSend=false;window.control.releases.splice(0).forEach(r=>r());return true;})()');
    await until(() => x.ev('localStorage.getItem("neyo.draft.api_main") === "message from A"'), "original draft restored");
    assert.deepEqual((await x.chips()).map((a) => a.name), ["chat-b.txt"]);
    assert.equal(await x.ev('document.querySelector("#input").value'), "draft B");
    await x.fresh();
    await x.open("api_main");
    assert.deepEqual((await x.ready(2)).map((a) => a.name), ["picture.png", "keep.txt"]);
    assert.equal(await x.ev('document.querySelector("#input").value'), "message from A");
    await x.send("retry from A");
    await until(() => {
      const records = Object.values(x.index());
      return records.length === 2 && records.every((r) => r.turnId && r.sessionId === "api_main");
    }, "both original attachments sent on retry");
  });
}

test("Sending and immediately switching chats preserves sent attachments", { timeout: 60000 }, async (t) => {
  const x = await setup(t);
  await x.open("api_main");
  await x.add(["image", "sent.txt"]);
  await x.ready(2);
  await x.send("sent message");
  await x.open("api_arch");
  await until(() => Object.values(x.index()).filter((r) => r.turnId).length === 2, "sent files bound");
  const image = Object.values(x.index()).find((r) => r.kind === "image");
  const del = await fetch(x.h.baseUrl + "/api/chat/attachments/" + image.id + "?sessionId=api_main", { method: "DELETE" });
  assert.equal(del.status, 409);
  assert.deepEqual(x.names(), ["picture.png", "sent.txt"]);
  await x.open("api_main");
  await until(() => x.ev('Boolean(document.querySelector(".sent-attach-img"))'), "sent image");
});

test("Open composer keeps attachments beyond fifteen minutes and expires only after 24 hours idle", { timeout: 60000 }, async (t) => {
  const x = await setup(t);
  await x.open("api_main");
  await x.add(["idle.txt"]);
  const [chip] = await x.ready(1);
  const age = (ms) => {
    const data = x.index();
    for (const r of Object.values(data)) { r.createdAt = Date.now() - ms; r.lastActiveAt = Date.now() - ms; }
    writeFileSync(x.file, JSON.stringify(data));
  };
  age(30 * 60 * 1000);
  const heartbeat = await x.ev('fetch("/api/chat/attachments/activity",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({attachments:[{id:' + JSON.stringify(chip.id) + ',scope:"api_main"}]})}).then(r=>r.status)');
  assert.equal(heartbeat, 200);
  assert.ok(Date.now() - x.index()[chip.id].lastActiveAt < 60000);
  await x.send("after pause");
  await until(() => x.index()[chip.id]?.turnId, "attachment sent after pause");

  await x.fresh();
  await x.open("api_arch");
  await x.add(["expired.txt"]);
  await x.ready(1);
  age(25 * 60 * 60 * 1000);
  await x.add(["current.txt"]);
  await x.ready(2);
  assert.deepEqual(x.names(), ["current.txt", "idle.txt"]);
});

test("Sent images fit their frame from 701px through 768px", { timeout: 60000 }, async (t) => {
  const x = await setup(t);
  await x.open("api_main");
  await x.add(["image"]);
  await x.ready(1);
  await x.send("image width");
  await until(() => x.ev('Boolean(document.querySelector(".sent-attach-img")?.naturalWidth)'), "image rendered");
  for (const width of [390, 700, 701, 740, 768, 769, 1280]) {
    await x.c.send("Emulation.setDeviceMetricsOverride", { width, height: 1024, deviceScaleFactor: 1, mobile: width <= 700 });
    await sleep(120);
    const box = await x.ev('(() => {const i=document.querySelector(".sent-attach-img");const b=i.parentElement;return {image:i.getBoundingClientRect().width,frame:b.clientWidth,overflow:b.scrollWidth-b.clientWidth};})()');
    assert.ok(box.image <= box.frame + 0.5, width + "px: " + JSON.stringify(box));
    assert.equal(box.overflow, 0, width + "px: " + JSON.stringify(box));
  }
});
