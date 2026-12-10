import { EventEmitter } from "events";
import { nanoid } from "nanoid";
import { config } from "../config/env.js";
import { badRequest, notFound } from "../utils/httpError.js";
import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "../services/capabilities.service.js";
import { resolveRunSpec, normalizeRuntimeId, getRuntimeRegistry } from "../runtimes/index.js";
import { runLocalJob, stopLocalJob, getLocalJobRuntime } from "../execution/executionManager.js";

const executions = new Map(); // id -> execution
const logsById = new Map(); // id -> [{seq,stream,chunk,ts}]
export const nodeExecutionEvents = new EventEmitter();
nodeExecutionEvents.setMaxListeners(1000);

function nowIso() { return new Date().toISOString(); }
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

function sanitizeExecution(ex) {
  if (!ex) return null;
  return {
    id: ex.id,
    jobId: ex.id,
    status: ex.status,
    runtime: ex.runtime,
    language: ex.language,
    command: ex.command || "",
    entryPoint: ex.entryPoint || "",
    startTime: ex.startTime || null,
    finishTime: ex.finishTime || null,
    exitCode: ex.exitCode ?? null,
    error: ex.error || null,
    outputSize: ex.outputSize || 0,
    preview: ex.preview || null,
    createdAt: ex.createdAt,
    updatedAt: ex.updatedAt,
    executor: { id: config.executorId, name: config.executorName, mode: "executor-node" },
  };
}

function emit(id, event) {
  nodeExecutionEvents.emit(`exec:${id}`, { executionId: id, ...event });
}

function pushLog(id, stream, chunk) {
  const arr = logsById.get(id) || [];
  const seq = (arr[arr.length - 1]?.seq || 0) + 1;
  const item = { seq, stream, chunk: String(chunk ?? ""), ts: Date.now() };
  arr.push(item);
  if (arr.length > 4000) arr.splice(0, arr.length - 4000);
  logsById.set(id, arr);
  const ex = executions.get(id);
  if (ex) { ex.outputSize = (ex.outputSize || 0) + Buffer.byteLength(item.chunk, "utf8"); ex.updatedAt = nowIso(); }
  emit(id, { type: "log", stream, chunk: item.chunk, seq });
}

function setStatus(id, patch) {
  const ex = executions.get(id);
  if (!ex) return null;
  Object.assign(ex, patch, { updatedAt: nowIso() });
  executions.set(id, ex);
  emit(id, { type: "status", execution: sanitizeExecution(ex) });
  return ex;
}

export function getNodeExecution(id) {
  const ex = executions.get(id);
  if (!ex) throw notFound("Execution not found");
  return sanitizeExecution(ex);
}

export function getNodeExecutionLogs(id, afterSeq = 0, limit = 500) {
  if (!executions.has(id)) throw notFound("Execution not found");
  const arr = logsById.get(id) || [];
  return arr.filter((l) => l.seq > Number(afterSeq || 0)).slice(0, clamp(Number(limit) || 500, 1, 2000));
}

function normalizeFiles(files) {
  if (!Array.isArray(files)) return [];
  return files.map((f) => ({ path: String(f.path || "").replace(/\\/g, "/").replace(/^\/+/, ""), content: String(f.content ?? "") }))
    .filter((f) => f.path && !f.path.includes(".."));
}

function resolvePlan(payload) {
  const plan = payload.plan || {};
  const project = payload.project || {};
  return {
    runtime: normalizeRuntimeId(plan.runtime || project.runtime || project.language || "node"),
    language: String(plan.language || project.language || plan.runtime || "javascript").toLowerCase(),
    entryPoint: String(plan.entryPoint || project.entryPoint || ""),
    runCommand: String(plan.runCommand || plan.command || ""),
  };
}

function hasRuntime(caps, runtime) {
  const rt = caps?.runtimes?.[runtime];
  if (rt) return !!rt.verified;
  return !!caps?.supports?.[runtime];
}

