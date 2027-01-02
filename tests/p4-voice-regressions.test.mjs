import test from "node:test";
import assert from "node:assert/strict";
import { openCdpPage, startUiHarness } from "./browser-harness.mjs";
import { stripMarkdownForSpeech, splitSpeechChunks, mapSpeechError } from "../public/speech-common.js";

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

const INIT = [
  "window.fake={streams:[],audio:[],audioCtxInClick:false,unlockInClick:false,inClick:false,level:0,playFail:false,errors:[]};",
  "const f=window.fake;",
  "window.addEventListener(\"error\",e=>f.errors.push(e.message));",
  "window.addEventListener(\"unhandledrejection\",e=>f.errors.push(String(e.reason)));",
  "document.addEventListener(\"click\",()=>{f.inClick=true;queueMicrotask(()=>{f.inClick=false;});},true);",
  "function makeStream(){const t=new EventTarget();Object.assign(t,{enabled:true,readyState:\"live\",stop(){this.readyState=\"ended\";}});return {getTracks:()=>[t],getAudioTracks:()=>[t]};}",
  "Object.defineProperty(navigator,\"mediaDevices\",{configurable:true,value:{getUserMedia:async()=>{const s=makeStream();f.streams.push(s);return s;}}});",
  "window.MediaRecorder=class extends EventTarget{static isTypeSupported(){true}constructor(s){super();this.stream=s;this.mimeType=\"audio/webm\";this.state=\"inactive\";}start(){this.state=\"recording\";f.recorder=this;}stop(){if(this.state===\"inactive\")return;this.state=\"inactive\";setTimeout(()=>{this.ondataavailable?.({data:new Blob([\"audio\"],{type:\"audio/webm\"})});this.dispatchEvent(new Event(\"stop\"));},0);}};",
  "window.AudioContext=class{constructor(){this.state=\"suspended\";if(f.inClick)f.audioCtxInClick=true;}createMediaStreamSource(){return {connect(){}};}createAnalyser(){return {fftSize:128,frequencyBinCount:128,getByteTimeDomainData(b){for(let i=0;i<b.length;i++)b[i]=128+(i%2?1:-1)*Math.round(f.level*100);}};}async resume(){this.state=\"running\";}async close(){this.state=\"closed\";}};",
  "window.Audio=class{constructor(src){this.src=src||\"\";this.plays=0;this.removedSrc=0;f.audio.push(this);}removeAttribute(k){if(k===\"src\"){this.src=\"\";this.removedSrc++;}}play(){if(this.src&&this.src.includes(\"UklGRigAAABXQVZF\")){if(f.inClick)f.unlockInClick=true;return Promise.resolve();}this.plays++;this.playing=true;if(f.playFail){this.playing=false;return Promise.reject(Object.assign(new Error(\"blocked\"),{name:\"NotAllowedError\"}));}setTimeout(()=>this.onplaying?.(),0);return Promise.resolve();}pause(){this.playing=false;}end(){this.playing=false;this.onended?.();}};",
].join("\n");

