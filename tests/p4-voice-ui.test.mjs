import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openCdpPage, startUiHarness } from "./browser-harness.mjs";

const INIT = "window.fake={streams:[],requests:0,level:0,deny:\"\",delay:false,pending:[],audio:[],external:[],cloud:0,errors:[],disconnect:false,states:[]};\nconst f=window.fake;\nwindow.addEventListener(\"error\",e=>f.errors.push(e.message));\nwindow.addEventListener(\"unhandledrejection\",e=>f.errors.push(String(e.reason)));\nfunction makeStream(){const track=new EventTarget();Object.assign(track,{enabled:true,readyState:\"live\",stop(){this.readyState=\"ended\";}});const stream={getTracks:()=>[track],getAudioTracks:()=>[track]};return stream;}\nObject.defineProperty(navigator,\"mediaDevices\",{configurable:true,value:{getUserMedia:async()=>{f.requests++;if(f.delay)await new Promise(r=>f.pending.push(r));if(f.deny){const e=new Error(f.deny);e.name=f.deny;throw e;}const s=makeStream();f.streams.push(s);return s;}}});\nf.active=()=>f.streams.flatMap(s=>s.getTracks()).filter(t=>t.readyState===\"live\").length;\nwindow.MediaRecorder=class extends EventTarget{static isTypeSupported(){return true;}constructor(s){super();this.stream=s;this.mimeType=\"audio/webm\";this.state=\"inactive\";}start(){if(f.recorderFail)throw new Error(\"recorder failed\");this.state=\"recording\";f.recorder=this;}stop(){if(this.state===\"inactive\")return;this.state=\"inactive\";setTimeout(()=>{this.ondataavailable?.({data:new Blob([\"recorded audio\"],{type:\"audio/webm\"})});this.dispatchEvent(new Event(\"stop\"));},0);}};\nwindow.AudioContext=class{constructor(){this.state=\"running\";}createMediaStreamSource(){return {connect(){}};}createAnalyser(){return {fftSize:128,frequencyBinCount:128,getByteTimeDomainData(b){for(let i=0;i<b.length;i++)b[i]=128+(i%2?1:-1)*Math.round(f.level*100);}};}async resume(){}async close(){this.state=\"closed\";}};\nwindow.Audio=class{constructor(src){this.src=src||\"\";this.plays=0;f.audio.push(this);}removeAttribute(k){if(k===\"src\")this.src=\"\";}play(){if(this.src&&!this.src.includes(\"UklGRigAAABXQVZF\")){this.plays++;this.playing=true;setTimeout(()=>{if(f.playFail)this.onerror?.();else this.onplaying?.();},0);}return Promise.resolve();}pause(){this.playing=false;}end(){this.playing=false;this.onended?.();}};\nwindow.SpeechRecognition=window.webkitSpeechRecognition=class{constructor(){f.cloud++;}start(){f.cloud++;}};\nconst nativeFetch=window.fetch.bind(window);window.fetch=(u,o)=>{const url=new URL(String(u),location.href);if(url.origin!==location.origin)f.external.push(url.href);if(url.pathname===\"/api/chat\"&&f.disconnect)return Promise.reject(new TypeError(\"offline\"));return nativeFetch(u,o);};\nnew MutationObserver(()=>{const stage=document.querySelector(\"#voice-stage\");if(stage&&!stage.hidden){const s=stage.dataset.status;if(f.states.at(-1)!==s)f.states.push(s);}}).observe(document,{subtree:true,attributes:true,attributeFilter:[\"data-status\",\"hidden\"],childList:true});";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(40);
  }
  throw new Error("Timed out: " + label + " (" + String(last) + ")");
}

async function setup(t) {
  const h = await startUiHarness();
  t.after(() => h.close());
  h.enableVoice();
  Object.assign(h.sessions.get("api_arch"), { archived: false, title: "Second Chat" });
  const c = await openCdpPage(h.baseUrl, 1280, 800, t, INIT);
  const ev = (expression) => c.evalJs("(async () => { " + expression + " })()");
  const run = (expression) => c.evalJs(expression);
  const click = (selector) => run("document.querySelector(" + JSON.stringify(selector) + ").click(), true");
  const wait = (expression, timeout) => until(() => run(expression), expression, timeout);
  const active = () => run("fake.active()");
  const escape = () => run("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),true");
  const open = async (id) => {
    await wait("Boolean(document.querySelector('.session-row[data-id=\"" + id + "\"] .session'))");
    await click('.session-row[data-id="' + id + '"] .session');
    await wait("document.querySelector('.session-row[data-id=\"" + id + "\"]')?.dataset.active === 'true' && document.querySelectorAll('#messages .message').length > 0 && !document.querySelector('#messages').dataset.loading");
  };
  const draft = (text) => run("(() => {const i=document.querySelector('#input');i.value=" + JSON.stringify(text) + ";i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()");
  const dictate = async () => {
    await click("#mic-btn");
    await wait("Boolean(document.querySelector('#dictation-finish')) && fake.active() === 1");
  };
  const voice = async () => {
    await click("#voice-btn");
    await wait("document.querySelector('#voice-stage').dataset.status === 'listening' && fake.active() === 1");
  };
  const read = async () => {
    await click('.message[data-role="assistant"] [aria-label="More message actions"]');
    await wait("[...document.querySelectorAll('.smenu-item')].some(e=>/Read aloud|Stop reading aloud/.test(e.textContent))");
    await run("[...document.querySelectorAll('.smenu-item')].find(e=>/Read aloud|Stop reading aloud/.test(e.textContent)).click(),true");
  };
  await open("api_main");
  return { h, c, ev, run, click, wait, active, escape, open, draft, dictate, voice, read };
}

