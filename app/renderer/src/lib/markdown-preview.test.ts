// @vitest-environment happy-dom
import {describe,expect,it} from "vitest";
import {plainMarkdownPreview,renderMarkdownPreview} from "./markdown-preview";
describe("紧凑 Markdown 预览",()=>{
  it("标题取实际第一行，链接保留标签，行内代码名称不被误删",()=>{
    expect(plainMarkdownPreview("## **报告**\n\n- [详情](https://example.test)",true)).toBe("报告");
    expect(plainMarkdownPreview("- **查看** [文件](https://example.test)\n- 核对 `build_id`")).toBe("查看 文件 核对 build_id");
  });
  it("不把图表源码或代码块当作标题",()=>{
    const fence="`".repeat(3);
    const content=[fence+"mermaid","graph TD","A --> B",fence,"","## **报告**"].join("\n");
    expect(plainMarkdownPreview(content,true)).toBe("报告");
    expect(renderMarkdownPreview(content).textContent).not.toContain("graph TD");
  });
  it("允许强调和列表，不渲染远程图、活链接或自带样式",()=>{
    const el=renderMarkdownPreview("**通过**\n\n- 一\n- 二\n\n![图片](https://example.test/x) [报告](https://example.test)\n\n<iframe src=https://example.test></iframe>");
    expect(el.querySelector("strong")?.textContent).toBe("通过");
    expect(el.querySelectorAll("li")).toHaveLength(2);
    expect(el.textContent).toContain("报告");
    expect(el.querySelector("a,img,iframe,[style]")).toBeNull();
  });
});
