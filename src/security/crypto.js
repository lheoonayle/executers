import crypto from "crypto";
import bcrypt from "bcryptjs";
import { config } from "../config/env.js";
import { isAdminEmail, normalizeEmail } from "./admin.js";

const SESSION_TTL_DAYS = 14;
const RESET_TTL_MINUTES = 30;

export function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function makeToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

export async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

export function sessionExpiryDate() {
  const d = new Date();
  d.setDate(d.getDate() + SESSION_TTL_DAYS);
  return d;
}

export function resetExpiryDate() {
  const d = new Date();
  d.setMinutes(d.getMinutes() + RESET_TTL_MINUTES);
  return d;
}

export function cookieOptions() {
  return {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? "none" : "lax",
    path: "/",
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
  };
}

export function clearCookieOptions() {
  return {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? "none" : "lax",
    path: "/",
  };
}

export function sanitizeUser(user) {
  if (!user) return null;
  const email = normalizeEmail(user.email);
  const admin = isAdminEmail(email);
  return {
    id: String(user._id),
    email,
    // Keep role for backward compatibility in UI; admin is derived from verified account email only.
    role: admin ? "admin" : "user",
    isAdmin: admin,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    settings: user.settings || {},
  };
}
