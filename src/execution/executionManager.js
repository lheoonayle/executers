import fs from "fs/promises";
import path from "path";
import os from "os";
import { spawn } from "child_process";
import { config } from "../config/env.js";
import { safeJoinWorkspace } from "../security/pathSafe.js";

const runtimes = new Map(); // executionId -> { child, workspaceDir, timeout, killed }

export function getLocalJobRuntime(executionId) {
  return runtimes.get(String(executionId)) || null;
}

async function ensureWorkspace(executionId) {
  const base = path.join(os.tmpdir(), "coderx-jobs");
  await fs.mkdir(base, { recursive: true });
  const dir = path.join(base, String(executionId));
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function materializeFiles(workspaceDir, files) {
  await Promise.all((files || []).map(async (file) => {
    const { full } = safeJoinWorkspace(workspaceDir, file.path);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, String(file.content ?? ""), "utf8");
  }));
}

function killProcessTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, shell: false });
    } else {
      try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
      setTimeout(() => {
        try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
      }, 1500).unref?.();
    }
  } catch {
    try { child.kill("SIGKILL"); } catch {}
  }
}

export async function runLocalJob({ executionId, files, command, args, shellMode = false, timeoutMs = config.executionTimeoutMs, onData, onExit }) {
  const workspaceDir = await ensureWorkspace(executionId);
  await materializeFiles(workspaceDir, files);

  const child = spawn(command, args, {
    cwd: workspaceDir,
    shell: false,
    windowsHide: true,
    env: {
      ...process.env,
      FORCE_COLOR: "0",
      CI: "1",
    },
    detached: process.platform !== "win32",
  });

  const runtime = { child, workspaceDir, killed: false, timedOut: false, startedAt: Date.now() };
  runtimes.set(String(executionId), runtime);

  let totalOut = 0;
  const push = async (stream, data) => {
    const text = data.toString();
    totalOut += Buffer.byteLength(text, "utf8");
    if (totalOut > config.maxOutputBytes * 4) {
      try { await onData(stream, text.slice(0, 1024) + "\n[output truncated]\n"); } catch {}
      killProcessTree(child);
      runtime.killed = true;
      return;
    }
    try { await onData(stream, text); } catch {}
  };

  child.stdout?.on("data", (d) => { void push("stdout", d); });
  child.stderr?.on("data", (d) => { void push("stderr", d); });

  const timer = setTimeout(() => {
    runtime.timedOut = true;
    runtime.killed = true;
    killProcessTree(child);
  }, Math.max(1000, timeoutMs));

  child.on("error", async (err) => {
    clearTimeout(timer);
    runtimes.delete(String(executionId));
    await cleanupWorkspace(workspaceDir);
    await onExit({ code: null, signal: null, timedOut: false, stopped: false, error: err.message });
  });

  child.on("close", async (code, signal) => {
    clearTimeout(timer);
    const stopped = runtime.killed && !runtime.timedOut;
    const timedOut = runtime.timedOut;
    runtimes.delete(String(executionId));
    await cleanupWorkspace(workspaceDir);
    await onExit({ code, signal, timedOut, stopped, error: null });
  });

  return { executionId, pid: child.pid, workspaceDir };
}

export function stopLocalJob(executionId) {
  const runtime = runtimes.get(String(executionId));
  if (!runtime) return false;
  runtime.killed = true;
  killProcessTree(runtime.child);
  return true;
}

async function cleanupWorkspace(dir) {
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch {}
}
