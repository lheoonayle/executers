import { WebSocketServer } from "ws";
import { getUserFromToken } from "../middleware/auth.js";
import { config } from "../config/env.js";
import { getShellSessionInternal, writeShellInput, resizeShellSession, interruptShellSession, closeShellSession } from "../services/shellSession.service.js";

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

export function attachShellGateway(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const match = url.pathname.match(/^\/ws\/shell\/([^/]+)$/);
      if (!match) return; // not ours
      const sessionId = decodeURIComponent(match[1]);
      const cookies = parseCookies(req.headers.cookie || "");
      const token = cookies[config.sessionCookieName] || url.searchParams.get("token");
      const auth = await getUserFromToken(token);
      if (!auth?.user) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      const session = getShellSessionInternal(sessionId);
      if (!session) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      if (String(session.userId) !== String(auth.user._id)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.user = auth.user;
        ws.shellSessionId = sessionId;
        wss.emit("connection", ws, req);
      });
    } catch {
      try { socket.destroy(); } catch {}
    }
  });

  wss.on("connection", async (ws) => {
    const sessionId = ws.shellSessionId;
    const session = getShellSessionInternal(sessionId);
    if (!session) {
      try { ws.send(JSON.stringify({ type: "error", message: "Shell session not found" })); } catch {}
      ws.close();
      return;
    }

    ws.send(JSON.stringify({ type: "ready", sessionId, shellType: session.shellType, cwd: session.cwd, status: session.status }));
    if (session.outputBuffer) {
      // replay buffered output for reconnect
      ws.send(JSON.stringify({ type: "output", data: session.outputBuffer, replay: true }));
    }
    ws.send(JSON.stringify({ type: "status", status: session.status, shellType: session.shellType, cwd: session.cwd }));

    const onEvent = (event) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(JSON.stringify(event));
    };
    session.emitter.on("event", onEvent);

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      try {
        if (msg?.type === "input" && typeof msg.data === "string") {
          writeShellInput({ ownerId: ws.user._id.toString(), sessionId, data: msg.data });
        } else if (msg?.type === "resize") {
          resizeShellSession({ ownerId: ws.user._id.toString(), sessionId, cols: msg.cols, rows: msg.rows });
        } else if (msg?.type === "interrupt") {
          interruptShellSession({ ownerId: ws.user._id.toString(), sessionId });
        } else if (msg?.type === "close") {
          closeShellSession(sessionId, "client-close");
        } else if (msg?.type === "ping") {
          ws.send(JSON.stringify({ type: "pong", t: Date.now() }));
        }
      } catch (e) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "error", message: e?.message || "Shell command failed" }));
      }
    });

    ws.on("close", () => {
      session.emitter.off("event", onEvent);
      // keep session alive (reconnectable) unless already exited; idle timer handles cleanup
    });
  });

  return wss;
}
