import { spawn } from "child_process";
import fs from "fs";
import os from "os";

function run(cmd, args = [], timeoutMs = 2500) {
  return new Promise((resolve) => {
    let done = false;
    const isWin = process.platform === "win32";
    const useShell = isWin && ["npm", "npx", "pnpm", "yarn", "pip", "python", "python3"].includes(cmd);
    const child = spawn(cmd, args, { shell: useShell, windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch {}
      resolve({ ok: false, out, err: err || "timeout", code: null, timedOut: true });
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, out, err: e.message, code: null, timedOut: false, errorCode: e.code || null });
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, out: out.trim(), err: err.trim(), code, timedOut: false });
    });
  });
}

async function check(cmd, args = ["--version"], label = cmd) {
  const r = await run(cmd, args);
  const raw = (r.out || r.err || "").trim();
  const version = raw.split(/\r?\n/).find(Boolean)?.slice(0, 160) || "";
  const installed = r.ok || (!!raw && !/not recognized|not found|enoent/i.test(raw));
  return {
    name: label,
    command: cmd,
    args,
    installed,
    verified: r.ok,
    available: r.ok,
    version: version || null,
    pathHint: null,
    status: r.ok ? "ok" : (r.timedOut ? "check_timeout" : (installed ? "check_failed" : "missing")),
    error: r.ok ? null : (r.err || r.errorCode || "unavailable"),
  };
}

function currentNodeTool() {
  const ver = process.version || null;
  const ok = !!ver;
  return {
    name: "node",
    command: process.execPath || "node",
    args: ["--version"],
    installed: ok,
    verified: ok,
    available: ok,
    version: ver,
    pathHint: process.execPath || null,
    status: ok ? "ok" : "missing",
    error: ok ? null : "Node runtime not detected",
  };
}

function runtimeEntry({ id, adapterImplemented, requiredBinaries, detected, notes = [], supportedProjectTypes = [] }) {
  const installed = requiredBinaries.every((b) => detected[b]?.installed);
  const verified = requiredBinaries.every((b) => detected[b]?.verified);
  let status = "unavailable";
  if (verified) status = "ready";
  else if (installed) status = "installed_unverified";
  else if (requiredBinaries.some((b) => detected[b]?.status === "check_timeout" || detected[b]?.status === "check_failed")) status = "check_failed";
  const versions = Object.fromEntries(requiredBinaries.map((b) => [b, detected[b]?.version || null]));
  return {
    id,
    adapterImplemented,
    installed,
    verified,
    status,
    versions,
    requiredBinaries,
    supportedProjectTypes,
    notes,
  };
}

function bytesToMb(n) { return Math.round((Number(n) || 0) / 1024 / 1024); }

let ptyProbePromise = null;
async function probePty() {
  if (!ptyProbePromise) {
    ptyProbePromise = (async () => {
      try {
        const mod = await import("node-pty");
        const pty = mod.default || mod;
        if (pty && typeof pty.spawn === "function") return { available: true, type: "pty", reason: null };
        return { available: false, type: "none", reason: "node-pty loaded but spawn() unavailable" };
      } catch (e) {
        return { available: false, type: "process-fallback", reason: e?.message || "node-pty not installed/built" };
      }
    })();
  }
  return ptyProbePromise;
}

function defaultShellCommand() {
  if (process.platform === "win32") return process.env.ComSpec || "powershell.exe";
  if (process.platform === "darwin") return process.env.SHELL || "/bin/zsh";
  return process.env.SHELL || "/bin/bash";
}

let cache = null;
let cacheAt = 0;

