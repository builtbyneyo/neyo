import { closeSessionMenu, openConfirmDialog, openSessionMenu, showToast } from "./chat-menu.js";
import { button, content, rememberBotSettingsOpening, showDetail } from "./memory-settings.js";

import { currentBot } from "./bot-scope.js";
export const bot = currentBot;
export const isPhone = () => window.innerWidth <= 700;

export function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export async function request(profile, kind, { method = "GET", id = "", action = "", body } = {}) {
  let url = "/api/bots/" + encodeURIComponent(profile) + "/" + kind;
  if (id) url += "/" + encodeURIComponent(id);
  if (action) url += "/" + action;
  const options = { method };
  if (method !== "GET") {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body || {});
  }
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Request failed");
    error.status = response.status;
    error.field = data.field;
    throw error;
  }
  return data;
}

export function searchField(placeholder, label = placeholder) {
  const wrap = el("div", "settings-search-wrap automation-search");
  wrap.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>';
  const input = el("input", "settings-search");
  input.type = "search";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", label);
  wrap.append(input);
  return { wrap, input };
}

export function loadError(kind, retry) {
  const box = el("div", "automation-error");
  box.setAttribute("role", "alert");
  const again = button("Retry", "automation-button");
  again.addEventListener("click", retry);
  box.append(el("p", "", "Couldn't load " + kind + "."), again);
  return box;
}

export function page(kind, label) {
  rememberBotSettingsOpening();
  showDetail(label, kind);
  const root = el("section", "automation-page");
  root.dataset.kind = kind;
  const profile = bot();
  root.dataset.profile = profile;
  const head = el("div", "automation-head");
  const heading = el("h3", "automation-heading", label);
  head.append(heading);
  const who = el("p", "automation-profile", document.documentElement.dataset.botName || (profile === "default" ? "Neyo" : profile));
  root.append(head, who);
  content().replaceChildren(root);
  const current = () => root.isConnected && bot() === profile;
  return { root, head, heading, profile, current };
}

function description(job) {
  const parts = [job.scheduleDisplay || "—"];
  if (job.nextRunAt) {
    const date = new Date(job.nextRunAt);
    parts.push("Next run " + (Number.isNaN(date.getTime()) ? job.nextRunAt : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })));
  } else if (!job.paused) {
    parts.push("Next run —");
  }
  return parts.join(" · ");
}

