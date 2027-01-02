import { fetchWithTimeout, reconcileControl } from "./agent-card-keep.js";
let cardSeq = 0;
let lastCardFocus = null;
export function consumeRecentCardFocus() {
  const cur = lastCardFocus;
  lastCardFocus = null;
  return cur?.promptId || "";
}
export function pendingCardFocus() {
  return lastCardFocus?.promptId || "";
}
if (typeof document !== "undefined") {
  // Keep the focus intent until the user moves focus, regardless of how long the turn takes.
  document.addEventListener("focusin", (event) => {
    if (!lastCardFocus) return;
    const card = event.target?.closest?.(".agent-card");
    if (card?.dataset?.promptId !== String(lastCardFocus.promptId)) lastCardFocus = null;
  });
  document.addEventListener("pointerdown", (event) => {
    if (!lastCardFocus) return;
    const card = event.target?.closest?.(".agent-card");
    if (card?.dataset?.promptId !== String(lastCardFocus.promptId)) lastCardFocus = null;
  }, true);
}

const COMPLETION_WAIT_MS = 3000;
const submissions = new Set();
function trackedSubmission(control, card, send) {
  return (...args) => {
    const entry = { card, sessionId: String(control.sessionId || "") };
    entry.promise = send(...args).finally(() => {
      submissions.delete(entry);
      delete card.dataset.resolving;
    });
    submissions.add(entry);
    return entry.promise;
  };
}

export async function prepareCompletionFocus(ctx, turn) {
  const current = [ctx.currentSessionId, turn.sessionId].filter(Boolean).map(String);
  const own = () => [...submissions].filter((entry) => current.includes(entry.sessionId) || ctx.messagesEl?.contains(entry.card));
  const deadline = Date.now() + COMPLETION_WAIT_MS;
  while (own().length) {
    const rem = deadline - Date.now();
    if (rem <= 0) { for (const e of own()) delete e.card.dataset.resolving; break; }
    await Promise.race([Promise.allSettled(own().map((e) => e.promise)), new Promise((r) => setTimeout(r, rem))]);
  }
  const focusedStatus = document.activeElement?.closest?.(".agent-card-status");
  const id = focusedStatus?.closest?.(".agent-card")?.dataset?.promptId || pendingCardFocus();
  if (id) lastCardFocus = { promptId: id };
  return () => {
    const active = document.activeElement;
    const kept = consumeRecentCardFocus();
    if (id) {
      const target = ctx.messagesEl?.querySelector?.('.agent-card[data-prompt-id="' + CSS.escape(id) + '"] .agent-card-status');
      if (!kept && active && active !== document.body) return;
      if (kept && target) { target.focus({ preventScroll: true }); return; }
    }
    if (ctx.inputEl && !turn.spoken) ctx.inputEl.focus();
  };
}

export function isBrowserTool(name) {
  const n = String(name || "").toLowerCase();
  return n.startsWith("browser") || n.startsWith("browse") || n === "web_search" || n === "web_extract" || n.startsWith("playwright");
}

export function isSubagentTool(name) {
  const n = String(name || "").toLowerCase();
  return n === "delegate_task" || n.startsWith("subagent");
}

export function formatToolLabel(kind, name, preview) {
  const detail = preview ? String(preview).replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (isBrowserTool(name)) {
    if (kind === "tool.started") return detail ? "Using browser: " + detail : "Using browser";
    if (kind === "tool.failed") return detail ? "Browser failed: " + detail : "Browser failed";
    return "Used browser";
  }
  if (isSubagentTool(name)) {
    return "Subagent: " + (detail || "delegated task") + " · " + (kind === "tool.failed" ? "Failed" : kind === "tool.started" ? "Running" : "Done");
  }
  if (kind === "tool.started") return "Using " + name + (detail ? ": " + detail : "");
  if (kind === "tool.failed") return name + " failed";
  return "Used " + name;
}

const STATE_LABEL = { running: "Running", done: "Done", failed: "Failed", stopped: "Stopped" };

export function renderSubagents(toolsEl, subagents) {
  if (!toolsEl || !Array.isArray(subagents)) return;
  for (const sub of subagents) {
    const id = String(sub.id || "");
    if (!id) continue;
    let row = toolsEl.querySelector('.tool-step[data-subagent-id="' + CSS.escape(id) + '"]');
    if (!row) {
      row = document.createElement("div");
      row.className = "tool-step subagent-row";
      row.dataset.subagentId = id;
      toolsEl.appendChild(row);
    }
    const state = STATE_LABEL[sub.status] ? sub.status : "running";
    row.dataset.state = state;
    row.replaceChildren();
    row.append("Subagent: " + String(sub.goal || "delegated task") + " · ");
    const label = document.createElement("span");
    label.className = "subagent-state";
    label.textContent = STATE_LABEL[state];
    row.appendChild(label);
    if (sub.result) {
      const detail = document.createElement("span");
      detail.className = "subagent-progress";
      detail.textContent = " " + String(sub.result);
      row.appendChild(detail);
    }
  }
  if (toolsEl.querySelector("[data-subagent-id]")) {
    for (const row of toolsEl.querySelectorAll(".tool-step")) {
      if (row.dataset.subagentId) continue;
      if (row.dataset.tool === "delegate_task" || row.dataset.subagentTool === "true") row.hidden = true;
    }
  }
}


