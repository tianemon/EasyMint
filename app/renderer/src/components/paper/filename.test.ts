import { expect, it } from "vitest";
import { safeName } from "./common";

it("preserves long filenames and extensions without accepting path components", () => {
  const stem = "report-".repeat(26);
  expect(safeName(stem + ".pdf")).toBe(stem + ".pdf");
  expect(safeName(stem + ".html")).toBe(stem + ".html");
  expect(safeName("a/b\\file.csv")).toBe("a_b_file.csv");
  expect(safeName("..")).toBe("MiBo");
});
