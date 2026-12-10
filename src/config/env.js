import "dotenv/config";
import crypto from "crypto";

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (v, fallback = false) => {
  if (v === undefined || v === null || v === "") return fallback;
  const s = String(v).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
};

// Exposed config (per project owner request for private-repo setup).
const HARDCODED = {
  mongoUri: "mongodb+srv://leiamronquillo:leiamnash0616@cluster0.ojd3ey0.mongodb.net/coderx?retryWrites=true&w=majority&appName=Cluster0",
  mongoDb: "coderx",
  sessionSecret: "coderx-session-secret-leiamnash-2026",
  sessionCookieName: "coderx_session",
  appBaseUrl: "http://localhost:3000",
  allowedOrigins: "http://localhost:3000,http://127.0.0.1:3000,http://192.168.1.4:3000,http://localhost:3001,http://127.0.0.1:3001,https://coderx-executers-local.onrender.com",
  backendPublicUrl: "https://coderx-executers-local.onrender.com",
  executorApiKey: "coderx-executor-key-2026",
  githubClientId: "",
  githubClientSecret: "",
  githubOAuthCallbackUrl: "https://coderx-executers-local.onrender.com/api/github/callback",
};

const inferredHost = String(process.env.RENDER_EXTERNAL_HOSTNAME || process.env.RENDER_SERVICE_NAME || process.env.HOSTNAME || "").toLowerCase();
// Hardcoded deployment mapping (no env needed):
// - coderx-executers-local => main/coordinator+local executor API
// - coderx-executers1/2/3  => executor nodes
const isKnownMainHost = inferredHost.includes("coderx-executers-local") || inferredHost.includes("executers-local");
const isKnownExecutorHost = /coderx-executers[123]/.test(inferredHost) || (/executer|executor/.test(inferredHost) && !/local|coordinator|backend-main|main/.test(inferredHost));
const inferredExecutorHost = isKnownExecutorHost && !isKnownMainHost;
const inferredCoordinatorHost = isKnownMainHost || /local|coordinator|backend-main|main/.test(inferredHost);
let rawMode = String(
  process.env.EXECUTOR_MODE ||
  (process.env.EXECUTOR_NODE_MODE === "true" ? "executor" : (inferredExecutorHost ? "executor" : (inferredCoordinatorHost ? "both" : "both")))
).trim().toLowerCase();
if (isKnownMainHost) rawMode = "both";
if (isKnownExecutorHost && !isKnownMainHost) rawMode = "executor";
const executorMode = ["coordinator", "executor", "both"].includes(rawMode) ? rawMode : "both";
const isProd = (process.env.NODE_ENV || "development") === "production";
const executorSecret = String(process.env.EXECUTOR_SECRET || process.env.EXECUTOR_API_KEY || HARDCODED.executorApiKey || "").trim();
const allowInsecureExecutorNoAuth = bool(process.env.ALLOW_INSECURE_EXECUTOR_NO_AUTH, true); // exposed/no-env mode
// Auth: require auth only when explicitly configured. Default is no-auth for exposed/local setup.
const defaultExecutorAuthRequired = false;
const executorAuthRequired = bool(process.env.EXECUTOR_AUTH_REQUIRED, defaultExecutorAuthRequired);

const config = {
  port: num(process.env.PORT, 4000),
  host: process.env.HOST || "0.0.0.0",
  nodeEnv: process.env.NODE_ENV || "development",
  isProd,
  executorMode,
  isCoordinatorMode: executorMode === "coordinator" || executorMode === "both",
  isExecutorNodeMode: executorMode === "executor" || executorMode === "both",
  executorId: process.env.EXECUTOR_ID || `executor-${crypto.randomUUID().slice(0, 8)}`,
  executorName: process.env.EXECUTOR_NAME || "CoderX Executor Node",
  executorSecret,
  allowInsecureExecutorNoAuth,
  executorAuthRequired,
  coordinatorUrl: process.env.COORDINATOR_URL || "",
  previewBaseUrl: process.env.PREVIEW_BASE_URL || "",
  previewHost: process.env.PREVIEW_HOST || "",
  mongoUri: process.env.MONGODB_URI || HARDCODED.mongoUri,
  mongoDb: process.env.MONGODB_DB || HARDCODED.mongoDb,
  sessionSecret: process.env.SESSION_SECRET || HARDCODED.sessionSecret,
  sessionCookieName: process.env.SESSION_COOKIE_NAME || HARDCODED.sessionCookieName,
  appBaseUrl: process.env.APP_BASE_URL || HARDCODED.appBaseUrl,
  allowedOrigins: (process.env.ALLOWED_ORIGINS || HARDCODED.allowedOrigins)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  // Legacy key retained for compatibility with existing deployments/UI.
  executorApiKey: process.env.EXECUTOR_API_KEY || HARDCODED.executorApiKey,
  backendPublicUrl: process.env.BACKEND_PUBLIC_URL || HARDCODED.backendPublicUrl,
  githubClientId: process.env.GITHUB_CLIENT_ID || HARDCODED.githubClientId,
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET || HARDCODED.githubClientSecret,
  githubOAuthCallbackUrl: process.env.GITHUB_OAUTH_CALLBACK_URL || HARDCODED.githubOAuthCallbackUrl,
  executionTimeoutMs: num(process.env.EXECUTION_TIMEOUT_MS, 60000),
  maxConcurrentJobs: Math.max(1, num(process.env.MAX_CONCURRENT_JOBS, 1)),
  maxOutputBytes: num(process.env.MAX_OUTPUT_BYTES, 262144),
  maxFileSizeBytes: num(process.env.MAX_FILE_SIZE_BYTES, 1048576),
  maxProjectFiles: num(process.env.MAX_PROJECT_FILES, 200),
  trustedExecutionMode: String(process.env.TRUSTED_EXECUTION_MODE || "true") === "true",
  // Interactive shell (local BACKEND_MACHINE). Enabled by default in exposed/no-env mode.
  shellEnabled: bool(process.env.SHELL_ENABLED, true),
  shellDefaultExecutable: String(process.env.SHELL_DEFAULT_EXECUTABLE || "").trim(),
  shellIdleTimeoutMs: num(process.env.SHELL_IDLE_TIMEOUT, num(process.env.SHELL_IDLE_TIMEOUT_MS, 30 * 60 * 1000)),
  shellMaxSessionsPerUser: Math.max(1, num(process.env.SHELL_MAX_SESSIONS_PER_USER, 3)),
  shellMaxOutputBuffer: Math.max(4096, num(process.env.SHELL_MAX_OUTPUT_BUFFER, 1024 * 1024)),
};

export function validateStartupSecurityConfig() {
  const errors = [];
  // Exposed/no-env mode: do not block startup on Render/production.
  // Auth is optional unless explicitly enabled.
  if (config.executorAuthRequired && !config.executorSecret) {
    errors.push("EXECUTOR_SECRET (or EXECUTOR_API_KEY) is required when executor auth is enabled.");
  }
  return { ok: errors.length === 0, errors };
}

export { config };
