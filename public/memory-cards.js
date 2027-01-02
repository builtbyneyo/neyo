import { scrollMessagesToEnd } from "./chat.js";

function profileId() {
  return document.documentElement.dataset.bot || "default";
}

function cardFor(item, profile) {
  const card = document.createElement("section");
  card.className = "agent-card memory-write-card";
  card.dataset.pendingId = item.id;
  card.dataset.profile = profile;
  card.dataset.state = "pending";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", "Save to memory?");
  const title = document.createElement("h3");
  title.className = "agent-card-title";
  title.textContent = "Save to memory?";
  const body = document.createElement("p");
  body.className = "agent-card-desc";
  body.textContent = item.text || item.summary || "";
  const actions = document.createElement("div");
  actions.className = "agent-card-actions";
  const discard = document.createElement("button");
  discard.type = "button";
  discard.className = "agent-btn agent-btn-deny";
  discard.textContent = "Discard";
  const approve = document.createElement("button");
  approve.type = "button";
  approve.className = "agent-btn agent-btn-once";
  approve.textContent = "Approve";
  const error = document.createElement("p");
  error.className = "agent-card-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const resolve = async (action) => {
    const pressed = action === "approve" ? approve : discard;
    const hadFocus = card.contains(document.activeElement);
    discard.disabled = true;
    approve.disabled = true;
    error.hidden = true;
    try {
      const res = await fetch("/api/bots/" + encodeURIComponent(profile) + "/memory/pending/" + encodeURIComponent(item.id) + "/" + action, { method: "POST" });
      if (!res.ok) throw new Error("Could not update memory.");
      card.dataset.state = "settled";
      actions.remove();
      const status = document.createElement("p");
      status.className = "agent-card-status";
      status.textContent = action === "approve" ? "Saved to memory" : "Discarded";
      card.appendChild(status);
      status.tabIndex = -1;
      if (hadFocus && card.isConnected && (!document.activeElement || document.activeElement === document.body || card.contains(document.activeElement))) status.focus({ preventScroll: true });
      document.dispatchEvent(new CustomEvent("neyo:memory-pending"));
    } catch (err) {
      discard.disabled = false;
      approve.disabled = false;
      error.hidden = false;
      error.textContent = err.message;
      if (hadFocus && card.isConnected && (!document.activeElement || document.activeElement === document.body || card.contains(document.activeElement))) pressed.focus({ preventScroll: true });
    }
  };
  discard.addEventListener("click", () => resolve("discard"));
  approve.addEventListener("click", () => resolve("approve"));
  actions.append(discard, approve);
  card.append(title, body, actions, error);
  return card;
}

function memoryAnchor(messages, id) {
  const row = [...messages.querySelectorAll("[data-memory-pending]")].find((el) => el.dataset.memoryPending === id);
  if (!row) return null;
  let anchor = row;
  while (anchor.parentElement && anchor.parentElement !== messages) anchor = anchor.parentElement;
  for (let next = anchor.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.classList.contains("message") && next.dataset.role === "user") break;
    if (next.classList.contains("message")) anchor = next;
  }
  return anchor;
}

async function refreshMemoryCards() {
  const messages = document.getElementById("messages");
  if (!messages) return;
  const profile = profileId();
  let items = [];
  try {
    const res = await fetch("/api/bots/" + encodeURIComponent(profile) + "/memory/pending");
    if (!res.ok) return;
    const data = await res.json();
    items = Array.isArray(data.items) ? data.items : [];
  } catch { return; }
  if (profile !== profileId()) return;
  const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  const focused = document.activeElement;
  const layout = () => [...messages.children].map((el) => el.className + ":" + (el.dataset.pendingId || "")).join("|");
  const beforeLayout = layout();
  const ids = new Set(items.map((item) => item.id));
  for (const card of [...messages.querySelectorAll(".memory-write-card")]) {
    if (card.dataset.profile !== profile) { card.remove(); continue; }
    if (!ids.has(card.dataset.pendingId) && card.dataset.state === "pending") card.remove();
  }
  for (const item of items) {
    if (!messages.querySelector('.memory-write-card[data-pending-id="' + CSS.escape(item.id) + '"]')) messages.appendChild(cardFor(item, profile));
  }
  const groups = new Map();
  for (const card of [...messages.querySelectorAll(".memory-write-card")]) {
    const anchor = memoryAnchor(messages, card.dataset.pendingId);
    if (!anchor) continue;
    const previous = groups.get(anchor) || anchor;
    if (previous.nextElementSibling !== card) previous.after(card);
    groups.set(anchor, card);
  }
  if (focused?.isConnected && focused !== document.body && document.activeElement !== focused && focused.matches?.(".memory-write-card *")) {
    focused.focus({ preventScroll: true });
  }
  if (atBottom && beforeLayout !== layout()) scrollMessagesToEnd();
}

export function initMemoryCards() {
  const messages = document.getElementById("messages");
  if (!messages) return;
  let timer = 0;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { refreshMemoryCards(); }, 80);
  };
  new MutationObserver(schedule).observe(messages, { childList: true, attributes: true, attributeFilter: ["data-session-id"] });
  new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ["data-bot"] });
  document.addEventListener("neyo:memory-pending", schedule);
  schedule();
}