test("P4-R09 dictation inserts editable text at the caret, cancels safely, and never sends automatically", { timeout: 30000 }, async (t) => {
  const x = await setup(t);
  assert.equal(await x.run("fake.requests"), 0);
  assert.equal(await x.active(), 0);
  await x.draft("Hello world");
  await x.run("document.querySelector('#input').setSelectionRange(5,5),true");
  await x.dictate();
  assert.equal(await x.run("document.querySelector('#voice-stage').hidden"), true);
  assert.equal(await x.run("document.querySelectorAll('#dictation-bar .dictation-dot').length"), 16);
  await x.click("#dictation-cancel");
  assert.equal(await x.active(), 0);
  assert.equal(await x.run("document.querySelector('#input').value"), "Hello world");
  assert.equal(x.h.control.audio.filter(a => a.path.endsWith("transcribe")).length, 0);

  await x.run("document.querySelector('#mic-btn').focus(),document.querySelector('#input').setSelectionRange(5,5),true");
  await x.dictate();
  assert.equal(await x.run("document.activeElement.id"), "dictation-finish");
  await x.click("#dictation-finish");
  assert.equal(await x.active(), 0);
  await x.wait("document.querySelector('#input').value === 'Hello spoken words world'");
  assert.equal(x.h.turns.length, 0);

  x.h.control.transcript = "";
  await x.dictate();
  await x.click("#dictation-finish");
  await x.wait("document.querySelector('#error').textContent === \"Didn't catch that. Try again.\"");
  assert.equal(await x.run("document.querySelector('#input').value"), "Hello spoken words world");

  x.h.control.transcript = "<img src=x onerror=alert(1)>";
  await x.dictate();
  await x.click("#dictation-finish");
  await x.wait("document.querySelector('#input').value.includes('<img')");
  assert.equal(await x.run("document.querySelectorAll('#composer img').length"), 0);
  await x.run("document.querySelector('#composer').requestSubmit(),true");
  await until(() => x.h.turns.length === 1, "dictated message sent once");
});

test("P4-R10 read aloud speaks only the chosen assistant message and stops on menu, button, edit and navigation", { timeout: 30000 }, async (t) => {
  const x = await setup(t);
  assert.equal(await x.run("document.querySelector('.message[data-role=\"assistant\"] .message-clipboard').getAttribute('aria-label')"), "Copy");
  await x.read();
  await x.wait("fake.audio.length === 1 && fake.audio[0].playing");
  assert.deepEqual(x.h.control.audio.filter(a => a.path.endsWith("/speak")).map(a => a.body.text.trim()), ["Hi there"]);
  assert.equal(await x.active(), 0);
  assert.equal(await x.run("document.querySelector('.message-clipboard[aria-label=\"Copy\"]') !== null"), true);
  assert.equal(await x.run("document.querySelector('.message[data-role=\"assistant\"] .message-clipboard').nextElementSibling.classList.contains('read-aloud-stop')"), true);
  await x.click(".read-aloud-stop");
  assert.equal(await x.run("fake.audio[0].playing"), false);
  assert.equal(await x.run("document.querySelectorAll('.read-aloud-stop').length"), 0);

  await x.read();
  await x.wait("fake.audio.length === 1 && fake.audio[0].plays === 2 && fake.audio[0].playing");
  await x.read();
  assert.equal(await x.run("fake.audio[0].playing"), false);

  await x.read();
  await x.wait("fake.audio.length === 1 && fake.audio[0].plays === 3 && fake.audio[0].playing");
  await x.open("api_arch");
  assert.equal(await x.run("fake.audio[0].playing"), false);
});

