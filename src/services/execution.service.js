import { EventEmitter } from "events";
import { ObjectId } from "mongodb";
import { getDb } from "../config/db.js";
import { badRequest, notFound, forbidden } from "../utils/httpError.js";
import { config } from "../config/env.js";
import { getProjectDoc } from "./project.service.js";
import { getProjectFilesForExecution } from "./file.service.js";
import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "./capabilities.service.js";
import { getTemplateById } from "../templates/templates.js";
import { runLocalJob, stopLocalJob, getLocalJobRuntime } from "../execution/executionManager.js";
import { selectExecutorForJob, getExecutorByIdInternal } from "./executorRegistry.service.js";
import { submitRemoteJob, cancelRemoteJob, getRemoteJobStatus, getRemoteJobOutput } from "../executors/remoteExecutorAdapter.js";
import { resolveRunSpec } from "../runtimes/index.js";

export const executionEvents = new EventEmitter();
executionEvents.setMaxListeners(1000);

const seqByExec = new Map();
const logWriteQueues = new Map();
const eventBuffer = new Map(); // executionId -> recent events for WS replay

function nextSeq(executionId) {
  const key = String(executionId);
  const n = (seqByExec.get(key) || 0) + 1;
  seqByExec.set(key, n);
  return n;
}

function bufferEvent(executionId, event) {
  const key = String(executionId);
  const arr = eventBuffer.get(key) || [];
  arr.push(event);
  if (arr.length > 4000) arr.splice(0, arr.length - 4000);
  eventBuffer.set(key, arr);
}

export function getBufferedExecutionEvents(executionId) {
  return eventBuffer.get(String(executionId)) || [];
}

function oid(id, name = "id") {
  if (!ObjectId.isValid(id)) throw badRequest(`Invalid ${name}`);
  return new ObjectId(id);
}

