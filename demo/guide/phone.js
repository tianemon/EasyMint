import { ChevronLeft, ChevronRight } from "lucide-react";
import React from "react";
import { createRoot } from "react-dom/client";
import demo from "./bakery.json";
import "./phone.css";

export const phoneSteps = [
  ["welcome", "先连电脑", "在手机上打开 EasyMint，手机和电脑加入同一局域网。"],
  [
    "digits",
    "核对六位码",
    "用手机扫描电脑「工具箱 → 连接手机」里的 App 码。两端数字相同，再在电脑上确认。",
  ],
  [
    "paired",
    "电脑已连接",
    "现在可以接续电脑项目。要和 MiBo 聊天，还需要第二次扫码。",
  ],
  [
    "second",
    "再接入 MiBo",
    "在电脑的 MiBo 设置里打开「设备与权限 → 手机扫码连接」。回到手机的 MiBo 标签，点「扫 MiBo 码」。",
  ],
  [
    "waiting",
    "在电脑上允许",
    "核对设备和主机，只允许自己的手机。配对后，手机可以管理这台 MiBo 主机。",
  ],
  [
    "chat",
    "试试手机对话",
    "电脑保持在线。需要修改项目时，在这台电脑的 MiBo 设置里开启「操作项目」。",
  ],
  ["ask", "说清项目和修改", demo.request],
  [
    "work",
    "任务交给 Mint",
    "MiBo 把任务交给了电脑上的项目。等实际结果返回，再检查页面。",
  ],
  [
    "finished",
    "核对结果",
    "海盐卷改成了 6 元。回到「核对改价」，选一份海盐卷和一份红豆包，合计应为 16 元。",
  ],
];
const reportSteps = [
  [
    "gufa-flaw",
    "分数去哪了？",
    "首版保留了过宽的评分区。能读到分析项目，却看不到右边的分数。",
    "横向查看",
  ],
  [
    "gufa-shifted",
    "分数有了，名字呢？",
    "拖到另一端，分数终于出现了，左侧的项目名又不见了。",
    "看修改请求",
  ],
  [
    "gufa-receipt",
    "把截图交给 MiBo",
    "把问题截图和要求一起发过去。MiBo 请电脑上的 Mint 修改原项目。",
    "看交付文件",
  ],
  [
    "gufa-returned",
    "修订版送到手机",
    "MiBo 发回了安卓安装包。长按文件卡可以保存到下载目录。",
    "看修订版",
  ],
  [
    "gufa-fixed",
    "同一份报告，一屏看全",
    "在修订版里重跑同一份分析演示，五个项目和分数都能看全。",
    "查看评分依据",
  ],
  [
    "gufa-basis",
    "点开财报质量",
    "报告仍能打开 12 个分项，逐项查看评分依据。示例数据仅供演示。",
  ],
];
export function phone(root, onInteraction, scene) {
  const report = scene === "report";
  const steps = report ? reportSteps : phoneSteps;
  const h = React.createElement;
  function Phone() {
    const [step, setStep] = React.useState(0);
    const [id, title, copy, action] = steps[step];
    const go = (n) => {
      onInteraction();
      setStep(Math.max(0, Math.min(steps.length - 1, n)));
    };
    return h(
      "main",
      {
        className: report ? "phone-walk report-walk" : "phone-walk",
        onKeyDown: (e) => {
          if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
            e.preventDefault();
            go(step + (e.key === "ArrowRight" ? 1 : -1));
          }
        },
      },
      h(
        "section",
        null,
        h(
          "small",
          null,
          report ? "古法 · 成片原始画面对比" : "EasyMint Android · 操作示例",
        ),
        h("h1", null, title),
        h("p", { "aria-live": "polite" }, copy),
        h(
          "nav",
          { "aria-label": "手机接续步骤" },
          h(
            "button",
            {
              disabled: !step,
              onClick: () => go(step - 1),
              "aria-label": "上一步",
            },
            h(ChevronLeft),
          ),
          h("span", null, step + 1, " / ", steps.length),
          h(
            "button",
            {
              onClick: () => go(step + 1 === steps.length ? 0 : step + 1),
            },
            step + 1 === steps.length ? "重新体验" : action || "下一步",
            h(ChevronRight),
          ),
        ),
      ),
      h(
        "figure",
        null,
        h(
          "picture",
          { key: id },
          (id === "ask" || id === "gufa-shifted") &&
            h("source", {
              media: "(prefers-reduced-motion: no-preference)",
              srcSet: report ? "./phone/gufa-pan.webp" : "./phone/typing.webp",
            }),
          h("img", {
            src: "./phone/" + id + ".webp",
            alt: "Android · " + title,
            draggable: false,
          }),
        ),
      ),
    );
  }
  createRoot(root).render(h(Phone));
}
