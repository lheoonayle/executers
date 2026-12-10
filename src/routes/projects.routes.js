import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { listProjects, createProject, getProject, updateProject, deleteProject, duplicateProject } from "../services/project.service.js";

export const projectsRouter = Router();
projectsRouter.use(requireAuth);

projectsRouter.get("/", asyncHandler(async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  const limit = req.query.limit ? Number(req.query.limit) : 50;
  const projects = await listProjects({ ownerId: req.user._id.toString(), q, limit });
  res.json({ projects });
}));

projectsRouter.post("/", validate(z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional().default(""),
  templateId: z.string().min(1).max(100).optional().default("blank"),
})), asyncHandler(async (req, res) => {
  const project = await createProject({
    ownerId: req.user._id.toString(),
    name: req.body.name,
    description: req.body.description || "",
    templateId: req.body.templateId || "blank",
  });
  res.status(201).json({ project });
}));

projectsRouter.get("/:projectId", asyncHandler(async (req, res) => {
  const project = await getProject({ ownerId: req.user._id.toString(), projectId: req.params.projectId });
  res.json({ project });
}));

projectsRouter.patch("/:projectId", validate(z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  entryPoint: z.string().max(260).optional(),
  runConfiguration: z.object({
    runCommand: z.string().max(500).optional(),
    buildCommand: z.string().max(500).optional(),
    runtime: z.string().max(50).optional(),
  }).optional(),
})), asyncHandler(async (req, res) => {
  const project = await updateProject({ ownerId: req.user._id.toString(), projectId: req.params.projectId, patch: req.body });
  res.json({ project });
}));

projectsRouter.post("/:projectId/duplicate", asyncHandler(async (req, res) => {
  const project = await duplicateProject({ ownerId: req.user._id.toString(), projectId: req.params.projectId });
  res.status(201).json({ project });
}));

projectsRouter.delete("/:projectId", asyncHandler(async (req, res) => {
  await deleteProject({ ownerId: req.user._id.toString(), projectId: req.params.projectId });
  res.json({ ok: true });
}));

