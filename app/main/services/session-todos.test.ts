import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {deleteSessionTodos} from "./session-todos";

describe("deleteSessionTodos（删会话回收清单文件）", () => {
  let dir: string;
  function seed(id:string) {
    const folder = path.join(dir, ".easymint", "session-todos");
    mkdirSync(folder,{recursive:true});
    const file=path.join(folder,id+".json");
    writeFileSync(file,"{}");
    return file;
  }
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "session-todos-del-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("清掉该会话的清单文件", () => {
    const sid = "01a0abc0-1111-7222-8333-444455556666";
    seed(sid);
    deleteSessionTodos(dir, sid);
    expect(existsSync(path.join(dir, ".easymint", "session-todos", `${sid}.json`))).toBe(false);
  });

  it("文件不存在时安全 no-op（不抛、不影响其他会话）", () => {
    const sid = "01a0abc0-9999-7222-8333-444455556666";
    const other = "01a0abc0-2222-7222-8333-444455556666";
    const otherFile = seed(other);
    expect(() => deleteSessionTodos(dir, sid)).not.toThrow();
    expect(existsSync(otherFile)).toBe(true);
  });

  it("拒绝路径穿越形态的 id（删除路径上的护栏）", () => {
    // 哨兵：若函数真的拼路径删，它会落在 session-todos 目录之外
    const evil = "../../../sentinel";
    const sentinel = path.resolve(dir, "sentinel.json");
    writeFileSync(sentinel, "should survive");
    deleteSessionTodos(dir, evil);
    expect(existsSync(sentinel)).toBe(true); // 没被删 = 函数在字符集校验处直接返回
    rmSync(sentinel, { force: true });
  });
});
