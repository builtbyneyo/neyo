const statusEl = document.querySelector("#status");
const modelsEl = document.querySelector("#models");
const sessionsEl = document.querySelector("#sessions");
const messagesEl = document.querySelector("#messages");
const composerEl = document.querySelector("#composer");
const inputEl = document.querySelector("#input");
const sendEl = composerEl.querySelector("button");
const errorEl = document.querySelector("#error");
let selectedId = null;

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data && (data.error?.message || data.error);
    throw new Error(typeof detail === "string" ? detail : "Request failed with status " + response.status);
  }
  return data;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join("");
  if (content && typeof content === "object") return textOf(content.text ?? content.content ?? "");
  return "";
}

function appendMessage(role, content) {
  const entry = document.createElement("article");
  entry.className = "message";
  entry.dataset.role = role || "";
  const label = document.createElement("strong");
  label.className = "role";
  label.textContent = role || "";
  const body = document.createElement("p");
  body.className = "content";
  body.textContent = textOf(content);
  entry.append(label, body);
  messagesEl.append(entry);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function item(text) {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
}

async function loadHealth() {
  try {
    const health = await fetchJson("/hermes/v1/health");
    statusEl.textContent = health?.status === "ok"
      ? "Connected to Hermes" + (health.version ? " " + health.version : "")
      : "Hermes unavailable";
  } catch {
    statusEl.textContent = "Hermes unavailable";
  }
}

async function loadModels() {
  modelsEl.replaceChildren();
  try {
    const options = await fetchJson("/hermes/api/model/options");
    for (const provider of options?.providers || []) {
      if (!provider.models?.length) continue;
      const group = item(provider.name || provider.slug);
      const list = document.createElement("ul");
      for (const model of provider.models) {
        const id = typeof model === "string" ? model : model?.id || "";
        if (!id) continue;
        const li = item(id);
        if (id === options.model) li.setAttribute("aria-current", "true");
        list.append(li);
      }
      group.append(list);
      modelsEl.append(group);
    }
  } catch (error) {
    modelsEl.append(item("Models unavailable: " + error.message));
  }
}

async function loadSessions() {
  sessionsEl.replaceChildren();
  try {
    const sessions = await fetchJson("/hermes/api/sessions");
    const list = sessions?.data || [];
    if (!list.length) sessionsEl.append(item("No conversations yet"));
    for (const session of list) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = session.title || session.preview || session.id;
      if (session.id === selectedId) button.setAttribute("aria-current", "true");
      button.addEventListener("click", () => selectSession(session.id));
      li.append(button);
      sessionsEl.append(li);
    }
  } catch (error) {
    sessionsEl.append(item("Conversations unavailable: " + error.message));
  }
}

async function selectSession(id) {
  selectedId = id;
  errorEl.textContent = "";
  try {
    const messages = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(id) + "/messages?order=oldest");
    messagesEl.replaceChildren();
    for (const message of messages?.data || []) {
      if (message.role === "user" || message.role === "assistant") appendMessage(message.role, message.content);
    }
    await loadSessions();
  } catch (error) {
    errorEl.textContent = error.message;
  }
}

composerEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = inputEl.value.trim();
  if (!text || sendEl.disabled) return;
  errorEl.textContent = "";
  sendEl.disabled = inputEl.disabled = true;
  try {
    if (!selectedId) {
      const created = await fetchJson("/hermes/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: text.slice(0, 60) }),
      });
      selectedId = created?.session?.id;
      if (!selectedId) throw new Error("Hermes did not return a conversation id");
      messagesEl.replaceChildren();
    }
    appendMessage("user", text);
    inputEl.value = "";
    const result = await fetchJson("/hermes/api/sessions/" + encodeURIComponent(selectedId) + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    appendMessage(result?.message?.role || "assistant", result?.message?.content);
  } catch (error) {
    errorEl.textContent = error.message;
  } finally {
    sendEl.disabled = inputEl.disabled = false;
    inputEl.focus();
    await loadSessions();
  }
});

loadHealth();
loadModels();
loadSessions();