function announceOnce(text) {
  let live = document.querySelector("#agent-sr-status");
  if (!live) {
    live = document.createElement("div");
    live.id = "agent-sr-status";
    live.className = "sr-only";
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    document.body.appendChild(live);
  }
  live.textContent = "";
  queueMicrotask(() => { live.textContent = text; });
}

export function renderControlCard(container, control, { onResolved } = {}) {
  if (!container || !control?.promptId) return null;
  const existing = container.querySelector('.agent-card[data-prompt-id="' + CSS.escape(control.promptId) + '"]');
  if (existing) return existing;
  const elsewhere = document.querySelector('.agent-card[data-prompt-id="' + CSS.escape(control.promptId) + '"]');
  if (elsewhere) { container.appendChild(elsewhere); return elsewhere; }
  const card = document.createElement("section");
  card.className = "agent-card";
  card.setAttribute("role", "group");
  card.dataset.promptId = control.promptId;
  card.dataset.kind = control.kind || "approval";
  card.dataset.state = "pending";
  const titleId = "agent-card-title-" + (++cardSeq);
  card.setAttribute("aria-labelledby", titleId);

  const title = document.createElement("h3");
  title.id = titleId;
  title.className = "agent-card-title";
  const isApproval = control.kind === "approval";
  title.textContent = isApproval ? "Approval required" : (control.question || control.description || "Input required");
  card.appendChild(title);

  if (isApproval && control.description) {
    const desc = document.createElement("p");
    desc.className = "agent-card-desc";
    desc.textContent = control.description;
    card.appendChild(desc);
  }
  if (control.command) {
    const code = document.createElement("pre");
    code.className = "agent-card-code";
    code.textContent = control.command;
    card.appendChild(code);
  }

  const body = document.createElement("div");
  body.className = "agent-card-body";
  const errEl = document.createElement("p");
  errEl.className = "agent-card-error";
  errEl.hidden = true;
  errEl.setAttribute("role", "alert");
  card.append(body, errEl);

  const showErr = (msg) => { errEl.textContent = msg || ""; errEl.hidden = !msg; };
  let focusWasInside = false;
  let pressed = null;
  const settle = (label, own = false) => {
    if (card.dataset.state === "settled") {
      const st = card.querySelector(".agent-card-status");
      if (own && st && st.textContent === "This request is no longer pending" && label && label !== st.textContent) st.textContent = label;
      return;
    }
    card.dataset.state = "settled";
    showErr("");
    const st = document.createElement("p");
    st.className = "agent-card-status";
    st.textContent = label;
    st.tabIndex = -1;
    body.replaceChildren(st);
    delete card.dataset.resolving;
    const active = document.activeElement;
    if (focusWasInside && (card.isConnected) && (!active || active === document.body || card.contains(active))) st.focus({ preventScroll: true });
    onResolved?.(control.promptId, label);
  };
  card._settle = settle;
  const noteFocus = (el) => {
    pressed = el || null;
    focusWasInside = card.contains(document.activeElement);
    card.dataset.resolving = "true";
    if (focusWasInside) lastCardFocus = { promptId: control.promptId };
    else lastCardFocus = null;
  };
  const restorePressed = () => {
    if (focusWasInside && pressed && pressed.isConnected) pressed.focus();
  };

  const setBusy = (busy) => {
    for (const el of body.querySelectorAll("button, input")) el.disabled = busy;
  };

  if (isApproval) {
    const actions = document.createElement("div");
    actions.className = "agent-card-actions";
    const sendChoice = trackedSubmission(control, card, async (choice, el) => {
      noteFocus(el);
      setBusy(true);
      showErr("");
      try {
        const res = await fetchWithTimeout("/api/chat/sessions/" + encodeURIComponent(control.sessionId) + "/approvals/" + encodeURIComponent(control.promptId), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return settle(data.label || "Approved", true);
        if (res.status === 409) return settle("This request is no longer pending");
        setBusy(false);
        restorePressed();
        showErr(data.message || "Could not send approval. Try again.");
      } catch (err) {
        if (err?.name === "AbortError" && await reconcileControl(control, settle)) return;
        setBusy(false); restorePressed();
        showErr(err?.name === "AbortError" ? "Timed out waiting for Neyo. Try again." : "Could not reach Neyo. Try again.");
      }
    });
    const deny = document.createElement("button");
    deny.type = "button";
    deny.className = "agent-btn agent-btn-deny";
    deny.dataset.choice = "deny";
    deny.textContent = "Deny";
    deny.addEventListener("click", () => sendChoice("deny", deny));
    const once = document.createElement("button");
    once.type = "button";
    once.className = "agent-btn agent-btn-once";
    once.dataset.choice = "once";
    once.textContent = "Approve once";
    once.addEventListener("click", () => sendChoice("once", once));
    actions.append(deny, once);
    if (Array.isArray(control.choices) && control.choices.includes("session")) {
      const ses = document.createElement("button");
      ses.type = "button";
      ses.className = "agent-btn agent-btn-session";
      ses.dataset.choice = "session";
      ses.textContent = "Approve for session";
      ses.addEventListener("click", () => sendChoice("session", ses));
      actions.appendChild(ses);
    }
    body.appendChild(actions);
  } else {
    const sendAnswer = trackedSubmission(control, card, async (payload, el) => {
      noteFocus(el);
      setBusy(true);
      showErr("");
      try {
        const res = await fetchWithTimeout("/api/chat/sessions/" + encodeURIComponent(control.sessionId) + "/controls/" + encodeURIComponent(control.promptId), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) return settle(data.label || "Answered", true);
        if (res.status === 409) return settle("This request is no longer pending");
        setBusy(false);
        restorePressed();
        showErr(data.message || "Could not send response. Try again.");
      } catch (err) {
        if (err?.name === "AbortError" && await reconcileControl(control, settle)) return;
        setBusy(false); restorePressed();
        showErr(err?.name === "AbortError" ? "Timed out waiting for Neyo. Try again." : "Could not reach Neyo. Try again.");
      }
    });
    if (control.kind === "confirm") {
      const actions = document.createElement("div");
      actions.className = "agent-card-actions";
      const dec = document.createElement("button");
      dec.type = "button"; dec.className = "agent-btn agent-btn-deny"; dec.textContent = "Decline";
      dec.addEventListener("click", () => sendAnswer({ confirmed: false }, dec));
      const ok = document.createElement("button");
      ok.type = "button"; ok.className = "agent-btn agent-btn-once"; ok.textContent = "Confirm";
      ok.addEventListener("click", () => sendAnswer({ confirmed: true }, ok));
      actions.append(dec, ok);
      body.appendChild(actions);
    } else {
      const makeInputRow = () => {
        const row = document.createElement("form");
        row.className = "agent-input-row";
        const inp = document.createElement("input");
        inp.className = "agent-input";
        inp.type = control.kind === "secret" ? "password" : "text";
        inp.placeholder = control.kind === "secret" ? "Enter value" : "Type your answer";
        inp.setAttribute("aria-label", title.textContent);
        const btn = document.createElement("button");
        btn.type = "submit"; btn.className = "agent-btn agent-btn-once"; btn.textContent = "Send";
        row.addEventListener("submit", (e) => {
          e.preventDefault();
          const val = inp.value.trim();
          if (!val) { showErr("Please enter an answer."); return; }
          sendAnswer({ answer: val }, btn);
        });
        row.append(inp, btn);
        return { row, inp };
      };
      if (Array.isArray(control.choices) && control.choices.length) {
        const list = document.createElement("div");
        list.className = "agent-card-choices";
        for (const ch of control.choices) {
          const b = document.createElement("button");
          b.type = "button"; b.className = "agent-choice-btn"; b.textContent = ch;
          if (control.multiSelect) {
            b.setAttribute("aria-pressed", "false");
            b.addEventListener("click", () => {
              const on = b.getAttribute("aria-pressed") !== "true";
              b.setAttribute("aria-pressed", on ? "true" : "false");
            });
          } else {
            b.addEventListener("click", () => sendAnswer({ answer: ch }, b));
          }
          list.appendChild(b);
        }
        if (control.multiSelect) {
          const send = document.createElement("button");
          send.type = "button";
          send.className = "agent-btn agent-btn-once";
          send.textContent = "Send";
          send.addEventListener("click", () => {
            const picked = [...list.querySelectorAll('.agent-choice-btn[aria-pressed="true"]')].map((b) => b.textContent);
            if (!picked.length) { showErr("Please choose an answer."); return; }
            sendAnswer({ answer: JSON.stringify(picked) }, send);
          });
          list.appendChild(send);
        }
        const other = document.createElement("button");
        other.type = "button"; other.className = "agent-choice-btn"; other.textContent = "Other...";
        other.addEventListener("click", () => {
          if (body.querySelector(".agent-input-row")) return;
          const { row, inp } = makeInputRow();
          body.appendChild(row);
          inp.focus();
        });
        list.appendChild(other);
        body.appendChild(list);
      } else {
        body.appendChild(makeInputRow().row);
      }
    }
  }
  container.appendChild(card);
  announceOnce(isApproval ? "Approval required" : title.textContent);
  return card;
}

export function settleControlCard(container, promptId, label) {
  const card = container?.querySelector('.agent-card[data-prompt-id="' + CSS.escape(promptId) + '"]');
  card?._settle?.(label);
}

export function settleAllPendingCards(container, label) {
  if (!container) return;
  for (const card of container.querySelectorAll('.agent-card[data-state="pending"]')) {
    card._settle?.(label);
  }
}

