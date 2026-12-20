// Full-page sources, camera, subtitles and website chapters share one clock.
// Timing is in seconds. The final display is a 60 fps interpolation of the cues.
const demo = require("../guide/gufa.json");
const { type } = require("./timing.cjs");
const duration = 88;
const chapters = [
  [0, "你可以用 EasyMint 做什么？", "What can you do with EasyMint?"],
  [
    3.25,
    "首次打开，选择 DeepSeek。",
    "Choose DeepSeek in the first-run wizard.",
    "首次连接 DeepSeek",
  ],
  [
    4.95,
    "填入你自己的 API Key，保存配置。",
    "Enter your own API key and save the settings.",
  ],
  [
    8.25,
    "确认供应商已启用，进入工作台。",
    "Check that the provider is active and enter the workspace.",
  ],
  [
    10.5,
    "新建一个叫「古法」的白板项目。",
    "Create a blank project named GuFa.",
    "创建「古法」项目",
  ],
  [
    15.45,
    "告诉 Mint 你想做一款怎样的安卓应用。",
    "Tell Mint what you want your Android app to do.",
  ],
  [
    19.35,
    "我们用示例数据，做一份能点开的五维分析报告。",
    "Ask for a five-part report with sample data and tappable details.",
  ],
  [
    23.28,
    "发出需求，给 Mint 一点时间。",
    "Send the request and give Mint a moment.",
  ],
  [
    25.86,
    "先做分析页，再接入示例数据。",
    "Mint starts with the report page and sample data.",
    "看 Mint 开发和打包",
  ],
  [28.68, "Mint 正在写入页面。", "Mint writes the page."],
  [
    30.7,
    "在内置浏览器里检查首页。",
    "Check the home page in the built-in browser.",
  ],
  [
    34.7,
    "检查完页面，构建安卓安装包。",
    "After checking the page, build the Android package.",
  ],
  [
    37.34,
    "第一版做好了，先看 Mint 交付了什么。",
    "The first build is ready. See what Mint delivered.",
    "检查首版交付",
  ],
  [
    41.1,
    "点开用时，可以回看写入、预览和打包过程。",
    "Expand the elapsed time to review the development steps.",
  ],
  [
    44.08,
    "在项目文件里找到首版安装包。",
    "Find the first APK in the project files.",
  ],
  [
    46.36,
    "首版安装到手机后，打开「古法」。",
    "Open GuFa on the phone after installing the first build.",
    "在手机上试用首版",
  ],
  [
    48.73,
    "点「分析演示」。这里使用离线示例数据。",
    "Tap Analysis Demo. Everything shown here uses offline sample data.",
  ],
  [
    52.23,
    "报告出来了，分数却跑到了屏幕外。",
    "The report appears, but its scores are off screen.",
  ],
  [
    54.5,
    "横着拖能看到分数，却看不到对应的项目名。",
    "Swipe sideways to see the scores, and their labels disappear.",
  ],
  [
    57.57,
    "把截好的问题画面发给已连接的 MiBo。",
    "Share a screenshot of the issue with your connected MiBo.",
    "带着截图请 MiBo 修改",
  ],
  [
    61.02,
    "请它缩小总分环，让五项评分一屏放下。",
    "Ask for a smaller score ring and all five scores on one screen.",
  ],
  [
    65.04,
    "同时告诉它，改好后把安装包发到手机。",
    "Ask for the revised APK on your phone.",
  ],
  [
    67.9,
    "MiBo 把截图和要求交给电脑上的 Mint。",
    "MiBo passes the screenshot and request to Mint on your computer.",
  ],
  [
    70.48,
    "修订版发回了手机。",
    "The revised APK arrives on the phone.",
    "接收修订版并复验",
  ],
  [
    72.12,
    "长按文件卡，把安装包保存到下载目录。",
    "Press and hold the file card to save the APK to Downloads.",
  ],
  [
    74.85,
    "安装修订版，重新打开同一份分析演示。",
    "Install the update and open the same demo again.",
  ],
  [
    78.09,
    "现在五个项目和分数都能同时看全。",
    "All five labels and scores now fit on screen.",
  ],
  [
    80.49,
    "点开「财报质量」，检查 12 个分项。",
    "Open Financial Reporting Quality to inspect its 12 sections.",
  ],
  [
    84.1,
    "同一份示例报告，改版后不用再横向拖动。",
    "Same sample report, now readable without swiping sideways.",
  ],
];
const tracks = chapters
  .filter((row) => row[3])
  .map(([t, , , label]) => [t, label, label]);