function sanitizeExecution(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    projectId: String(doc.projectId),
    userId: String(doc.userId),
    executorId: doc.executorId ? String(doc.executorId) : null,
    executorName: doc.executorName || null,
    status: doc.status,
    command: doc.command || "",
    language: doc.language || "",
    entryPoint: doc.entryPoint || "",
    startTime: doc.startTime || null,
    finishTime: doc.finishTime || null,
    exitCode: doc.exitCode ?? null,
    error: doc.error || null,
    outputSize: doc.outputSize || 0,
    preview: doc.preview || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function emitExecutionEvent(executionId, event) {
  const payload = { executionId: String(executionId), ...event };
  bufferEvent(executionId, payload);
  executionEvents.emit(`exec:${executionId}`, payload);
}

async function persistLog(executionId, stream, chunk, seq) {
  const db = getDb();
  const _id = typeof executionId === "string" ? oid(executionId, "executionId") : executionId;
  const text = String(chunk ?? "");
  await db.collection("executionLogs").insertOne({
    executionId: _id,
    seq,
    stream,
    chunk: text.slice(0, config.maxOutputBytes),
    createdAt: new Date(),
  });
  await db.collection("executions").updateOne({ _id }, { $inc: { outputSize: text.length }, $set: { updatedAt: new Date() } });
}

export async function appendExecutionLog(executionId, stream, chunk) {
  const text = String(chunk ?? "");
  if (!text) return;
  const key = String(executionId);
  const seq = nextSeq(key);
  emitExecutionEvent(key, { type: "log", stream, chunk: text, seq });
  const prev = logWriteQueues.get(key) || Promise.resolve();
  const next = prev
    .then(() => persistLog(key, stream, text, seq))
    .catch((err) => console.error("[execution log persist]", err.message));
  logWriteQueues.set(key, next);
}

export async function updateExecution(executionId, patch) {
  const db = getDb();
  const _id = typeof executionId === "string" ? oid(executionId, "executionId") : executionId;
  await db.collection("executions").updateOne({ _id }, { $set: { ...patch, updatedAt: new Date() } });
  const doc = await db.collection("executions").findOne({ _id });
  emitExecutionEvent(_id.toString(), { type: "status", execution: sanitizeExecution(doc) });
  return doc;
}

export async function getExecution({ ownerId, executionId }) {
  const db = getDb();
  const doc = await db.collection("executions").findOne({ _id: oid(executionId, "executionId") });
  if (!doc) throw notFound("Execution not found");
  if (String(doc.userId) !== String(ownerId)) throw forbidden("Access denied");
  return sanitizeExecution(doc);
}

export async function listExecutions({ ownerId, projectId, limit = 20 }) {
  const db = getDb();
  const filter = { userId: oid(ownerId, "ownerId") };
  if (projectId) filter.projectId = oid(projectId, "projectId");
  const docs = await db.collection("executions").find(filter).sort({ createdAt: -1 }).limit(Math.min(100, Math.max(1, Number(limit) || 20))).toArray();
  return docs.map(sanitizeExecution);
}

export async function getExecutionLogs({ ownerId, executionId, afterSeq = 0, limit = 500 }) {
  const db = getDb();
  const exec = await db.collection("executions").findOne({ _id: oid(executionId, "executionId") });
  if (!exec) throw notFound("Execution not found");
  if (String(exec.userId) !== String(ownerId)) throw forbidden("Access denied");
  const logs = await db.collection("executionLogs")
    .find({ executionId: exec._id, seq: { $gt: Number(afterSeq) || 0 } })
    .sort({ seq: 1 })
    .limit(Math.min(1000, Math.max(1, Number(limit) || 500)))
    .toArray();
  const maxSeq = logs.reduce((m, l) => Math.max(m, Number(l.seq) || 0), 0);
  const key = String(exec._id);
  if (maxSeq > (seqByExec.get(key) || 0)) seqByExec.set(key, maxSeq);
  return logs.map((l) => ({ seq: l.seq, stream: l.stream, chunk: l.chunk, createdAt: l.createdAt }));
}

function resolveRunPlan(project) {
  const template = getTemplateById(project.templateId);
  const runCommand = project.runConfiguration?.runCommand || template?.runCommand || "";
  const runtime = project.runConfiguration?.runtime || template?.runtime || "node";
  const language = project.language || template?.language || "javascript";
  const entryPoint = project.entryPoint || template?.entryPoint || "";
  return { runCommand, runtime, language, entryPoint, template };
}

function runtimeReady(caps, runtime) {
  const rt = caps?.runtimes?.[runtime];
  if (rt) return !!rt.verified;
  if (runtime === "node" && !!process.version) return true; // backend itself runs on Node
  return !!caps?.supports?.[runtime];
}

export async function createExecution({ ownerId, projectId }) {
  const db = getDb();
  const project = await getProjectDoc({ ownerId, projectId });
  const plan = resolveRunPlan(project);
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities().catch(() => ({ supports: {}, runtimes: {} })), config);
  const spec = await resolveRunSpec({ plan, caps });
  if (!spec && !plan.runCommand && !plan.entryPoint) {
    throw badRequest(`This project type (${plan.runtime || "unknown"}) is not runnable with the current configuration. Set a valid entry point or run command.`);
  }

  const now = new Date();
  const execDoc = {
    projectId: project._id,
    userId: oid(ownerId, "ownerId"),
    executorId: null,
    executorName: null,
    status: "queued",
    command: plan.runCommand || (spec?.commandLabel) || `${plan.runtime} ${plan.entryPoint}`.trim(),
    language: plan.language,
    runtime: plan.runtime,
    entryPoint: plan.entryPoint,
    startTime: null,
    finishTime: null,
    exitCode: null,
    error: null,
    outputSize: 0,
    preview: null,
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection("executions").insertOne(execDoc);
  const executionId = result.insertedId;

  setTimeout(() => {
    startExecutionDispatch({ executionId, ownerId, projectId: String(project._id), plan }).catch(async (err) => {
      console.error("[execution dispatch]", err);
      try {
        await updateExecution(executionId, { status: "failed", error: err.message || "Execution dispatch failed", finishTime: new Date() });
        await appendExecutionLog(executionId, "system", `[CoderX] ${err.message || "Execution dispatch failed"}\n`);
      } catch {}
    });
  }, 0);

  return sanitizeExecution({ ...execDoc, _id: executionId });
}

async function startExecutionDispatch({ executionId, ownerId, projectId, plan }) {
  await appendExecutionLog(executionId, "system", `[CoderX] Execution queued (${executionId.toString()})\n`);

  const { project, files } = await getProjectFilesForExecution({ ownerId, projectId });
  if (!files.length) {
    await updateExecution(executionId, { status: "failed", error: "Project has no files to run. Create an entry file first.", finishTime: new Date() });
    await appendExecutionLog(executionId, "system", "[CoderX] Project has no files to run. Create an entry file first.\n");
    return;
  }

  let caps = null;
  try { caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config); } catch {}

  let selection;
  try {
    selection = await selectExecutorForJob({ runtime: plan.runtime, language: plan.language, needsLocal: false, caps });
  } catch (e) {
    await updateExecution(executionId, { status: "failed", error: e.message, finishTime: new Date() });
    await appendExecutionLog(executionId, "system", `[CoderX] ${e.message}\n`);
    return;
  }

  if (!selection.executor) {
    const msg = selection.reason || "No compatible executor is available right now.";
    await updateExecution(executionId, { status: "failed", error: msg, finishTime: new Date() });
    await appendExecutionLog(executionId, "system", `[CoderX] ${msg}\n`);
    return;
  }

  const executor = selection.executor;
  await updateExecution(executionId, { executorId: executor._id ? String(executor._id) : "local", executorName: executor.name || "Local Executor", status: "starting" });
  await appendExecutionLog(executionId, "system", `[CoderX] Selected executor: ${executor.name || "Local Executor"}\n`);

  try {
    if (executor.type === "remote") {
      await dispatchRemoteExecution({ executionId, executor, project, files, plan });
    } else {
      await dispatchLocalExecution({ executionId, executor, project, files, plan, caps });
    }
  } catch (e) {
    await updateExecution(executionId, { status: "failed", error: e.message, finishTime: new Date() });
    await appendExecutionLog(executionId, "system", `[CoderX] Failed to start: ${e.message}\n`);
  }
}

