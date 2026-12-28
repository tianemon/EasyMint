import { z } from "zod";
import { miBoToolSchema } from "../mibo-tool-schema";
import type { getDefineToolFn, ToolDefinition } from "../pi-sdk";

export type DefineTool = Awaited<ReturnType<typeof getDefineToolFn>>;

export function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} };
}
export function tool<T extends z.ZodObject>(
  name: string,
  label: string,
  description: string,
  schema: T,
  guard: () => void,
  execute: (input: z.output<T>, call: string) => unknown,
): ToolDefinition {
  // Keep UUID format and field semantics; the original schema still validates each call.
  const parameters = miBoToolSchema(schema);
  delete parameters.$schema;
  return {
    name,
    label,
    description,
    executionMode: "sequential",
    parameters: parameters as ToolDefinition["parameters"],
    async execute(call, raw, signal) {
      signal?.throwIfAborted();
      guard();
      return result(await execute(schema.parse(raw), call));
    },
  };
}

export const range = { offset: z.int().nonnegative().optional(), limit: z.int().positive().optional() };
export function page<T>(items: T[], { offset = 0, limit }: { offset?: number; limit?: number }) {
  const slice = items.slice(offset, limit === undefined ? undefined : offset + limit);
  const next = offset + slice.length;
  return { items: slice, total: items.length, nextOffset: next < items.length ? next : null };
}