export async function detectLocalCapabilities(force = false) {
  const now = Date.now();
  if (!force && cache && now - cacheAt < 30_000) return cache;

  const checks = await Promise.all([
    check("node", ["--version"], "node"),
    check("npm", ["--version"], "npm"),
    check("npx", ["--version"], "npx"),
    check("python", ["--version"], "python"),
    check("python3", ["--version"], "python3"),
    check("pip", ["--version"], "pip"),
    check("java", ["-version"], "java"),
    check("javac", ["-version"], "javac"),
    check("gcc", ["--version"], "gcc"),
    check("g++", ["--version"], "g++"),
    check("make", ["--version"], "make"),
    check("cmake", ["--version"], "cmake"),
    check("go", ["version"], "go"),
    check("cargo", ["--version"], "cargo"),
    check("rustc", ["--version"], "rustc"),
    check("php", ["--version"], "php"),
    check("composer", ["--version"], "composer"),
    check("ruby", ["--version"], "ruby"),
    check("bundle", ["--version"], "bundle"),
    check("bash", ["--version"], "bash"),
    check("sh", ["--version"], "sh"),
    check("git", ["--version"], "git"),
  ]);
  const byName = Object.fromEntries(checks.map((c) => [c.name, c]));
  // This backend is already running on Node; if shell probing fails, still report Node as available.
  const nodeTool = byName.node;
  if (!nodeTool?.verified && process.version) {
    byName.node = { ...currentNodeTool(), error: nodeTool?.error || null, status: "ok" };
  } else if (nodeTool && !nodeTool.pathHint && process.execPath) {
    byName.node = { ...nodeTool, pathHint: process.execPath };
  }
  const has = (n) => !!byName[n]?.verified;
  const pythonCmd = has("python") ? "python" : (has("python3") ? "python3" : null);
  const shellProbe = await probePty();

  const runtimes = {
    node: (() => {
      const entry = runtimeEntry({
        id: "node",
        adapterImplemented: true,
        requiredBinaries: ["node"], // npm is optional for running scripts
        detected: byName,
        supportedProjectTypes: ["node-script", "express", "react-vite (if deps/build tools present)", "nextjs (if deps/build tools present)"],
        notes: [!has("npm") ? "npm not verified; dependency install may be unavailable." : null].filter(Boolean),
      });
      return {
        ...entry,
        packageManagers: { npm: !!has("npm"), npx: !!has("npx") },
        command: byName.node?.command || process.execPath || "node",
      };
    })(),
    python: runtimeEntry({
      id: "python",
      adapterImplemented: true,
      requiredBinaries: pythonCmd ? [pythonCmd] : ["python"],
      detected: byName,
      supportedProjectTypes: ["python-script", "flask/fastapi (if deps installed)"],
      notes: [!pythonCmd ? "Python interpreter not verified." : null].filter(Boolean),
    }),
    java: runtimeEntry({
      id: "java",
      adapterImplemented: true,
      requiredBinaries: ["java", "javac"],
      detected: byName,
      supportedProjectTypes: ["java-single-file", "basic-multi-file (javac/java)"],
    }),
    c: runtimeEntry({
      id: "c",
      adapterImplemented: true,
      requiredBinaries: ["gcc"],
      detected: byName,
      supportedProjectTypes: ["c-single-file", "basic-multi-file (gcc)"],
    }),
    cpp: runtimeEntry({
      id: "cpp",
      adapterImplemented: true,
      requiredBinaries: ["g++"],
      detected: byName,
      supportedProjectTypes: ["cpp-single-file", "basic-multi-file (g++)"],
    }),
    go: runtimeEntry({
      id: "go",
      adapterImplemented: true,
      requiredBinaries: ["go"],
      detected: byName,
      supportedProjectTypes: ["go-run (single/main package)"],
    }),
    rust: runtimeEntry({
      id: "rust",
      adapterImplemented: true,
      requiredBinaries: has("rustc") ? ["rustc"] : ["cargo"],
      detected: byName,
      supportedProjectTypes: ["rust-single-file (rustc)"],
      notes: [!has("cargo") ? "cargo not verified; Cargo projects may not run." : null, !has("rustc") ? "rustc not verified." : null].filter(Boolean),
    }),
    php: runtimeEntry({
      id: "php",
      adapterImplemented: true,
      requiredBinaries: ["php"],
      detected: byName,
      supportedProjectTypes: ["php-script"],
    }),
    ruby: runtimeEntry({
      id: "ruby",
      adapterImplemented: true,
      requiredBinaries: ["ruby"],
      detected: byName,
      supportedProjectTypes: ["ruby-script"],
    }),
    bash: runtimeEntry({
      id: "bash",
      adapterImplemented: true,
      requiredBinaries: has("bash") ? ["bash"] : ["sh"],
      detected: byName,
      supportedProjectTypes: ["shell-script"],
    }),
  };

  const supportedRuntimes = Object.values(runtimes).filter((r) => r.verified).map((r) => r.id);
  const languages = [];
  if (runtimes.node.verified) languages.push("javascript", "js", "node", "nodejs", "typescript", "ts", "react", "vue", "vite", "express", "nextjs");
  if (runtimes.python.verified) languages.push("python", "py");
  if (runtimes.java.verified) languages.push("java");
  if (runtimes.c.verified) languages.push("c");
  if (runtimes.cpp.verified) languages.push("cpp", "c++");
  if (runtimes.go.verified) languages.push("go", "golang");
  if (runtimes.rust.verified) languages.push("rust");
  if (runtimes.php.verified) languages.push("php");
  if (runtimes.ruby.verified) languages.push("ruby");
  if (runtimes.bash.verified) languages.push("bash", "shell", "sh");
  languages.push("html", "css", "static", "json");

  const mem = process.memoryUsage();
  const workspaceRoot = os.tmpdir();
  let workspaceWritable = false;
  try { fs.accessSync(workspaceRoot, fs.constants.W_OK); workspaceWritable = true; } catch {}

  cache = {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    os: { type: os.type(), release: os.release(), platform: process.platform, arch: process.arch },
    workspace: { root: workspaceRoot, writable: workspaceWritable, persistent: false },
    tools: checks,
    runtimes,
    supportedRuntimes,
    languages: [...new Set(languages)],
    supports: Object.fromEntries(Object.entries(runtimes).map(([k, v]) => [k, !!v.verified])),
    commands: { node: byName.node?.command || process.execPath || "node", python: pythonCmd, shell: has("bash") ? "bash" : (has("sh") ? "sh" : (process.platform === "win32" ? "powershell.exe" : null)) },
    features: {
      execution: supportedRuntimes.length > 0,
      interactiveShell: shellProbe.available, // PTY available (or fallback handled by shell service; capability endpoint reports details)
      dependencyInstall: !!(has("npm") || pythonCmd || has("go") || has("cargo") || has("composer") || has("bundle")),
      webPreviewRouting: false, // requires preview gateway/proxy config; process start alone is not public routing
      processIsolation: "restricted_process",
    },
    shell: {
      enabled: true, // actual runtime enablement also depends on config.shellEnabled; merged in mergeCapabilitiesWithConfig
      available: true,
      interactive: shellProbe.available,
      type: shellProbe.available ? "pty" : "process-fallback",
      reason: shellProbe.available ? null : shellProbe.reason,
      defaultShell: defaultShellCommand(),
    },
    isolation: {
      level: "restricted_process",
      verified: true,
      details: [
        "Per-job temp workspace for executions",
        "Project-scoped shell workspace (local persistent temp dir per project)",
        "No container/microVM isolation",
        "Shell commands run with BACKEND_MACHINE OS user permissions (trusted local use only)",
      ],
    },
    limits: {
      maxConcurrentJobs: null, // filled by caller
      maxOutputBytes: null,
      executionTimeoutMs: null,
    },
    process: { pid: process.pid, uptimeSec: Math.round(process.uptime()), memoryMb: { rss: bytesToMb(mem.rss), heapUsed: bytesToMb(mem.heapUsed) } },
  };
  cacheAt = now;
  return cache;
}

