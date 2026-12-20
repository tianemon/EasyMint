// All times are seconds in the delivered movie. Only captions with a fourth
// field become seek buttons. Controllers and the score use these same cues.
const demo = require("../guide/bakery.json");
const duration = 48;
const chapters = [
  [0, "你可以用 EasyMint 做什么？", "What can you do with EasyMint?"],
  [
    2.5,
    "按首次向导连接模型，再建一个白板项目。",
    "Connect a model in the setup wizard, then create a blank project.",
    "新建面包摊项目",
  ],
  [
    5.9,
    "把想做的事直接告诉 Mint。",
    "Tell Mint what you want to make.",
    "输入需求，生成菜单",
  ],
  [
    8.2,
    "写上品名、价格和出摊时间。",
    "Include the items, prices, time and place.",
  ],
  [
    11.65,
    "发给 Mint，等它写好菜单。",
    "Send the request and let Mint build the menu.",
  ],
  [
    14.35,
    "点开回复里的 menu.html。",
    "Open menu.html from the reply.",
    "点选面包，试算总价",
  ],
  [
    16.25,
    "一个海盐卷，再加一个红豆包。",
    "Choose a salt roll and a red bean bun.",
  ],
  [18.02, "两份合计 18 元。", "The two cost ¥18."],
  [
    19.8,
    "出门前，先让 Mint 帮忙配置 MiBo。",
    "Before leaving, ask Mint to set up MiBo.",
    "配置 MiBo",
  ],
  [
    22.18,
    "选择在本机托管 MiBo，电脑保持在线。",
    "Host MiBo on this computer and keep it online.",
  ],
  [
    24.73,
    "开启局域网接入，再允许 MiBo 操作项目。",
    "Enable LAN access and allow MiBo to work on projects.",
  ],
  [
    27.35,
    "手机和电脑连同一网络。先扫电脑上的 App 码。",
    "On the same network, scan the computer’s App code first.",
    "手机连电脑，再连 MiBo",
  ],
  [
    29.15,
    "核对六位数，在电脑上确认。",
    "Match the six digits and confirm on the computer.",
  ],
  [
    30.7,
    "再扫 MiBo 设备与权限里的连接码。",
    "Then scan the code in MiBo’s Devices and Permissions.",
  ],
  [32.16, "只允许自己的手机。", "Allow only your own phone."],
  [
    33.55,
    "出摊了，想临时改个价？",
    "Already at the market and need a price change?",
    "手机改价，电脑核对",
  ],
  [
    35.36,
    "让 MiBo 把海盐卷改成 6 元，其他不变。",
    "Ask MiBo to change just the salt roll to ¥6.",
  ],
  [
    38.24,
    "MiBo 把任务交给电脑上的 Mint。",
    "MiBo passes the task to Mint on the computer.",
  ],
  [
    40.03,
    "收到回复，再回到原项目核对。",
    "After the reply, check the original project.",
  ],
  [41.68, "同样两种面包，再选一次。", "Select the same two items again."],
  [
    44.1,
    "海盐卷 6 元，红豆包 10 元。",
    "The roll is now ¥6. The bun is still ¥10.",
  ],
  [45.45, "原来 18 元，现在 16 元。", "The total dropped from ¥18 to ¥16."],
];
const tracks = chapters
  .filter((c) => c[3])
  .map(([s, , , name]) => [s, name, name]);
const clicks = [
  // time, full desktop frame, logical x, y, expected control label prefix
  [3.16, "desk", 518, 219, "新建项目"],
  [3.58, "name-0", 415, 246, "项目名称"],
  [5.39, "name-5", 1060, 748, "只创建项目目录"],
  [6.09, "draft-0", 583, 450, "与 EasyMint 一起工作"],
  [11.74, "draft-" + demo.prompt.length, 1188, 545, "发送"],
  [14.7, "ready", 653, 255, "menu.html"],
  [16.58, "before-open-20", 1332, 377, "增加海盐卷"],
  [17.68, "before-one-12", 1332, 513, "增加红豆包"],
  [20.38, "before-total", 150, 131, "MiBo"],
  [21.92, "20-setup", 733, 617, "让 Mint 帮我配置 MiBo"],
  [23.27, "20b-select", 706, 344, "本机 EM 托管"],
  [26.39, "25-project-off", 1190, 264, "操作项目"],
  [30.39, "30-match", 833, 562, "确认"],
  [33.02, "32-accept", 833, 546, "允许"],
  [42.76, "after-open-20", 1332, 377, "增加海盐卷"],
  [43.77, "after-one-12", 1332, 513, "增加红豆包"],
];
const taps = [
  [28.9, "welcome", 540, 1214],
  [31.87, "second", 540, 1214],
  [34.22, "chat", 276, 2038],
  [37.97, "type-" + demo.request.length, 968, 1384],
];
const { type } = require("./timing.cjs");
const typing = {
  name: type(demo.project, 3.66, 4.48),
  draft: type(demo.prompt, 6.22, 11.2),
  phone: type(demo.request, 34.58, 37.56),
  reply: Array.from({ length: 13 }, (_, i) => 12.61 + i * 0.098),
};
const desktop = [
  "desk",
  "outgoing",
  "ready",
  "20-setup",
  "20b-select",
  "21-configure",
  "25-project-off",
  "26-project-on",
  "29-code",
  "30-match",
  "31-mibo-code",
  "32-accept",
  ...["name", "draft"].flatMap((k) =>
    Array.from({ length: typing[k].length + 1 }, (_, i) => k + "-" + i),
  ),
  ...Array.from({ length: 22 }, (_, i) => "send-" + i),
  ...Array.from({ length: typing.reply.length + 2 }, (_, i) => "reply-" + i),
  ...["before", "after"].flatMap((k) => [
    k + "-total",
    k + "-down-0",
    k + "-down-1",
    ...["open", "one", "both"].flatMap((s) =>
      Array.from(
        { length: s === "open" ? 21 : 13 },
        (_, i) => k + "-" + s + "-" + i,
      ),
    ),
  ]),
];
const phones = [
  "welcome",
  "digits",
  "second",
  "waiting",
  "chat",
  "posted",
  "receipt",
  "answered",
  ...Array.from({ length: demo.request.length + 1 }, (_, i) => "type-" + i),
];
const previewDirectory = (name) =>
  /^(type-\d+|posted|receipt|answered)$/.test(name) ? "takes" : "frames";
module.exports = {
  duration,
  chapters,
  tracks,
  clicks,
  taps,
  typing,
  desktop,
  phones,
  previewDirectory,
};
