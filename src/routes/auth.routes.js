import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/helpers.js";
import { validate } from "../middleware/validate.js";
import { authLimiter } from "../middleware/rateLimit.js";
import { registerUser, loginUser, createSession, deleteSessionByToken, createPasswordReset, resetPassword } from "../services/auth.service.js";
import { cookieOptions, clearCookieOptions } from "../security/crypto.js";
import { config } from "../config/env.js";
import { requireAuth, publicUser } from "../middleware/auth.js";

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
});
const loginSchema = z.object({
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
});
const forgotSchema = z.object({ email: z.string().email().max(200) });
const resetSchema = z.object({
  token: z.string().min(10).max(500),
  password: z.string().min(8).max(200),
});

authRouter.post("/register", authLimiter, validate(registerSchema), asyncHandler(async (req, res) => {
  const user = await registerUser(req.body);
  const session = await createSession(user.id, { ua: req.headers["user-agent"], ip: req.ip });
  res.cookie(config.sessionCookieName, session.token, cookieOptions());
  res.status(201).json({ user, expiresAt: session.expiresAt });
}));

authRouter.post("/login", authLimiter, validate(loginSchema), asyncHandler(async (req, res) => {
  const user = await loginUser(req.body);
  const session = await createSession(user.id, { ua: req.headers["user-agent"], ip: req.ip });
  res.cookie(config.sessionCookieName, session.token, cookieOptions());
  res.json({ user, expiresAt: session.expiresAt });
}));

authRouter.post("/logout", asyncHandler(async (req, res) => {
  const token = req.cookies?.[config.sessionCookieName] || req.sessionToken;
  await deleteSessionByToken(token);
  res.clearCookie(config.sessionCookieName, clearCookieOptions());
  res.json({ ok: true });
}));

authRouter.get("/me", asyncHandler(async (req, res) => {
  if (!req.user) return res.status(200).json({ user: null });
  return res.json({ user: publicUser(req) });
}));

authRouter.post("/forgot-password", authLimiter, validate(forgotSchema), asyncHandler(async (req, res) => {
  const result = await createPasswordReset(req.body.email);
  // Do not leak whether account exists. Include devResetUrl only in non-prod.
  res.json({ ok: true, message: "If an account exists for that email, a reset link was generated.", ...(result.devResetUrl ? { devResetUrl: result.devResetUrl } : {}) });
}));

authRouter.post("/reset-password", authLimiter, validate(resetSchema), asyncHandler(async (req, res) => {
  await resetPassword(req.body);
  res.json({ ok: true, message: "Password reset successfully. Please sign in." });
}));

authRouter.post("/change-password", requireAuth, validate(z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(8).max(200),
})), asyncHandler(async (req, res) => {
  const { changePassword } = await import("../services/auth.service.js");
  await changePassword({ userId: req.user._id, currentPassword: req.body.currentPassword, newPassword: req.body.newPassword });
  res.json({ ok: true });
}));