test("P4-R08 P4-A08 P4-X16 live voice completes two turns with keyboard mute, unmute and Escape", { timeout: 30000 }, async (t) => {
  const x = await setup(t);
  await x.voice();
  assert.equal(await x.run("document.querySelector('#voice-stage').getAttribute('aria-label')"), "Neyo Voice");
  assert.equal(await x.run("document.querySelector('#voice-btn').getAttribute('aria-label')"), "Neyo Voice");
  for (let i = 0; i < 2; i++) {
    x.h.control.transcript = "spoken turn " + (i + 1);
    await x.run("fake.level=0.3,true");
    await sleep(300);
    await x.run("fake.level=0,true");
    await x.wait("fake.audio.length === 1 && fake.audio[0].plays === " + (i + 1) + " && document.querySelector('#voice-stage').dataset.status === 'speaking'");
    assert.equal(await x.run("document.querySelector('#voice-sr-status').textContent"), "Speaking");
    if (i === 0) {
      await x.click("#voice-mute");
      await x.wait("document.querySelector('#voice-stage').dataset.status === 'muted'");
      assert.equal(await x.run("fake.streams[0].getAudioTracks()[0].enabled"), false);
      await x.click("#voice-mute");
      await x.wait("document.querySelector('#voice-stage').dataset.status === 'speaking'");
    }
    await x.run("fake.audio[0].end(),true");
    await x.wait("document.querySelector('#voice-stage').dataset.status === 'listening'");
  }
  assert.deepEqual(x.h.turns.map(t => t.message), ["spoken turn 1", "spoken turn 2"]);
  assert.deepEqual(await x.run("fake.states.slice(0,7)"), ["connecting", "listening", "thinking", "speaking", "muted", "speaking", "listening"]);

  await x.click("#voice-mute");
  const before = x.h.control.audio.filter(a => a.path.endsWith("transcribe")).length;
  await x.run("fake.level=0.3,true");
  await sleep(1200);
  await x.run("fake.level=0,true");
  assert.equal(x.h.control.audio.filter(a => a.path.endsWith("transcribe")).length, before);
  await x.click("#voice-mute");
  await x.escape();
  await x.wait("document.querySelector('#voice-stage').hidden");
  assert.equal(await x.active(), 0);
  assert.equal(await x.run("document.activeElement.id"), "voice-btn");
  assert.equal(await x.run("fake.cloud + fake.external.length"), 0);
  assert.deepEqual(await x.run("fake.errors"), []);
});


test("P4-S12 microphone is released on every exit and late permission grants are stopped", { timeout: 45000 }, async (t) => {
  const x = await setup(t);
  const exits = [
    ["switch", () => x.open("api_arch")],
    ["escape", () => x.escape()],
    ["pagehide", () => x.run("window.dispatchEvent(new Event('pagehide')),true")],
  ];
  for (const kind of ["dictation", "voice"]) {
    for (const [name, exit] of exits) {
      await x.open("api_main");
      if (kind === "dictation") await x.dictate(); else await x.voice();
      assert.equal(await x.active(), 1);
      await exit();
      await x.wait("fake.active() === 0");

      await x.open("api_main");
      await x.run("fake.delay=true,true");
      await x.click(kind === "dictation" ? "#mic-btn" : "#voice-btn");
      await x.wait("fake.pending.length === 1");
      const count = await x.run("fake.streams.length");
      await exit();
      await x.run("fake.delay=false,fake.pending.splice(0).forEach(r=>r()),true");
      await x.wait("fake.streams.length === " + (count + 1));
      await sleep(50);
      assert.equal(await x.active(), 0, kind + " late permission after " + name);
    }
  }
  await x.open("api_main");
  await x.voice();
  await x.click("#voice-stop");
  assert.equal(await x.active(), 0);

  await x.voice();
  await x.run("document.querySelector('#new-chat').click(),true");
  assert.equal(await x.active(), 0);

  assert.deepEqual(await x.run("fake.errors"), []);
});

