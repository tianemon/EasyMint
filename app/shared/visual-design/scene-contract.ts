import { styleEffectGuidance } from './appearance';
import { PRESENTATION } from './presentation';
import { liquidMaterialContract, liquidPortingGuide } from './liquid-contract';
import { SCENE_MOTION } from './scene-motion';
import type { VisualSpec } from './spec';

type Copy = readonly [string, string];
interface SceneDefinition {
  scene: string;
  purpose: Copy;
  signature: Copy;
  composition: Copy;
  controls: Copy;
}
const define = (scene: string, purpose: Copy, signature: Copy, composition: Copy, controls: Copy): SceneDefinition => ({
  scene,
  purpose,
  signature,
  composition,
  controls,
});
/** Product directions, not a component checklist. These descriptions travel with the actual source. */
export const SCENE_DEFINITIONS = {
  minimalism: define(
    'journal',
    ['Personal writing journal', '个人写作日志'],
    ['Typographic hierarchy, dated margins, deliberate whitespace', '文字层级、日期索引与有节奏的留白'],
    [
      'A date margin, featured essay and short index collapse into one reading column.',
      '日期在左，主文章与短目录在右。手机上按阅读顺序排成一列。',
    ],
    ['Article expansion and email subscription', '文章展开、邮件订阅'],
  ),
  flat: define(
    'shop',
    ['Independent design shop', '独立设计商店'],
    ['Solid colour fields, crisp silhouettes, unshaded geometry', '纯色色块、清晰轮廓、无软影的几何构图'],
    [
      'Pair one large object with a purchase action. Promote items from the shelf below.',
      '几何商品与购买操作并排，下面的小图可筛选并切换为主商品。',
    ],
    ['Category filters, bag count and add-to-bag buttons', '分类筛选、购物袋计数、加入购物袋'],
  ),
  material: define(
    'community',
    ['Design discussion community', '设计交流社区'],
    ['Tonal containers, state layers and consistent rounded shapes', '调性容器、状态层、统一圆角体系'],
    [
      'Open on the discussion feed above bottom navigation. Use a navigation rail on wide screens.',
      '手机底部切换内容，主题筛选贴近讨论流。宽屏将导航移到左侧。',
    ],
    ['Topic selection, reactions and a local discussion composer', '主题选择、点赞、本地讨论编辑'],
  ),
  glass: define(
    'glass-workspace',
    ['Personal creative workspace', '个人创作工作台'],
    ['Uniform diffusion, translucent panels and a visible layered backdrop', '均匀磨砂、半透明面板、可透出的层叠背景'],
    [
      'Place a project shortcut and a task calendar over a folded landscape. Move navigation above the board on phones.',
      '渐变景色前放项目入口和一块待办日历玻璃。手机导航移到面板上方。',
    ],
    ['Task entry, calendar selection and workspace switching', '任务输入、日期选择、工作区切换'],
  ),
  porcelain: define(
    'porcelain-calendar',
    ['Task calendar', '待办日历'],
    ['Cool ceramic, recessed track and flat-faced raised keys', '冷白瓷面、内凹轨道与平顶薄边按键'],
    ['A compact calendar on one molded surface', '一体成型的紧凑日历'],
    ['Switch month, week or day, pick a date and preview a task', '切换月、星期和日，选日期并预览待办'],
  ),
  neumorphism: define(
    'audio-console',
    ['Desktop audio controller', '桌面音频控制台'],
    [
      'One continuous substrate, matching light direction, recessed and raised controls',
      '连续底材、统一光照、内凹与凸起控件',
    ],
    [
      'Place the dial beside the equalizer. Give both full width on phones.',
      '桌面并排放置可拖动的音量旋钮和均衡器。手机保留旋钮大小，细调控件放到下方。',
    ],
    ['Play state, volume and equalizer ranges', '播放状态、音量、均衡器滑块'],
  ),
  skeuomorphism: define(
    'planner',
    ['Paper day planner', '纸质日程手账'],
    [
      'Paper grain, binding, ruled writing surface, tangible tabs and mechanical hardware',
      '纸张肌理、装订、书写横线、可触感页签与机械控件',
    ],
    [
      'Bind a paper leaf to a tool margin. Move date, reminder and ink controls above the page on phones.',
      '日期、提醒与笔色沿装订边排列。手机把工具移到页首，清单和随记留在同一页。',
    ],
    [
      'Page tabs, checkboxes, an editable note, a reminder switch, bookmark and ink pencils',
      '页签、复选任务、可编辑笔记、提醒开关、书签与墨色铅笔',
    ],
  ),
  'liquid-glass': define(
    'ios-music',
    ['Music discovery and playback', '音乐发现与播放'],
    [
      'Two opacities of the same transparent, refracting surface with adaptive foreground ink',
      '全透明与半透磨砂使用同一层折射和色散。底栏文字跟随局部背景明暗变化。',
    ],
    [
      'Float optical navigation and playback above opaque album art. Put recommendations or expanded controls beside the cover on wide screens.',
      '专辑和列表保持清晰，播放控件与导航悬浮在滚动内容上方。宽屏并列显示推荐，展开时封面与播放控制分栏。',
    ],
    ['Floating navigation, search, player expansion and sliders', '浮动导航、搜索、播放器展开、滑杆'],
  ),
  claymorphism: define(
    'habit-garden',
    ['Daily habit garden', '日常习惯花园'],
    ['Soft sculptural volume, rounded clay objects and directional shading', '柔软雕塑体积、圆润黏土物件、定向明暗'],
    [
      'Each check grows the selected planter or island. Place habits below the artwork on phones and beside it on wide screens.',
      '打卡让盆花或浮岛上的树生长。手机上纵向显示进度和清单，宽屏把清单放在图旁。',
    ],
    ['Habit completion, progress and a weekly selection', '习惯完成、进度反馈、每周选择'],
  ),
  business: define(
    'operations',
    ['Project operations desk', '项目运营工作台'],
    ['Dense alignment, stable columns, reserved colour and clear status', '紧凑对齐、稳定列宽、克制配色、明确状态'],
    [
      'The same filters and search work on aligned rows or a status board. Stack groups on phones.',
      '列表和分栏看板共享状态筛选与搜索。窄屏按状态纵向分组，保留负责人和交期。',
    ],
    ['Search, status filters and selectable work items', '搜索、状态筛选、工作项选择'],
  ),
  luxury: define(
    'atelier',
    ['Collectible objects atelier', '器物收藏展厅'],
    [
      'Refined serif hierarchy, asymmetric proportions, material-rich objects',
      '精细衬线层级、不对称比例、有质感的器物',
    ],
    [
      'Pair one material photograph with a concise label. Browse the thumbnail strip and zoom in place.',
      '一张器物特写配简短说明。通过下方缩略图选物，原位放大材质。',
    ],
    ['Collection selection, object details and enquiries', '系列选择、器物详情、咨询'],
  ),
  bento: define(
    'dayboard',
    ['Personal day board', '个人日程面板'],
    [
      'Unequal but aligned cells, purposeful density and mixed content roles',
      '大小不同但对齐的单元、有效密度、多种内容角色',
    ],
    [
      'Keep the timer, week strip and checklist together. Move weather and notes below them on phones.',
      '专注计时关联待办，周历始终横排七天。手机先显示计时、日期和清单，天气与笔记后移。',
    ],
    ['Focus state, date selection and task completion', '专注状态、日期选择、任务完成'],
  ),
  colorful: define(
    'learning',
    ['Creative learning space', '创意学习空间'],
    [
      'Confident colour roles, playful geometry and contrasting lesson surfaces',
      '明确色彩角色、活泼几何、具有区分度的课程表面',
    ],
    [
      'Recompose the cut-paper cover by lesson. Arrange shapes on a canvas. Use an adjacent lesson list on wide screens.',
      '课程封面用可重组的剪纸图形，点开后能直接在画布上拼图。大屏把课程目录放在旁边。',
    ],
    ['Lesson selection, progress and exercise disclosure', '课程选择、进度、练习展开'],
  ),
  retro: define(
    'festival',
    ['Independent design festival', '独立设计节'],
    [
      'Screenprint grain, large condensed type, hard offsets and geometric rhythm',
      '丝网印刷肌理、大字排版、硬偏移、几何节奏',
    ],
    [
      'Pair a geometric poster with the programme and ticket action. Stack them on phones.',
      '几何印刷海报与日程、票务并列。手机先呈现完整海报，紧接日程和场次筛选。',
    ],
    ['Programme filters and local seat reservation', '日程筛选、本地预留席位'],
  ),
  soft: define(
    'breathing',
    ['Breathing and reflection space', '呼吸与日常记录'],
    [
      'Low-contrast tonal surfaces with readable ink, gentle shapes and quiet pacing',
      '低对比调性表面配清晰文字、柔和轮廓、安静节奏',
    ],
    [
      'Centre the timer inside a breathing flower. Place controls below it on phones and beside it on wide screens.',
      '时间位于呼吸花心，时长和练习入口紧随其后。宽屏将控制区移至花朵旁，记录区独立在下方。',
    ],
    ['Duration choice, practice start/pause and journal input', '时长选择、练习开始暂停、记录输入'],
  ),
  editorial: define(
    'edition',
    ['Independent culture magazine', '独立文化杂志'],
    [
      'Serif masthead, strict baseline, asymmetric columns and a strong cover story',
      '衬线刊头、严谨基线、不对称分栏、有力封面故事',
    ],
    [
      'An architectural photograph faces the issue number and title. On phones, let the photo precede the headline.',
      '建筑主图占据主要版面，刊号和标题排在侧边。手机上先看照片，再读标题和目录。',
    ],
    ['Story disclosure, contents navigation and subscription', '文章展开、目录导航、订阅'],
  ),
  dark: define(
    'studio',
    ['Audio production studio', '音频制作工作室'],
    ['Layered graphite surfaces, controlled luminance and clear active tracks', '石墨层次、柔和亮度与清晰的活动轨道'],
    [
      'Sync the timeline to the selected waveform. Put meters and gain alongside tracks or below transport on phones.',
      '时间轴跟随选中轨道。桌面把电平和增益放在波形右侧，手机先显示播放控制，再显示增益。',
    ],
    ['Track selection, transport and gain adjustment', '轨道选择、播放控制、增益调节'],
  ),
  tech: define(
    'mission',
    ['Cyberpunk network command terminal', '赛博朋克网络指挥终端'],
    [
      'Cool cyan volumetric projection or a luminous wireframe with cyan coasts, pink paths, amber pulses and a violet grid',
      '全息版以冷青色光点构成立体地球。霓虹版以青蓝海岸、品红轨迹、琥珀信号和紫色透视网格组织空间。',
    ],
    [
      'A full-bleed orbit instrument with the current station and traffic to the left, telemetry and scan to the right. Mobile keeps the projection, stations, readings and scan in reach. Glow belongs to signals, not body text.',
      '轨道投影贯穿桌面，左侧选站、右侧读数与诊断；手机依次排布投影、站点与扫描。光效集中于信号，正文保持清晰',
    ],
    [
      'Drag or recenter the globe, select a relay, inspect telemetry, run a simulated scan and reopen a report',
      '拖动与定位地球、选择站点、查看遥测、模拟扫描、从事件回看报告',
    ],
  ),
} as const;

