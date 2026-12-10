import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { badRequest, unauthorized } from "../utils/httpError.js";
import { hashPassword, verifyPassword, makeToken, hashToken, sessionExpiryDate, resetExpiryDate, sanitizeUser } from "../security/crypto.js";
import { config } from "../config/env.js";

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw badRequest("Password must be at least 8 characters long");
  }
  if (password.length > 200) throw badRequest("Password is too long");
}

export async function registerUser({ email, password }) {
  const db = getDb();
  const normalized = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw badRequest("Invalid email address");
  validatePassword(password);
  const existing = await db.collection("users").findOne({ email: normalized }, { projection: { _id: 1 } });
  if (existing) throw badRequest("An account with this email already exists");
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const { isAdminEmail } = await import("../security/admin.js");
  const role = isAdminEmail(normalized) ? "admin" : "user";
  const doc = {
    email: normalized,
    passwordHash,
    role, // derived server-side from verified admin email only
    createdAt: now,
    updatedAt: now,
    settings: { theme: "dark" },
  };
  const result = await db.collection("users").insertOne(doc);
  const user = { ...doc, _id: result.insertedId };
  await db.collection("userSettings").updateOne(
    { userId: result.insertedId },
    { $setOnInsert: { userId: result.insertedId, editor: { fontSize: 14, tabSize: 2, minimap: true, wordWrap: "on" }, ui: { sidebarWidth: 260 }, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  return sanitizeUser(user);
}

export async function loginUser({ email, password }) {
  const db = getDb();
  const normalized = normalizeEmail(email);
  const user = await db.collection("users").findOne({ email: normalized });
  if (!user) throw unauthorized("Invalid email or password");
  const ok = await verifyPassword(String(password || ""), user.passwordHash);
  if (!ok) throw unauthorized("Invalid email or password");
  return sanitizeUser(user);
}

export async function createSession(userId, meta = {}) {
  const db = getDb();
  const token = makeToken(32);
  const tokenHash = hashToken(token);
  const doc = {
    userId: typeof userId === "string" ? new ObjectId(userId) : userId,
    tokenHash,
    createdAt: new Date(),
    expiresAt: sessionExpiryDate(),
    meta: { ua: String(meta.ua || "").slice(0, 300), ip: String(meta.ip || "").slice(0, 100) },
  };
  await db.collection("sessions").insertOne(doc);
  return { token, expiresAt: doc.expiresAt };
}

export async function deleteSessionByToken(token) {
  if (!token) return;
  const db = getDb();
  await db.collection("sessions").deleteOne({ tokenHash: hashToken(token) });
}

export async function createPasswordReset(email) {
  const db = getDb();
  const normalized = normalizeEmail(email);
  const user = await db.collection("users").findOne({ email: normalized });
  if (!user) return { ok: true };
  const token = makeToken(32);
  const tokenHash = hashToken(token);
  await db.collection("passwordResets").insertOne({
    userId: user._id,
    tokenHash,
    createdAt: new Date(),
    expiresAt: resetExpiryDate(),
    usedAt: null,
  });
  const resetUrl = `${config.appBaseUrl.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(token)}`;
  if (!config.isProd) {
    console.log("[password-reset] Reset link for", normalized, ":", resetUrl);
  }
  return { ok: true, devResetUrl: config.isProd ? undefined : resetUrl };
}

export async function resetPassword({ token, password }) {
  const db = getDb();
  validatePassword(password);
  if (!token || typeof token !== "string") throw badRequest("Invalid or expired reset token");
  const record = await db.collection("passwordResets").findOne({
    tokenHash: hashToken(token),
    usedAt: null,
    expiresAt: { $gt: new Date() },
  });
  if (!record) throw badRequest("Invalid or expired reset token");
  const passwordHash = await hashPassword(password);
  await db.collection("users").updateOne({ _id: record.userId }, { $set: { passwordHash, updatedAt: new Date() } });
  await db.collection("passwordResets").updateOne({ _id: record._id }, { $set: { usedAt: new Date() } });
  await db.collection("sessions").deleteMany({ userId: record.userId });
  return { ok: true };
}

export async function changePassword({ userId, currentPassword, newPassword }) {
  const db = getDb();
  const _id = typeof userId === "string" ? new ObjectId(userId) : userId;
  const user = await db.collection("users").findOne({ _id });
  if (!user) throw unauthorized("User not found");
  const ok = await verifyPassword(String(currentPassword || ""), user.passwordHash);
  if (!ok) throw badRequest("Current password is incorrect");
  validatePassword(newPassword);
  const passwordHash = await hashPassword(newPassword);
  await db.collection("users").updateOne({ _id }, { $set: { passwordHash, updatedAt: new Date() } });
  return { ok: true };
}
