import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { badRequest, notFound, forbidden } from "../utils/httpError.js";
import { getTemplateById } from "../templates/templates.js";
import { normalizeProjectPath } from "../security/pathSafe.js";
import { config } from "../config/env.js";

function oid(id, name = "id") {
  if (!ObjectId.isValid(id)) throw badRequest(`Invalid ${name}`);
  return new ObjectId(id);
}

function sanitizeProject(p) {
  return {
    id: String(p._id),
    ownerId: String(p.ownerId),
    name: p.name,
    description: p.description || "",
    visibility: p.visibility || "private",
    templateId: p.templateId,
    language: p.language,
    entryPoint: p.entryPoint || "",
    runConfiguration: p.runConfiguration || {},
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export async function listProjects({ ownerId, q, limit = 50 }) {
  const db = getDb();
  const filter = { ownerId: oid(ownerId, "ownerId") };
  if (q && String(q).trim()) {
    filter.name = { $regex: String(q).trim().slice(0, 100), $options: "i" };
  }
  const items = await db.collection("projects")
    .find(filter, { projection: { name: 1, description: 1, templateId: 1, language: 1, entryPoint: 1, createdAt: 1, updatedAt: 1, ownerId: 1, runConfiguration: 1 } })
    .sort({ updatedAt: -1 })
    .limit(Math.min(100, Math.max(1, Number(limit) || 50)))
    .toArray();
  return items.map(sanitizeProject);
}

export async function createProject({ ownerId, name, description = "", templateId = "blank", visibility = "private" }) {
  const db = getDb();
  const template = getTemplateById(templateId);
  if (!template) throw badRequest("Invalid template");
  const safeName = String(name || "").trim();
  if (!safeName) throw badRequest("Project name is required");
  if (safeName.length > 80) throw badRequest("Project name is too long");
  const safeVisibility = visibility === "public" ? "private" : "private"; // public not implemented yet
  const existing = await db.collection("projects").findOne({ ownerId: oid(ownerId, "ownerId"), name: safeName }, { projection: { _id: 1 } });
  if (existing) throw badRequest("A project with this name already exists");
  const now = new Date();
  const doc = {
    ownerId: oid(ownerId, "ownerId"),
    name: safeName,
    description: String(description || "").slice(0, 500),
    visibility: safeVisibility,
    templateId: template.id,
    language: template.language,
    entryPoint: template.entryPoint || "",
    runConfiguration: {
      runCommand: template.runCommand || "",
      buildCommand: template.buildCommand || "",
      runtime: template.runtime || "none",
    },
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection("projects").insertOne(doc);
  const projectId = result.insertedId;

  const files = (template.files || []).slice(0, config.maxProjectFiles);
  if (files.length > 0) {
    const fileDocs = files.map((f) => ({
      projectId,
      path: normalizeProjectPath(f.path),
      content: String(f.content ?? ""),
      contentType: "text/plain",
      size: Buffer.byteLength(String(f.content ?? ""), "utf8"),
      createdAt: now,
      updatedAt: now,
    }));
    // de-dupe by path
    const seen = new Set();
    const unique = fileDocs.filter((d) => (seen.has(d.path) ? false : (seen.add(d.path), true)));
    if (unique.length > 0) await db.collection("projectFiles").insertMany(unique, { ordered: false });
  }

  return sanitizeProject({ ...doc, _id: projectId });
}

export async function getProject({ ownerId, projectId }) {
  const db = getDb();
  const project = await db.collection("projects").findOne({ _id: oid(projectId, "projectId") });
  if (!project) throw notFound("Project not found");
  if (String(project.ownerId) !== String(ownerId)) throw forbidden("Access denied");
  return sanitizeProject(project);
}

export async function getProjectDoc({ ownerId, projectId }) {
  const db = getDb();
  const project = await db.collection("projects").findOne({ _id: oid(projectId, "projectId") });
  if (!project) throw notFound("Project not found");
  if (String(project.ownerId) !== String(ownerId)) throw forbidden("Access denied");
  return project;
}

export async function updateProject({ ownerId, projectId, patch }) {
  const db = getDb();
  await getProject({ ownerId, projectId }); // ownership check
  const update = { updatedAt: new Date() };
  if (patch.name !== undefined) {
    const name = String(patch.name || "").trim();
    if (!name) throw badRequest("Project name is required");
    if (name.length > 80) throw badRequest("Project name is too long");
    update.name = name;
  }
  if (patch.description !== undefined) update.description = String(patch.description || "").slice(0, 500);
  if (patch.entryPoint !== undefined) update.entryPoint = String(patch.entryPoint || "").slice(0, 260);
  if (patch.runConfiguration !== undefined && patch.runConfiguration && typeof patch.runConfiguration === "object") {
    update.runConfiguration = {
      runCommand: String(patch.runConfiguration.runCommand || "").slice(0, 500),
      buildCommand: String(patch.runConfiguration.buildCommand || "").slice(0, 500),
      runtime: String(patch.runConfiguration.runtime || "none").slice(0, 50),
    };
  }
  await db.collection("projects").updateOne({ _id: oid(projectId) }, { $set: update });
  return getProject({ ownerId, projectId });
}

export async function deleteProject({ ownerId, projectId }) {
  const db = getDb();
  await getProject({ ownerId, projectId });
  const _id = oid(projectId);
  await Promise.all([
    db.collection("projectFiles").deleteMany({ projectId: _id }),
    db.collection("executions").deleteMany({ projectId: _id }),
    db.collection("projects").deleteOne({ _id }),
  ]);
  return { ok: true };
}

export async function duplicateProject({ ownerId, projectId }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const now = new Date();
  const copy = {
    ownerId: project.ownerId,
    name: `${project.name} (copy)`.slice(0, 80),
    description: project.description || "",
    templateId: project.templateId,
    language: project.language,
    entryPoint: project.entryPoint || "",
    runConfiguration: project.runConfiguration || {},
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection("projects").insertOne(copy);
  const newId = result.insertedId;
  const files = await db.collection("projectFiles").find({ projectId: project._id }).toArray();
  if (files.length) {
    const docs = files.slice(0, config.maxProjectFiles).map((f) => ({
      projectId: newId,
      path: f.path,
      content: f.content,
      contentType: f.contentType || "text/plain",
      size: f.size || Buffer.byteLength(String(f.content || ""), "utf8"),
      createdAt: now,
      updatedAt: now,
    }));
    if (docs.length) await db.collection("projectFiles").insertMany(docs, { ordered: false });
  }
  return sanitizeProject({ ...copy, _id: newId });
}

export async function touchProject(projectId) {
  const db = getDb();
  await db.collection("projects").updateOne({ _id: oid(projectId) }, { $set: { updatedAt: new Date() } });
}