export function sceneDefinition(styleId: string, locale = 'zh-CN') {
  const definition = SCENE_DEFINITIONS[styleId as keyof typeof SCENE_DEFINITIONS] ?? SCENE_DEFINITIONS.minimalism;
  const index = locale === 'en' ? 0 : 1;
  return {
    scene: definition.scene,
    purpose: definition.purpose[index],
    signature: definition.signature[index],
    composition: definition.composition[index],
    controls: definition.controls[index],
  };
}
export function createSceneContract(spec: VisualSpec) {
  const brief = spec.selection.brief.trim(),
    undescribed = brief === 'custom';
  const base = {
    ...(spec.selection.styleId === 'liquid-glass'
      ? { opticalMaterial: liquidMaterialContract(spec.selection.effect) }
      : {}),
    schemaVersion: 1,
    styleId: spec.selection.styleId,
    effect: spec.selection.effect,
    motion: SCENE_MOTION[spec.selection.styleId],
    ...sceneDefinition(spec.selection.styleId, spec.selection.locale),
    sources: {
      markup: 'scene-source.html',
      web: 'showcase.html',
      mobile: 'showcase-mobile.html',
      styles: 'components.css',
      interaction: 'runtime.js',
      tokens: 'visual-spec.json',
    },
    workflow: [
      'Read the actual scene body, relevant CSS selectors and interaction code before designing.',
      'Adapt the scene to the user task; preserve its defining structure and materials, not unrelated demo content.',
      'Reuse existing controls where relevant. Do not recreate a generic component catalogue.',
      'Compare the rendered result with the chosen scene at the same size and state; keep the accepted baseline.',
      spec.selection.styleId === 'liquid-glass'
        ? 'Use native MintLens for Android. Reuse the WebGL runtime for HTML. Preserve motion, visibility, lifecycle cleanup and reduced-motion behavior on both.'
        : 'Treat the scene motion scenario and acceptance criteria as requirements. Reuse the shipped runtime and honor visibility, cleanup and reduced-motion behavior.',
      'Verify every navigation destination replaces or focuses meaningful content with selected-state and transition feedback; changing only labels or highlights is insufficient. Preserve local input when returning.',
      'Verify responsive layout, readable states and real interactions. Unit tests do not prove visual quality.',
    ],
  };
  const note = undescribed
    ? `Custom style requested without a description. Confirm the intended direction; the included ${spec.selection.styleId} scene is only a neutral base.`
    : `Brief-driven project. The user brief is the primary direction; the included ${spec.selection.styleId} scene is a neutral structural and material base, not the selected style.`;
  if (!brief)
    return {
      ...base,
      mode: 'preset',
      presentation: PRESENTATION[spec.selection.styleId],
      variant: styleEffectGuidance(spec.selection.styleId, spec.selection.effect),
    };
  const { motion, scene, purpose, signature, composition, controls, ...shared } = base;
  return {
    ...shared,
    mode: 'brief',
    brief,
    note,
    neutralBase: {
      scene,
      purpose,
      signature,
      composition,
      controls,
      motion,
      usage: 'Optional reference only; user brief overrides all base composition, material and motion choices.',
    },
    workflow: [
      'Read the user brief first. The included scene is an optional implementation reference, not the selected visual direction.',
      'Choose composition, typography, materials and motion from the brief. Base scene motion and acceptance criteria are optional; omit or replace them when they conflict with the brief.',
      'Reuse relevant controls and implementation patterns only. Preserve licenses for reused source and honor visibility, cleanup and reduced-motion behavior for retained interactions.',
      'Verify meaningful navigation, selected-state feedback, responsive layout and local input preservation. Unit tests do not prove visual quality.',
    ],
  };
}
export function sceneImplementationGuide(spec: VisualSpec): string {
  const definition = sceneDefinition(spec.selection.styleId, 'en'),
    motion = SCENE_MOTION[spec.selection.styleId] ?? SCENE_MOTION.minimalism!;
  const brief = spec.selection.brief.trim(),
    undescribed = brief === 'custom';
  const variant = brief ? undefined : styleEffectGuidance(spec.selection.styleId, spec.selection.effect);
  const referenceUse =
    spec.selection.styleId === 'liquid-glass'
      ? 'For Android implementation start with the native MintLens sources listed below. Use the HTML, CSS and WebGL runtime for browser previews and web targets.'
      : 'Locate the matching data-style / scene selectors in components.css and reuse the supplied theme.css, components.css and runtime.js by relative path.';
  const motionUse = spec.selection.styleId === 'liquid-glass'
    ? 'Use platform-native motion for installed apps. Preserve the working gestures, focus, interrupted transitions and reduced-motion fallback.'
    : 'Motion is part of the functional scene. Do not remove its runtime, replace it with a poster, animate every surface, or make reading content continuously move.';
  const motionGuide = brief
    ? '## Optional base motion reference\n\nThe base scene motion is optional, not an acceptance requirement. Choose or omit animation according to the user brief; explicit static or reduced-motion requests take priority. Retain runtime only for interactions actually reused, preserving licenses and lifecycle cleanup.'
    : `## Motion and scenario requirements\n\nScenario: ${motion.scenario}\nReference study: ${motion.reference}\nBehavior: ${motion.behaviour}\nAcceptance: ${motion.acceptance}\n\n${motionUse}`;
  const adaptation = brief
    ? 'Choose hierarchy, typography, surfaces, geometry and interactions to satisfy the user brief. The neutral base does not impose its composition, materials, motion or demo business; reuse only relevant implementation patterns.'
    : "Choose the layout and functions required by the user; the reference is a visual and interaction starting point, not a requirement to build its demo business. Preserve its characteristic hierarchy, type roles, surfaces, geometry and useful interactions. Add only components needed by the task, following the scene's existing controls. A selected style is not satisfied by changing accent colour.";
  return `${brief ? `# Direction: user brief\n\n${undescribed ? 'No description was provided. Confirm the intended direction before inventing a theme.' : brief}\n\nThe included ${spec.selection.styleId} scene is a neutral structural and material base, not the user's selected style. Prioritize the brief when adapting composition, typography, materials and controls; do not present the base as the chosen direction.\n\n## Neutral base scene\n\nDemo scenario: ${definition.purpose}. Use it as a visual reference and derive the project purpose from the user.` : `# Selected scene: ${spec.selection.styleId}\n\nDemo scenario: ${definition.purpose}. Use it as a visual reference and derive the project purpose from the user.`}\nSignature: ${definition.signature}.\nComposition: ${definition.composition}.\nUseful controls: ${definition.controls}.\n\n${motionGuide}\n\n## Actual reference files\n\nRead scene-contract.json and scene-source.html for the composition and markup. Use showcase.html and showcase-mobile.html to preview the two sizes. ${referenceUse} Read only the relevant style rules or event handlers when adapting them. The previews use the same renderers and materials as the picker. The older templates/ and gallery.html are compatibility starters, not the selected visual direction. Do not use them to replace this scene with a generic dashboard.\n\n## Adaptation\n\n${adaptation}${variant ? '\n\n' + variant : ''}${brief || spec.selection.styleId === 'porcelain' ? '' : '\n\nPreferred setting for this example is ' + PRESENTATION[spec.selection.styleId] + '. Reflow it for the chosen project platform. The reference does not change deployment targets.'}\n\n${spec.selection.styleId === 'liquid-glass' ? liquidPortingGuide(spec.selection.effect) + '\n\n' : ''}## Reference and iteration\n\nFor difficult material or interaction work, inspect runnable open-source implementations and their core source/license before inventing another approximation. Reproduce one small component under the same background, size and state first. Compare before/after side by side; change one group of variables at a time, and retain the user's accepted baseline. Do not respond to “more presence” by blindly adding borders, shadows and blur. Separate transmission, curvature, reflection and shadow. Preserve user edits and explicit constraints.\n\n## Acceptance\n\nInspect a real rendered page on both target sizes. Check the first task, visual hierarchy, distinguishing style, foreground contrast, focus, press/selection, overlays, scrolling and interruptions. Mobile must reorganize content, not merely shrink the desktop. Report functional checks separately from subjective visual observations. A build or test count is not proof of visual fidelity.\n\nLiquid Glass's bundled DOM capture dependency carries the MIT permission notice in runtime.js. Preserve copyright and license notices when reusing source. The scenes bundle Lucide icons, procedural artwork, system fonts and two locally embedded images for the magazine and collection. Retain the Lucide and geographic data notices in runtime.js. Examples work offline.\n`;
}
