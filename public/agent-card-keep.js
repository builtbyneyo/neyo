import { renderSubagents } from "./agent-cards.js";

function assistantIndexOf(node) {
  const article = node.closest?.(".message");
  if (!article) return -1;
  return [...document.querySelectorAll('#messages .message[data-role="assistant"]')].indexOf(article);
}

const keptCards = new Map();


export function rememberAgentCards(sessionId, root) {
  if (!sessionId || !root) return;
  const list = keptCards.get(sessionId) || [];
  for (const card of root.querySelectorAll(".agent-card")) {
    if (card.dataset.state !== "settled") continue;
    const id = card.dataset.promptId || "";
    const item = { id, node: card, index: assistantIndexOf(card) };
    const prev = list.findIndex((entry) => entry.id === id);
    if (prev >= 0) list[prev] = item;
    else list.push(item);
  }
  if (list.length) keptCards.set(sessionId, list);
}

export function restoreAgentCards(sessionId, messagesEl) {
  const list = keptCards.get(sessionId) || [];
  if (!list.length || !messagesEl) return;
  const articles = [...messagesEl.querySelectorAll('.message[data-role="assistant"]')];
  for (const item of list) {
    if (messagesEl.contains(item.node)) continue;
    let host = item.index >= 0 ? articles[item.index] : null;
    if (!host) host = articles.at(-1);
    if (!host) {
      host = document.createElement("article");
      host.className = "message";
      host.dataset.role = "assistant";
      host.innerHTML = '<div class="tool-steps"></div><div class="agent-cards"></div><div class="message-body"></div>';
      messagesEl.appendChild(host);
      articles.push(host);
    }
    let cards = host.querySelector(".agent-cards");
    if (!cards) {
      cards = document.createElement("div");
      cards.className = "agent-cards";
      host.insertBefore(cards, host.querySelector(".message-body"));
    }
    if (item.id && cards.querySelector('.agent-card[data-prompt-id="' + CSS.escape(item.id) + '"]')) continue;
    cards.appendChild(item.node);
  }
}

const subagentTurns = new Map();

export function rememberSubagentTurns(toolsEl, subagents) {
  if (!toolsEl || !Array.isArray(subagents)) return;
  const index = assistantIndexOf(toolsEl);
  if (index < 0) return;
  for (const sub of subagents) {
    const id = String(sub?.id || "");
    if (id && !subagentTurns.has(id)) subagentTurns.set(id, index);
  }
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

export function placeHistorySubagents(messagesEl, subagents) {
  if (!messagesEl || !Array.isArray(subagents) || !subagents.length) return;
  const articles = [...messagesEl.querySelectorAll('.message[data-role="assistant"]')];
  const delegateHosts = articles.filter((article) => article.querySelector('[data-tool="delegate_task"], [data-subagent-tool="true"]'));
  const groups = new Map();
  let fallback = 0;
  for (const sub of subagents) {
    const id = String(sub?.id || "");
    let index = id && subagentTurns.has(id) ? subagentTurns.get(id) : -1;
    if (index < 0 || index >= articles.length) {
      if (delegateHosts.length) {
        index = articles.indexOf(delegateHosts[Math.min(fallback, delegateHosts.length - 1)]);
        fallback += 1;
      } else index = articles.length - 1;
    }
    if (index < 0) index = 0;
    if (!groups.has(index)) groups.set(index, []);
    groups.get(index).push(sub);
  }
  for (const [index, list] of groups) {
    let host = articles[index];
    if (!host) {
      host = document.createElement("article");
      host.className = "message";
      host.dataset.role = "assistant";
      host.innerHTML = '<div class="tool-steps"></div><div class="agent-cards"></div><div class="message-body"></div>';
      messagesEl.appendChild(host);
      articles.push(host);
    }
    renderSubagents(toolsHost(host), list);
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
      } catch {
        return;
      }
      const next = Array.isArray(data?.subagents) ? data.subagents : [];
      if (next.length) placeHistorySubagents(messagesEl, next);
      if (!next.some((item) => item.status === "running")) return;
    }
  };
  tick();
}
