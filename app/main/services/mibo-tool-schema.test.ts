import { expect, it } from "vitest";
import { z } from "zod";
import { miBoToolSchema } from "./mibo-tool-schema";

it("omits generated UUID patterns and safe-integer ceilings only from the model-facing schema", () => {
  const input = z.strictObject({
    fileId: z.uuid(),
    offset: z.int().nonnegative().optional(),
    limit: z.int().min(1).max(50).default(10),
    filename: z.string().regex(/\.xlsx$/),
  });
  const before = z.toJSONSchema(input, { target: "draft-7", io: "input" });
  const expected = JSON.parse(JSON.stringify(before));
  expect(expected.properties.fileId.pattern).toBeTruthy();
  delete expected.properties.fileId.pattern;
  delete expected.properties.offset.maximum;
  expect(miBoToolSchema(input)).toEqual(expected);
  expect(z.toJSONSchema(input, { target: "draft-7", io: "input" })).toEqual(before);
  const valid = { fileId: "e979108c-b906-453a-9bd4-d22b2239f694", filename: "清单.xlsx" };
  expect(input.parse(valid).limit).toBe(10);
  for (const patch of [{ fileId: "invalid" }, { limit: 51 }, { offset: 2 ** 53 }, { filename: "x.txt" }])
    expect(input.safeParse({ ...valid, ...patch }).success).toBe(false);
});
