import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { badRequest, notFound } from "../utils/httpError.js";
import { normalizeProjectPath } from "../security/pathSafe.js";
import { getProjectDoc, touchProject } from "./project.service.js";
import { config } from "../config/env.js";

function oid(id, name = "id") {
  if (!ObjectId.isValid(id)) throw badRequest(`Invalid ${name}`);
  return new ObjectId(id);
}

function sanitizeFile(doc, includeContent = false) {
  const out = {
    id: String(doc._id),
    projectId: String(doc.projectId),
    path: doc.path,
    name: doc.path.split("/").pop(),
    type: "file",
    size: doc.size || 0,
    updatedAt: doc.updatedAt,
    createdAt: doc.createdAt,
  };
  if (includeContent) out.content = doc.content ?? "";
  return out;
}

export async function listProjectFiles({ ownerId, projectId }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const files = await db.collection("projectFiles")
    .find({ projectId: project._id }, { projection: { path: 1, size: 1, updatedAt: 1, createdAt: 1, projectId: 1 } })
    .sort({ path: 1 })
    .toArray();
  return files.map((f) => sanitizeFile(f, false));
}

export async function getProjectFile({ ownerId, projectId, path }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const normalized = normalizeProjectPath(path);
  const file = await db.collection("projectFiles").findOne({ projectId: project._id, path: normalized });
  if (!file) throw notFound("File not found");
  return sanitizeFile(file, true);
}

export async function upsertProjectFile({ ownerId, projectId, path, content = "" }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const normalized = normalizeProjectPath(path);
  const contentStr = String(content ?? "");
  const size = Buffer.byteLength(contentStr, "utf8");
  if (size > config.maxFileSizeBytes) throw badRequest(`File exceeds max size of ${config.maxFileSizeBytes} bytes`);
  const now = new Date();
  const existing = await db.collection("projectFiles").findOne({ projectId: project._id, path: normalized }, { projection: { _id: 1 } });
  if (!existing) {
    const count = await db.collection("projectFiles").countDocuments({ projectId: project._id });
    if (count >= config.maxProjectFiles) throw badRequest("Project file limit reached");
    await db.collection("projectFiles").insertOne({
      projectId: project._id,
      path: normalized,
      content: contentStr,
      contentType: "text/plain",
      size,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    await db.collection("projectFiles").updateOne(
      { _id: existing._id },
      { $set: { content: contentStr, size, updatedAt: now } }
    );
  }
  await touchProject(projectId);
  return getProjectFile({ ownerId, projectId, path: normalized });
}

export async function createProjectFile({ ownerId, projectId, path, content = "" }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const normalized = normalizeProjectPath(path);
  const existing = await db.collection("projectFiles").findOne({ projectId: project._id, path: normalized }, { projection: { _id: 1 } });
  if (existing) throw badRequest("File already exists");
  return upsertProjectFile({ ownerId, projectId, path: normalized, content });
}

export async function deleteProjectFile({ ownerId, projectId, path }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const normalized = normalizeProjectPath(path);
  // delete file or folder (prefix)
  const file = await db.collection("projectFiles").findOne({ projectId: project._id, path: normalized }, { projection: { _id: 1 } });
  if (file) {
    await db.collection("projectFiles").deleteOne({ _id: file._id });
  } else {
    // folder delete: remove all files under prefix
    const prefix = normalized + "/";
    const result = await db.collection("projectFiles").deleteMany({ projectId: project._id, path: { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` } });
    if (result.deletedCount === 0) throw notFound("File or folder not found");
  }
  await touchProject(projectId);
  return { ok: true };
}

export async function renameProjectFile({ ownerId, projectId, oldPath, newPath }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const from = normalizeProjectPath(oldPath);
  const to = normalizeProjectPath(newPath);
  if (from === to) return { ok: true };

  const existingTarget = await db.collection("projectFiles").findOne({ projectId: project._id, path: to }, { projection: { _id: 1 } });
  if (existingTarget) throw badRequest("Target path already exists");

  const file = await db.collection("projectFiles").findOne({ projectId: project._id, path: from });
  if (file) {
    await db.collection("projectFiles").updateOne({ _id: file._id }, { $set: { path: to, updatedAt: new Date() } });
    await touchProject(projectId);
    return { ok: true };
  }

  // Folder rename: move all children
  const prefix = from + "/";
  const children = await db.collection("projectFiles").find({ projectId: project._id, path: { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` } }).toArray();
  if (children.length === 0) throw notFound("File or folder not found");
  const ops = children.map((c) => ({
    updateOne: {
      filter: { _id: c._id },
      update: { $set: { path: to + c.path.slice(from.length), updatedAt: new Date() } },
    }
  }));
  await db.collection("projectFiles").bulkWrite(ops, { ordered: false });
  await touchProject(projectId);
  return { ok: true };
}

export async function bulkSaveProjectFiles({ ownerId, projectId, files }) {
  if (!Array.isArray(files)) throw badRequest("files must be an array");
  if (files.length > 100) throw badRequest("Too many files in one request");
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const now = new Date();

  // Validate all first
  const normalized = files.map((f) => {
    const path = normalizeProjectPath(f.path);
    const content = String(f.content ?? "");
    const size = Buffer.byteLength(content, "utf8");
    if (size > config.maxFileSizeBytes) throw badRequest(`File ${path} exceeds max size`);
    return { path, content, size };
  });

  // Ensure file count limit (rough check)
  const existingCount = await db.collection("projectFiles").countDocuments({ projectId: project._id });
  const existingPaths = new Set((await db.collection("projectFiles").find({ projectId: project._id }, { projection: { path: 1 } }).toArray()).map((d) => d.path));
  let newCount = existingCount;
  for (const f of normalized) if (!existingPaths.has(f.path)) newCount++;
  if (newCount > config.maxProjectFiles) throw badRequest("Project file limit reached");

  const ops = normalized.map((f) => ({
    updateOne: {
      filter: { projectId: project._id, path: f.path },
      update: {
        $set: { content: f.content, size: f.size, contentType: "text/plain", updatedAt: now },
        $setOnInsert: { projectId: project._id, path: f.path, createdAt: now },
      },
      upsert: true,
    }
  }));
  if (ops.length) await db.collection("projectFiles").bulkWrite(ops, { ordered: false });
  await touchProject(projectId);
  return { ok: true, saved: ops.length };
}

export async function getProjectFilesForExecution({ ownerId, projectId }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const files = await db.collection("projectFiles")
    .find({ projectId: project._id }, { projection: { path: 1, content: 1 } })
    .toArray();
  return { project, files: files.map((f) => ({ path: f.path, content: f.content ?? "" })) };
}
