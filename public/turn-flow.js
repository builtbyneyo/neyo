import { newTurnId, readDraft, readEvents, readPending, writeDraft, writePending } from "./conversation.js";
import { scrollMessagesToEnd, setChatTitle } from "./chat.js";
import { renderSentAttachments } from "./attachments.js";
import { selectedModel } from "./model-picker.js";
import { consumeRecentCardFocus } from "./agent-cards.js";

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

// Moves the pending marker from "new" to the session Hermes created, so a reload of that chat finds it.
function movePending(turn) {
  if (!turn.sessionId) return;
  const pending = readPending("new");
  if (pending?.turnId === turn.turnId) {
    writePending("new", null);
    writePending(turn.sessionId, pending);
  }
}

export function createTurnFlow(ctx) {
  async function followTurn(turnId, after, token, turn = null) {
    const response = await fetch("/api/chat/events?turnId=" + encodeURIComponent(turnId) + "&after=" + after);
    if (!response.ok) throw new Error("Could not follow the response");
    return consume(response, token, turn);
  }
  async function consume(response, token, turn = null) {
    let end = null;
    let lastSeq = 0;
    let failure = null;
    await readEvents(response, (event, data, id) => {
      if (turn?.spoken) {
        if (event === "assistant.delta" && typeof (data.delta ?? data.text) === "string") turn.replyText += data.delta ?? data.text;
        if (event === "assistant.completed" && typeof data.content === "string" && data.content) turn.replyText = data.content;
      }
      if (event === "neyo.error") { failure = data; return; }
      if (event === "neyo.end") { end = data; return; }
      if (token !== ctx.viewToken) return;
      if (id) lastSeq = id;
      if (event === "neyo.turn") {
        if (data.sessionId && !ctx.currentSessionId) {
          ctx.currentSessionId = data.sessionId;
          ctx.loadSessions?.().catch?.(() => {});
        }
        return;
      }
      if (event === "neyo.session") {
        const learned = !ctx.currentSessionId && Boolean(data.sessionId);
        if (!ctx.currentSessionId) ctx.currentSessionId = data.sessionId;
        if (ctx.activeTurn) {
          ctx.activeTurn.sessionId = data.sessionId;
          movePending(ctx.activeTurn);
        }
        if (learned) ctx.loadSessions?.().catch?.(() => {});
        return;
      }
      if (event === "run.started" && ctx.activeTurn && data.run_id) ctx.activeTurn.runId = data.run_id;
      ctx.replies.handle(event, data);
      scrollMessagesToEnd();
    });
    return { end, failure, lastSeq };
  }
  async function finishTurn(result, turn, token) {
    if (token !== ctx.viewToken) return;
    const status = result.end?.status || "interrupted";
    const stopped = status === "cancelled";
    if (result.failure && result.failure.stored === false) {
      ctx.replies.drop();
      if (ctx.inputEl && !ctx.inputEl.value) ctx.inputEl.value = turn.message;
      ctx.shell?.growInput?.();
      writeDraft(ctx.draftKey(), turn.message);
      ctx.showRecovery(result.failure.message || "The message was not sent.", { retry: true });
      ctx.setStreaming(false);
      ctx.activeTurn = null;
      return;
    }
    ctx.replies.finish(null, stopped);
    ctx.setStreaming(false);
    ctx.activeTurn = null;
    writePending(ctx.currentSessionId || turn.sessionId || "new", null);
    writePending("new", null);
    if (status === "interrupted" || result.failure || !result.end) {
      ctx.showRecovery(result.failure?.message || "The connection was interrupted before the response finished.", { retry: false, discard: true });
    }
    const focusedStatus = document.activeElement?.closest?.(".agent-card-status");
    const recentCardId = consumeRecentCardFocus();
    const focusedCardId = focusedStatus?.closest?.(".agent-card")?.dataset?.promptId || recentCardId;
    const keepStatusFocus = Boolean(focusedStatus || recentCardId);
    if (ctx.currentSessionId) {
      try { await ctx.loadHistory(ctx.currentSessionId); } catch {}
      if (token !== ctx.viewToken) return;
      await ctx.refreshUsage(ctx.currentSessionId);
    }
    await ctx.loadSessions();
    if (token !== ctx.viewToken) return;
    if (keepStatusFocus) {
      const sel = focusedCardId ? '.agent-card[data-prompt-id="' + CSS.escape(focusedCardId) + '"] .agent-card-status' : ".agent-card-status";
      const target = ctx.messagesEl?.querySelector?.(sel);
      if (target) { target.focus({ preventScroll: true }); return; }
    }
    if (ctx.inputEl && !turn.spoken) ctx.inputEl.focus();
  }

  function restoreElsewhere(turn) {
    const origin = turn.sessionId || "new";
    const back = Boolean(turn.sessionId && ctx.currentSessionId === turn.sessionId);
    const existing = back ? (ctx.inputEl?.value || "") : readDraft(origin);
    const draft = !existing || existing === turn.message || !turn.message ? (existing || turn.message) : [turn.message, existing].join(String.fromCharCode(10));
    writeDraft(origin, draft);
    if (back && ctx.inputEl) {
      ctx.inputEl.value = draft;
      ctx.shell?.growInput?.();
    }
    ctx.attachments?.restore(turn.attachments, origin, back);
  }
  async function sendTurn(turn) {
    const token = ctx.viewToken;
    ctx.activeTurn = turn;
    ctx.setStreaming(true);
    ctx.showRecovery("");
    ctx.showError("");
    if (ctx.chatEl) ctx.chatEl.dataset.mode = "thread";
    ctx.replies.start();
    writePending(turn.sessionId || "new", { turnId: turn.turnId, message: turn.message, sessionId: turn.sessionId });
    let response;
    try {
      response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnId: turn.turnId,
          sessionId: turn.sessionId || undefined,
          profile: !turn.sessionId && document.documentElement.dataset.bot && document.documentElement.dataset.bot !== "default" ? document.documentElement.dataset.bot : undefined,
          message: turn.message,
          attachmentIds: turn.attachmentIds?.length ? turn.attachmentIds : undefined,
          draftScope: !turn.sessionId && turn.draftScope ? turn.draftScope : undefined,
          model: (turn.sessionId ? selectedModel() : ctx.newChatModel?.() || "") || undefined,
          reasoningEffort: ctx.modelPicker.effort?.() || undefined,
        }),
      });
    } catch {
      if (token !== ctx.viewToken) { restoreElsewhere(turn); return; }
      ctx.replies.drop();
      ctx.setStreaming(false);
      ctx.activeTurn = null;
      if (ctx.inputEl) ctx.inputEl.value = turn.message;
      if (turn.attachments?.length) ctx.attachments?.restore(turn.attachments);
      ctx.shell?.growInput?.();
      writeDraft(ctx.draftKey(), turn.message);
      ctx.showRecovery("Neyo could not reach its server. Your message was kept.", { retry: true });
      return;
    }
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      if (token !== ctx.viewToken) { restoreElsewhere(turn); return; }
      ctx.replies.drop();
      ctx.setStreaming(false);
      ctx.activeTurn = null;
      if (ctx.inputEl) ctx.inputEl.value = turn.message;
      if (turn.attachments?.length) ctx.attachments?.restore(turn.attachments);
      ctx.shell?.growInput?.();
      writeDraft(ctx.draftKey(), turn.message);
      ctx.showRecovery(data?.message || "The message was not sent. Your message was kept.", { retry: true });
      await ctx.loadHealth();
      return;
    }
    if (turn.spoken) {
      // Spoken messages leave the typed draft untouched.
    } else if (token === ctx.viewToken) {
      if (ctx.inputEl) ctx.inputEl.value = "";
      ctx.shell?.growInput?.();
      writeDraft(ctx.draftKey(), "");
    } else if (readDraft(turn.sessionId || "new") === turn.message) {
      writeDraft(turn.sessionId || "new", "");
    }
    let result;
    try {
      result = await consume(response, token, turn);
    } catch {
      result = { end: null, failure: null, lastSeq: 0 };
    }
    if (token !== ctx.viewToken) {
      if (result.failure?.stored === false) restoreElsewhere({ ...turn, sessionId: turn.sessionId || result.end?.sessionId || null });
      return;
    }
    for (let attempt = 0; attempt < (turn.spoken ? 1 : 30) && !result.end; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (token !== ctx.viewToken) return;
      try {
        const next = await followTurn(turn.turnId, result.lastSeq, token, turn);
        result = { end: next.end, failure: next.failure || result.failure, lastSeq: Math.max(next.lastSeq, result.lastSeq) };
      } catch {}
    }
    if (!ctx.currentSessionId && result.end?.sessionId) ctx.currentSessionId = result.end.sessionId;
    turn.result = result;
    await finishTurn(result, turn, token);
  }
  async function sendSpoken(text) {
    const token = ctx.viewToken;
    const originalKey = ctx.currentSessionId || "new";
    const typed = ctx.inputEl?.value || "";
    const keep = (draft) => {
      const value = [typed, draft].filter(Boolean).join(String.fromCharCode(10));
      const same = token === ctx.viewToken;
      const key = same ? ctx.draftKey() : originalKey;
      writeDraft(key, value);
      if (same && ctx.inputEl) {
        ctx.inputEl.value = value;
        ctx.shell?.growInput?.();
      }
    };
    if (ctx.activeTurn || !ctx.hermesState.reachable || ctx.hermesState.authorized === false || !ctx.hermesState.supported) {
      keep(text);
      return { ok: false };
    }
    const turn = { turnId: newTurnId(), message: text, sessionId: ctx.currentSessionId, attachmentIds: [], attachments: [], spoken: true, replyText: "", result: null };
    if (!ctx.currentSessionId) setChatTitle(text.slice(0, 60));
    const article = document.createElement("article");
    article.className = "message";
    article.dataset.role = "user";
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = text;
    article.appendChild(bubble);
    ctx.messagesEl.appendChild(article);
    scrollMessagesToEnd();
    await sendTurn(turn);
    const result = turn.result;
    if (token !== ctx.viewToken || !result || result.failure || result.end?.status !== "completed") {
      keep(text);
      return { ok: false };
    }
    if (token === ctx.viewToken && typed && ctx.inputEl && !ctx.inputEl.value) {
      ctx.inputEl.value = typed;
      ctx.shell?.growInput?.();
      writeDraft(ctx.draftKey(), typed);
    }
    return { ok: true, replyText: turn.replyText };
  }
  async function handleSubmit() {
    if (!ctx.inputEl || ctx.activeTurn) return;
    const attachErr = ctx.attachments?.getBlockingError?.() || "";
    if (attachErr) {
      ctx.showError(attachErr);
      return;
    }
    const text = ctx.inputEl.value.trim();
    const readyAtts = ctx.attachments?.getReady?.() || [];
    if (!text && !readyAtts.length) return;
    if (readyAtts.length > 10) {
      ctx.showError("You can attach at most 10 files per message.");
      return;
    }
    if (!ctx.hermesState.reachable || ctx.hermesState.authorized === false || !ctx.hermesState.supported) {
      writeDraft(ctx.draftKey(), ctx.inputEl.value);
      ctx.showRecovery(ctx.bannerEl?.textContent || "Hermes is unavailable. Your message was kept.", { retry: true });
      return;
    }
    const reuse = ctx.retryTurnId;
    ctx.retryTurnId = null;
    const sentAtts = ctx.attachments?.consumeReady?.() || [];
    const draftScope = ctx.attachments?.getDraftScope?.() || "";
    const turn = {
      turnId: reuse || newTurnId(),
      message: text,
      sessionId: ctx.currentSessionId,
      attachmentIds: sentAtts.map((a) => a.id),
      attachments: sentAtts,
      draftScope,
    };
    if (!ctx.currentSessionId) setChatTitle((text || sentAtts[0]?.name || "New chat").slice(0, 60));
    const userArticle = document.createElement("article");
    userArticle.className = "message";
    userArticle.dataset.role = "user";
    const attWrap = renderSentAttachments(sentAtts, ctx.currentSessionId || draftScope);
    if (attWrap) userArticle.appendChild(attWrap);
    if (text) {
      const bubble = document.createElement("div");
      bubble.className = "message-bubble";
      bubble.textContent = text;
      userArticle.appendChild(bubble);
    }
    ctx.messagesEl.appendChild(userArticle);
    scrollMessagesToEnd();
    await sendTurn(turn);
  }
  async function storedLast(sid, message) {
    const data = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(sid) + "/messages?order=oldest").catch(() => null);
    const users = (data?.data || []).filter((row) => row.role === "user");
    const last = users[users.length - 1];
    const content = typeof last?.content === "string" ? last.content : "";
    return Boolean(message) && content.trim() === String(message).trim();
  }
  async function resumeTurn(id, token) {
    let info;
    try { info = await fetchJson("/api/chat/turn?sessionId=" + encodeURIComponent(id)); } catch { return; }
    const turn = info?.turn;
    if (!turn || token !== ctx.viewToken) return;
    if (turn.status === "running") {
      ctx.activeTurn = { turnId: turn.turnId, message: turn.message, sessionId: id };
      ctx.setStreaming(true);
      ctx.replies.start();
      let result = { end: null, failure: null, lastSeq: 0 };
      try { result = await followTurn(turn.turnId, 0, token); } catch {}
      if (token !== ctx.viewToken) return;
      await finishTurn(result, ctx.activeTurn || { sessionId: id }, token);
      return;
    }
    if (turn.status === "interrupted" || turn.status === "failed") {
      ctx.showRecovery("The last response was interrupted.", { retry: false, discard: true });
    }
  }
  async function retryRecovery() {
    const key = ctx.draftKey();
    const pending = readPending(key) || readPending("new");
    ctx.showRecovery("");
    if (pending?.turnId) {
      let info = null;
      try { info = await fetchJson("/api/chat/turn?turnId=" + encodeURIComponent(pending.turnId)); } catch {}
      if (info?.turn) {
        const turn = info.turn;
        if (turn.sessionId && !ctx.currentSessionId) ctx.currentSessionId = turn.sessionId;
        if (turn.status === "running" && turn.sessionId) {
          await resumeTurn(turn.sessionId, ctx.viewToken);
          return;
        }
        if (ctx.currentSessionId) await ctx.loadHistory(ctx.currentSessionId).catch(() => {});
        writePending(key, null);
        if (turn.status === "completed" || turn.status === "cancelled") return;
        ctx.showRecovery("Hermes did not finish this response. Your message was not sent again.", { retry: false, discard: true });
        return;
      }
      writePending(key, null);
      writePending("new", null);
      const sid = pending.sessionId || ctx.currentSessionId;
      if (sid && await storedLast(sid, pending.message)) {
        ctx.currentSessionId = sid;
        await ctx.loadHistory(sid).catch(() => {});
        return;
      }
      ctx.retryTurnId = pending.turnId;
    }
    const text = (ctx.inputEl?.value || readDraft(key) || pending?.message || readDraft("new")).trim();
    if (!text) return;
    if (ctx.inputEl) ctx.inputEl.value = text;
    await handleSubmit();
  }
  async function recoverPending() {
    const key = ctx.draftKey();
    const pending = readPending(key);
    if (!pending?.turnId || ctx.activeTurn) return;
    const token = ctx.viewToken;
    const info = await fetchJson("/api/chat/turn?turnId=" + encodeURIComponent(pending.turnId)).catch(() => null);
    if (token !== ctx.viewToken) return;
    if (info?.turn?.status === "running") {
      if (info.turn.sessionId && !ctx.currentSessionId) ctx.currentSessionId = info.turn.sessionId;
      if (info.turn.sessionId) await resumeTurn(info.turn.sessionId, ctx.viewToken);
      return;
    }
    if (info?.turn && (info.turn.status === "completed" || info.turn.status === "cancelled")) {
      writePending(key, null);
      writePending("new", null);
      return;
    }
    ctx.showRecovery("The last response was interrupted before it finished.", { retry: true, discard: true });
  }
  async function discardRecovery() {
    if (ctx.currentSessionId) {
      try { await fetch("/api/chat/sessions/" + encodeURIComponent(ctx.currentSessionId) + "/turn", { method: "DELETE" }); } catch {}
      writePending(ctx.currentSessionId, null);
      try { await ctx.loadHistory(ctx.currentSessionId); } catch {}
    }
    writePending("new", null);
    ctx.showRecovery("");
  }
  async function stopResponse() {
    const turnId = ctx.activeTurn?.turnId;
    if (!turnId) return;
    try {
      for (let i = 0; i < 40; i++) {
        const res = await fetch("/api/chat/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId }) });
        if (res.status !== 404 || ctx.activeTurn?.turnId !== turnId) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    } catch {
      ctx.showError("Could not stop the response.");
    }
  }

  return { handleSubmit, sendSpoken, resumeTurn, retryRecovery, discardRecovery, stopResponse, recoverPending };
}
