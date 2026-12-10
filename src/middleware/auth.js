import { config } from "../config/env.js";
import { unauthorized, forbidden } from "../utils/httpError.js";
import { getDb } from "../config/db.js";
import { hashToken, sanitizeUser } from "../security/crypto.js";
import { isAdminUser } from "../security/admin.js";
import { ObjectId } from "mongodb";

function readToken(req) {
  const cookieToken = req.cookies?.[config.sessionCookieName];
  if (cookieToken) return cookieToken;
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const header = req.headers["x-session-token"];
  if (typeof header === "string" && header) return header;
  return null;
}

export async function attachUser(req, _res, next) {
  try {
    const token = readToken(req);
    if (!token) {
      req.user = null;
      req.session = null;
      return next();
    }
    const db = getDb();
    const tokenHash = hashToken(token);
    const session = await db.collection("sessions").findOne({ tokenHash, expiresAt: { $gt: new Date() } });
    if (!session) {
      req.user = null;
      req.session = null;
      return next();
    }
    const user = await db.collection("users").findOne({ _id: session.userId });
    if (!user) {
      req.user = null;
      req.session = null;
      return next();
    }
    req.user = user;
    req.session = session;
    req.sessionToken = token;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthorized("Authentication required"));
  return next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) return next(unauthorized("Authentication required"));
  if (!isAdminUser(req.user)) {
    const email = String(req.user?.email || "").toLowerCase();
    console.warn("[security] Admin access denied", { email, path: req.originalUrl || req.url, method: req.method });
    return next(forbidden("Admin access required"));
  }
  return next();
}

export function requireTrustedExecution(req, _res, next) {
  // Initial free-tier mode: restrict execution to authenticated users; trusted mode flag for clarity.
  if (!req.user) return next(unauthorized("Authentication required"));
  if (!config.trustedExecutionMode) return next(forbidden("Execution is disabled"));
  return next();
}

export function getAuthTokenFromRequest(req) {
  return readToken(req);
}

export async function getUserFromToken(token) {
  if (!token) return null;
  const db = getDb();
  const tokenHash = hashToken(token);
  const session = await db.collection("sessions").findOne({ tokenHash, expiresAt: { $gt: new Date() } });
  if (!session) return null;
  const user = await db.collection("users").findOne({ _id: session.userId });
  if (!user) return null;
  return { user, session, token };
}

export function publicUser(req) {
  return sanitizeUser(req.user);
}
