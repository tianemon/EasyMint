export const projectRoot = '/demo/星舟';
export const sessionId = 'release-preparation';
export const pinSessionId = 'release-preparation-pins';
export function examplePins(){
  const common={createdAt:1796572200000,width:280};
  return [
    {...common,id:'demo-open-note',title:'发布节奏',content:'**发布节奏**\n\n1. 上午同步变更清单。\n2. 验收通过后再更新下载页。',x:792,y:126,colorIdx:2,z:1},
    {...common,id:'demo-folded-note',title:'发版记录',content:'**发版记录**\n\n- 保留正式安装包和变更说明。',x:-1,y:305,minimized:true,edge:'right',colorIdx:1,z:2},
  ];
}

export const profile = {name:'MiBo', style:'maid'};
export const host = 'https://mibo.example';
export const pairingInfo = JSON.stringify({url:host, invite:'demo-invite'}, null, 2);
export const query = '请查一下 Windows 工作站上「星舟」项目的最新验收结果。';
export const filter = '只告诉我会阻塞发版的问题';
export const conclusion = 'Windows 工作站上「星舟」的最新验收已完成，没有阻塞发版的问题。';
export const transcript = '整理本次发布的素材。';
export const imageName = 'MiBo-活力形象.png';
export const model = 'deepseek-flash';
export const models = [model, 'deepseek-v4-pro'];
export const modelLabels = {[model]:'DeepSeek V4.1 Flash','deepseek-v4-pro':'DeepSeek V4 Pro'};
export const deepseekLevels = {[model]:['off','low','high','max'],'deepseek-v4-pro':['off','high','max']};
export const session = {sessionId, title:'发布准备', projectPath:projectRoot, updatedAt:1796572200000, messageCount:2};
const issue = {version:1,sessionId,entryId:'publish',callId:'publish-assets',createdAt:'2026-12-06T23:50:00+08:00',inlineOnly:false};
export const files = [
  {...issue,assetId:'releasesummary',kind:'document',title:'发布摘要.md',filename:'发布摘要.md',sourcePath:'发布摘要.md'},
  {...issue,assetId:'mibopose0001',kind:'image',title:imageName,filename:imageName,sourcePath:imageName},
];

export const taskTitle='核对 Windows 发版验收';
export const taskStarted='已把验收检查交给 Windows 工作站，你可以继续和我聊天。';
export const taskProgress='已找到 Windows 验收记录，正在核对是否有阻塞项。';
export const scheduledResult='已回到「发布准备」会话核对：安装包和截图齐备，版本说明待确认。';
export const turnChangeDetails=[
 {path:'src/release.ts',diff:'--- a/src/release.ts\n+++ b/src/release.ts\n@@ -7,3 +7,4 @@\n export function canPublish(report: Report) {\n-  return report.buildPassed;\n+  return report.buildPassed\n+    && report.blockers.length === 0;\n }'},
 {path:'docs/release-checklist.md',diff:'--- a/docs/release-checklist.md\n+++ b/docs/release-checklist.md\n@@ -1,2 +1,4 @@\n # 发布检查\n - 核对安装包\n+- 确认没有阻塞项\n+- 发布前记录验收结论'},
];
export const turnChanges={
 id:'demo-turn-change',anchorEntryId:'release-check',expiresAt:Infinity,
 files:turnChangeDetails.map((item,index)=>({path:item.path,added:2,removed:index?0:1,state:'applied',hasDiff:true})),
};
