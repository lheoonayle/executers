import { Router } from "express";
import os from "os";
import { asyncHandler } from "../utils/helpers.js";
import { getDb } from "../config/db.js";
import { config } from "../config/env.js";
import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "../services/capabilities.service.js";

export const healthRouter = Router();

healthRouter.get("/", asyncHandler(async (_req, res) => {
  let dbOk = false;
  try {
    const db = getDb();
    await db.command({ ping: 1 });
    dbOk = true;
  } catch {
    dbOk = false;
  }
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  const mem = process.memoryUsage();
  res.json({
    status: dbOk ? "ok" : "degraded",
    service: "coderx-backend-machine",
    mode: config.executorMode,
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    db: { ok: dbOk },
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
      hostname: os.hostname(),
    },
    memory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
    },
    execution: {
      trustedMode: config.trustedExecutionMode,
      maxConcurrentJobs: config.maxConcurrentJobs,
      timeoutMs: config.executionTimeoutMs,
    },
    isolation: caps.isolation,
    features: caps.features,
    capabilities: caps,
  });
}));

healthRouter.get("/capabilities", asyncHandler(async (_req, res) => {
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  res.json({ status: "ok", executorId: config.executorId, executorName: config.executorName, checkedAt: caps.checkedAt, isolation: caps.isolation, features: caps.features, preview: caps.preview, runtimes: caps.runtimes, supportedRuntimes: caps.supportedRuntimes, capabilities: caps });
}));

healthRouter.get("/diagnostics", asyncHandler(async (_req, res) => {
  let dbOk = false;
  try { const db = getDb(); await db.command({ ping: 1 }); dbOk = true; } catch { dbOk = false; }
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  const mem = process.memoryUsage();
  res.json({
    status: "ok",
    time: new Date().toISOString(),
    service: "coderx-backend-machine",
    mode: config.executorMode,
    db: { ok: dbOk },
    os: { platform: process.platform, arch: process.arch, type: os.type(), release: os.release(), hostname: os.hostname() },
    node: { version: process.version },
    uptimeSec: Math.round(process.uptime()),
    memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal },
    limits: caps.limits,
    isolation: caps.isolation,
    features: caps.features,
    preview: caps.preview,
    auth: { executorAuthRequired: config.executorAuthRequired, hasExecutorSecretConfigured: !!String(config.executorSecret || "").trim() },
    supportedRuntimes: caps.supportedRuntimes,
    runtimes: caps.runtimes,
    tools: caps.tools,
    notes: [
      "Process-based execution only (restricted_process). Not a container/microVM sandbox.",
      "Public preview routing requires separate preview gateway/proxy configuration.",
      "Executor-node job API enforces auth when EXECUTOR_AUTH_REQUIRED=true.",
    ],
  });
}));