export function openRoutines() {
  const p = page("routines", "Routines");
  const create = button("New routine", "automation-button");
  create.addEventListener("click", () => form(null));
  p.head.append(create);
  const search = searchField("Search routines");
  search.wrap.hidden = true;
  const list = el("div", "automation-list");
  p.root.append(search.wrap, list);
  let jobs = [];
  let seq = 0;
  const busy = new Set();

  function render() {
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
    search.wrap.hidden = jobs.length <= 8;
    if (jobs.length <= 8) search.input.value = "";
    const query = search.input.value.trim().toLowerCase();
    list.replaceChildren();
    list.dataset.loading = "false";
    list.setAttribute("aria-busy", "false");
    if (!jobs.length) {
      const empty = el("div", "automation-empty");
      const another = button("New routine", "automation-button");
      another.addEventListener("click", () => form(null));
      empty.append(el("p", "", "No routines yet."), another);
      list.append(empty);
      return;
    }
    const visible = jobs.filter((j) => !query || (j.name + " " + j.prompt + " " + j.scheduleDisplay).toLowerCase().includes(query));
    if (!visible.length) {
      list.append(el("p", "automation-empty", "No routines found."));
      return;
    }
    const group = el("div", "settings-group automation-group");
    for (const job of visible) {
      const row = el("div", "automation-row routine-row");
      row.dataset.routine = job.id;
      const text = el("div", "automation-text");
      const title = el("div", "automation-title");
      title.append(el("span", "automation-name", job.name));
      if (job.paused) title.append(el("span", "automation-badge", "Paused"));
      text.append(title, el("div", "automation-description", description(job)));
      const actions = el("div", "automation-actions");
      const toggle = button(job.paused ? "Resume" : "Pause", "automation-button");
      toggle.setAttribute("aria-label", (job.paused ? "Resume " : "Pause ") + job.name);
      toggle.dataset.focus = job.id + ":toggle";
      toggle.disabled = busy.has(job.id);
      toggle.addEventListener("click", () => mutate(job, { method: "POST", action: job.paused ? "resume" : "pause" }));
      const more = button("...", "automation-more");
      more.setAttribute("aria-label", "Routine actions");
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.dataset.focus = job.id + ":more";
      more.disabled = busy.has(job.id);
      more.addEventListener("click", () => {
        openSessionMenu({
          session: job, trigger: more,
          items: [{ id: "run", label: "Run now" }, { id: "edit", label: "Edit" }, { id: "delete", label: "Delete", danger: true }],
          onAction: async (action) => {
            if (action === "run") await mutate(job, { method: "POST", action: "run" }, "Routine started");
            else if (action === "edit") form(job);
            else if (action === "delete") {
              const confirmed = await openConfirmDialog({ title: "Delete routine?", description: "This routine won't run again.", confirmLabel: "Delete", danger: true, trigger: more });
              if (confirmed) await mutate(job, { method: "DELETE" });
            }
          },
        });
      });
      actions.append(toggle, more);
      row.append(text, actions);
      group.append(row);
    }
    list.append(group);
    if (focused) [...list.querySelectorAll("[data-focus]")].find((n) => n.dataset.focus === focused && !n.disabled)?.focus();
  }

  async function load() {
    const mine = ++seq;
    list.dataset.loading = "true";
    list.setAttribute("aria-busy", "true");
    try {
      const data = await request(p.profile, "routines");
      if (!p.current() || mine !== seq) return;
      jobs = data.routines;
      create.hidden = false;
      render();
    } catch {
      if (!p.current() || mine !== seq) return;
      list.dataset.loading = "false";
      list.setAttribute("aria-busy", "false");
      list.replaceChildren(loadError("routines", load));
    }
  }

  async function mutate(job, options, success = "") {
    if (busy.has(job.id)) return;
    busy.add(job.id);
    render();
    try {
      const data = await request(p.profile, "routines", { ...options, id: job.id });
      if (success) showToast(success);
      busy.delete(job.id);
      if (p.current()) { ++seq; jobs = data.routines; closeSessionMenu(false); render(); }
    } catch (error) {
      showToast(error.message);
      busy.delete(job.id);
      if (p.current()) await load();
    } finally {
      busy.delete(job.id);
    }
  }

  function form(job) {
    ++seq;
    const label = job ? "Edit routine" : "New routine";
    showDetail(label, "routines");
    const f = el("form", "routine-form");
    f.noValidate = true;
    const title = el("h3", "automation-heading", label);
    const fields = {};
    const errors = {};
    for (const [key, name] of [["name", "Name"], ["prompt", "Prompt"], ["schedule", "Schedule"]]) {
      const wrap = el("div", "routine-field");
      const id = "routine-" + key;
      const l = el("label", "", name);
      l.htmlFor = id;
      const input = el(key === "prompt" ? "textarea" : "input", "routine-input");
      input.id = id;
      input.name = key;
      input.required = true;
      input.value = job ? (job[key] || "") : "";
      const error = el("p", "routine-field-error");
      error.id = id + "-error";
      error.setAttribute("role", "alert");
      wrap.append(l, input);
      if (key === "schedule") {
        input.placeholder = "every 30m or 0 9 * * *";
        input.autocomplete = "off";
        const hint = el("p", "automation-description", "every 30m or 0 9 * * *");
        hint.id = id + "-hint";
        wrap.append(hint);
      }
      input.setAttribute("aria-describedby", (key === "schedule" ? id + "-hint " : "") + error.id);
      wrap.append(error);
      f.append(wrap);
      fields[key] = input;
      errors[key] = error;
    }
    const general = el("p", "routine-field-error");
    general.setAttribute("role", "alert");
    const actions = el("div", "routine-form-actions");
    const cancel = button("Cancel", "automation-button");
    const save = el("button", "automation-button automation-primary", "Save");
    save.type = "submit";
    let saving = false;
    const back = () => {
      showDetail("Routines", "routines");
      f.remove();
      for (const node of [p.head, who, search.wrap, list]) node.hidden = false;
    };
    const who = p.root.querySelector(".automation-profile");
    cancel.addEventListener("click", () => { if (!saving) { back(); load(); } });
    f.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      general.textContent = "";
      let invalid = null;
      for (const key of Object.keys(fields)) {
        errors[key].textContent = "";
        fields[key].removeAttribute("aria-invalid");
        if (!fields[key].value.trim()) {
          errors[key].textContent = key[0].toUpperCase() + key.slice(1) + " is required";
          fields[key].setAttribute("aria-invalid", "true");
          invalid ||= fields[key];
        }
      }
      if (invalid) { invalid.focus(); return; }
      let body = { name: fields.name.value.trim(), prompt: fields.prompt.value, schedule: fields.schedule.value.trim() };
      if (job) {
        body = Object.fromEntries(Object.entries(body).filter(([key, value]) => value !== job[key]));
        if (!Object.keys(body).length) { back(); load(); return; }
      }
      saving = true;
      save.disabled = true;
      cancel.disabled = true;
      try {
        await request(p.profile, "routines", job ? { method: "PATCH", id: job.id, body } : { method: "POST", body });
        if (p.current() && f.isConnected) { back(); await load(); }
      } catch (error) {
        const key = error.field || (error.status === 400 || error.status === 422 ? "schedule" : "");
        if (fields[key]) {
          errors[key].textContent = error.message;
          fields[key].setAttribute("aria-invalid", "true");
          fields[key].focus();
        } else general.textContent = error.message;
      } finally {
        saving = false;
        save.disabled = false;
        cancel.disabled = false;
      }
    });
    actions.append(cancel, save);
    f.prepend(title);
    f.append(general, actions);
    for (const node of [p.head, who, search.wrap, list]) node.hidden = true;
    p.root.append(f);
    fields.name.focus();
  }

  search.input.addEventListener("input", render);
  load();
}
