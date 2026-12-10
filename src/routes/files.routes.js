import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { listProjectFiles, getProjectFile, createProjectFile, upsertProjectFile, deleteProjectFile, renameProjectFile, bulkSaveProjectFiles } from "../services/file.service.js";

export const filesRouter = Router();
filesRouter.use(requireAuth);

filesRouter.get("/projects/:projectId/files", asyncHandler(async (req, res) => {
  const files = await listProjectFiles({ ownerId: req.user._id.toString(), projectId: req.params.projectId });
  res.json({ files });
}));

filesRouter.get("/projects/:projectId/file", asyncHandler(async (req, res) => {
  const path = String(req.query.path || "");
  const file = await getProjectFile({ ownerId: req.user._id.toString(), projectId: req.params.projectId, path });
  res.json({ file });
}));

filesRouter.post("/projects/:projectId/files", validate(z.object({
  path: z.string().min(1).max(260),
  content: z.string().optional().default(""),
})), asyncHandler(async (req, res) => {
  const file = await createProjectFile({ ownerId: req.user._id.toString(), projectId: req.params.projectId, path: req.body.path, content: req.body.content || "" });
  res.status(201).json({ file });
}));

filesRouter.put("/projects/:projectId/file", validate(z.object({
  path: z.string().min(1).max(260),
  content: z.string().optional().default(""),
})), asyncHandler(async (req, res) => {
  const file = await upsertProjectFile({ ownerId: req.user._id.toString(), projectId: req.params.projectId, path: req.body.path, content: req.body.content || "" });
  res.json({ file });
}));

filesRouter.put("/projects/:projectId/files/bulk", validate(z.object({
  files: z.array(z.object({
    path: z.string().min(1).max(260),
    content: z.string().optional().default(""),
  })).min(1).max(100),
})), asyncHandler(async (req, res) => {
  const result = await bulkSaveProjectFiles({ ownerId: req.user._id.toString(), projectId: req.params.projectId, files: req.body.files });
  res.json(result);
}));

filesRouter.patch("/projects/:projectId/file/rename", validate(z.object({
  oldPath: z.string().min(1).max(260),
  newPath: z.string().min(1).max(260),
})), asyncHandler(async (req, res) => {
  await renameProjectFile({ ownerId: req.user._id.toString(), projectId: req.params.projectId, oldPath: req.body.oldPath, newPath: req.body.newPath });
  res.json({ ok: true });
}));

filesRouter.delete("/projects/:projectId/file", asyncHandler(async (req, res) => {
  const path = String(req.query.path || "");
  await deleteProjectFile({ ownerId: req.user._id.toString(), projectId: req.params.projectId, path });
  res.json({ ok: true });
}));
