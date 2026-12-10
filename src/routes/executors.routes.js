import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { registerExecutor, listExecutors, getExecutorById, updateExecutor, deleteExecutor, getExecutorStats } from "../services/executorRegistry.service.js";
import { runHealthMonitorOnce, wakeExecutor, checkAndUpdateExecutor } from "../monitoring/healthMonitor.js";
import { getDb } from "../config/db.js";
import { ObjectId } from "mongodb";
import { Router } from "express";

export const executorsRouter = Router();
executorsRouter.use(requireAuth);
executorsRouter.use(requireAdmin);

const registerSchema = z.object({
  name: z.string().min(1).max(100),
  provider: z.string().max(100).optional().default(""),
  baseUrl: z.string().url(),
  apiKey: z.string().max(500).optional().default(""), // optional for no-auth executor nodes
  supportedLanguages: z.array(z.string()).optional().default([]),
  maxConcurrentJobs: z.number().int().min(1).max(50).optional().default(1),
  capabilities: z.record(z.any()).optional().default({}),
});

executorsRouter.get("/", asyncHandler(async (_req, res) => {
  const executors = await listExecutors();
  res.json({ executors });
}));

executorsRouter.get("/stats/overview", asyncHandler(async (_req, res) => {
  const stats = await getExecutorStats();
  res.json({ stats });
}));

// Alias for frontend compatibility
executorsRouter.get("/stats/summary", asyncHandler(async (_req, res) => {
  const stats = await getExecutorStats();
  res.json({ stats });
}));

executorsRouter.post("/health-check", asyncHandler(async (_req, res) => {
  const result = await runHealthMonitorOnce();
  res.json(result || { ok: true });
}));

executorsRouter.post("/", validate(registerSchema), asyncHandler(async (req, res) => {
  const executor = await registerExecutor(req.body);
  // Fire-and-forget immediate health check.
  checkAndUpdateExecutor(executor.id).catch(() => {});
  res.status(201).json({ executor });
}));

executorsRouter.get("/:executorId", asyncHandler(async (req, res) => {
  const executor = await getExecutorById(req.params.executorId);
  res.json({ executor });
}));

executorsRouter.patch("/:executorId", asyncHandler(async (req, res) => {
  const executor = await updateExecutor(req.params.executorId, req.body || {});
  res.json({ executor });
}));

executorsRouter.delete("/:executorId", asyncHandler(async (req, res) => {
  const result = await deleteExecutor(req.params.executorId);
  res.json(result);
}));

executorsRouter.post("/:executorId/health-check", asyncHandler(async (req, res) => {
  const result = await checkAndUpdateExecutor(req.params.executorId);
  res.json(result);
}));

// Alias for frontend compatibility
executorsRouter.post("/:executorId/test", asyncHandler(async (req, res) => {
  const result = await checkAndUpdateExecutor(req.params.executorId);
  res.json(result);
}));

executorsRouter.post("/:executorId/wake", asyncHandler(async (req, res) => {
  const ok = await wakeExecutor(req.params.executorId);
  res.json({ ok, message: ok ? "Executor is responding" : "Executor did not respond to wake request (may still be starting)" });
}));
