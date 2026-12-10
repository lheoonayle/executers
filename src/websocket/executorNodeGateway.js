import { WebSocketServer } from "ws";
import { nodeExecutionEvents, getNodeExecutionLogs } from "../executor-node/nodeExecutionService.js";
import { config } from "../config/env.js";
import { isExecutorRequestAuthorized } from "../security/executorAuth.js";

export function attachExecutorNodeGateway(server) {
  if (!config.isExecutorNodeMode) return null;
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const match = url.pathname.match(/^\/ws\/executions\/([^/]+)$/);
      if (!match) return; // let other handlers decide
      const auth = isExecutorRequestAuthorized(req);
      if (!auth.ok) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      const executionId = decodeURIComponent(match[1]);
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.executionId = executionId;
        wss.emit("connection", ws, req);
      });
    } catch {
      try { socket.destroy(); } catch {}
    }
  });

  wss.on("connection", async (ws) => {
    const executionId = ws.executionId;
    ws.send(JSON.stringify({ type: "ready", executionId }));
    const onEvent = (event) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(JSON.stringify(event));
    };
    nodeExecutionEvents.on(`exec:${executionId}`, onEvent);
    try {
      const logs = getNodeExecutionLogs(executionId, 0, 2000);
      for (const l of logs) ws.send(JSON.stringify({ type: "log", stream: l.stream, chunk: l.chunk, seq: l.seq }));
    } catch {}
    ws.on("close", () => nodeExecutionEvents.off(`exec:${executionId}`, onEvent));
  });

  return wss;
}
