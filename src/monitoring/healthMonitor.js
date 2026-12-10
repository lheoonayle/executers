import { getDb } from "../config/db.js";
import { config } from "../config/env.js";

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function checkExecutorHealth(executorDoc) {
  const baseUrl = String(executorDoc.baseUrl || "").replace(/\/$/, "");
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(`${baseUrl}/health`, {
      method: "GET",
      headers: { "Accept": "application/json", ...(executorDoc.apiKey ? { "x-executor-key": executorDoc.apiKey } : {}) },
    }, 8000);
    const latencyMs = Date.now() - started;
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) return { ok: false, latencyMs, status: "unhealthy", error: `Health check failed (${res.status})`, body };
    return { ok: true, latencyMs, status: "online", error: null, body };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, status: err.name === "AbortError" ? "sleeping" : "offline", error: err.message, body: null };
  }
}

export async function wakeExecutor(executorId) {
  const db = getDb();
  const { ObjectId } = await import("mongodb");
  if (!ObjectId.isValid(executorId)) return null;
  const _id = new ObjectId(executorId);
  const executor = await db.collection("executors").findOne({ _id });
  if (!executor || !executor.enabled) return null;
  await db.collection("executors").updateOne({ _id }, { $set: { status: "waking", lastHealthCheck: new Date(), updatedAt: new Date() } });
  const delays = [1000, 2000, 3000, 4000, 5000];
  for (let i = 0; i < delays.length; i++) {
    const result = await checkExecutorHealth(executor);
    if (result.ok) {
      const caps = result.body?.capabilities;
      const update = { status: "online", lastHealthCheck: new Date(), lastHealthyAt: new Date(), latencyMs: result.latencyMs, lastError: null, updatedAt: new Date() };
      if (caps?.languages && Array.isArray(caps.languages)) update.supportedLanguages = caps.languages;
      if (caps) update.capabilities = caps;
      await db.collection("executors").updateOne({ _id }, { $set: update });
      return await db.collection("executors").findOne({ _id });
    }
    await db.collection("executors").updateOne({ _id }, { $set: { lastHealthCheck: new Date(), lastError: result.error, status: "waking", updatedAt: new Date() } });
    if (i < delays.length - 1) await sleep(delays[i]);
  }
  await db.collection("executors").updateOne({ _id }, { $set: { status: "sleeping", lastError: "Wake-up timed out", updatedAt: new Date() } });
  return null;
}

let monitorStarted = false;
let monitorTimer = null;

async function applyHealthResult(db, ex, result) {
  const update = { lastHealthCheck: new Date(), latencyMs: result.latencyMs, updatedAt: new Date() };
  if (result.ok) {
    update.status = "online";
    update.lastHealthyAt = new Date();
    update.lastError = null;
    if (result.body?.capabilities?.languages) update.supportedLanguages = result.body.capabilities.languages;
    if (result.body?.capabilities) update.capabilities = result.body.capabilities;
  } else {
    update.status = result.status === "sleeping" ? "sleeping" : "unhealthy";
    update.lastError = result.error;
  }
  await db.collection("executors").updateOne({ _id: ex._id }, { $set: update });
  return { ...ex, ...update, id: String(ex._id) };
}

export async function checkAndUpdateExecutor(executorId) {
  const db = getDb();
  const { ObjectId } = await import("mongodb");
  if (!ObjectId.isValid(executorId)) return { ok: false, error: "Invalid executor id" };
  const _id = new ObjectId(executorId);
  const ex = await db.collection("executors").findOne({ _id });
  if (!ex) return { ok: false, error: "Executor not found" };
  const result = await checkExecutorHealth(ex);
  const updated = await applyHealthResult(db, ex, result);
  return {
    ok: result.ok,
    status: updated.status,
    latencyMs: result.latencyMs ?? null,
    error: result.error || null,
    executor: {
      id: String(updated._id || updated.id),
      name: updated.name,
      status: updated.status,
      baseUrl: updated.baseUrl,
      supportedLanguages: updated.supportedLanguages || [],
      capabilities: updated.capabilities || {},
      lastHealthCheck: updated.lastHealthCheck,
      lastHealthyAt: updated.lastHealthyAt || null,
      lastError: updated.lastError || null,
      latencyMs: updated.latencyMs ?? null,
    },
  };
}

export async function runHealthMonitorOnce() {
  const db = getDb();
  const executors = await db.collection("executors").find({ enabled: true }).toArray();
  let online = 0;
  let unhealthy = 0;
  for (const ex of executors) {
    try {
      const result = await checkExecutorHealth(ex);
      await applyHealthResult(db, ex, result);
      if (result.ok) online++; else unhealthy++;
    } catch (e) {
      unhealthy++;
      await db.collection("executors").updateOne({ _id: ex._id }, { $set: { status: "unhealthy", lastError: e.message, lastHealthCheck: new Date(), updatedAt: new Date() } }).catch(() => {});
    }
  }
  return { ok: true, checked: executors.length, online, unhealthy, checkedAt: new Date().toISOString() };
}

export function startHealthMonitor() {
  if (monitorStarted) return;
  monitorStarted = true;
  const intervalMs = config.isProd ? 5 * 60 * 1000 : 60 * 1000;
  const tick = async () => {
    try { await runHealthMonitorOnce(); } catch (e) { console.error("[healthMonitor]", e.message); }
  };
  setTimeout(tick, 5000).unref?.();
  monitorTimer = setInterval(tick, intervalMs);
  monitorTimer.unref?.();
  console.log(`[healthMonitor] started (interval ${intervalMs}ms)`);
}
