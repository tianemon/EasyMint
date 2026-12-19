import { expect, it } from "vitest";
import { memoryPassages } from "../../../shared/memory-passages";
import { experienceEdit, ordinaryBotEdit, readNotes, standingNotes } from "./bot-notes";
import { applyMemoryEdits } from "./markdown";

const recallExperiences = (bot:string,query:string|undefined,limit:number,experience:"lesson"|"moment") =>
  readNotes({bot},{query,experience,offset:0},limit).content;

function add(document: string, kind: "lesson" | "moment", text: string, cues?: string) {
  const edit = experienceEdit(document, kind, text, cues);
  return edit ? applyMemoryEdits(document, [edit]) : document;
}

it("keeps the user's Markdown intact, ignores example headings and leaves ordinary notes outside experience sections", () => {
  const original = "# MEMORY\r\n\r\n## 常驻约定\r\n\r\n简短答复。\r\n\r\n~~~md\r\n## 需要记住的教训\r\n~~~\r\n";
  let doc = add(original, "lesson", "没有按约定先打样，浪费了纸。", "印刷 校对");
  doc = add(doc, "moment", "我们一起定下了第一版封面。");
  doc = add(doc, "lesson", "改了不该改的段落，先核对版本。");
  doc = applyMemoryEdits(doc, [ordinaryBotEdit(doc, "- 周四练琴。")]);
  expect(doc).toContain(original);
  expect(doc).not.toMatch(/(?<!\r)\n/u);
  expect(memoryPassages(doc).slice(-4).map(row => row.title)).toEqual([
    "需要记住的教训", "需要记住的教训", "值得记住的时刻", "MiBo 整理",
  ]);
  const notes = standingNotes({bot:doc},1000);
  expect(notes).toContain("简短答复");
  expect(notes).not.toContain("周四练琴");
  expect(notes).not.toMatch(/先打样|封面|核对版本|印刷/u);
  expect(recallExperiences(doc, "校对", 500, "lesson")).toContain("浪费了纸");
  expect(recallExperiences(doc, undefined, 500, "moment")).not.toContain("浪费了纸");
  expect(recallExperiences(doc, "校对", 500, "moment")).toBe("");
  expect(recallExperiences(doc, "需要记住的教训", 500, "lesson")).toContain("先打样");
});

it("corrects or withdraws the precise entry, preserves its cues and rejects stale or mismatched replacements", () => {
  const original = add("# MEMORY\n", "lesson", "- 误删了草稿。", "原稿 导出");
  expect(add(original, "lesson", "误删了草稿。")).toBe(original);
  const old = memoryPassages(original)[0]!.text;
  expect(() => experienceEdit(original, "moment", "", undefined, old)).toThrow("核对");
  const amended = applyMemoryEdits(original, [experienceEdit(original, "lesson", "实际上误移了文件。", undefined, old)!]);
  expect(recallExperiences(amended, "原稿", 500, "lesson")).toContain("误移");
  expect(amended).not.toContain("误删");
  expect(() => experienceEdit(amended, "lesson", "", undefined, old)).toThrow("核对");
  const current = memoryPassages(amended)[0]!.text;
  const empty = applyMemoryEdits(amended, [experienceEdit(amended, "lesson", "", undefined, current)!]);
  const doc = applyMemoryEdits(empty, [ordinaryBotEdit(empty, "喜欢轻音乐。")]);
  expect(recallExperiences(doc, undefined, 500, "lesson")).toBe("");
  expect(readNotes({bot:doc},{query:"轻音乐",offset:0},500).content).toContain("喜欢轻音乐");
});

it("keeps older experiences searchable without filling the prompt or returning a different event for a miss", () => {
  const first = add("", "lesson", "曾把源文件覆盖，先另存副本。", "插画打包 线稿");
  const doc = first + Array.from({length: 240}, (_, i) => "\n- 另一件事 " + i + "。\n").join("");
  expect(recallExperiences(doc, undefined, 72, "lesson")).toContain("另一件事 239");
  expect(recallExperiences(doc, "线稿", 72, "lesson")).toContain("先另存副本");
  expect(recallExperiences(doc, "别的事", 72, "lesson")).toBe("");
  expect(readNotes({bot:doc},{query:"源文件",experience:"lesson",offset:0},10)).toMatchObject({nextOffset:10});
  expect(standingNotes({bot:doc},1000)).toBe("");
});

it("pages long and nested notes in full and supports short queries without turning a title into evidence",()=>{
  const note="插图"+"很长".repeat(125)+"🍇"+"保留水彩原稿。";
  const bot="## 需要记住的教训\n### 海报\n- "+note+"\n\n## 空标题\n";
  const pages:string[]=[];
  let offset=0;
  for(;;){
    const result=readNotes({bot},{experience:"lesson",offset,query:"图"},47);
    pages.push(result.content);
    if(!result.nextOffset)break;
    expect(result.nextOffset).toBeGreaterThan(offset);
    offset=result.nextOffset;
  }
  expect(pages.join("")).toContain(note);
  expect(readNotes({bot},{offset:0,query:"空标题"},500)).toEqual({content:""});
  expect(standingNotes({bot:bot.replace("需要记住的教训","旧事")},1000)).toBe("");
  expect(readNotes({bot},{offset:0,query:"相册 水彩"},500).content).toContain(note);
});

it("does not claim a new recall cue was saved when the body is already present",()=>{
  const original=add("","lesson","从副本修改文件。","插画");
  expect(()=>add(original,"lesson","从副本修改文件。","画稿")).toThrow("replace");
});
