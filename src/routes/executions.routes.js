import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth, requireTrustedExecution } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { executionLimiter } from "../middleware/rateLimit.js";
import { createExecution, getExecution, listExecutions, cancelExecution, getExecutionLogs } from "../services/execution.service.js";

export const executionsRouter = Router();
executionsRouter.use(requireAuth);

executionsRouter.get("/", asyncHandler(async (req, res) => {
  const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : 20;
  const executions = await listExecutions({ ownerId: req.user._id.toString(), projectId, limit });
  res.json({ executions });
}));

executionsRouter.post("/", executionLimiter, requireTrustedExecution, validate(z.object({
  projectId: z.string().min(1),
})), asyncHandler(async (req, res) => {
  const execution = await createExecution({ ownerId: req.user._id.toString(), projectId: req.body.projectId });
  res.status(201).json({ execution });
}));

executionsRouter.get("/:executionId", asyncHandler(async (req, res) => {
  const execution = await getExecution({ ownerId: req.user._id.toString(), executionId: req.params.executionId });
  res.json({ execution });
}));

executionsRouter.get("/:executionId/logs", asyncHandler(async (req, res) => {
  const afterSeq = req.query.afterSeq ? Number(req.query.afterSeq) : 0;
  const limit = req.query.limit ? Number(req.query.limit) : 500;
  const logs = await getExecutionLogs({ ownerId: req.user._id.toString(), executionId: req.params.executionId, afterSeq, limit });
  res.json({ logs });
}));

executionsRouter.post("/:executionId/cancel", asyncHandler(async (req, res) => {
  const execution = await cancelExecution({ ownerId: req.user._id.toString(), executionId: req.params.executionId });
  res.json({ execution });
}));
