export function currentBot() {
  return globalThis.document?.documentElement?.dataset?.bot || "default";
}

export function newChatKey(bot = currentBot()) {
  return bot && bot !== "default" ? "new:" + bot : "new";
}

export function botStorageKey(key, bot = currentBot()) {
  return bot && bot !== "default" ? key + "." + bot : key;
}

export function botUrl(value, bot = currentBot()) {
  const base = globalThis.location?.origin || "http://localhost";
  const url = new URL(String(value), base);
  if (url.origin !== base) return value;
  const p = url.pathname;
  const chat = p === "/api/chat" || p.startsWith("/api/chat/") || p.startsWith("/hermes/");
  const scoped = chat || p.startsWith("/api/speech/");
  if (!scoped || url.searchParams.has("profile")) return value;
  const collection = !/^\/api\/chat\/sessions\/[^/]+/.test(p)
    || /^\/api\/chat\/sessions\/(?:empty(?:\/count)?|bulk-delete)$/.test(p);
  // Existing chats are resolved by their recorded owner on the server.
  if (!collection || /^\/hermes\/api\/sessions\/[^/]+/.test(p)) return value;
  if (p === "/api/chat" || p === "/api/chat/stop" || p === "/api/chat/turn" || p === "/api/chat/events") return value;
  if (/^\/api\/chat\/attachments(?:\/[^/]+)?$/.test(p) && p !== "/api/chat/attachments/activity") {
    const session = url.searchParams.get("sessionId") || url.searchParams.get("scope") || "";
    if (session && !session.startsWith("draft_")) return value;
  }
  const text = String(value);
  const hashAt = text.indexOf("#");
  const path = hashAt < 0 ? text : text.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : text.slice(hashAt);
  return path + (path.includes("?") ? "&" : "?") + "profile=" + encodeURIComponent(bot || "default") + hash;
}

if (typeof window !== "undefined" && typeof window.fetch === "function") {
  const send = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (typeof input === "string" || input instanceof URL) return send(botUrl(input), init);
    if (typeof Request !== "undefined" && input instanceof Request) {
      const scoped = botUrl(input.url);
      if (scoped !== input.url) return send(new Request(scoped, input), init);
    }
    return send(input, init);
  };
}
