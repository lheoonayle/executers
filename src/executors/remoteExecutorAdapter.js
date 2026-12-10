async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

function headers(executor) {
  return {
    "Content-Type": "application/json",
    "Accept": "application/json",
    ...(executor.apiKey ? { "x-executor-key": executor.apiKey, "Authorization": `Bearer ${executor.apiKey}` } : {}),
  };
}

export async function submitRemoteJob({ executor, executionId, project, files, plan }) {
  const base = String(executor.baseUrl).replace(/\/$/, "");
  const res = await fetchWithTimeout(`${base}/api/executions`, {
    method: "POST",
    headers: headers(executor),
    body: JSON.stringify({
      jobId: executionId,
      project: { id: String(project._id), name: project.name, language: plan.language, entryPoint: plan.entryPoint },
      plan: { runtime: plan.runtime, runCommand: plan.runCommand, language: plan.language, entryPoint: plan.entryPoint },
      files,
    }),
  }, 15000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Remote executor rejected job (${res.status})`);
  return { jobId: data.jobId || data.executionId || executionId, status: data.status || "running", raw: data };
}

export async function getRemoteJobStatus({ executor, remoteJobId }) {
  const base = String(executor.baseUrl).replace(/\/$/, "");
  const res = await fetchWithTimeout(`${base}/api/executions/${encodeURIComponent(remoteJobId)}`, {
    method: "GET",
    headers: headers(executor),
  }, 10000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Remote status failed (${res.status})`);
  return { status: data.status, exitCode: data.exitCode, error: data.error, raw: data };
}

export async function getRemoteJobOutput({ executor, remoteJobId, afterSeq = 0 }) {
  const base = String(executor.baseUrl).replace(/\/$/, "");
  const res = await fetchWithTimeout(`${base}/api/executions/${encodeURIComponent(remoteJobId)}/output?afterSeq=${encodeURIComponent(String(afterSeq))}`, {
    method: "GET",
    headers: headers(executor),
  }, 10000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Remote output failed (${res.status})`);
  const items = Array.isArray(data.items) ? data.items : Array.isArray(data.logs) ? data.logs : [];
  return { items, raw: data };
}

export async function cancelRemoteJob({ executor, remoteJobId }) {
  const base = String(executor.baseUrl).replace(/\/$/, "");
  const res = await fetchWithTimeout(`${base}/api/executions/${encodeURIComponent(remoteJobId)}/cancel`, {
    method: "POST",
    headers: headers(executor),
    body: JSON.stringify({}),
  }, 10000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Remote cancel failed (${res.status})`);
  return data;
}
