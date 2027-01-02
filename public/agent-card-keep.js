import { renderControlCard, renderSubagents } from "./agent-cards.js";

function userArticles(messagesEl) {
  return messagesEl ? [...messagesEl.querySelectorAll('.message[data-role="user"]')] : [];
}

function userTurnOf(node) {
  const article = node?.closest?.(".message");
  const messagesEl = article?.closest?.("#messages") || document.getElementById("messages");
  if (!article || !messagesEl) return { userTurnIndex: -1, userMessageId: "" };
  let cur = article.previousElementSibling;
  while (cur && !(cur.classList?.contains("message") && cur.dataset?.role === "user")) {
    cur = cur.previousElementSibling;
  }
  if (!cur) return { userTurnIndex: -1, userMessageId: "" };
  const users = userArticles(messagesEl);
  return { userTurnIndex: users.indexOf(cur), userMessageId: String(cur.dataset?.messageId || "") };
}

export function findOrCreateTurnHost(messagesEl, ref = {}) {
  if (!messagesEl) return null;
  const users = userArticles(messagesEl);
  let userEl = null;
  if (ref.userMessageId) {
    userEl = users.find((el) => String(el.dataset?.messageId || "") === String(ref.userMessageId)) || null;
  }
  if (!userEl && Number.isInteger(ref.userTurnIndex) && ref.userTurnIndex >= 0 && ref.userTurnIndex < users.length) {
    userEl = users[ref.userTurnIndex];
  }
  if (userEl) {
    let cur = userEl.nextElementSibling;
    while (cur && !(cur.classList?.contains("message") && cur.dataset?.role === "user")) {
      if (cur.classList?.contains("message") && cur.dataset?.role === "assistant" && !cur.classList.contains("live-reply")) {
        return cur;
      }
      cur = cur.nextElementSibling;
    }
    const host = document.createElement("article");
    host.className = "message";
    host.dataset.role = "assistant";
    host.innerHTML = '<div class="tool-steps"></div><div class="agent-cards"></div><div class="message-body"></div>';
    userEl.after(host);
    return host;
  }
  const host = document.createElement("article");
  host.className = "message";
  host.dataset.role = "assistant";
  host.innerHTML = '<div class="tool-steps"></div><div class="agent-cards"></div><div class="message-body"></div>';
  messagesEl.appendChild(host);
  return host;
}

function cardsHost(article) {
  let cards = article.querySelector(".agent-cards");
  if (!cards) {
    cards = document.createElement("div");
    cards.className = "agent-cards";
    article.insertBefore(cards, article.querySelector(".message-body"));
  }
  return cards;
}

function toolsHost(article) {
  let tools = article.querySelector(".tool-steps");
  if (!tools) {
    tools = document.createElement("div");
    tools.className = "tool-steps";
    article.insertBefore(tools, article.querySelector(".message-body"));
  }
  return tools;
}

const keptCards = new Map();
const STORE_PREFIX = "neyo.settledCards.";

