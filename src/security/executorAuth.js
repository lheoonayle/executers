import crypto from "crypto";
import { unauthorized } from "../utils/httpError.js";
import { config } from "../config/env.js";

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (aa.length !== bb.length) {
    // Compare against same-length dummy to reduce timing leak.
    const dummy = Buffer.alloc(aa.length);
    crypto.timingSafeEqual(aa, dummy);
    return false;
  }
  return crypto.timingSafeEqual(aa, bb);
}

export function getProvidedExecutorSecret(req) {
  const header = req.headers["x-executor-key"];
  if (typeof header === "string" && header.trim()) return header.trim();
  const auth = String(req.headers.authorization || "");
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const q = req.query?.token;
  if (typeof q === "string" && q.trim()) return q.trim();
  return "";
}

export function isExecutorRequestAuthorized(req) {
  const expected = String(config.executorSecret || "").trim();
  if (!config.executorAuthRequired) {
    // Explicit insecure/no-auth mode. Only allowed when configured.
    return { ok: true, mode: "no-auth" };
  }
  if (!expected) return { ok: false, mode: "misconfigured" };
  const provided = getProvidedExecutorSecret(req);
  if (!provided) return { ok: false, mode: "missing" };
  return { ok: safeEqual(provided, expected), mode: "secret" };
}

export function requireExecutorAuth(req, _res, next) {
  const result = isExecutorRequestAuthorized(req);
  if (result.ok) return next();
  if (result.mode === "misconfigured") {
    return next(unauthorized("Executor authentication is required but no EXECUTOR_SECRET is configured."));
  }
  return next(unauthorized("Invalid or missing executor credentials."));
}

export function redactSecrets(text = "") {
  const secret = String(config.executorSecret || "");
  if (!secret) return String(text);
  return String(text).split(secret).join("[REDACTED]");
}