test("P4-E07 P4-RC09 microphone, speech and connection failures release resources and preserve drafts", { timeout: 45000 }, async (t) => {
  const x = await setup(t);
  const failures = [
    ["NotAllowedError", "Microphone access is blocked. Allow it in your browser settings and try again."],
    ["NotFoundError", "No microphone found. Connect a microphone and try again."],
    ["NotReadableError", "Your microphone is in use by another app."],
  ];
  await x.draft("keep draft");
  for (const [name, message] of failures) {
    await x.run("fake.deny=" + JSON.stringify(name) + ",true");
    await x.click("#mic-btn");
    await x.wait("document.querySelector('#error').textContent === " + JSON.stringify(message));
    assert.equal(await x.active(), 0);
    await x.click("#voice-btn");
    await x.wait("document.querySelector('#voice-status').textContent === " + JSON.stringify(message));
    assert.equal(await x.active(), 0);
    await x.escape();
  }
  await x.run("fake.deny='',Object.defineProperty(window,'isSecureContext',{configurable:true,value:false}),true");
  await x.click("#mic-btn");
  await x.wait("document.querySelector('#error').textContent === 'Microphone access requires HTTPS or localhost.'");
  await x.run("Object.defineProperty(window,'isSecureContext',{configurable:true,value:true}),fake.recorderFail=true,true");
  await x.click("#mic-btn");
  await x.wait("document.querySelector('#error').textContent === 'Speech service failed. Try again.'");
  assert.equal(await x.active(), 0);
  await x.click("#voice-btn");
  await x.wait("document.querySelector('#voice-stage').dataset.status === 'error'");
  assert.equal(await x.active(), 0);
  await x.escape();
  await x.run("fake.recorderFail=false,true");

  x.h.control.audioFail = true;
  await x.dictate();
  await x.click("#dictation-finish");
  await x.wait("!document.querySelector('#dictation-bar') && document.querySelector('#error').textContent === 'Speech service failed. Try again.'");
  assert.equal(await x.active(), 0);
  await x.read();
  await x.wait("document.querySelector('#toast').textContent.includes(\"Couldn't read this message aloud.\")");
  x.h.control.audioFail = false;
  assert.equal(await x.run("document.querySelector('#input').value"), "keep draft");

  await x.run("fake.disconnect=true,true");
  // A typed draft hides the voice button; clear only after checking draft preservation above.
  await x.draft("");
  x.h.control.transcript = "retained spoken words";
  await x.voice();
  await x.run("fake.level=0.3,true");
  await sleep(300);
  await x.run("fake.level=0,true");
  await x.wait("document.querySelector('#voice-stage').dataset.status === 'error'");
  assert.equal(await x.run("document.querySelector('#voice-status').textContent"), "Voice connection lost.");
  assert.equal(await x.active(), 0);
  assert.equal(await x.run("document.querySelector('#input').value"), "retained spoken words");
  assert.equal(x.h.turns.length, 0);
  await x.escape();

  await x.draft("");
  await x.run("fake.disconnect=false,true");
  await x.voice();
  await x.run("(() => {const tr=fake.streams.at(-1).getAudioTracks()[0];tr.readyState='ended';tr.dispatchEvent(new Event('ended'));return true;})()");
  await x.wait("document.querySelector('#voice-stage').dataset.status === 'error'");
  assert.equal(await x.active(), 0);
  await x.escape();

  await x.draft("text still works");
  await x.run("document.querySelector('#composer').requestSubmit(),true");
  await until(() => x.h.turns.length === 1, "text chat after voice failure");
  assert.equal(x.h.turns[0].message, "text still works");
  assert.equal(await x.run("fake.cloud + fake.external.length"), 0);
});

test("Voice surfaces fit desktop and mobile widths and respect reduced motion", { timeout: 45000 }, async (t) => {
  const x = await setup(t);
  await x.c.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const captureDir = process.env.NEYO_CAPTURE_DIR || "";
  const capture = async (name) => {
    if (!captureDir) return;
    mkdirSync(captureDir, { recursive: true });
    await sleep(200);
    const shot = await x.c.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(path.join(captureDir, name + ".png"), Buffer.from(shot.data, "base64"));
  };
  for (const theme of ["light", "dark"]) {
    await x.run("document.documentElement.dataset.theme=" + JSON.stringify(theme) + ",true");
    for (const [width, height] of [[1280, 800], [390, 844], [768, 1024], [1920, 1072], [390, 508]]) {
      await x.c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      await x.dictate();
      const dict = await x.run("(() => {const d=document.querySelector('.dictation-dot');const b=document.querySelector('#dictation-bar').getBoundingClientRect();return {overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,left:b.left,right:b.right,height:d.getBoundingClientRect().height,width:innerWidth};})()");
      assert.ok(dict.overflow <= 1, JSON.stringify({ width, theme, dict }));
      assert.ok(dict.left >= 0 && dict.right <= width, JSON.stringify({ width, theme, dict }));
      assert.equal(dict.height, 2);
      if (width === 1280 || width === 390 && height === 844) await capture(theme + "-" + width + "-dictation");
      await x.click("#dictation-cancel");

      await x.voice();
      for (const status of ["connecting", "listening", "thinking", "speaking", "error"]) {
        await x.run("window.neyoVoice.setState(" + JSON.stringify({ status, message: status === "error" ? "Microphone access is blocked. Allow it in your browser settings and try again." : "" }) + "),true");
        assert.ok(await x.run("document.documentElement.scrollWidth-document.documentElement.clientWidth") <= 1, width + " " + status);
        if ((width === 1280 || width === 390 && height === 844) && ["listening", "speaking"].includes(status)) await capture(theme + "-" + width + "-" + status);
      }
      await x.click("#voice-stop");
      assert.equal(await x.active(), 0);
    }
  }
  assert.deepEqual(await x.run("fake.errors"), []);
});
