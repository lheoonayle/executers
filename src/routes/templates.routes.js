import { Router } from "express";
import { asyncHandler } from "../utils/helpers.js";
import { listTemplates, getTemplateById } from "../templates/templates.js";
import { detectLocalCapabilities } from "../services/capabilities.service.js";
import { getDb } from "../config/db.js";

export const templatesRouter = Router();

templatesRouter.get("/", asyncHandler(async (_req, res) => {
  const caps = await detectLocalCapabilities();
  const db = getDb();
  const remoteExecutors = await db.collection("executors").find({ enabled: true }).project({ supportedLanguages: 1, capabilities: 1, status: 1, name: 1 }).toArray();

  function runtimeSupport(runtime) {
    if (runtime === "none" || runtime === "static") {
      return { runtimeAvailable: true, runtimeStatus: "ready", runtimeReason: "No execution runtime required." };
    }
    const localOk = !!caps.supports?.[runtime];
    if (localOk) return { runtimeAvailable: true, runtimeStatus: "available", runtimeReason: "Available on local executor." };

    const compatible = remoteExecutors.filter((ex) => {
      const langs = (ex.supportedLanguages || []).map((s) => String(s).toLowerCase());
      const exCaps = ex.capabilities || {};
      return !!exCaps.supports?.[runtime] || langs.includes(String(runtime).toLowerCase()) || (runtime === "node" && (langs.includes("javascript") || langs.includes("nodejs")));
    });
    if (compatible.some((ex) => ex.status === "online")) {
      return { runtimeAvailable: true, runtimeStatus: "available_remote", runtimeReason: "Available on a remote executor." };
    }
    if (compatible.some((ex) => ["sleeping", "waking", "unknown", "busy"].includes(ex.status))) {
      return { runtimeAvailable: false, runtimeStatus: "offline", runtimeReason: "A compatible executor exists but is sleeping/busy/offline right now." };
    }
    return { runtimeAvailable: false, runtimeStatus: "unsupported", runtimeReason: "No configured executor currently supports this runtime." };
  }

  const items = listTemplates().map((t) => ({ ...t, ...runtimeSupport(t.runtime) }));
  res.json({ templates: items, capabilities: caps });
}));

templatesRouter.get("/:id", asyncHandler(async (req, res) => {
  const t = getTemplateById(req.params.id);
  if (!t) return res.status(404).json({ error: "Template not found" });
  res.json({ template: t });
}));
