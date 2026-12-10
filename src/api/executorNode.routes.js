import { Router } from "express";
import os from "os";
import { asyncHandler } from "../utils/helpers.js";
import { config } from "../config/env.js";
import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "../services/capabilities.service.js";
import { getRuntimeRegistry } from "../runtimes/index.js";
import { createNodeExecution, getNodeExecution, getNodeExecutionLogs, cancelNodeExecution } from "../executor-node/nodeExecutionService.js";
import { requireExecutorAuth } from "../security/executorAuth.js";

export const executorNodeRouter = Router();

async function buildCapabilities() {
  return mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
}

executorNodeRouter.get("/health", asyncHandler(async (_req, res) => {
  const capabilities = await buildCapabilities();
  res.json({
    status: "ok",
    service: "coderx-executor-node",
    executorId: config.executorId,
    executorName: config.executorName,
    mode: config.executorMode,
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    isolation: capabilities.isolation,
    features: capabilities.features,
    auth: { required: config.executorAuthRequired },
    capabilities,
  });
}));

executorNodeRouter.get("/capabilities", asyncHandler(async (_req, res) => {
  const registry = await getRuntimeRegistry();
  res.json({
    status: "ok",
    executorId: config.executorId,
    executorName: config.executorName,
    isolation: registry.isolation,
    features: registry.features,
    preview: registry.preview,
    runtimes: registry.runtimes,
    supportedRuntimes: registry.supportedRuntimes,
    capabilities: registry.capabilities,
    checkedAt: registry.checkedAt,
  });
}));

executorNodeRouter.get("/diagnostics", requireExecutorAuth, asyncHandler(async (_req, res) => {
  const capabilities = await buildCapabilities();
  const mem = process.memoryUsage();
  res.json({
    status: "ok",
    time: new Date().toISOString(),
    executor: { id: config.executorId, name: config.executorName, mode: config.executorMode },
    os: { platform: process.platform, arch: process.arch, type: os.type(), release: os.release(), hostname: os.hostname() },
    node: { version: process.version },
    uptimeSec: Math.round(process.uptime()),
    memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal },
    limits: capabilities.limits,
    isolation: capabilities.isolation,
    features: capabilities.features,
    preview: capabilities.preview,
    auth: { required: config.executorAuthRequired, hasSecretConfigured: !!String(config.executorSecret || "").trim() },
    supportedRuntimes: capabilities.supportedRuntimes,
    runtimes: capabilities.runtimes,
    tools: capabilities.tools,
    notes: [
      "Process-based execution only (no container/microVM isolation).",
      "Public preview routing requires a configured preview gateway/proxy; this node reports process/port status only.",
    ],
  });
}));

// Worker/executor protocol (for coordinator remote dispatch)
executorNodeRouter.post("/api/executions", requireExecutorAuth, asyncHandler(async (req, res) => {
  const execution = await createNodeExecution(req.body || {});
  res.status(201).json({ ok: true, execution, jobId: execution.id, status: execution.status });
}));

executorNodeRouter.get("/api/executions/:jobId", requireExecutorAuth, asyncHandler(async (req, res) => {
  const execution = getNodeExecution(req.params.jobId);
  res.json({ ok: true, execution, ...execution });
}));

executorNodeRouter.get("/api/executions/:jobId/output", requireExecutorAuth, asyncHandler(async (req, res) => {
  const afterSeq = Number(req.query.afterSeq || 0);
  const limit = Number(req.query.limit || 500);
  const items = getNodeExecutionLogs(req.params.jobId, afterSeq, limit);
  res.json({ ok: true, items, logs: items });
}));

executorNodeRouter.post("/api/executions/:jobId/cancel", requireExecutorAuth, asyncHandler(async (req, res) => {
  const execution = cancelNodeExecution(req.params.jobId);
  res.json({ ok: true, execution, status: execution.status });
}));
