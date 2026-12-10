import { Router } from "express";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { getExecutorStats } from "../services/executorRegistry.service.js";
import { getDb } from "../config/db.js";

export const adminRouter = Router();
adminRouter.use(requireAuth);
adminRouter.use(requireAdmin);

adminRouter.get("/overview", asyncHandler(async (_req, res) => {
  const db = getDb();
  const [users, projects, executions, executorStats] = await Promise.all([
    db.collection("users").countDocuments(),
    db.collection("projects").countDocuments(),
    db.collection("executions").countDocuments(),
    getExecutorStats(),
  ]);
  res.json({ users, projects, executions, executors: executorStats });
}));
