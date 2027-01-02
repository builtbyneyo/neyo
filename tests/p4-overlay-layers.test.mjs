import test from "node:test";
import assert from "node:assert/strict";
import { openCdpPage, startUiHarness } from "./browser-harness.mjs";

const waitRows = `for (let i = 0; i < 300; i++) { if (document.querySelector(".session-row .session-more") && document.getElementById("attach-btn")) break; await new Promise((r) => setTimeout(r, 50)); }`;

function probe(openJs, rootSel) {
  return `(async () => {
    ${waitRows}
    ${openJs}
    await new Promise((r) => setTimeout(r, 250));
    const root = document.querySelector("${rootSel}");
    const items = [...root.querySelectorAll("button, a, input, [role=menuitem], [role=option]")].filter((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && !el.hidden && !el.disabled;
    });
    const misses = [];
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(el === hit || el.contains(hit))) misses.push((el.id || el.className || el.tagName) + " <- " + (hit ? (hit.id || hit.className || hit.tagName) : "none"));
    }
    return { open: !root.hidden, count: items.length, misses, z: getComputedStyle(root).zIndex };
  })()`;
}

const escapeJs = `(async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 250));
  const shown = (sel) => { const el = document.querySelector(sel); return Boolean(el) && !el.hidden; };
  return {
    attach: shown("#attach-menu"),
    search: shown("#chat-search-backdrop"),
    session: shown("#session-menu"),
    dialog: shown("#chat-dialog-backdrop"),
    settings: shown(".settings-layer"),
    account: shown("#account-menu"),
    picker: shown("#model-picker"),
  };
})()`;

const cases = [
  { name: "attach menu", open: 'document.getElementById("attach-btn").click();', root: "#attach-menu", key: "attach" },
  { name: "search", open: 'document.getElementById("sidebar-search").click();', root: "#chat-search-dialog", key: "search" },
  { name: "session menu", open: 'document.querySelector(".session-row .session-more").click();', root: "#session-menu", key: "session" },
  { name: "account menu", open: 'if (innerWidth < 768) document.getElementById("sidebar-expand").click(); await new Promise((r) => setTimeout(r, 300)); document.getElementById("account-btn").click();', root: "#account-menu", key: "account" },
];

for (const width of [390, 1280]) {
  test("overlay layers stay tappable and Escape closes only the top layer at " + width, async (t) => {
    const h = await startUiHarness();
    t.after(() => h.close());
    const cdp = await openCdpPage(h.baseUrl, width, width === 390 ? 844 : 800, t);

    for (const item of cases) {
      const info = await cdp.evalJs(probe(item.open, item.root));
      assert.equal(info.open, true, item.name + " opened at " + width);
      assert.ok(info.count > 0, item.name + " has items at " + width);
      assert.deepEqual(info.misses, [], item.name + " items tappable at " + width + ": " + info.misses.join("; "));
      const after = await cdp.evalJs(escapeJs);
      assert.equal(after[item.key], false, item.name + " closed by Escape at " + width);
    }

    const settings = await cdp.evalJs(probe('if (innerWidth < 768) document.getElementById("sidebar-expand").click(); await new Promise((r) => setTimeout(r, 300)); document.getElementById("account-btn").click(); document.getElementById("menu-settings").click();', ".settings-layer"));
    assert.equal(settings.open, true, "settings opened at " + width);
    assert.ok(settings.count > 0, "settings has controls at " + width);
    assert.deepEqual(settings.misses, [], "settings controls tappable at " + width + ": " + settings.misses.join("; "));

    const dialog = await cdp.evalJs(probe('document.querySelector(".session-row .session-more")?.click(); document.querySelector(\'#session-menu [data-action="delete"]\')?.click();', "#chat-dialog"));
    if (dialog.open) {
      assert.deepEqual(dialog.misses, [], "confirm dialog items tappable at " + width + ": " + dialog.misses.join("; "));
      const afterDialog = await cdp.evalJs(escapeJs);
      assert.equal(afterDialog.dialog, false, "Escape closed the confirm dialog at " + width);
      assert.equal(afterDialog.settings, true, "Escape left Settings open under the confirm dialog at " + width);
    }
    const afterSettings = await cdp.evalJs(escapeJs);
    assert.equal(afterSettings.settings, false, "Escape closed Settings at " + width);
  });
}
