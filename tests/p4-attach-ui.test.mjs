import test from "node:test";
import assert from "node:assert/strict";
import { PNG_1X1_B64, openCdpPage, startUiHarness } from "./browser-harness.mjs";

test("Chunk 3 UI: desktop attach menu, image/PDF/error chips, lightbox, mobile sheet, Search modal, and 0 overflow", async (t) => {
  const h = await startUiHarness();
  t.after(() => h.close());
  const cdp = await openCdpPage(h.baseUrl, 1280, 800, t);

  // 1. Desktop attach menu: 240px width, single "Upload a file" row, real click via elementFromPoint
  const menuInfo = await cdp.evalJs(`(async () => {
    for (let i = 0; i < 300; i++) { if (document.getElementById("attach-btn") && document.querySelector(".session-row")) break; await new Promise((r) => setTimeout(r, 50)); }
    const btn = document.getElementById("attach-btn");
    btn.click();
    const menu = document.getElementById("attach-menu");
    const r = menu.getBoundingClientRect();
    const rows = [...menu.querySelectorAll("button")].map(b => b.textContent.trim());
    const hit = document.elementFromPoint(r.left + 20, r.top + 16);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return { open: !menu.hidden, width: Math.round(r.width), rows, clickable: Boolean(hit && menu.contains(hit)) };
  })()`);
  assert.equal(menuInfo.width, 240);
  assert.deepEqual(menuInfo.rows, ["Upload a file", "Tools"]);
  assert.equal(menuInfo.clickable, true);

  // 2. Upload image + PDF + empty error file via DataTransfer onto file input
  const chipsInfo = await cdp.evalJs(`(async () => {
    const input = document.getElementById("attach-file-input");
    const pngBytes = Uint8Array.from(atob("${PNG_1X1_B64}"), c => c.charCodeAt(0));
    const pdfBytes = new TextEncoder().encode("%PDF-1.4" + String.fromCharCode(10) + "%%EOF" + String.fromCharCode(10));
    const dt = new DataTransfer();
    dt.items.add(new File([pngBytes], "shot.png", { type: "image/png" }));
    dt.items.add(new File([pdfBytes], "guide.pdf", { type: "application/pdf" }));
    dt.items.add(new File([], "empty.txt", { type: "text/plain" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 40; i++) { if (document.querySelector(".attach-chip-image") && document.querySelector(".attach-chip-file:not(.is-error)") && document.querySelector(".attach-chip-error")) break; await new Promise(r => setTimeout(r, 80)); }
    const imgChip = document.querySelector(".attach-chip-image");
    const docChip = document.querySelector(".attach-chip-file:not(.is-error)");
    const errChip = document.querySelector(".attach-chip-error");
    const alertEl = document.querySelector('[role="alert"]');
    const sendDisabledWithErr = document.getElementById("send-btn").disabled;
    const ir = imgChip?.getBoundingClientRect();
    const dr = docChip?.getBoundingClientRect();
    return {
      imgW: ir ? Math.round(ir.width) : 0,
      imgH: ir ? Math.round(ir.height) : 0,
      docW: dr ? Math.round(dr.width) : 0,
      docH: dr ? Math.round(dr.height) : 0,
      hasErr: Boolean(errChip),
      alertText: alertEl?.textContent?.trim() || "",
      sendDisabledWithErr,
    };
  })()`);
  assert.equal(chipsInfo.imgW, 64);
  assert.equal(chipsInfo.imgH, 64);
  assert.equal(chipsInfo.docW, 242);
  assert.equal(chipsInfo.docH, 66);
  assert.equal(chipsInfo.hasErr, true);
  assert.equal(chipsInfo.sendDisabledWithErr, true);

  if (process.env.NEYO_CAP_DIR) {
    mkdirSync(process.env.NEYO_CAP_DIR, { recursive: true });
    const snap = async (name) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path.join(process.env.NEYO_CAP_DIR, name), Buffer.from(data, "base64"));
    };
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.getElementById('attach-btn').click();");
    await new Promise((r) => setTimeout(r, 180));
    await snap("desktop-dark-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'light';");
    await new Promise((r) => setTimeout(r, 120));
    await snap("desktop-light-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 180));
    await cdp.evalJs("document.getElementById('attach-btn').click();");
    await new Promise((r) => setTimeout(r, 250));
    await snap("mobile-dark-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'light';");
    await new Promise((r) => setTimeout(r, 120));
    await snap("mobile-light-attach.png");
    await cdp.evalJs("document.documentElement.dataset.theme = 'dark'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 150));
  }

  // 3. Remove error chip -> Send becomes enabled; send image+PDF -> lightbox opens on image click and Escape closes it
  const lightboxInfo = await cdp.evalJs(`(async () => {
    document.querySelector(".attach-chip-error .attach-remove")?.click();
    await new Promise(r => setTimeout(r, 80));
    const enabledAfterRemove = !document.getElementById("send-btn").disabled;
    document.getElementById("send-btn").click();
    for (let i = 0; i < 40; i++) { if (document.querySelector(".sent-attach-img-btn")) break; await new Promise(r => setTimeout(r, 80)); }
    const sentImg = document.querySelector(".sent-attach-img-btn");
    sentImg?.click();
    await new Promise(r => setTimeout(r, 120));
    const lb = document.getElementById("attach-lightbox");
    const open = Boolean(lb && !lb.hidden);
    const hasClip = Boolean(document.getElementById("attach-lightbox-clip"));
    const hasDl = Boolean(document.getElementById("attach-lightbox-download"));
    const hostPathLeaked = document.body.textContent.includes("C:" + String.fromCharCode(92) + "secret");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    for (let i = 0; i < 30; i++) { if (lb?.hidden) break; await new Promise(r => setTimeout(r, 40)); }
    return { enabledAfterRemove, open, closedAfterEsc: Boolean(lb?.hidden), hasClip, hasDl, hostPathLeaked, hasSentImg: Boolean(sentImg), msgs: document.querySelectorAll(".message").length, tray: document.querySelectorAll(".attach-chip").length, sendHidden: document.getElementById("send-btn").hidden, banner: document.getElementById("hermes-banner")?.textContent || "", rec: document.getElementById("recovery-bar")?.textContent || "", bodySnippet: document.getElementById("messages")?.innerHTML?.slice(0, 200) || "" };
  })()`);
  assert.equal(lightboxInfo.enabledAfterRemove, true);
  if (!lightboxInfo.open) console.log("LIGHTBOX_INFO:", lightboxInfo); assert.equal(lightboxInfo.open, true);
  assert.equal(lightboxInfo.closedAfterEsc, true);
  assert.equal(lightboxInfo.hasClip, true);
  assert.equal(lightboxInfo.hasDl, true);
  assert.equal(lightboxInfo.hostPathLeaked, false);

  // 4. Design re-review Search modal: #session-menu z-index 58 above Search, restore archived chat, Escape closes Search
  const searchInfo = await cdp.evalJs(`(async () => {
    const opener = document.getElementById("sidebar-search");
    opener.click();
    await new Promise(r => setTimeout(r, 150));
    const dlg = document.getElementById("chat-search-dialog");
    const archTab = dlg.querySelector('[data-filter="archived"]');
    archTab?.click();
    for (let i = 0; i < 30; i++) { if (dlg.querySelector(".session-more")) break; await new Promise(r => setTimeout(r, 80)); }
    const moreBtn = dlg.querySelector(".session-more");
    moreBtn?.click();
    await new Promise(r => setTimeout(r, 100));
    const menu = document.getElementById("session-menu");
    const menuZ = Number(getComputedStyle(menu).zIndex) || 0;
    const dlgZ = Number(getComputedStyle(dlg).zIndex) || 0;
    const mr = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(mr.left + 15, mr.top + 15);
    const menuClickable = Boolean(hit && menu.contains(hit));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 80));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    for (let i = 0; i < 30; i++) { if (document.getElementById("chat-search-backdrop")?.hidden) break; await new Promise(r => setTimeout(r, 40)); }
    return { menuZ, dlgZ, menuClickable, closedAfterEsc: Boolean(document.getElementById("chat-search-backdrop")?.hidden), hasMore: Boolean(moreBtn), menuHidden: menu.hidden, mr: { x: Math.round(mr.left), y: Math.round(mr.top), w: Math.round(mr.width) }, hitTag: hit?.tagName + "#" + (hit?.id || hit?.className || ""), rowsCount: dlg.querySelectorAll(".session-row").length };
  })()`);
  assert.ok(searchInfo.menuZ > searchInfo.dlgZ, "session menu z-index must exceed search dialog z-index");
  if (!searchInfo.menuClickable) console.log("SEARCH_INFO:", searchInfo); assert.equal(searchInfo.menuClickable, true);
  assert.equal(searchInfo.closedAfterEsc, true);

  // 5. 0 horizontal overflow across desktop, tablet, mobile, and mobile short (390x508)
  for (const [w, ht] of [[1920, 1072], [1280, 800], [768, 1024], [390, 844], [390, 508]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: ht, deviceScaleFactor: 1, mobile: w < 700 });
    await new Promise((r) => setTimeout(r, 120));
    const ov = await cdp.evalJs("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    assert.ok(ov <= 1, "overflow at " + w + "x" + ht + ": " + ov);
  }
});