function readSavedCards(sessionId) {
  if (!sessionId) return [];
  try {
    const raw = localStorage.getItem(STORE_PREFIX + sessionId);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeSavedCards(sessionId, items) {
  if (!sessionId) return;
  try { localStorage.setItem(STORE_PREFIX + sessionId, JSON.stringify(items.slice(-20))); } catch {}
}

function buildSettledCardNode(rec) {
  const card = document.createElement("section");
  card.className = "agent-card";
  card.setAttribute("role", "group");
  card.dataset.promptId = String(rec.promptId || rec.id || "");
  card.dataset.kind = String(rec.kind || "approval");
  card.dataset.state = "settled";
  const title = document.createElement("h3");
  title.className = "agent-card-title";
  title.textContent = rec.title || (card.dataset.kind === "approval" ? "Approval required" : (rec.question || "Input required"));
  card.appendChild(title);
  if (rec.description) {
    const desc = document.createElement("p");
    desc.className = "agent-card-desc";
    desc.textContent = rec.description;
    card.appendChild(desc);
  }
  if (rec.command) {
    const code = document.createElement("pre");
    code.className = "agent-card-code";
    code.textContent = rec.command;
    card.appendChild(code);
  }
  const body = document.createElement("div");
  body.className = "agent-card-body";
  const st = document.createElement("p");
  st.className = "agent-card-status";
  st.textContent = String(rec.label || "Settled");
  st.tabIndex = -1;
  body.appendChild(st);
  card.appendChild(body);
  return card;
}

export function rememberAgentCards(sessionId, root) {
  if (!sessionId || !root) return;
  const list = keptCards.get(sessionId) || [];
  const saved = readSavedCards(sessionId);
  for (const card of root.querySelectorAll(".agent-card")) {
    if (card.dataset.state !== "settled") continue;
    const id = card.dataset.promptId || "";
    const turn = userTurnOf(card);
    const item = { id, node: card, userTurnIndex: turn.userTurnIndex, userMessageId: turn.userMessageId };
    const prev = id ? list.findIndex((entry) => entry.id === id) : list.findIndex((entry) => entry.node === card);
    if (prev >= 0) list[prev] = item;
    else list.push(item);
    const label = card.querySelector(".agent-card-status")?.textContent || "";
    if (id && label) {
      const snap = {
        promptId: id,
        kind: card.dataset.kind || "approval",
        title: card.querySelector(".agent-card-title")?.textContent || "",
        description: card.querySelector(".agent-card-desc")?.textContent || "",
        command: card.querySelector(".agent-card-code")?.textContent || "",
        label,
        userTurnIndex: turn.userTurnIndex,
        userMessageId: turn.userMessageId,
      };
      const si = saved.findIndex((entry) => entry.promptId === id);
      if (si >= 0) saved[si] = snap;
      else saved.push(snap);
    }
  }
  if (list.length) keptCards.set(sessionId, list);
  if (saved.length) writeSavedCards(sessionId, saved);
}

export function restoreAgentCards(sessionId, messagesEl, serverSettled = []) {
  if (!sessionId || !messagesEl) return;
  const list = keptCards.get(sessionId) || [];
  for (const item of list) {
    if (messagesEl.contains(item.node)) continue;
    if (item.id && messagesEl.querySelector('.agent-card[data-prompt-id="' + CSS.escape(item.id) + '"]')) continue;
    const host = findOrCreateTurnHost(messagesEl, item);
    if (host) cardsHost(host).appendChild(item.node);
  }
  const combined = [...(Array.isArray(serverSettled) ? serverSettled : []), ...readSavedCards(sessionId)];
  for (const rec of combined) {
    const id = String(rec?.promptId || rec?.id || "");
    if (!id || messagesEl.querySelector('.agent-card[data-prompt-id="' + CSS.escape(id) + '"]')) continue;
    const host = findOrCreateTurnHost(messagesEl, { userTurnIndex: rec.userTurnIndex, userMessageId: rec.userMessageId });
    if (host) cardsHost(host).appendChild(buildSettledCardNode(rec));
  }
}

export function placePendingControls(messagesEl, controls) {
  if (!messagesEl || !Array.isArray(controls) || !controls.length) return;
  const users = userArticles(messagesEl);
  const ref = users.length ? { userTurnIndex: users.length - 1, userMessageId: String(users[users.length - 1]?.dataset?.messageId || "") } : {};
  const host = findOrCreateTurnHost(messagesEl, ref);
  if (!host) return;
  const cards = cardsHost(host);
  for (const ctrl of controls) renderControlCard(cards, ctrl);
}

const subagentTurns = new Map();

function sessionOf(node) {
  return node?.closest?.("#messages")?.dataset?.sessionId || "";
}

function turnKey(sessionId, sub) {
  return String(sessionId || "") + "\n" + String(sub?.id || "");
}

export function rememberSubagentTurns(toolsEl, subagents) {
  if (!toolsEl || !Array.isArray(subagents)) return;
  const turn = userTurnOf(toolsEl);
  if (turn.userTurnIndex < 0 && !turn.userMessageId) return;
  const sessionId = sessionOf(toolsEl);
  for (const sub of subagents) {
    const id = String(sub?.id || "");
    if (!id) continue;
    const key = turnKey(sessionId, sub);
    subagentTurns.set(key, turn);
  }
}

export function placeHistorySubagents(messagesEl, subagents) {
  if (!messagesEl || !Array.isArray(subagents) || !subagents.length) return;
  const sessionId = messagesEl.dataset?.sessionId || "";
  const groups = new Map();
  for (const sub of subagents) {
    const id = String(sub?.id || "");
    const remembered = id ? subagentTurns.get(turnKey(sessionId, sub)) : null;
    const userMessageId = String(sub?.userMessageId || remembered?.userMessageId || "");
    const userTurnIndex = Number.isInteger(sub?.userTurnIndex) && sub.userTurnIndex >= 0
      ? sub.userTurnIndex
      : (Number.isInteger(remembered?.userTurnIndex) && remembered.userTurnIndex >= 0 ? remembered.userTurnIndex : -1);
    if (!userMessageId && userTurnIndex < 0) continue;
    const gKey = userMessageId ? "id:" + userMessageId : "idx:" + userTurnIndex;
    if (!groups.has(gKey)) groups.set(gKey, { ref: { userTurnIndex, userMessageId }, list: [] });
    groups.get(gKey).list.push(sub);
  }
  for (const { ref, list } of groups.values()) {
    const host = findOrCreateTurnHost(messagesEl, ref);
    if (host) renderSubagents(toolsHost(host), list);
  }
}

let followToken = 0;

export function followRunningSubagents(sessionId, messagesEl, subagents, isCurrent) {
  const token = ++followToken;
  if (!sessionId || !Array.isArray(subagents) || !subagents.some((item) => item.status === "running")) return;
  const tick = async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (token !== followToken || (isCurrent && !isCurrent())) return;
      let data;
      try {
        const response = await fetch("/api/chat/sessions/" + encodeURIComponent(sessionId) + "/controls");
        if (!response.ok) return;
        data = await response.json();
      } catch { return; }
      const next = Array.isArray(data?.subagents) ? data.subagents : [];
      if (next.length) placeHistorySubagents(messagesEl, next);
      if (!next.some((item) => item.status === "running")) return;
    }
  };
  tick();
}
