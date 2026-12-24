import type { ZodType } from "zod";
import { AppError } from "../middleware/errorHandler.js";

export function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues
      .map((issue) => (issue.path.length > 0 ? issue.path.join(".") : "input"))
      .filter((v, idx, arr) => arr.indexOf(v) === idx)
      .join(", ");
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `Invalid request data${fields ? ` (${fields})` : ""}.`,
    );
  }
  return result.data;
}