async function dispatchLocalExecution({ executionId, project, files, plan, caps: capsHint = null }) {
  const caps = capsHint || mergeCapabilitiesWithConfig(await detectLocalCapabilities(true), config);
  const spec = await resolveRunSpec({ plan, caps });
  if (!spec) {
    throw badRequest(`No runnable command could be resolved for runtime "${plan.runtime}". Set a run command or entry point.`);
  }
  const need = spec.runtime;
  if (need !== "static" && !runtimeReady(caps, need)) {
    // Node should always be runnable on a Node-hosted BACKEND_MACHINE.
    if (!(need === "node" && process.version)) {
      throw badRequest(`Runtime "${need}" is not available on the local executor (not installed/verified). Add a remote executor that supports it or install the toolchain.`);
    }
  }

  await updateExecution(executionId, { status: "running", startTime: new Date() });
  await appendExecutionLog(executionId, "system", `[CoderX] Starting ${spec.commandLabel || plan.runCommand || plan.entryPoint || "program"}\n`);

  runLocalJob({
    executionId: String(executionId),
    projectId: String(project._id),
    files,
    command: spec.cmd,
    args: spec.args,
    shellMode: !!spec.shellMode,
    timeoutMs: config.executionTimeoutMs,
    onData: async (stream, chunk) => { await appendExecutionLog(executionId, stream, chunk); },
    onExit: async ({ code, signal, timedOut, stopped, error }) => {
      const finishTime = new Date();
      if (timedOut) {
        await updateExecution(executionId, { status: "timeout", exitCode: code ?? null, finishTime, error: `Execution timed out after ${config.executionTimeoutMs}ms` });
        await appendExecutionLog(executionId, "system", `\n[CoderX] Execution timed out after ${config.executionTimeoutMs}ms\n`);
      } else if (stopped) {
        await updateExecution(executionId, { status: "stopped", exitCode: code ?? null, finishTime, error: null });
        await appendExecutionLog(executionId, "system", `\n[CoderX] Execution stopped by user\n`);
      } else if (error) {
        await updateExecution(executionId, { status: "failed", exitCode: code ?? null, finishTime, error });
        await appendExecutionLog(executionId, "system", `\n[CoderX] Execution failed: ${error}\n`);
      } else if (code === 0) {
        await updateExecution(executionId, { status: "success", exitCode: 0, finishTime, error: null });
        await appendExecutionLog(executionId, "system", `\n[CoderX] Process exited with code 0\n`);
      } else {
        await updateExecution(executionId, { status: "failed", exitCode: code ?? null, finishTime, error: `Process exited with code ${code}` });
        await appendExecutionLog(executionId, "system", `\n[CoderX] Process exited with code ${code}${signal ? ` (signal ${signal})` : ""}\n`);
      }
    },
  }).catch(async (err) => {
    await updateExecution(executionId, { status: "failed", error: err.message, finishTime: new Date() });
    await appendExecutionLog(executionId, "system", `[CoderX] ${err.message}\n`);
  });
}