test("Voice check #6: stripMarkdownForSpeech and splitSpeechChunks", () => {
  const md = "## Heading\n\nHere is **bold** and *italic* and [a link](https://example.com) and \x60inline\x60 code.\n\n- First item\n- Second item\n\n> Quoted line";
  const clean = stripMarkdownForSpeech(md);
  assert.equal(/[#*\x60>\[\]]/.test(clean), false, "markdown symbols stripped: " + clean);
  assert.match(clean, /Heading/);
  assert.match(clean, /bold/);
  assert.match(clean, /a link/);
  assert.equal(clean.includes("https://example.com"), false);
  const longText = Array.from({ length: 12 }, (_, i) => "Sentence number " + (i + 1) + " has plenty of words to test chunking properly.").join(" ");
  const chunks = splitSpeechChunks(longText, 250);
  assert.ok(chunks.length >= 3, "expected multiple chunks, got " + chunks.length);
  for (const c of chunks) assert.ok(c.length <= 250, "chunk exceeds limit: " + c.length);
  assert.equal(mapSpeechError({ code: "playback_failed" }, "live"), "Speech playback failed. Try again.");
});

test("Voice checks #1-#8 browser regressions", { timeout: 45000 }, async (t) => {
  const h = await startUiHarness();
  t.after(() => h.close());
  h.enableVoice();
  const longMsg = "**Intro.** " + Array.from({ length: 14 }, (_, i) => "Sentence " + (i + 1) + " is here to exceed six hundred characters cleanly.").join(" ");
  h.messages.get("api_main")[1].content = longMsg;
  const c = await openCdpPage(h.baseUrl, 1280, 800, t, INIT);
  const run = (expr) => c.evalJs(expr);
  const click = (sel) => run("document.querySelector(" + JSON.stringify(sel) + ").click(), true");
  const wait = (expr) => until(() => run(expr), expr);

  await wait("Boolean(document.querySelector('.session-row[data-id=\"api_main\"] .session'))");
  await click('.session-row[data-id="api_main"] .session');
  await wait("document.querySelectorAll('#messages .message').length > 0 && !document.querySelector('#messages').dataset.loading");

  // Voice check #2, #3, #4, #7: dictation with existing draft keeps #voice-btn visible, locks #input, Escape closes overlay first, Transcribing untruncated
  await run("(() => { const i=document.querySelector('#input'); i.value='existing draft'; i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
  await click("#mic-btn");
  await wait("document.querySelector('#composer').dataset.dictation === 'recording'");
  assert.notEqual(await run("getComputedStyle(document.querySelector('#voice-btn')).display"), "none", "Voice check #2: #voice-btn visible during dictation with draft");
  assert.equal(await run("document.querySelector('#input').readOnly"), true, "Voice check #7: #input locked during dictation");
  // Voice check #7: pressing Enter/submit during dictation must not send a turn
  await run("document.querySelector('#composer').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})),true");
  await sleep(120);
  assert.equal(h.turns.length, 0, "Voice check #7: submit ignored during dictation");
  // Voice check #4: open model menu overlay, press Escape -> closes overlay, dictation stays recording
  await click("#sidebar-search");
  await wait("!document.querySelector('#chat-search-backdrop').hidden");
  await run("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),true");
  await wait("document.querySelector('#chat-search-backdrop').hidden");
  assert.equal(await run("document.querySelector('#composer').dataset.dictation"), "recording", "Voice check #4: Escape closed overlay without cancelling dictation");
  // Voice check #3: check transcribing CSS width/truncation
  await run("document.querySelector('#composer').dataset.dictation='transcribing';const d=document.querySelector('#dictation-bar');d.innerHTML='<span class=\"dictation-transcribing\">Transcribing...</span>';true");
  const trunc = await run("(() => { const el=document.querySelector('.dictation-transcribing'); const cs=getComputedStyle(el); return { w: el.scrollWidth, cw: el.clientWidth, to: cs.textOverflow }; })()");
  assert.ok(trunc.cw >= trunc.w - 1, "Voice check #3: Transcribing... not clipped: " + JSON.stringify(trunc));
  // Cancel dictation via Escape now that no overlay is open
  await run("document.querySelector('#composer').dataset.dictation='recording';document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),true");
  await wait("!document.querySelector('#composer').dataset.dictation");
  assert.equal(await run("document.querySelector('#input').readOnly"), false, "Voice check #7: #input unlocked after dictation");

  // Voice check #1 & #6: Read aloud unlocks shared Audio inside click, strips Markdown, chunks & prefetches, clears with removeAttribute
  await click('.message[data-role="assistant"] [aria-label="More message actions"]');
  await wait("[...document.querySelectorAll('.smenu-item')].some(e=>e.textContent.includes('Read aloud'))");
  await run("[...document.querySelectorAll('.smenu-item')].find(e=>e.textContent.includes('Read aloud')).click(),true");
  await wait("fake.audio.length === 1 && fake.audio[0].plays === 1 && fake.audio[0].playing");
  assert.equal(await run("fake.unlockInClick"), true, "Voice check #1: shared Audio unlocked inside click");
  const speakCalls = h.control.audio.filter(a => a.path.endsWith("/speak"));
  assert.ok(speakCalls.length >= 2, "Voice check #6: chunk 0 playing while chunk 1 prefetched, calls=" + speakCalls.length);
  assert.equal(speakCalls[0].body.text.includes("**"), false, "Voice check #6: markdown stripped");
  await click(".read-aloud-stop");
  assert.ok(await run("fake.audio[0].removedSrc >= 1"), "Voice check #1: removeAttribute(src) used on stop");

  // Voice check #1 playback_failed error mapping (not Microphone access is blocked)
  await run("fake.playFail = true; true");
  await click('.message[data-role="assistant"] [aria-label="More message actions"]');
  await wait("[...document.querySelectorAll('.smenu-item')].some(e=>e.textContent.includes('Read aloud'))");
  await run("[...document.querySelectorAll('.smenu-item')].find(e=>e.textContent.includes('Read aloud')).click(),true");
  await wait("Boolean(document.querySelector('#toast')?.textContent)");
  const toastText = await run("document.querySelector('#toast').textContent");
  assert.match(toastText, /read this message aloud/i, "Voice check #1: read aloud playback error maps cleanly, got: " + toastText);
  assert.equal(toastText.includes("Microphone"), false);
  await run("fake.playFail = false; true");

  // Voice check #8: stale dictation error cleared when starting live voice + Voice check #1 AudioContext created in click
  await run("const e=document.querySelector('#error'); e.textContent='stale error'; e.hidden=false; true");
  await click("#voice-btn");
  await wait("document.querySelector('#voice-stage').dataset.status === 'listening'");
  assert.equal(await run("fake.audioCtxInClick"), true, "Voice check #1: AudioContext created inside click");
  assert.equal(await run("document.querySelector('#error').textContent"), "", "Voice check #8: stale error cleared");

  // Voice check #5: silence before speech does NOT hit cap; 850ms silence after speech ends turn cleanly
  await sleep(1000);
  assert.equal(await run("document.querySelector('#voice-stage').dataset.status"), "listening", "Voice check #5: still listening before speech");
  await run("fake.level = 0.3; true");
  await sleep(250);
  await run("fake.level = 0; true");
  await wait("document.querySelector('#voice-stage').dataset.status === 'speaking'");
  await run("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),true");
  await wait("document.querySelector('#voice-stage').hidden");
  assert.deepEqual(await run("fake.errors"), []);
});
