import { z } from "zod";
import { badRequest } from "../utils/httpError.js";

export function validate(schema, source = "body") {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) return next(parsed.error);
    req[source] = parsed.data;
    return next();
  };
}

export const objectIdString = z.string().min(1);

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  cursor: z.string().optional(),
  q: z.string().trim().max(100).optional(),
});

export function ensureObjectId(id, name = "id") {
  if (typeof id !== "string" || !/^[a-fA-F0-9]{24}$/.test(id)) {
    throw badRequest(`Invalid ${name}`);
  }
  return id;
}
