import { detectLocalCapabilities, mergeCapabilitiesWithConfig } from "../services/capabilities.service.js";
import { config } from "../config/env.js";

export async function getRuntimeRegistry() {
  const caps = mergeCapabilitiesWithConfig(await detectLocalCapabilities(), config);
  const py = caps.commands?.python || null;
  const shell = caps.commands?.shell || null;
  const rt = caps.runtimes || {};

  const runtimes = [
    { id: "node", name: "Node.js", adapterImplemented: true, ...rt.node, languages: ["javascript","node","js","typescript","react","vue","vite","express","nextjs"], installCommand: caps.tools?.find(t=>t.name==="npm")?.verified ? "npm install" : null },
    { id: "python", name: "Python", adapterImplemented: true, ...rt.python, languages: ["python","py","flask","fastapi","django"], installCommand: py ? `${py} -m pip install -r requirements.txt` : null },
    { id: "java", name: "Java", adapterImplemented: true, ...rt.java, languages: ["java"] },
    { id: "c", name: "C (GCC)", adapterImplemented: true, ...rt.c, languages: ["c"] },
    { id: "cpp", name: "C++ (G++)", adapterImplemented: true, ...rt.cpp, languages: ["cpp","c++"] },
    { id: "go", name: "Go", adapterImplemented: true, ...rt.go, languages: ["go","golang"] },
    { id: "rust", name: "Rust", adapterImplemented: true, ...rt.rust, languages: ["rust"] },
    { id: "php", name: "PHP", adapterImplemented: true, ...rt.php, languages: ["php"] },
    { id: "ruby", name: "Ruby", adapterImplemented: true, ...rt.ruby, languages: ["ruby"] },
    { id: "bash", name: "Shell", adapterImplemented: true, ...rt.bash, languages: ["bash","shell","sh"] },
    { id: "static", name: "Static Web", adapterImplemented: true, installed: true, verified: true, status: "ready", versions: {}, requiredBinaries: [], supportedProjectTypes: ["html-css-js-static"], languages: ["html","css","static","json"], notes: ["Static files are servable only when a preview/static server is configured."] },
  ];

  return {
    checkedAt: caps.checkedAt,
    executorId: caps.executor?.id || config.executorId,
    executorName: caps.executor?.name || config.executorName,
    isolation: caps.isolation,
    features: caps.features,
    preview: caps.preview,
    runtimes,
    supportedRuntimes: runtimes.filter((r) => r.verified).map((r) => r.id),
    commands: { python: py, shell },
    capabilities: caps,
  };
}

export function normalizeRuntimeId(runtime = "") {
  const r = String(runtime || "").trim().toLowerCase();
  if (["js", "javascript", "nodejs", "node"].includes(r)) return "node";
  if (["py", "python"].includes(r)) return "python";
  if (["c++", "cpp"].includes(r)) return "cpp";
  if (["golang", "go"].includes(r)) return "go";
  if (["sh", "shell", "bash"].includes(r)) return "bash";
  if (["static", "html", "css"].includes(r)) return "static";
  return r || "node";
}

export async function resolveRunSpec({ plan, caps }) {
  const runtime = normalizeRuntimeId(plan?.runtime || plan?.language);
  const entry = plan?.entryPoint || "";
  const runCommand = String(plan?.runCommand || "").trim();
  const nodeCmd = caps?.commands?.node || process.execPath || "node";
  const python = caps?.commands?.python || "python";
  const shell = caps?.commands?.shell || "bash";

  // Trusted explicit command from project/template config.
  if (runCommand) {
    if (process.platform === "win32") return { runtime, cmd: "cmd.exe", args: ["/d", "/s", "/c", runCommand], shellMode: true, commandLabel: runCommand };
    return { runtime, cmd: shell, args: ["-lc", runCommand], shellMode: true, commandLabel: runCommand };
  }

  switch (runtime) {
    case "node":
      if (entry) return { runtime, cmd: nodeCmd, args: [entry], shellMode: false, commandLabel: `node ${entry}` };
      return null;
    case "python":
      if (entry) return { runtime, cmd: python, args: [entry], shellMode: false, commandLabel: `${python} ${entry}` };
      return null;
    case "java":
      if (entry) return { runtime, cmd: shell, args: ["-lc", `javac "${entry}" && java "${entry.replace(/\.java$/,'')}"`], shellMode: true, commandLabel: `javac ${entry} && java ...` };
      return null;
    case "c":
      if (entry) return { runtime, cmd: shell, args: ["-lc", `gcc "${entry}" -O2 -o /tmp/coderx_main && /tmp/coderx_main`], shellMode: true, commandLabel: `gcc ${entry} && ./main` };
      return null;
    case "cpp":
      if (entry) return { runtime, cmd: shell, args: ["-lc", `g++ "${entry}" -O2 -std=c++17 -o /tmp/coderx_main && /tmp/coderx_main`], shellMode: true, commandLabel: `g++ ${entry} && ./main` };
      return null;
    case "go":
      if (entry) return { runtime, cmd: "go", args: ["run", entry], shellMode: false, commandLabel: `go run ${entry}` };
      return null;
    case "rust":
      if (entry) return { runtime, cmd: shell, args: ["-lc", `rustc "${entry}" -O -o /tmp/coderx_main && /tmp/coderx_main`], shellMode: true, commandLabel: `rustc ${entry} && ./main` };
      return null;
    case "php":
      if (entry) return { runtime, cmd: "php", args: [entry], shellMode: false, commandLabel: `php ${entry}` };
      return null;
    case "ruby":
      if (entry) return { runtime, cmd: "ruby", args: [entry], shellMode: false, commandLabel: `ruby ${entry}` };
      return null;
    case "bash":
      if (entry) return { runtime, cmd: shell, args: [entry], shellMode: false, commandLabel: `${shell} ${entry}` };
      return null;
    case "static":
      return null;
    default:
      return entry ? { runtime, cmd: shell, args: ["-lc", `${runtime} ${JSON.stringify(entry)}`], shellMode: true, commandLabel: `${runtime} ${entry}` } : null;
  }
}
