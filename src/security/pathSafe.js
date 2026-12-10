import path from "path";
import { badRequest } from "../utils/httpError.js";

export function normalizeProjectPath(inputPath) {
  if (typeof inputPath !== "string") throw badRequest("Path is required");
  const raw = inputPath.replace(/\\/g, "/").trim();
  if (!raw) throw badRequest("Path is required");
  if (raw.startsWith("/")) throw badRequest("Absolute paths are not allowed");
  if (/^[a-zA-Z]:\//.test(raw)) throw badRequest("Absolute paths are not allowed");
  if (raw.includes("\0")) throw badRequest("Invalid path");
  const parts = raw.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) {
    throw badRequest("Invalid path");
  }
  if (parts.some((part) => /^[a-zA-Z]:$/.test(part))) throw badRequest("Invalid path");
  const normalized = parts.join("/");
  if (!normalized) throw badRequest("Invalid path");
  if (normalized.length > 260) throw badRequest("Path is too long");
  return normalized;
}

export function safeJoinWorkspace(workspaceRoot, relativePath) {
  const normalized = normalizeProjectPath(relativePath);
  const root = path.resolve(workspaceRoot);
  const full = path.resolve(root, normalized);
  if (!full.startsWith(root + path.sep) && full !== root) {
    throw badRequest("Invalid path");
  }
  return { full, normalized };
}

export function getParentPath(filePath) {
  const parts = normalizeProjectPath(filePath).split("/");
  parts.pop();
  return parts.join("/");
}

export function getBaseName(filePath) {
  const parts = normalizeProjectPath(filePath).split("/");
  return parts[parts.length - 1];
}