export function mergeCapabilitiesWithConfig(caps, config) {
  const shellEnabled = config.shellEnabled !== false;
  const shell = {
    ...(caps.shell || {}),
    enabled: shellEnabled,
    available: shellEnabled ? !!caps?.shell?.available : false,
    interactive: shellEnabled ? !!caps?.shell?.interactive : false,
    type: shellEnabled ? (caps?.shell?.type || "unknown") : "disabled",
    reason: !shellEnabled ? "Shell disabled by server configuration (SHELL_ENABLED=false)." : (caps?.shell?.reason || null),
    maxSessionsPerUser: config.shellMaxSessionsPerUser,
    idleTimeoutMs: config.shellIdleTimeoutMs,
  };
  return {
    ...caps,
    executor: {
      id: config.executorId,
      name: config.executorName,
      mode: config.executorMode,
      authRequired: !!config.executorAuthRequired,
      isolationLevel: caps?.isolation?.level || "restricted_process",
      previewRoutingConfigured: !!config.previewBaseUrl,
      trustedExecutionMode: !!config.trustedExecutionMode,
    },
    features: {
      ...(caps.features || {}),
      interactiveShell: !!shell.interactive && !!shell.enabled,
      shellAvailable: !!shell.available && !!shell.enabled,
    },
    shell,
    limits: {
      maxConcurrentJobs: config.maxConcurrentJobs,
      maxOutputBytes: config.maxOutputBytes,
      executionTimeoutMs: config.executionTimeoutMs,
      maxFileSizeBytes: config.maxFileSizeBytes,
      maxProjectFiles: config.maxProjectFiles,
      shellMaxSessionsPerUser: config.shellMaxSessionsPerUser,
      shellIdleTimeoutMs: config.shellIdleTimeoutMs,
    },
    preview: {
      publicRoutingConfigured: !!config.previewBaseUrl,
      baseUrlConfigured: !!config.previewBaseUrl,
      hostConfigured: !!config.previewHost,
      note: config.previewBaseUrl ? "Preview base URL configured; gateway/proxy must still route to this executor." : "No public preview routing configured for this executor.",
    },
  };
}
