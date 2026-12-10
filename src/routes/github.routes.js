import { Router } from "express";
import { asyncHandler } from "../utils/helpers.js";
import { requireAuth } from "../middleware/auth.js";
import { getDb } from "../config/db.js";
import { badRequest } from "../utils/httpError.js";

export const githubRouter = Router();
githubRouter.use(requireAuth);

githubRouter.get("/status", asyncHandler(async (req, res) => {
  const db = getDb();
  const conn = await db.collection("githubConnections").findOne({ userId: req.user._id }, { projection: { accessTokenEncrypted: 0 } });
  res.json({
    connected: !!conn,
    githubUser: conn?.githubUser || null,
    scopes: conn?.scopes || [],
    updatedAt: conn?.updatedAt || null,
    configured: !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
  });
}));

githubRouter.post("/disconnect", asyncHandler(async (req, res) => {
  const db = getDb();
  await db.collection("githubConnections").deleteOne({ userId: req.user._id });
  res.json({ ok: true });
}));

// OAuth stubs (implemented in Phase 7 with full flow)
githubRouter.get("/connect", asyncHandler(async (_req, res) => {
  if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
    throw badRequest("GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in BACKEND_MACHINE/.env");
  }
  // Minimal redirect URL builder (state handled in full implementation)
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    scope: "repo read:user user:email",
    allow_signup: "true",
  });
  res.json({ url: `https://github.com/login/oauth/authorize?${params.toString()}` });
}));
