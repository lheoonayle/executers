import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import http from "http";

import { config, validateStartupSecurityConfig } from "./src/config/env.js";
import { connectDb } from "./src/config/db.js";
import { attachUser } from "./src/middleware/auth.js";
import { apiLimiter } from "./src/middleware/rateLimit.js";
import { notFoundHandler, errorHandler } from "./src/middleware/errorHandler.js";
import { authRouter } from "./src/routes/auth.routes.js";
import { projectsRouter } from "./src/routes/projects.routes.js";
import { filesRouter } from "./src/routes/files.routes.js";
import { templatesRouter } from "./src/routes/templates.routes.js";
import { executionsRouter } from "./src/routes/executions.routes.js";
import { executorsRouter } from "./src/routes/executors.routes.js";
import { githubRouter } from "./src/routes/github.routes.js";
import { healthRouter } from "./src/routes/health.routes.js";
import { adminRouter } from "./src/routes/admin.routes.js";
import { shellRouter } from "./src/routes/shell.routes.js";
import { attachTerminalGateway } from "./src/websocket/terminalGateway.js";
import { attachExecutorNodeGateway } from "./src/websocket/executorNodeGateway.js";
import { attachShellGateway } from "./src/websocket/shellGateway.js";
import { startHealthMonitor } from "./src/monitoring/healthMonitor.js";
import { recoverStaleExecutions } from "./src/services/execution.service.js";
import { executorNodeRouter } from "./src/api/executorNode.routes.js";
import { ensureDefaultExecutors } from "./src/services/executorRegistry.service.js";

const app = express();
app.set("trust proxy", 1);

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: false, // API server; frontend handles CSP
}));
app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true); // server-to-server / curl
    if (config.allowedOrigins.includes(origin)) return cb(null, true);
    // Private/local setup convenience: allow localhost/LAN http origins (non-production only).
    if (!config.isProd) {
      try {
        const u = new URL(origin);
        const host = u.hostname;
        const isLocalHost = host === "localhost" || host === "127.0.0.1";
        const isLan = /^192\.168\./.test(host) || /^10\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
        if ((u.protocol === "http:" || u.protocol === "https:") && (isLocalHost || isLan)) {
          return cb(null, true);
        }
      } catch {}
    }
    return cb(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
}));
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
app.use(attachUser);
app.use("/api", apiLimiter);

app.get("/", (_req, res) => {
  res.json({
    name: "CoderX BACKEND_MACHINE",
    status: "ok",
    mode: config.executorMode,
    docs: "/health",
    time: new Date().toISOString(),
  });
});

// Executor-node protocol (no Mongo/auth required by default in dev; auth enforced in prod config).
// Mount only in executor-only mode to avoid conflicts with coordinator /api/executions.
if (config.isExecutorNodeMode && !config.isCoordinatorMode) {
  app.use("/", executorNodeRouter);
} else {
  // In coordinator/both mode expose capabilities/health for this machine as executor info
  // (coordinator uses internal local executor; remote dispatch uses separate executor-node deployments).
  app.get("/executor/health", async (_req, res) => {
    const { detectLocalCapabilities, mergeCapabilitiesWithConfig } = await import("./src/services/capabilities.service.js");
    const capabilities = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
    res.json({ status: "ok", service: "coderx-backend-machine", mode: config.executorMode, executorId: config.executorId, executorName: config.executorName, capabilities, isolation: capabilities.isolation, features: capabilities.features, time: new Date().toISOString() });
  });
}

if (config.isCoordinatorMode) {
  app.use("/health", healthRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api", filesRouter); // /api/projects/:projectId/files...
  app.use("/api/templates", templatesRouter);
  app.use("/api/executions", executionsRouter);
  app.use("/api/executors", executorsRouter);
  app.use("/api/github", githubRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/shell", shellRouter);
} else {
  app.get("/healthz", (_req, res) => res.json({ ok: true, mode: config.executorMode }));
}

app.use(notFoundHandler);
app.use(errorHandler);

const server = http.createServer(app);
if (config.isCoordinatorMode) attachTerminalGateway(server);
if (config.isCoordinatorMode) attachShellGateway(server);
if (config.isExecutorNodeMode && !config.isCoordinatorMode) attachExecutorNodeGateway(server);

async function start() {
  const sec = validateStartupSecurityConfig();
  if (!sec.ok) {
    console.error("[BACKEND_MACHINE] Refusing to start due to security/config errors:");
    for (const e of sec.errors) console.error(` - ${e}`);
    process.exit(1);
  }

  if (config.isCoordinatorMode) {
    await connectDb();
    await recoverStaleExecutions().catch((e) => console.error("[recoverStaleExecutions]", e.message));
    await ensureDefaultExecutors().catch((e) => console.error("[ensureDefaultExecutors]", e.message));
    startHealthMonitor();
  } else {
    console.log("[BACKEND_MACHINE] starting in executor-only mode (no MongoDB connection required)");
    console.log(`[BACKEND_MACHINE] executor auth required: ${config.executorAuthRequired ? "yes" : "NO (insecure dev mode)"}`);
  }
  server.listen(config.port, config.host, () => {
    console.log(`[BACKEND_MACHINE] listening on ${config.host}:${config.port} (${config.nodeEnv}, mode=${config.executorMode})`);
  });
}

start().catch((err) => {
  console.error("Failed to start BACKEND_MACHINE:", err);
  process.exit(1);
});

