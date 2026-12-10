import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { badRequest, notFound } from "../utils/httpError.js";
import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "./capabilities.service.js";
import { config } from "../config/env.js";

const DEFAULT_REMOTE_EXECUTORS = [
  { name: "CoderX Executor 1", provider: "render", baseUrl: "https://coderx-executers1.onrender.com", maxConcurrentJobs: 1, supportedLanguages: ["javascript","node","python","java","c","cpp","go","rust","php","ruby","bash"] },
  { name: "CoderX Executor 2", provider: "render", baseUrl: "https://coderx-executers2.onrender.com", maxConcurrentJobs: 1, supportedLanguages: ["javascript","node","python","java","c","cpp","go","rust","php","ruby","bash"] },
  { name: "CoderX Executor 3", provider: "render", baseUrl: "https://coderx-executers3.onrender.com", maxConcurrentJobs: 1, supportedLanguages: ["javascript","node","python","java","c","cpp","go","rust","php","ruby","bash"] },
];

function oid(id) {
  if (!ObjectId.isValid(id)) throw badRequest("Invalid executor id");
  return new ObjectId(id);
}

function sanitizeExecutor(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    name: doc.name,
    provider: doc.provider || "",
    baseUrl: doc.baseUrl,
    type: "remote",
    supportedLanguages: doc.supportedLanguages || [],
    capabilities: doc.capabilities || {},
    maxConcurrentJobs: doc.maxConcurrentJobs || 1,
    currentLoad: doc.currentLoad || 0,
    status: doc.status || "unknown",
    enabled: doc.enabled !== false,
    lastHealthCheck: doc.lastHealthCheck || null,
    lastHealthyAt: doc.lastHealthyAt || null,
    latencyMs: doc.latencyMs ?? null,
    lastError: doc.lastError || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export async function registerExecutor({ name, provider, baseUrl, apiKey, supportedLanguages = [], maxConcurrentJobs = 1, capabilities = {} }) {
  const db = getDb();
  if (!name || !String(name).trim()) throw badRequest("Executor name is required");
  if (!baseUrl || !String(baseUrl).trim()) throw badRequest("Executor baseUrl is required");
  let url;
  try { url = new URL(String(baseUrl).trim()); } catch { throw badRequest("Invalid baseUrl"); }
  if (!["http:", "https:"].includes(url.protocol)) throw badRequest("baseUrl must be http or https");
  const now = new Date();
  const normalizedBaseUrl = url.toString().replace(/\/$/, "");
  const existing = await db.collection("executors").findOne({ baseUrl: normalizedBaseUrl });
  if (existing) {
    await db.collection("executors").updateOne(
      { _id: existing._id },
      { $set: {
        name: String(name).trim().slice(0, 100),
        provider: String(provider || "").trim().slice(0, 100),
        baseUrl: normalizedBaseUrl,
        apiKey: String(apiKey || "").trim(),
        supportedLanguages: Array.isArray(supportedLanguages) ? supportedLanguages.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : (existing.supportedLanguages || []),
        capabilities: capabilities && typeof capabilities === "object" ? capabilities : (existing.capabilities || {}),
        maxConcurrentJobs: Math.max(1, Number(maxConcurrentJobs) || 1),
        enabled: true,
        updatedAt: now,
      } }
    );
    const updated = await db.collection("executors").findOne({ _id: existing._id });
    return sanitizeExecutor(updated);
  }
  const doc = {
    name: String(name).trim().slice(0, 100),
    provider: String(provider || "").trim().slice(0, 100),
    baseUrl: normalizedBaseUrl,
    apiKey: String(apiKey || "").trim(), // optional (for private no-auth executor nodes)
    supportedLanguages: Array.isArray(supportedLanguages) ? supportedLanguages.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : [],
    capabilities: capabilities && typeof capabilities === "object" ? capabilities : {},
    maxConcurrentJobs: Math.max(1, Number(maxConcurrentJobs) || 1),
    currentLoad: 0,
    status: "unknown",
    enabled: true,
    lastHealthCheck: null,
    lastHealthyAt: null,
    latencyMs: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection("executors").insertOne(doc);
  return sanitizeExecutor({ ...doc, _id: result.insertedId });
}

export async function ensureDefaultExecutors() {
  const db = getDb();
  const now = new Date();
  for (const item of DEFAULT_REMOTE_EXECUTORS) {
    const baseUrl = String(item.baseUrl).replace(/\/$/, "");
    const existing = await db.collection("executors").findOne({ baseUrl });
    if (existing) {
      const patch = { name: existing.name || item.name, provider: existing.provider || item.provider, enabled: true, updatedAt: now };
      if ((!Array.isArray(existing.supportedLanguages) || existing.supportedLanguages.length === 0) && Array.isArray(item.supportedLanguages)) {
        patch.supportedLanguages = item.supportedLanguages;
      }
      await db.collection("executors").updateOne(
        { _id: existing._id },
        { $set: patch }
      );
      continue;
    }
    await db.collection("executors").insertOne({
      name: item.name,
      provider: item.provider || "",
      baseUrl,
      apiKey: "",
      supportedLanguages: Array.isArray(item.supportedLanguages) ? item.supportedLanguages : [],
      capabilities: item.capabilities && typeof item.capabilities === "object" ? item.capabilities : {},
      maxConcurrentJobs: Math.max(1, Number(item.maxConcurrentJobs) || 1),
      currentLoad: 0,
      status: "unknown",
      enabled: true,
      lastHealthCheck: null,
      lastHealthyAt: null,
      latencyMs: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return DEFAULT_REMOTE_EXECUTORS.map((x) => x.baseUrl.replace(/\/$/, ""));
}

export async function listExecutors() {
  const db = getDb();
  const docs = await db.collection("executors").find({}).sort({ createdAt: -1 }).toArray();
  return docs.map(sanitizeExecutor);
}

export async function getExecutorById(id) {
  const db = getDb();
  const doc = await db.collection("executors").findOne({ _id: oid(id) });
  if (!doc) throw notFound("Executor not found");
  return sanitizeExecutor(doc);
}

export async function getExecutorByIdInternal(id) {
  const db = getDb();
  if (id === "local") return { type: "local", name: "Main Local Executor", _id: "local", enabled: true, status: "online" };
  if (!ObjectId.isValid(id)) return null;
  const doc = await db.collection("executors").findOne({ _id: new ObjectId(id) });
  if (!doc) return null;
  return { ...doc, type: "remote" };
}

export async function updateExecutor(id, patch) {
  const db = getDb();
  const _id = oid(id);
  const existing = await db.collection("executors").findOne({ _id });
  if (!existing) throw notFound("Executor not found");
  const update = { updatedAt: new Date() };
  if (patch.name !== undefined) update.name = String(patch.name).trim().slice(0, 100);
  if (patch.provider !== undefined) update.provider = String(patch.provider).trim().slice(0, 100);
  if (patch.baseUrl !== undefined) {
    try { const u = new URL(String(patch.baseUrl).trim()); if (!["http:","https:"].includes(u.protocol)) throw new Error(); update.baseUrl = u.toString().replace(/\/$/, ""); } catch { throw badRequest("Invalid baseUrl"); }
  }
  // Empty string clears key (switch to no-auth executor node). Omitted means keep existing.
  if (patch.apiKey !== undefined) update.apiKey = String(patch.apiKey || "").trim();
  if (patch.supportedLanguages !== undefined) update.supportedLanguages = Array.isArray(patch.supportedLanguages) ? patch.supportedLanguages.map((s)=>String(s).trim().toLowerCase()).filter(Boolean) : [];
  if (patch.maxConcurrentJobs !== undefined) update.maxConcurrentJobs = Math.max(1, Number(patch.maxConcurrentJobs) || 1);
  if (patch.capabilities !== undefined && patch.capabilities && typeof patch.capabilities === "object") update.capabilities = patch.capabilities;
  if (patch.enabled !== undefined) update.enabled = !!patch.enabled;
  await db.collection("executors").updateOne({ _id }, { $set: update });
  return getExecutorById(id);
}

export async function deleteExecutor(id) {
  const db = getDb();
  const _id = oid(id);
  const r = await db.collection("executors").deleteOne({ _id });
  if (!r.deletedCount) throw notFound("Executor not found");
  return { ok: true };
}

export async function setExecutorStatus(id, patch) {
  const db = getDb();
  if (!ObjectId.isValid(id)) return;
  await db.collection("executors").updateOne({ _id: new ObjectId(id) }, { $set: { ...patch, updatedAt: new Date() } });
}

export function getLocalExecutorDescriptor(caps) {
  const merged = caps?.executor ? caps : null;
  const supports = merged?.supports || caps?.supports || {};
  const langs = merged?.languages || caps?.languages || [];
  return {
    type: "local",
    _id: "local",
    name: "Main Local Executor",
    provider: "BACKEND_MACHINE",
    baseUrl: config.backendPublicUrl,
    supportedLanguages: langs,
    supportedRuntimes: caps?.supportedRuntimes || Object.keys(supports).filter((k)=>supports[k]),
    capabilities: caps || {},
    maxConcurrentJobs: config.maxConcurrentJobs,
    status: "online",
    enabled: true,
  };
}

export async function selectExecutorForJob({ runtime, language, caps: capsHint = null }) {
  const caps = capsHint || mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  const local = getLocalExecutorDescriptor(caps);
  const runtimeOk = isRuntimeSupportedByCaps(runtime, caps);
  const db = getDb();
  const runningLocal = await db.collection("executions").countDocuments({ executorId: "local", status: { $in: ["queued", "starting", "running", "stopping"] } });

  if (runtimeOk && runningLocal < config.maxConcurrentJobs) {
    return { executor: local, reason: null };
  }

  const remotes = await db.collection("executors").find({ enabled: true }).sort({ latencyMs: 1, updatedAt: -1 }).toArray();
  const compatible = remotes.filter((ex) => executorSupportsRuntime(ex, runtime, language));

  const rank = (ex) => (executorHasKnownCaps(ex) ? 0 : 1);
  compatible.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    const la = Number(a.latencyMs ?? 999999);
    const lb = Number(b.latencyMs ?? 999999);
    if (la !== lb) return la - lb;
    return 0;
  });

  const online = compatible.find((ex) => ["online"].includes(ex.status) && (ex.currentLoad || 0) < (ex.maxConcurrentJobs || 1));
  if (online) return { executor: { ...online, type: "remote" }, reason: null };

  const sleeping = compatible.find((ex) => ["sleeping", "unknown", "waking"].includes(ex.status));
  if (sleeping) {
    const { wakeExecutor } = await import("../monitoring/healthMonitor.js");
    const woke = await wakeExecutor(String(sleeping._id));
    if (woke) return { executor: { ...woke, type: "remote" }, reason: null };
    // If wake failed but executor is unprobed, try dispatching anyway; remote may still be booting.
    if (!executorHasKnownCaps(sleeping)) {
      return { executor: { ...sleeping, type: "remote" }, reason: null, tentative: true };
    }
  }

  const busy = compatible.find((ex) => ["busy", "online"].includes(ex.status));
  if (busy) {
    return { executor: null, reason: `All compatible executors are busy. Try again shortly. (Runtime: ${runtime})` };
  }

  if (!runtimeOk && compatible.length === 0) {
    return { executor: null, reason: `Runtime "${runtime}" is not available on the local executor and no remote executor supports it. Register a compatible executor in Admin > Executors.` };
  }
  if (runtimeOk && runningLocal >= config.maxConcurrentJobs) {
    return { executor: null, reason: "Local executor is at capacity. Try again shortly or register an additional remote executor." };
  }
  return { executor: null, reason: `No compatible executor is currently available for runtime "${runtime}".` };
}

function isRuntimeSupportedByCaps(runtime, caps) {
  if (!runtime || runtime === "none" || runtime === "static") return false;
  const rt = caps?.runtimes?.[runtime];
  if (rt) return !!rt.verified;
  const map = { node: "node", python: "python", java: "java", c: "c", cpp: "cpp", go: "go", rust: "rust", php: "php", ruby: "ruby", bash: "bash" };
  const key = map[runtime];
  if (!key) return false;
  return !!caps?.supports?.[key];
}

function executorHasKnownCaps(executor) {
  const caps = executor?.capabilities || {};
  return !!(caps.checkedAt || (caps.runtimes && Object.keys(caps.runtimes).length) || (caps.supportedRuntimes && caps.supportedRuntimes.length));
}

function executorSupportsRuntime(executor, runtime, language) {
  const langs = (executor.supportedLanguages || []).map((s) => String(s).toLowerCase());
  const caps = executor.capabilities || {};
  const runtimes = caps.runtimes || {};
  const hasKnownCaps = executorHasKnownCaps(executor);
  const hasLangHints = langs.length > 0;

  // If health/capabilities were probed, trust the probe result.
  if (hasKnownCaps) {
    if (runtime && runtimes[runtime]) return !!runtimes[runtime].verified;
    if (runtime && caps.supports && Object.prototype.hasOwnProperty.call(caps.supports, runtime)) return !!caps.supports[runtime];
    if (runtime && langs.includes(String(runtime).toLowerCase())) return true;
    if (language && langs.includes(String(language).toLowerCase())) return true;
    if (runtime === "node" && (langs.includes("javascript") || langs.includes("nodejs"))) return true;
    return false;
  }

  // Unprobed executor (freshly registered / sleeping): allow tentative match so we can wake/probe it.
  if (!hasLangHints) return true;
  if (runtime && langs.includes(String(runtime).toLowerCase())) return true;
  if (language && langs.includes(String(language).toLowerCase())) return true;
  if (runtime === "node" && (langs.includes("javascript") || langs.includes("nodejs"))) return true;
  return false;
}

export async function getExecutorStats() {
  const db = getDb();
  const docs = await db.collection("executors").find({}).toArray();
  const byStatus = {};
  for (const d of docs) byStatus[d.status || "unknown"] = (byStatus[d.status || "unknown"] || 0) + 1;
  const runningJobs = await db.collection("executions").countDocuments({ status: { $in: ["queued", "starting", "running", "stopping"] } });
  const queuedJobs = await db.collection("executions").countDocuments({ status: "queued" });
  const recentFailures = await db.collection("executions").find({ status: { $in: ["failed", "timeout"] } }).sort({ createdAt: -1 }).limit(10).toArray();
  return {
    total: docs.length,
    byStatus,
    online: byStatus.online || 0,
    sleeping: byStatus.sleeping || 0,
    offline: (byStatus.offline || 0) + (byStatus.unhealthy || 0),
    busy: byStatus.busy || 0,
    runningJobs,
    queuedJobs,
    recentFailures: recentFailures.map((e) => ({ id: String(e._id), status: e.status, error: e.error, createdAt: e.createdAt, language: e.language })),
  };
}

