import { ZodError } from "zod";
import { HttpError } from "../utils/httpError.js";
import { config } from "../config/env.js";

export function notFoundHandler(req, res) {
  res.status(404).json({ error: "Not found", path: req.originalUrl });
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details });
  }
  const status = err.status || 500;
  const message = status >= 500 && config.isProd ? "Internal server error" : (err.message || "Internal server error");
  if (status >= 500) console.error("[error]", err);
  return res.status(status).json({ error: message });
}
