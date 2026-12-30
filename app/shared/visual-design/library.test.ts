import { expect, it } from "vitest";
import catalog from "../../../resources/skills/ui-aesthetic/references/gallery.json";
import { STYLE_PRESETS } from "./presets";
it("keeps the on-demand skill and the interactive library aligned with all product presets", () => {
  const ids = catalog.map(item=>item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.slice().sort()).toEqual([...STYLE_PRESETS.map(p=>p.id),"summary","trend","breakdown","controls","catalog"].sort());
  for(const item of catalog) {
    expect(item.title).toHaveLength(2);
    expect(item.usage).toHaveLength(2);
    expect(item.groups.length).toBeGreaterThan(0);
    for(const group of item.groups) expect(["pages","apps","desktop","components","reports"]).toContain(group);
  }
  for(const id of ["porcelain","neumorphism"]) expect(catalog.find(item=>item.id===id)?.groups[0]).toBe("components");
});
