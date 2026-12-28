// Compact only MiBo's model-facing projection. Keep the original Zod parser
// and real business bounds, including filename patterns and row limits.
import { z } from "zod";

export function miBoToolSchema(schema: z.ZodObject, io: "input" | "output" = "input") {
  return z.toJSONSchema(schema, {
    target: "draft-7",
    io,
    override({ jsonSchema: field }) {
      if (field.format === "uuid") delete field.pattern;
      if (field.type === "integer" && field.maximum === Number.MAX_SAFE_INTEGER) delete field.maximum;
    },
  });
}
