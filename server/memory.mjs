import { profileDashboard, validProfile } from "./profile-scope.mjs";

const MEMORY_ID = /^memory:(memory|profile):\d+:[A-Za-z0-9_-]+$/;
const PENDING_ID = /^[0-9a-f]{8}$/;

function q(profile) {
  return "profile=" + encodeURIComponent(profile);
}

async function fullText(config, profile, id, fallback) {
  const res = await profileDashboard(config, "GET", "/api/learning/node?id=" + encodeURIComponent(id) + "&" + q(profile));
  if (res.status === 200 && typeof res.data?.content === "string") return res.data.content;
  return fallback;
}

export async function readMemory(config, profile) {
  const graph = await profileDashboard(config, "GET", "/api/learning/graph?" + q(profile));
  if (graph.status !== 200) return { status: graph.status || 502, data: { error: "memory_unavailable" } };
  const nodes = Array.isArray(graph.data?.nodes) ? graph.data.nodes : [];
  const cards = Array.isArray(graph.data?.memory) ? graph.data.memory : [];
  const agent = [];
  const user = [];
  for (const node of nodes) {
    if (!node || node.kind !== "memory" || typeof node.id !== "string") continue;
    const source = node.memorySource === "profile" ? "profile" : "memory";
    const card = cards.find((item) => item && item.source === source && item.fingerprint && node.id.endsWith(":" + item.fingerprint));
    const text = await fullText(config, profile, node.id, String(card?.body || node.label || ""));
    const item = { id: node.id, text, source };
    if (source === "profile") user.push(item);
    else agent.push(item);
  }
  const pending = await readPending(config, profile);
  return {
    status: 200,
    data: {
      profile,
      agent,
      user,
      pending: pending.status === 200 ? pending.data.items : [],
      ...(pending.status === 200 ? {} : { pendingError: true }),
      canEdit: true,
      canDelete: true,
    },
  };
}

export async function readPending(config, profile) {
  const res = await profileDashboard(config, "GET", "/api/memory/pending?" + q(profile));
  if (res.status !== 200) return { status: res.status || 502, data: { error: "memory_unavailable" } };
  const items = (Array.isArray(res.data?.items) ? res.data.items : []).map((item) => ({
    id: String(item.id || ""),
    target: String(item.target || "memory"),
    action: String(item.action || ""),
    summary: String(item.summary || ""),
    text: pendingText(item),
  })).filter((item) => PENDING_ID.test(item.id));
  return { status: 200, data: { profile, writeApproval: Boolean(res.data?.write_approval), items } };
}

function pendingText(item) {
  const ops = Array.isArray(item.operations) ? item.operations : [];
  const parts = ops.map((op) => {
    if (op?.action === "remove") return "Remove: " + String(op.before || "");
    return String(op?.after || op?.content || op?.text || op?.new_text || op?.summary || "");
  }).filter(Boolean);
  return parts.join("\n") || String(item.summary || "");
}

export async function editMemory(config, profile, id, content) {
  if (!MEMORY_ID.test(id)) return { status: 400, data: { error: "invalid_memory_id" } };
  if (typeof content !== "string" || !content.trim() || content.length > 20000) {
    return { status: 400, data: { error: "invalid_memory", message: "Memory text cannot be empty." } };
  }
  const res = await profileDashboard(config, "PUT", "/api/learning/node?" + q(profile), { id, content, profile });
  if (res.status !== 200 || res.data?.ok === false) {
    return { status: res.status === 200 ? 502 : (res.status || 502), data: { error: "memory_save_failed", message: String(res.data?.detail || res.data?.message || "Could not save memory.") } };
  }
  return readMemory(config, profile);
}

export async function deleteMemory(config, profile, id) {
  if (!MEMORY_ID.test(id)) return { status: 400, data: { error: "invalid_memory_id" } };
  const res = await profileDashboard(config, "DELETE", "/api/learning/node?" + q(profile), { id, profile });
  if (res.status !== 200 || res.data?.ok === false) {
    return { status: res.status === 200 ? 502 : (res.status || 502), data: { error: "memory_delete_failed", message: String(res.data?.detail || res.data?.message || "Could not delete memory.") } };
  }
  return readMemory(config, profile);
}

export async function resolvePending(config, profile, id, action) {
  if (!PENDING_ID.test(id)) return { status: 400, data: { error: "invalid_pending_id" } };
  if (action !== "approve" && action !== "discard") return { status: 400, data: { error: "invalid_action" } };
  const res = await profileDashboard(config, "POST", "/api/memory/pending/" + id + "/" + action + "?" + q(profile), {});
  if (res.status !== 200 || res.data?.ok === false) {
    const message = String(res.data?.detail || res.data?.failed?.[0]?.error || "Could not update this memory write.");
    return { status: res.status === 404 ? 404 : (res.status || 502), data: { error: "pending_failed", message } };
  }
  const pending = await readPending(config, profile);
  return { status: 200, data: { ok: true, action, id, profile, pending: pending.data?.items || [] } };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64000) return { error: true };
    chunks.push(chunk);
  }
  try { return { value: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") }; }
  catch { return { error: true }; }
}

export async function handleMemoryRoutes(req, res, config, url, json) {
  const m = url.pathname.match(/^\/api\/bots\/([^/]+)\/memory(?:\/(pending)(?:\/([^/]+)\/(approve|discard))?)?$/);
  if (!m) return false;
  const profile = decodeURIComponent(m[1]);
  if (profile !== "default" && !validProfile(profile)) return json(res, 400, { error: "invalid_profile" }), true;
  if (!m[2] && req.method === "GET") {
    const memory = await readMemory(config, profile);
    return json(res, memory.status, memory.data), true;
  }
  if (!m[2] && (req.method === "PUT" || req.method === "DELETE")) {
    const body = await readBody(req);
    if (body.error) return json(res, 400, { error: "invalid_body" }), true;
    const result = req.method === "PUT"
      ? await editMemory(config, profile, String(body.value?.id || ""), body.value?.content)
      : await deleteMemory(config, profile, String(body.value?.id || ""));
    return json(res, result.status, result.data), true;
  }
  if (m[2] === "pending" && !m[3] && req.method === "GET") {
    const pending = await readPending(config, profile);
    return json(res, pending.status, pending.data), true;
  }
  if (m[3] && m[4] && req.method === "POST") {
    const result = await resolvePending(config, profile, m[3], m[4]);
    return json(res, result.status, result.data), true;
  }
  return json(res, 405, { error: "method_not_allowed" }), true;
}