async function dispatchRemoteExecution({ executionId, executor, project, files, plan }) {
  await updateExecution(executionId, { status: "running", startTime: new Date() });
  await appendExecutionLog(executionId, "system", `[CoderX] Submitting job to remote executor ${executor.name}\n`);
  const remote = await submitRemoteJob({ executor, executionId: String(executionId), project, files, plan });
  await updateExecution(executionId, { remoteJobId: remote.jobId || remote.execution?.id || String(executionId), status: remote.status || remote.execution?.status || "running" });
  await appendExecutionLog(executionId, "system", `[CoderX] Remote job accepted${remote.jobId ? ` (${remote.jobId})` : ""}\n`);
  pollRemoteExecution({ executionId: String(executionId), executor, remoteJobId: remote.jobId || remote.execution?.id || String(executionId) }).catch(async (err) => {
    await updateExecution(executionId, { status: "failed", error: err.message, finishTime: new Date() });
    await appendExecutionLog(executionId, "system", `[CoderX] Remote execution error: ${err.message}\n`);
  });
}

async function pollRemoteExecution({ executionId, executor, remoteJobId }) {
  let lastSeq = 0;
  for (let i = 0; i < 1200; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const db = getDb();
    const current = await db.collection("executions").findOne({ _id: oid(executionId) });
    if (!current) return;
    if (["success", "failed", "stopped", "timeout", "cancelled"].includes(current.status)) return;
    try {
      const out = await getRemoteJobOutput({ executor, remoteJobId, afterSeq: lastSeq });
      for (const item of out.items || []) {
        await appendExecutionLog(executionId, item.stream || "stdout", item.chunk || "");
        lastSeq = Math.max(lastSeq, Number(item.seq || 0));
      }
      const status = await getRemoteJobStatus({ executor, remoteJobId });
      if (status.status && status.status !== current.status) {
        const patch = { status: status.status };
        if (status.exitCode !== undefined) patch.exitCode = status.exitCode;
        if (["success", "failed", "stopped", "timeout", "cancelled"].includes(status.status)) patch.finishTime = new Date();
        if (status.error) patch.error = status.error;
        await updateExecution(executionId, patch);
        if (["success", "failed", "stopped", "timeout", "cancelled"].includes(status.status)) {
          await appendExecutionLog(executionId, "system", `\n[CoderX] Remote execution finished with status: ${status.status}\n`);
          return;
        }
      }
    } catch (e) {
      await appendExecutionLog(executionId, "system", `[CoderX] Polling warning: ${e.message}\n`);
    }
  }
  await updateExecution(executionId, { status: "failed", error: "Remote execution polling timed out", finishTime: new Date() });
}

export async function cancelExecution({ ownerId, executionId }) {
  const db = getDb();
  const exec = await db.collection("executions").findOne({ _id: oid(executionId, "executionId") });
  if (!exec) throw notFound("Execution not found");
  if (String(exec.userId) !== String(ownerId)) throw forbidden("Access denied");
  if (["success", "failed", "stopped", "timeout", "cancelled"].includes(exec.status)) {
    return sanitizeExecution(exec);
  }

  await appendExecutionLog(exec._id, "system", "[CoderX] Stop requested...\n");

  const local = getLocalJobRuntime(String(exec._id));
  if (local) {
    stopLocalJob(String(exec._id));
    await updateExecution(exec._id, { status: "stopping", error: null });
    return sanitizeExecution(await db.collection("executions").findOne({ _id: exec._id }));
  }

  if (exec.executorId && exec.remoteJobId) {
    const executor = await getExecutorByIdInternal(exec.executorId);
    if (executor && executor.type === "remote") {
      try {
        await cancelRemoteJob({ executor, remoteJobId: exec.remoteJobId });
        await updateExecution(exec._id, { status: "stopping", error: null });
      } catch (e) {
        await appendExecutionLog(exec._id, "system", `[CoderX] Remote cancel warning: ${e.message}\n`);
      }
    }
  }

  await updateExecution(exec._id, { status: "cancelled", finishTime: new Date(), error: null });
  return sanitizeExecution(await db.collection("executions").findOne({ _id: exec._id }));
}

export async function recoverStaleExecutions() {
  const db = getDb();
  const stale = await db.collection("executions").find({ status: { $in: ["queued", "starting", "running", "stopping"] } }).toArray();
  for (const exec of stale) {
    await db.collection("executions").updateOne({ _id: exec._id }, { $set: { status: "failed", error: "Execution interrupted by server restart", finishTime: new Date(), updatedAt: new Date() } });
    await db.collection("executionLogs").insertOne({ executionId: exec._id, seq: 999999, stream: "system", chunk: "[CoderX] Execution interrupted by server restart\n", createdAt: new Date() }).catch(() => {});
  }
  if (stale.length) console.log(`[recoverStaleExecutions] marked ${stale.length} stale execution(s) as failed`);
}
