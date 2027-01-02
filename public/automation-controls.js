import { showToast } from "./chat-menu.js";
import { el, loadError, page, request, searchField } from "./routines.js";

const pending = new Map();
const redraws = new Set();

function notify() {
  for (const fn of redraws) fn();
}

export async function toggle(profile, kind, item) {
  const key = profile + ":" + kind + ":" + item.name;
  if (pending.has(key)) return;
  const enabled = !item.enabled;
  // Optimistic state is shown immediately; a failed write restores what Hermes stores.
  const before = item.enabled;
  pending.set(key, enabled);
  notify();
  let data;
  try {
    data = await request(profile, kind, { method: "PUT", body: { name: item.name, enabled } });
  } catch (error) {
    showToast(error.message);
    try { data = await request(profile, kind); }
    catch { data = null; }
    if (!data) {
      pending.delete(key);
      document.dispatchEvent(new CustomEvent("neyo:automation-change", { detail: { profile, kind, name: item.name, enabled: before } }));
      notify();
      return;
    }
  }
  pending.delete(key);
  document.dispatchEvent(new CustomEvent("neyo:automation-change", { detail: { profile, kind, data } }));
  notify();
}

export function isPending(profile, kind, item) {
  return pending.has(profile + ":" + kind + ":" + item.name);
}

export function enabledState(profile, kind, item) {
  const key = profile + ":" + kind + ":" + item.name;
  return pending.has(key) ? pending.get(key) : item.enabled;
}

export function switchControl(profile, kind, item, visual = false) {
  const label = kind === "skills" ? item.name : item.label || item.name;
  if (!item.toggleable) return el("span", "automation-state", item.enabled ? "On" : "Off");
  const sw = el(visual ? "span" : "button", "settings-toggle");
  sw.append(el("span", "settings-knob"));
  const on = enabledState(profile, kind, item);
  if (visual) {
    sw.setAttribute("aria-checked", String(on));
    sw.setAttribute("aria-hidden", "true");
  } else {
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", String(on));
    sw.setAttribute("aria-label", label);
    sw.dataset.focus = kind + ":" + item.name;
    if (pending.has(profile + ":" + kind + ":" + item.name)) sw.setAttribute("aria-disabled", "true");
    sw.addEventListener("click", (e) => { e.stopPropagation(); toggle(profile, kind, item); });
  }
  return sw;
}

export function matches(item, query) {
  return !query || [item.name, item.label || "", item.description || ""].join(" ").toLowerCase().includes(query);
}

function optionRow(profile, kind, item) {
  const row = el("div", "automation-row " + (kind === "skills" ? "skill-row" : "tool-row"));
  row.dataset.item = item.name;
  const text = el("div", "automation-text");
  text.append(el("div", "automation-name", kind === "skills" ? item.name : item.label || item.name));
  if (item.description) {
    const desc = el("div", "automation-description", item.description);
    desc.title = item.description;
    text.append(desc);
  }
  if (kind === "tools" && item.tools.length) {
    const names = item.tools.join(", ");
    if (names !== item.description) text.append(el("div", "automation-description automation-tools", names));
  }
  row.append(text, switchControl(profile, kind, item));
  return row;
}

// A shared controller binds one rendered list to one bot and keeps every visible copy in sync.
export function controller(profile, kind, draw, alive) {
  const key = kind === "skills" ? "skills" : "toolsets";
  let items = [];
  let state = "loading";
  let seq = 0;
  async function load() {
    const mine = ++seq;
    state = "loading";
    draw(items, state);
    try {
      const data = await request(profile, kind);
      if (mine !== seq || !alive()) return;
      items = data[key];
      state = "ready";
    } catch {
      if (mine !== seq || !alive()) return;
      state = "error";
    }
    draw(items, state);
  }
  const changed = (event) => {
    if (!alive()) { dispose(); return; }
    const d = event.detail;
    if (d.profile !== profile || d.kind !== kind) return;
    ++seq;
    if (d.data) { items = d.data[key]; state = "ready"; }
    else items = items.map((i) => i.name === d.name ? { ...i, enabled: d.enabled } : i);
    draw(items, state);
  };
  const redraw = () => {
    if (!alive()) { dispose(); return; }
    if (state === "ready") draw(items, state);
  };
  function dispose() {
    document.removeEventListener("neyo:automation-change", changed);
    redraws.delete(redraw);
  }
  document.addEventListener("neyo:automation-change", changed);
  redraws.add(redraw);
  return {
    load, dispose,
    get items() { return items; },
    get state() { return state; },
    draw: () => draw(items, state),
  };
}

export function renderList(box, profile, kind, items, state, retry, query = "") {
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
  const scroll = box.scrollTop;
  box.dataset.loading = String(state === "loading");
  box.setAttribute("aria-busy", String(state === "loading"));
  box.replaceChildren();
  if (state === "error") box.append(loadError(kind, retry));
  else if (state === "ready") {
    const visible = items.filter((item) => matches(item, query));
    if (!visible.length) {
      box.append(el("p", "automation-empty", kind === "skills" ? "No skills found." : "No tools found."));
    } else {
      const group = el("div", "settings-group automation-group");
      for (const item of visible) group.append(optionRow(profile, kind, item));
      box.append(group);
    }
  } else if (items.length) {
    const group = el("div", "settings-group automation-group");
    for (const item of items.filter((i) => matches(i, query))) group.append(optionRow(profile, kind, item));
    box.append(group);
  } else {
    box.append(el("p", "automation-empty", "Loading..."));
  }
  if (focused) [...box.querySelectorAll("[data-focus]")].find((n) => n.dataset.focus === focused)?.focus({ preventScroll: true });
  box.scrollTop = scroll;
}

export function openSkillsTools(kind) {
  const p = page(kind, kind === "skills" ? "Skills" : "Tools");
  const list = el("div", "automation-list");
  const search = kind === "skills" ? searchField("Search skills") : null;
  if (search) p.root.append(search.wrap);
  p.root.append(list);
  const c = controller(p.profile, kind, (items, state) => {
    renderList(list, p.profile, kind, items, state, () => c.load(), (search?.input.value || "").trim().toLowerCase());
  }, () => p.root.isConnected);
  // Disconnecting happens when another settings page replaces this one.
  search?.input.addEventListener("input", () => { if (c.state === "ready") c.draw(); });
  c.load();
}

