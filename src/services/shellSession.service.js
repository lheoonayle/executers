import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import os from "os";
import { EventEmitter } from "events";
import crypto from "crypto";
import { spawn } from "child_process";
import { config } from "../config/env.js";
import { badRequest, forbidden, notFound } from "../utils/httpError.js";
import { getProjectDoc } from "./project.service.js";
import { getProjectFilesForExecution } from "./file.service.js";
import { normalizeProjectPath, safeJoinWorkspace } from "../security/pathSafe.js";

const sessions = new Map(); // sessionId -> session
const userSessionCounts = new Map(); // userId -> count

function nowIso() { return new Date().toISOString(); }
function uid() { return (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex")); }

function getDefaultShell() {
  if (config.shellDefaultExecutable) return { command: config.shellDefaultExecutable, args: [], label: config.shellDefaultExecutable };
  if (process.platform === "win32") {
    // Prefer PowerShell, fallback cmd.
    return { command: "powershell.exe", args: ["-NoLogo"], label: "powershell.exe" };
  }
  if (process.platform === "darwin") {
    const zsh = "/bin/zsh";
    if (fs.existsSync(zsh)) return { command: zsh, args: ["-l"], label: "zsh" };
    return { command: process.env.SHELL || "/bin/bash", args: ["-l"], label: process.env.SHELL || "bash" };
  }
  const bash = "/bin/bash";
  if (fs.existsSync(bash)) return { command: bash, args: ["--noprofile", "--norc"], label: "bash" };
  return { command: process.env.SHELL || "/bin/sh", args: [], label: process.env.SHELL || "sh" };
}

async function detectPty() {
  try {
    // Dynamic import so backend can still boot if node-pty isn't installed/built.
    const mod = await import("node-pty");
    const pty = mod.default || mod;
    if (pty && typeof pty.spawn === "function") return { ok: true, pty, reason: null };
    return { ok: false, pty: null, reason: "node-pty module loaded but spawn() unavailable" };
  } catch (e) {
    return { ok: false, pty: null, reason: e?.message || "node-pty not available" };
  }
}

let ptyStatePromise = null;
export async function getShellCapability() {
  if (!config.shellEnabled) {
    return { enabled: false, available: false, interactive: false, type: "disabled", reason: "Shell is disabled by server configuration (SHELL_ENABLED=false)." };
  }
  if (!ptyStatePromise) ptyStatePromise = detectPty();
  const ptyState = await ptyStatePromise;
  const shell = getDefaultShell();
  if (ptyState.ok) {
    return {
      enabled: true,
      available: true,
      interactive: true,
      type: "pty",
      reason: null,
      shell: { command: shell.command, platform: process.platform },
      limits: { maxSessionsPerUser: config.shellMaxSessionsPerUser, idleTimeoutMs: config.shellIdleTimeoutMs },
      note: "Real PTY shell. Commands execute on the local BACKEND_MACHINE host account inside the project workspace.",
    };
  }
  // Fallback: limited child_process shell (still real commands, but not full PTY).
  return {
    enabled: true,
    available: true,
    interactive: false,
    type: "process-fallback",
    reason: `Full PTY unavailable (${ptyState.reason}). Using limited process fallback.`,
    shell: { command: shell.command, platform: process.platform },
    limits: { maxSessionsPerUser: config.shellMaxSessionsPerUser, idleTimeoutMs: config.shellIdleTimeoutMs },
    note: "Limited fallback shell (not a full PTY). Commands execute on the local BACKEND_MACHINE host account inside the project workspace.",
  };
}

function workspaceRootForProject(projectId) {
  // Stable local workspace per project (on this machine). Not a security sandbox.
  return path.join(os.tmpdir(), "coderx-workspaces", String(projectId));
}

async function materializeProjectWorkspace(projectId, files) {
  const root = workspaceRootForProject(projectId);
  await fsp.mkdir(root, { recursive: true });
  // Overwrite DB-backed files into workspace so shell sees latest saved project files.
  for (const file of files || []) {
    const rel = normalizeProjectPath(file.path);
    const { full } = safeJoinWorkspace(root, rel);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, String(file.content ?? ""), "utf8");
  }
  return root;
}

function sanitizeSession(s) {
  return {
    id: s.id,
    projectId: String(s.projectId),
    userId: String(s.userId),
    executorId: config.executorId,
    cwd: s.cwd,
    status: s.status,
    shellType: s.shellType,
    command: s.command,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    lastActivityAt: s.lastActivityAt,
    exitCode: s.exitCode ?? null,
    signal: s.signal ?? null,
    note: s.note || null,
  };
}

function bumpActivity(session) {
  session.lastActivityAt = nowIso();
  session.updatedAt = nowIso();
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    try {
      writeSessionEvent(session, { type: "status", status: "idle-timeout", message: "Shell session closed due to inactivity." });
      closeShellSession(session.id, "idle-timeout");
    } catch {}
  }, config.shellIdleTimeoutMs);
  if (session.idleTimer.unref) session.idleTimer.unref();
}

