import { WebSocketServer } from "ws";
import { getUserFromToken } from "../middleware/auth.js";
import { getDb } from "../config/db.js";
import { ObjectId } from "mongodb";
import { executionEvents, getExecutionLogs, getBufferedExecutionEvents } from "../services/execution.service.js";
import { config } from "../config/env.js";

function parseCookies(header = "") {
  const out = {};
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

async function canAccessExecution(userId, executionId) {
  if (!ObjectId.isValid(executionId)) return false;
  const db = getDb();
  const exec = await db.collection("executions").findOne({ _id: new ObjectId(executionId) }, { projection: { userId: 1 } });
  if (!exec) return false;
  return String(exec.userId) === String(userId);
}

export function attachTerminalGateway(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const match = url.pathname.match(/^\/ws\/terminal\/([a-fA-F0-9]{24})$/);
      if (!match) {
        // Not a terminal execution stream; let other upgrade handlers decide.
        return;
      }
      const executionId = match[1];
      const cookies = parseCookies(req.headers.cookie || "");
      const token = cookies[config.sessionCookieName] || url.searchParams.get("token");
      const auth = await getUserFromToken(token);
      if (!auth?.user) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      const allowed = await canAccessExecution(auth.user._id, executionId);
      if (!allowed) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = auth.user;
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
    // Subscribe first so live logs are never blocked by DB replay.
    executionEvents.on(`exec:${executionId}`, onEvent);

    // Replay in-memory events (works even if DB persistence is delayed/down).
    try {
      const buffered = getBufferedExecutionEvents(executionId);
      for (const evt of buffered) {
        if (ws.readyState !== ws.OPEN) break;
        ws.send(JSON.stringify(evt));
      }
    } catch {}

    // Then load persisted logs (best effort, non-fatal).
    try {
      const logs = await getExecutionLogs({ ownerId: ws.user._id.toString(), executionId, afterSeq: 0, limit: 2000 });
      for (const log of logs) {
        if (ws.readyState !== ws.OPEN) break;
        ws.send(JSON.stringify({ type: "log", stream: log.stream, chunk: log.chunk, seq: log.seq }));
      }
    } catch (e) {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "error", message: `Failed to load persisted logs: ${e.message}` }));
      }
    }

    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg?.type === "ping") ws.send(JSON.stringify({ type: "pong", t: Date.now() }));
      } catch {}
    });

    ws.on("close", () => {
      executionEvents.off(`exec:${executionId}`, onEvent);
    });
  });

  return wss;
}
