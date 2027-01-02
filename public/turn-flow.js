import { newTurnId, readDraft, readEvents, readPending, writeDraft, writePending } from "./conversation.js";
import { scrollMessagesToEnd, setChatTitle } from "./chat.js";
import { renderSentAttachments } from "./attachments.js";
import { selectedModel } from "./model-picker.js";
import { consumeRecentCardFocus, prepareCompletionFocus } from "./agent-cards.js";
import { clearPending, learnSession, movePending, originOf, pruneStalePending } from "./turn-storage.js";
import { currentBot, newChatKey } from "./bot-scope.js";
import { noteSessionBot } from "./bots.js";

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

export function createTurnFlow(ctx) {
  let localSendSeq = 0; document.addEventListener("neyo:reconcile-history", (e) => { if (e.detail?.sessionId && e.detail.sessionId === ctx.currentSessionId && !ctx.activeTurn) ctx.loadHistory?.(e.detail.sessionId).catch(() => {}); });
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
      if ((event === "neyo.turn" || event === "neyo.session") && turn) learnSession(turn, data.sessionId);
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
        const active = turn || ctx.activeTurn;
        if (active) {
          active.sessionId = data.sessionId;
          movePending(active);
        }
        if (data.sessionId && active?.profile && active.profile !== currentBot()) noteSessionBot(active.profile);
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
      writeDraft(turn.sessionId || originOf(turn), turn.message);
      ctx.showRecovery(result.failure.message || "The message was not sent.", { retry: true });
      ctx.setStreaming(false);
      ctx.activeTurn = null;
      return;
    }
    ctx.replies.finish(null, stopped);
    ctx.setStreaming(false);
    ctx.activeTurn = null;
    clearPending(turn, [ctx.currentSessionId]);
    if (status === "interrupted" || result.failure || !result.end) {
      ctx.showRecovery(result.failure?.message || "The connection was interrupted before the response finished.", { retry: false, discard: true });
    }
    const restoreFocus = await prepareCompletionFocus(ctx, turn);
    if (token !== ctx.viewToken) { consumeRecentCardFocus(); return; }
    if (ctx.currentSessionId) {
      try { await ctx.loadHistory(ctx.currentSessionId); } catch {}
      if (token !== ctx.viewToken) { consumeRecentCardFocus(); return; }
      await ctx.refreshUsage(ctx.currentSessionId);
    }
    await ctx.loadSessions();
    if (token !== ctx.viewToken) { consumeRecentCardFocus(); return; }
    restoreFocus();
  }

  function restoreElsewhere(turn) {
    const origin = turn.sessionId || originOf(turn);
    const back = ctx.draftKey() === origin;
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
    turn.profile ||= currentBot();
    turn.originKey ||= ctx.draftKey();
    const token = ctx.viewToken;
    ctx.activeTurn = turn;
    localSendSeq++;
    ctx.setStreaming(true);
    ctx.showRecovery("");
    ctx.showError("");
    if (ctx.chatEl) ctx.chatEl.dataset.mode = "thread";
    ctx.replies.start();
    writePending(turn.sessionId || turn.originKey, { turnId: turn.turnId, message: turn.message, sessionId: turn.sessionId, profile: turn.profile, originKey: turn.originKey });
    let response;
    try {
      response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnId: turn.turnId,
          sessionId: turn.sessionId || undefined,
          profile: !turn.sessionId && turn.profile !== "default" ? turn.profile : undefined,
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
    } else if (readDraft(turn.originKey) === turn.message) {
      writeDraft(turn.originKey, "");
    }
    let result;
    try {
      result = await consume(response, token, turn);
    } catch {
      result = { end: null, failure: null, lastSeq: 0 };
    }
    if (token !== ctx.viewToken) {
      if (result.failure?.stored === false) restoreElsewhere({ ...turn, sessionId: turn.sessionId || result.end?.sessionId || null });
      if (result.end && result.failure?.stored !== false) clearPending(turn);
      return;
    }
    if (result.end?.sessionId) learnSession(turn, result.end.sessionId);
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
    const originalKey = ctx.draftKey();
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
    const turn = { turnId: newTurnId(), message: text, sessionId: ctx.currentSessionId, profile: currentBot(), originKey: originalKey, attachmentIds: [], attachments: [], spoken: true, replyText: "", result: null };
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
      profile: currentBot(),
      originKey: ctx.draftKey(),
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
    const sendSeq = localSendSeq;
    try { info = await fetchJson("/api/chat/turn?sessionId=" + encodeURIComponent(id)); } catch { return; }
    const turn = info?.turn;
    // A turn already started in this view owns its live reply; never attach a second follower.
    if (!turn || token !== ctx.viewToken) return;
    if (sendSeq !== localSendSeq || ctx.activeTurn) return;
    if (turn.status === "running") {
      ctx.activeTurn = { turnId: turn.turnId, message: turn.message, sessionId: id, profile: currentBot(), originKey: newChatKey() };
      ctx.setStreaming(true);
      ctx.replies.start();
      let result = { end: null, failure: null, lastSeq: 0 };
      try { result = await followTurn(turn.turnId, 0, token, ctx.activeTurn); } catch {}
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
    const pending = readPending(key);
    const token = ctx.viewToken;
    ctx.showRecovery("");
    if (pending?.turnId) {
      let info = null;
      try { info = await fetchJson("/api/chat/turn?turnId=" + encodeURIComponent(pending.turnId)); } catch {}
      if (token !== ctx.viewToken) return;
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
      clearPending({ ...pending, originKey: pending.originKey || key });
      const sid = pending.sessionId || ctx.currentSessionId;
      const last = sid ? await storedLast(sid, pending.message) : false;
      if (token !== ctx.viewToken) return;
      if (sid && last) {
        ctx.currentSessionId = sid;
        await ctx.loadHistory(sid).catch(() => {});
        return;
      }
      ctx.retryTurnId = pending.turnId;
    }
    const text = (ctx.inputEl?.value || readDraft(key) || pending?.message || "").trim();
    if (!text) return;
    if (ctx.inputEl) ctx.inputEl.value = text;
    await handleSubmit();
  }
  async function recoverPending() { pruneStalePending();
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
      clearPending({ ...pending, originKey: pending.originKey || key });
      return;
    }
    ctx.showRecovery("The last response was interrupted before it finished.", { retry: true, discard: true });
  }
  async function discardRecovery() {
    const key = ctx.draftKey();
    const token = ctx.viewToken;
    const pending = readPending(key);
    const sid = ctx.currentSessionId;
    if (sid) {
      try { await fetch("/api/chat/sessions/" + encodeURIComponent(sid) + "/turn", { method: "DELETE" }); } catch {}
      if (pending) clearPending({ ...pending, originKey: pending.originKey || key }, [sid]);
      else writePending(sid, null);
      if (token === ctx.viewToken) { try { await ctx.loadHistory(sid); } catch {} }
    } else writePending(key, null);
    if (token === ctx.viewToken) ctx.showRecovery("");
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

  return { sendCount: () => localSendSeq, handleSubmit, sendSpoken, resumeTurn, retryRecovery, discardRecovery, stopResponse, recoverPending };
}
