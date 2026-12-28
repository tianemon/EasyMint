import { expect, it } from "vitest";
import type { ToolDefinition } from "../pi-sdk";
import { projectDefinitions } from "./native";

it("keeps networking direct and preserves explicit exposure when shaping the project catalog", () => {
  const input = [
    { name:"web_search" }, { name:"web_fetch" }, { name:"ask_user" },
    { name:"generate_image" }, { name:"list_image_models" }, { name:"stop_agent" },
    { name:"generate_image",exposure:"hidden" }, { name:"plugin_example",exposure:"codemode" },
  ] as ToolDefinition[];
  const actual = projectDefinitions(input);
  expect(actual.map(t=>t.exposure??"direct")).toEqual([
    "direct","direct","model-only","deferred","deferred","model-only","hidden","codemode",
  ]);
  expect(input[2].exposure).toBeUndefined();
});
