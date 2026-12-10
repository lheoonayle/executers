import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { createShellSession, getShellSessionForUser, closeShellSession, listShellSessionsForUser, getShellCapability } from "../services/shellSession.service.js";

export const shellRouter = Router();

shellRouter.get("/capability", asyncHandler(async (_req, res) => {
  const shell = await getShellCapability();
  res.json({ shell });
}));

shellRouter.use(requireAuth);

shellRouter.get("/sessions", asyncHandler(async (req, res) => {
  const sessions = listShellSessionsForUser(req.user._id.toString());
  res.json({ sessions });
}));

shellRouter.post("/sessions", validate(z.object({
  projectId: z.string().min(1),
  cols: z.number().int().min(20).max(400).optional(),
  rows: z.number().int().min(10).max(200).optional(),
})), asyncHandler(async (req, res) => {
  const session = await createShellSession({
    ownerId: req.user._id.toString(),
    projectId: req.body.projectId,
    cols: req.body.cols,
    rows: req.body.rows,
  });
  res.status(201).json({ session, wsPath: `/ws/shell/${session.id}` });
}));

shellRouter.get("/sessions/:sessionId", asyncHandler(async (req, res) => {
  const session = getShellSessionForUser({ ownerId: req.user._id.toString(), sessionId: req.params.sessionId });
  res.json({ session, wsPath: `/ws/shell/${session.id}` });
}));

shellRouter.delete("/sessions/:sessionId", asyncHandler(async (req, res) => {
  // ownership check via get
  getShellSessionForUser({ ownerId: req.user._id.toString(), sessionId: req.params.sessionId });
  const result = closeShellSession(req.params.sessionId, "deleted");
  res.json(result);
}));