export async function createNodeExecution(payload = {}) {
  const files = normalizeFiles(payload.files);
  if (!files.length) throw badRequest("No project files provided");

  const id = String(payload.jobId || payload.executionId || nanoid(16));
  if (executions.has(id)) return getNodeExecution(id);

  const plan = resolvePlan(payload);
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  const spec = await resolveRunSpec({ plan, caps });
  if (!spec) {
    throw badRequest(`Runtime "${plan.runtime}" is not runnable on this executor with current config/tools. Set a valid run command or install runtime.`);
  }
  if (!hasRuntime(caps, plan.runtime) && plan.runtime !== "static") {
    const rt = caps?.runtimes?.[plan.runtime];
    const reason = rt?.status ? ` (${rt.status})` : "";
    throw badRequest(`Runtime "${plan.runtime}" is not available on this executor${reason}.`);
  }

  const ex = {
    id,
    status: "queued",
    runtime: plan.runtime,
    language: plan.language,
    entryPoint: plan.entryPoint,
    command: spec.commandLabel || plan.runCommand || `${plan.runtime} ${plan.entryPoint}`.trim(),
    startTime: null,
    finishTime: null,
    exitCode: null,
    error: null,
    outputSize: 0,
    preview: {
      status: "not_available",
      publicRoutingConfigured: !!config.previewBaseUrl,
      detectedPort: null,
      url: null,
      note: config.previewBaseUrl
        ? "Preview gateway integration is not implemented in this executor node."
        : "Application process may start, but public preview routing is not configured for this executor.",
    },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  executions.set(id, ex);
  logsById.set(id, []);
  emit(id, { type: "status", execution: sanitizeExecution(ex) });
  pushLog(id, "system", `[executor] Job accepted (${id})\n`);

  setTimeout(() => {
    void (async () => {
      try {
        setStatus(id, { status: "running", startTime: nowIso() });
        pushLog(id, "system", `[executor] Starting: ${ex.command}\n`);
        await runLocalJob({
          executionId: id,
          files,
          command: spec.cmd,
          args: spec.args,
          shellMode: !!spec.shellMode,
          timeoutMs: config.executionTimeoutMs,
          onData: async (stream, chunk) => { pushLog(id, stream, chunk); },
          onExit: async ({ code, signal, timedOut, stopped, error }) => {
            const finishTime = nowIso();
            if (timedOut) {
              setStatus(id, { status: "timeout", finishTime, exitCode: code ?? null, error: `Execution timed out after ${config.executionTimeoutMs}ms` });
              pushLog(id, "system", `\n[executor] Timed out after ${config.executionTimeoutMs}ms\n`);
            } else if (stopped) {
              setStatus(id, { status: "cancelled", finishTime, exitCode: code ?? null, error: null });
              pushLog(id, "system", `\n[executor] Stopped by user\n`);
            } else if (error) {
              setStatus(id, { status: "failed", finishTime, exitCode: code ?? null, error });
              pushLog(id, "system", `\n[executor] Failed: ${error}\n`);
            } else if (code === 0) {
              setStatus(id, { status: "success", finishTime, exitCode: 0, error: null });
              pushLog(id, "system", `\n[executor] Exited with code 0\n`);
            } else {
              setStatus(id, { status: "failed", finishTime, exitCode: code ?? null, error: `Process exited with code ${code}` });
              pushLog(id, "system", `\n[executor] Exited with code ${code}${signal ? ` (signal ${signal})` : ""}\n`);
            }
          },
        });
      } catch (err) {
        setStatus(id, { status: "failed", finishTime: nowIso(), error: err?.message || "Execution failed" });
        pushLog(id, "system", `[executor] ${err?.message || "Execution failed"}\n`);
      }
    })();
  }, 0);

  return sanitizeExecution(ex);
}

export function cancelNodeExecution(id) {
  const ex = executions.get(id);
  if (!ex) throw notFound("Execution not found");
  if (["success", "failed", "timeout", "cancelled", "stopped"].includes(ex.status)) return sanitizeExecution(ex);
  const local = getLocalJobRuntime(String(id));
  if (local) {
    stopLocalJob(String(id));
    setStatus(id, { status: "stopping" });
  } else {
    setStatus(id, { status: "cancelled", finishTime: nowIso() });
  }
  return sanitizeExecution(executions.get(id));
}

export async function getNodeCapabilities() {
  const registry = await getRuntimeRegistry();
  return registry.capabilities;
}