const clicks = [
  [4.91, "provider", 573, 513, "sk-..."],
  [7.87, "key-21", 900, 753, "保存供应商配置"],
  [9.95, "saved", 1322, 869, "进入工作台"],
  [11.72, "desk", 518, 219, "新建项目"],
  [12.48, "name-0", 386, 245, "项目名称"],
  [14.84, "name-2", 1062, 749, "只创建项目目录"],
  [15.93, "draft-0", 570, 455, "与 EasyMint 一起工作"],
  [24.06, "draft-" + demo.prompt.length, 1188, 545, "发送"],
  [41.55, "delivered", 561, 220, "用时"],
  [42.32, "transcript", 617, 293, "写入文件"],
  [43.98, "tools", 562, 220, "用时"],
  [44.85, "delivered", 149, 166, "文件"],
];
const taps = [
  [47.5, "apps", 541, 1047],
  [49.67, "home", 548, 1218],
  [58.4, "mi-chat", 88, 2031],
  [59.18, "add", 118, 1910],
  [59.94, "chooser", 180, 839],
  [60.55, "select", 885, 2150],
  [66.48, "type-" + demo.request.length, 970, 1388],
  [72.22, "returned", 250, 1758],
  [76.25, "home-new", 548, 1218],
  [80.58, "fixed", 361, 1860],
  [82.48, "details", 724, 615],
];
const typing = {
  key: type("demo-placeholder-only", 5, 6.98),
  name: type(demo.project, 12.62, 13.42),
  draft: type(demo.prompt, 16.12, 23.33),
  phone: type(demo.request, 61.16, 65.94),
};
const values = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const strokes = (field) =>
  typing[field].map((t, i) => [
    t,
    field + "-" + (i + 1),
    Math.min(0.067, (typing[field][i + 1] ?? t + 0.2) - t),
  ]);
function burst(prefix, first, last, start, end) {
  const dt = (end - start) / (last - first + 1);
  return values(last - first + 1, (i) => [
    start + i * dt,
    prefix + "-" + (first + i),
    dt,
    "linear",
  ]);
}
const desktopKeys = [
  [0, "provider"],
  [4.93, "key-0", 0.1],
  ...strokes("key"),
  [7.91, "saved", 0.24],
  [9.99, "desk", 0.34],
  [11.75, "name-0", 0.24],
  ...strokes("name"),
  [14.88, "draft-0", 0.32],
  ...strokes("draft"),
  [24.08, "send-0", 0.1],
  ...burst("send", 1, 21, 24.18, 24.84),
  [24.85, "outgoing", 0.09],
  [25.03, "pending", 0.095],
  ...values(21, (i) => [25.86 + i * 0.117, "plan-" + i, 0.08]),
  [28.72, "page-running", 0.16],
  [30.46, "page-done", 0.15],
  [30.67, "show-running", 0.15],
  [31.23, "show-done", 0.1],
  [31.35, "preview", 0.36],
  [32.33, "probe-running", 0.15],
  [34.16, "probe-done", 0.16],
  [34.73, "package-running", 0.27],
  [36.98, "package-done", 0.17],
  ...values(25, (i) => [
    37.36 + i * 0.098 + (i > 8 ? 0.29 : 0),
    "handoff-" + i,
    0.075,
  ]),
  [40.38, "delivered", 0.18],
  [41.59, "transcript", 0.17],
  [42.36, "tools", 0.19],
  [44.02, "delivered", 0.18],
  [44.88, "folder", 0.23],
];
const phoneKeys = [
  [0, "apps"],
  [47.59, "home", 0.36],
  [49.75, "bad-1", 0.2],
  ...burst("bad", 2, 5, 49.96, 51.04),
  ...burst("bad", 6, 11, 51.04, 52.19),
  ...burst("bad", 12, 16, 52.19, 52.91),
  [52.94, "flaw", 0.12],
  ...burst("pan", 1, 43, 54.74, 56.43),
  [56.49, "shifted", 0.18],
  [57.55, "mi-chat", 0.24],
  [58.44, "add", 0.15],
  [59.23, "chooser", 0.23],
  [59.99, "select", 0.14],
  [60.61, "type-0", 0.34],
  ...typing.phone.map((t, i) => [t, "type-" + (i + 1), 0.082]),
  [66.53, "posted", 0.15],
  [67.1, "sent", 0.22],
  [68.23, "receipt", 0.26],
  [70.53, "returned", 0.29],
  [73.02, "save-1", 0.25],
  [74.88, "home-new", 0.28],
  [76.32, "good-1", 0.15],
  ...burst("good", 2, 10, 76.5, 77.97),
  ...burst("good", 11, 14, 77.97, 78.64),
  [78.68, "fixed", 0.12],
  [80.66, "details", 0.28],
  [82.56, "basis", 0.2],
];
const desktop = [...new Set(desktopKeys.map((x) => x[1]))],
  phones = [...new Set(phoneKeys.map((x) => x[1]))];
const proofTimes = [
  2.92, 4.7, 5.73, 6.8, 8.89, 12.97, 17.57, 21.71, 24.58, 25.7, 27.1, 29.44,
  31.76, 33.66, 36.15, 38.6, 40.85, 43.41, 45.72, 46.37, 48.24, 51.2, 53.55,
  55.33, 56.86, 57.56, 59.89, 62.53, 64.18, 66, 68.52, 70.2, 71.98, 73.6, 75.45,
  77.66, 79.35, 81.7, 83.47, 85.75, 87.91,
];
module.exports = {
  duration,
  chapters,
  tracks,
  clicks,
  taps,
  desktopKeys,
  phoneKeys,
  typing,
  desktop,
  phones,
  proofTimes,
};
