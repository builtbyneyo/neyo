import { createLiveReply } from "./live.js";

export function newTurnId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return "t" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function readDraft(key) {
  try { return localStorage.getItem("neyo.draft." + key) || ""; } catch { return ""; }
}
export function writeDraft(key, text) {
  try {
    if (text) localStorage.setItem("neyo.draft." + key, text);
    else localStorage.removeItem("neyo.draft." + key);
  } catch {}
}
export function readPending(key) {
  try { return JSON.parse(localStorage.getItem("neyo.pending." + key) || "null"); } catch { return null; }
}
export function writePending(key, value) {
  try {
    if (value) localStorage.setItem("neyo.pending." + key, JSON.stringify({ savedAt: Date.now(), ...value }));
    else localStorage.removeItem("neyo.pending." + key);
  } catch {}
}

// Reads an SSE response and calls onEvent(name, data) for each frame.
export async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = "message";
      let id = null;
      const data = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("id:")) id = Number(line.slice(3).trim());
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!data.length) continue;
      let parsed = {};
      try { parsed = JSON.parse(data.join("\n")); } catch { continue; }
      onEvent(event, parsed, id);
    }
  }
}

export function createReplyTracker(messagesEl) {
  let live = null;
  let reasoning = "";
  const tools = [];
  return {
    start() {
      live = createLiveReply(messagesEl);
      reasoning = "";
      tools.length = 0;
      return live;
    },
    get live() { return live; },
    handle(event, data) {
      if (!live) return;
      if (event === "assistant.delta" && typeof (data.delta ?? data.text) === "string") live.append(data.delta ?? data.text);
      else if (event === "reasoning.delta" && typeof (data.text ?? data.delta) === "string") {
        const chunk = data.text ?? data.delta;
        reasoning += chunk;
        live.reasoning(chunk);
      } else if (event === "tool.progress" && data.tool_name === "_thinking") {
        reasoning += data.delta || "";
        live.reasoning(data.delta || "");
      } else if (event === "tool.started" || event === "tool.completed" || event === "tool.failed") {
        live.tool(event, data);
        if (event !== "tool.started") tools.push({ name: String(data.tool_name || "tool"), result: data.preview || "" });
      } else if (event === "neyo.control") {
        live.control(data);
      } else if (event === "neyo.control.settled") {
        live.settleControl(data.promptId, data.label);
      } else if (event === "neyo.subagents") {
        live.subagents(data.subagents);
      } else if (event === "assistant.completed" && typeof data.content === "string" && data.content && !live.text) live.setText(data.content);
      else if ((event === "run.completed" || event === "run.cancelled" || event === "run.failed") && Array.isArray(data.messages)) {
        // Hermes 1.1.2 sends reasoning for the turn only in the terminal run event and stored rows.
        const parts = data.messages.filter((m) => m && m.role === "assistant" && typeof m.reasoning === "string" && m.reasoning.trim()).map((m) => m.reasoning.trim());
        if (parts.length) reasoning = parts.join("\n\n");
        for (const m of data.messages) {
          if (m && m.role === "tool") live.toolResult(String(m.tool_name || "tool"), typeof m.content === "string" ? m.content : "");
        }
      }
    },
    finish(data, stopped) {
      if (!live) return null;
      const article = live.finish(data && typeof data.content === "string" ? data.content : undefined, reasoning, stopped);
      live = null;
      return article;
    },
    drop() {
      if (live) live.remove();
      live = null;
    },
  };
}