function writeSessionEvent(session, event) {
  session.lastEvent = event;
  session.emitter.emit("event", event);
}

function assertOwnershipOrThrow(project, ownerId) {
  if (String(project.ownerId) !== String(ownerId)) throw forbidden("Access denied");
}

export async function createShellSession({ ownerId, projectId, cols = 120, rows = 30 }) {
  const cap = await getShellCapability();
  if (!cap.available) throw badRequest(cap.reason || "Shell unavailable");

  const currentCount = userSessionCounts.get(String(ownerId)) || 0;
  if (currentCount >= config.shellMaxSessionsPerUser) {
    throw badRequest(`Shell session limit reached (${config.shellMaxSessionsPerUser} per user). Close an existing shell session first.`);
  }

  const project = await getProjectDoc({ ownerId, projectId });
  assertOwnershipOrThrow(project, ownerId);
  const { files } = await getProjectFilesForExecution({ ownerId, projectId });
  const cwd = await materializeProjectWorkspace(projectId, files);

  const shell = getDefaultShell();
  const id = uid();
  const session = {
    id,
    userId: String(ownerId),
    projectId: String(projectId),
    cwd,
    status: "starting",
    shellType: cap.type,
    command: shell.command,
    args: shell.args,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    lastActivityAt: nowIso(),
    exitCode: null,
    signal: null,
    emitter: new EventEmitter(),
    outputBuffer: "",
    idleTimer: null,
    pty: null,
    proc: null,
    cols: Math.max(20, Math.min(400, Number(cols) || 120)),
    rows: Math.max(10, Math.min(200, Number(rows) || 30)),
    note: cap.note || null,
  };
  session.emitter.setMaxListeners(50);
  sessions.set(id, session);
  userSessionCounts.set(String(ownerId), currentCount + 1);
  bumpActivity(session);

  try {
    if (cap.type === "pty") {
      const mod = await import("node-pty");
      const pty = mod.default || mod;
      const term = pty.spawn(shell.command, shell.args, {
        name: "xterm-256color",
        cols: session.cols,
        rows: session.rows,
        cwd,
        env: {
          ...process.env,
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
          PWD: cwd,
        },
      });
      session.pty = term;
      session.status = "running";
      term.onData((data) => {
        const text = String(data ?? "");
        session.outputBuffer = (session.outputBuffer + text).slice(-config.shellMaxOutputBuffer);
        bumpActivity(session);
        writeSessionEvent(session, { type: "output", data: text });
      });
      term.onExit(({ exitCode, signal }) => {
        session.exitCode = exitCode;
        session.signal = signal;
        session.status = "exited";
        session.updatedAt = nowIso();
        if (session.idleTimer) clearTimeout(session.idleTimer);
        writeSessionEvent(session, { type: "exit", exitCode, signal });
        writeSessionEvent(session, { type: "status", status: "exited", message: `Shell exited (${exitCode ?? "null"})` });
      });
    } else {
      // Limited fallback (real commands, not a full PTY).
      const isWin = process.platform === "win32";
      const proc = spawn(shell.command, shell.args, {
        cwd,
        env: { ...process.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      });
      session.proc = proc;
      session.status = "running";
      const onData = (stream) => (data) => {
        const text = String(data ?? "");
        session.outputBuffer = (session.outputBuffer + text).slice(-config.shellMaxOutputBuffer);
        bumpActivity(session);
        writeSessionEvent(session, { type: "output", stream, data: text });
      };
      proc.stdout.on("data", onData("stdout"));
      proc.stderr.on("data", onData("stderr"));
      proc.on("error", (err) => {
        session.status = "error";
        session.updatedAt = nowIso();
        writeSessionEvent(session, { type: "error", message: err?.message || "Shell process error" });
      });
      proc.on("close", (code, signal) => {
        session.exitCode = code;
        session.signal = signal;
        session.status = "exited";
        session.updatedAt = nowIso();
        if (session.idleTimer) clearTimeout(session.idleTimer);
        writeSessionEvent(session, { type: "exit", exitCode: code, signal });
        writeSessionEvent(session, { type: "status", status: "exited", message: `Shell exited (${code ?? "null"})` });
      });
      // Print a banner so the UI is honest.
      writeSessionEvent(session, { type: "output", data: `\r\n[CoderX] Limited shell fallback active (not a full PTY). Commands still run for real in: ${cwd}\r\n` });
      if (isWin && /powershell/i.test(shell.command)) {
        // prompt hint
        proc.stdin.write("\r\n");
      }
    }
  } catch (e) {
    session.status = "error";
    session.updatedAt = nowIso();
    writeSessionEvent(session, { type: "error", message: e?.message || "Failed to start shell" });
    closeShellSession(id, "start-error");
    throw badRequest(`Failed to start shell: ${e?.message || "unknown error"}`);
  }

  writeSessionEvent(session, { type: "status", status: "running", shellType: session.shellType, cwd: session.cwd, command: session.command });
  return sanitizeSession(session);
}

export function getShellSessionForUser({ ownerId, sessionId }) {
  const s = sessions.get(String(sessionId));
  if (!s) throw notFound("Shell session not found");
  if (String(s.userId) !== String(ownerId)) throw forbidden("Access denied");
  return sanitizeSession(s);
}

export function getShellSessionInternal(sessionId) {
  return sessions.get(String(sessionId)) || null;
}

export function listShellSessionsForUser(ownerId) {
  return Array.from(sessions.values()).filter((s) => String(s.userId) === String(ownerId)).map(sanitizeSession);
}

export function writeShellInput({ ownerId, sessionId, data }) {
  const s = sessions.get(String(sessionId));
  if (!s) throw notFound("Shell session not found");
  if (String(s.userId) !== String(ownerId)) throw forbidden("Access denied");
  if (s.status !== "running") throw badRequest("Shell session is not running");
  const text = String(data ?? "");
  if (!text) return { ok: true };
  if (Buffer.byteLength(text, "utf8") > 64 * 1024) throw badRequest("Input too large");
  bumpActivity(s);
  if (s.pty) s.pty.write(text);
  else if (s.proc?.stdin?.writable) s.proc.stdin.write(text);
  else throw badRequest("Shell input stream unavailable");
  return { ok: true };
}

export function resizeShellSession({ ownerId, sessionId, cols, rows }) {
  const s = sessions.get(String(sessionId));
  if (!s) throw notFound("Shell session not found");
  if (String(s.userId) !== String(ownerId)) throw forbidden("Access denied");
  if (s.status !== "running") return { ok: false, reason: "not-running" };
  const c = Math.max(20, Math.min(400, Number(cols) || s.cols || 120));
  const r = Math.max(10, Math.min(200, Number(rows) || s.rows || 30));
  s.cols = c; s.rows = r;
  bumpActivity(s);
  if (s.pty) {
    try { s.pty.resize(c, r); } catch {}
  }
  // process fallback has no PTY resize
  return { ok: true, cols: c, rows: r, supported: !!s.pty };
}

export function interruptShellSession({ ownerId, sessionId }) {
  const s = sessions.get(String(sessionId));
  if (!s) throw notFound("Shell session not found");
  if (String(s.userId) !== String(ownerId)) throw forbidden("Access denied");
  if (s.status !== "running") return { ok: false };
  bumpActivity(s);
  if (s.pty) {
    try { s.pty.write("\x03"); return { ok: true }; } catch {}
  }
  if (s.proc) {
    try {
      if (process.platform === "win32") {
        // Best-effort on Windows.
        spawn("taskkill", ["/pid", String(s.proc.pid), "/T", "/F"], { windowsHide: true, shell: false });
      } else {
        s.proc.kill("SIGINT");
      }
      return { ok: true };
    } catch {}
  }
  return { ok: false };
}

export function closeShellSession(sessionId, reason = "closed") {
  const s = sessions.get(String(sessionId));
  if (!s) return { ok: true };
  if (s.__closing) return { ok: true };
  s.__closing = true;
  if (s.idleTimer) clearTimeout(s.idleTimer);
  try {
    if (s.pty) {
      try { s.pty.kill(); } catch {}
    } else if (s.proc) {
      try {
        if (process.platform === "win32") spawn("taskkill", ["/pid", String(s.proc.pid), "/T", "/F"], { windowsHide: true, shell: false });
        else s.proc.kill("SIGTERM");
      } catch {}
    }
  } catch {}
  s.status = s.status === "exited" ? "exited" : "closed";
  s.updatedAt = nowIso();
  writeSessionEvent(s, { type: "status", status: s.status, message: `Shell session ${reason}.` });
  const uidKey = String(s.userId);
  const count = Math.max(0, (userSessionCounts.get(uidKey) || 1) - 1);
  if (count === 0) userSessionCounts.delete(uidKey); else userSessionCounts.set(uidKey, count);
  // Keep exited session briefly for reconnect/status fetch.
  setTimeout(() => { sessions.delete(String(sessionId)); }, 60_000).unref?.();
  return { ok: true };
}
