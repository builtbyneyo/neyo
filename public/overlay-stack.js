// One overlay stack for Escape. Each overlay registers its element and how it closes.
// Opening an overlay (hidden removed, or motion-leave cleared) moves it to the top.
// Escape closes only the top open overlay, so layers underneath stay open.

const entries = [];
let seq = 0;

function isOpen(el) {
  return Boolean(el) && !el.hidden && !el.classList.contains("motion-leave");
}

function sync(entry) {
  const open = isOpen(entry.el);
  if (open && !entry.open) entry.seq = ++seq;
  entry.open = open;
}

export function registerOverlay(id, el, close) {
  if (!el) return;
  const existing = entries.find((entry) => entry.id === id);
  if (existing) { existing.close = close; return; }
  const entry = { id, el, close, open: false, seq: 0 };
  entries.push(entry);
  sync(entry);
  const observer = new MutationObserver(() => sync(entry));
  observer.observe(el, { attributes: true, attributeFilter: ["hidden", "class"] });
}

export function topOverlay() {
  let top = null;
  let topZ = -Infinity;
  for (const entry of entries) {
    sync(entry);
    if (!entry.open) continue;
    const z = Number.parseInt(getComputedStyle(entry.el).zIndex, 10);
    const zi = Number.isFinite(z) ? z : 0;
    if (!top || zi > topZ || (zi === topZ && entry.seq >= top.seq)) {
      top = entry;
      topZ = zi;
    }
  }
  return top;
}

export function overlayIsOpen(id) {
  const entry = entries.find((item) => item.id === id);
  return Boolean(entry && isOpen(entry.el));
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const top = topOverlay();
  if (!top) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  top.close();
}, true);
