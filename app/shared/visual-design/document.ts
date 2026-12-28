import { renderShowcase } from "./showcase";
import { additionalArtwork } from "./additional-artwork";
import { visualVariables, type ScenePhoto, type VisualSpec, type VisualLayout } from "./spec";
export const VISUAL_STYLE_FILES = [
    "style-preview.css",
    "component-gallery.css",
    "layouts.css",
    "additional-styles.css",
    "showcase.css",
    "scene-showcase.css",
    "glass-showcase.css",
    "liquid-showcase.css",
    "porcelain.css",
    "orbit.css",
    "scene-layouts.css",
    "print-scenes.css",
    "workbench.css",
    "tactile.css",
    "community.css",
] as const;
export interface VisualAssets {
    css: string;
    /** Complete runtime produced by gen-visual-templates.mjs. */
    runtime: string;
    photo?: ScenePhoto;
}
export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export function deriveThemeCss(spec: VisualSpec, photo?: ScenePhoto): string {
    // Portable CSS must never silently reference the desktop installation.
    const variables = visualVariables(spec, photo ?? (() => { throw new Error("Missing scene photo provider"); }));
    return `/* EasyMint visual spec ${spec.schemaVersion}; style pack ${spec.packVersion}. Edit visual-spec.json through the project design controls. */\n:root {\n${Object.entries(variables).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}\n`;
}
const button = (text: string, primary = true, action = '✓') => `<button type="button" class="sample-button ${primary ? 'sample-primary' : 'sample-secondary'}" data-action="${escapeHtml(action)}">${escapeHtml(text)}</button>`;
function select(id: string): string { return `<div class="sample-field visual-select"><button type="button" class="sample-select-trigger" data-select-toggle aria-expanded="false" aria-haspopup="listbox" aria-controls="${id}"><span data-select-label>Design</span><span aria-hidden="true">⌄</span></button><div id="${id}" class="sample-select-menu" role="listbox" aria-label="Category" hidden>${['Design', 'Development', 'Documents'].map((x, i) => `<button type="button" role="option" aria-selected="${i === 0}">${x}</button>`).join('')}</div></div>`; }
function artwork(spec: VisualSpec): string {
    const id = spec.selection.styleId;
    const extra = additionalArtwork(id);
    if (extra !== null) return `<div data-easymint-artwork class="sample-artwork craft-artwork craft-art-${id}" aria-hidden="true">${extra}</div>`;
    if (id === 'neumorphism')
        return `<div data-easymint-artwork class="sample-artwork sample-artwork-dial" aria-hidden="true"><div class="sample-dial"><svg viewBox="0 0 160 160"><circle class="sample-dial-track" cx="80" cy="80" r="66"/><circle class="sample-dial-fill" cx="80" cy="80" r="66" pathLength="100" stroke-dasharray="68 100"/></svg><div><strong>68<small>%</small></strong><span>IN PROGRESS</span></div></div></div>`;
    if (id === 'glass')
        return `<div data-easymint-artwork class="sample-artwork sample-artwork-glass" aria-hidden="true"><div class="sample-art-orbit"></div><div class="sample-glass-window"><div class="sample-art-nav"><strong>FORM / STUDIO</strong><span>01 / 06</span></div><div class="sample-glass-lens"><i></i><b></b><em></em></div><div class="sample-glass-caption"><strong>Clarity in every layer.</strong></div></div></div>`;
    const paper = id === 'skeuomorphism', flat = id === 'flat';
    return `<div data-easymint-artwork class="sample-artwork ${paper ? 'sample-artwork-paper' : flat ? 'sample-artwork-poster' : 'sample-artwork-profile'}" aria-hidden="true"><div class="${paper ? 'sample-print' : flat ? 'sample-poster' : 'sample-profile-page'}"><div class="sample-art-nav"><strong>FORM / STUDIO</strong><span>01 — 06</span></div><strong class="${paper ? 'sample-print-title' : flat ? 'sample-poster-title' : 'sample-print-title'}">${flat ? 'MAKE IT MATTER.' : paper ? 'Thoughtfully made.' : 'Space for ideas.'}</strong><div class="${paper ? 'sample-print-study' : flat ? 'sample-poster-geometry' : 'sample-profile-gallery'}"><i></i><b></b><em></em></div></div></div>`;
}
const cards = () => `<div class="visual-grid">${[['Projects', '12'], ['Progress', '68%'], ['Team', '4']].map(([a, b]) => `<section class="sample-card"><span class="visual-eyebrow">${a}</span><strong class="visual-stat">${b}</strong><div class="visual-progress"><i></i></div></section>`).join('')}</div>`;
const table = () => `<section class="sample-card"><h2>Projects</h2><table class="visual-table"><thead><tr><th>Name</th><th>Status</th><th>Progress</th></tr></thead><tbody>${['Website', 'Mobile app', 'Design system'].map((n, i) => `<tr><td>${n}</td><td>${i ? 'In progress' : 'Ready'}</td><td>${[100, 68, 42][i]}%</td></tr>`).join('')}</tbody></table></section>`;
function form(): string { return `<form class="visual-form sample-card"><label class="sample-field">Name<input class="sample-input" name="name" value="Studio" required></label><label class="sample-field">Email<input class="sample-input" name="email" type="email" placeholder="you@example.com" required></label><label class="sample-field">Notes<textarea class="sample-input" name="notes" rows="4"></textarea></label><label>Category ${select('form-category')}</label><label class="gallery-choice"><input type="checkbox" checked>Receive updates</label><div class="visual-actions"><button class="sample-button sample-primary" type="submit">Save</button>${button('Cancel', false)}</div></form>`; }
function gallery(): string { return `<div class="visual-catalog"><section class="sample-card"><h2>Buttons</h2><div class="visual-actions">${button('Primary')}${button('Secondary', false)}<button class="sample-button sample-secondary" disabled>Disabled</button></div></section><section class="sample-card"><h2>Inputs</h2><label class="sample-field"><span>Name</span><input class="sample-input" placeholder="Your name"></label><label class="sample-field"><span>Message</span><textarea class="sample-input" rows="3"></textarea></label></section><section class="sample-card"><h2>Selection</h2><label class="gallery-choice"><input type="radio" name="choice" checked>Design</label><label class="gallery-choice"><input type="radio" name="choice">Code</label><label class="gallery-choice"><input type="checkbox" checked>Selected</label><label class="gallery-choice"><input type="checkbox">Optional</label><label class="gallery-range-label"><span>Progress<output>68%</output></span><div class="gallery-range"><div><i style="width:68%"></i></div><input type="range" aria-label="Progress" min="0" max="100" value="68"></div></label></section><section class="sample-card"><h2>Menu & layers</h2>${select('gallery-category')}<button class="sample-button sample-secondary" data-open-dialog>Open dialog</button></section></div>${table()}`; }
export function renderVisualDocument(spec: VisualSpec, assets: VisualAssets, options: {
    layout?: VisualLayout | 'gallery' | 'showcase' | 'motion';
    title?: string;
    description?: string;
    device?: 'web' | 'mobile';
    locale?: string;
    linkProjectAssets?: boolean;
} = {}): string {
    const layout = options.layout ?? spec.selection.layout, title = '__EM_VISUAL_TITLE__', description = '__EM_VISUAL_DESCRIPTION__';
    if (layout === 'showcase' || layout === 'motion') {
        const localized = { ...spec, selection: { ...spec.selection, locale: options.locale === 'en' ? 'en' as const : options.locale ? 'zh-CN' as const : spec.selection.locale } };
        const page = renderShowcase(localized, layout === 'motion').replace(/class="sc-page[^"]*"/, match => `${match} data-device="${options.device ?? 'web'}"`);
        if (options.linkProjectAssets) {
            return `<!DOCTYPE html>
<html lang="${localized.selection.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(options.title || 'Design showcase')}</title>
<link rel="stylesheet" href="theme.css">
<link rel="stylesheet" href="components.css">
</head>
<body>
<div class="visual-project visual-showcase-project" data-easymint-root data-layout="${spec.selection.layout}" data-style="${spec.selection.styleId}" data-effect="${spec.selection.effect}">
<main class="sample-main">${page}</main>
</div>
<script src="runtime.js"></script>
</body>
</html>
`;
        }
        const runtime = assets.runtime;
        return `<!DOCTYPE html><html lang="${localized.selection.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(options.title || 'Design showcase')}</title><style data-easymint-theme>${deriveThemeCss(spec, assets.photo)}</style><style data-easymint-components>${assets.css.replace(/<\/style/gi, '<\\/style')}</style></head><body><div class="visual-project visual-showcase-project" data-easymint-root data-layout="${spec.selection.layout}" data-style="${spec.selection.styleId}" data-effect="${spec.selection.effect}"><main class="sample-main">${page}</main></div><script data-easymint-runtime>${runtime.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
    }
    const top = `<header class="visual-top"><strong>${title}</strong><div class="visual-actions">${button('Overview', false)}${button('Create project', true)}</div></header>`;
    const body = layout === 'gallery' ? gallery() : layout === 'landing' ? `<div class="visual-split"><section><span class="visual-eyebrow">DESIGNED FOR EVERYDAY</span><h1>${title}</h1><p>${description}</p><div class="visual-actions">${button('Get started')}${button('Explore', false)}</div></section>${artwork(spec)}</div>${cards()}<section class="sample-card"><h2>Room for what matters.</h2><p>${description}</p>${button('Start creating')}</section>` : layout === 'form' ? `<h1>${title}</h1><p>${description}</p>${form()}` : layout === 'detail' ? `<div class="visual-split">${artwork(spec)}<section class="sample-card"><span class="visual-eyebrow">PROJECT / 01</span><h1>${title}</h1><p>${description}</p><div class="visual-progress"><i></i></div><div class="visual-actions" style="margin-top:24px">${button('Continue')}${button('Details', false)}</div></section></div>${cards()}` : `<div class="visual-split"><section><span class="visual-eyebrow">YOUR WORKSPACE</span><h1>${title}</h1><p>${description}</p>${select('dashboard-category')}</section>${artwork(spec)}</div>${cards()}${table()}`;
    const sidebar = layout === 'dashboard' ? `<aside class="visual-sidebar"><strong>${title}</strong>${['Overview', 'Projects', 'Assets', 'Settings'].map((n, i) => `<button class="visual-nav" ${i ? '' : 'aria-current="page"'}>${n}</button>`).join('')}</aside>` : '';
    const css = `<style data-easymint-theme>${deriveThemeCss(spec, assets.photo)}</style><style data-easymint-components>${assets.css.replace(/<\/style/gi, '<\\/style')}</style>`;
    const runtime = `<script data-easymint-runtime>${assets.runtime.replace(/<\/script/gi, '<\\/script')}</script>`;
    let html = `<!DOCTYPE html><html lang="${options.locale ?? spec.selection.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>__EM_VISUAL_CSS__</head><body><div class="sample-app sample-gallery visual-project" data-easymint-root data-layout="${layout}" data-device-policy="${options.device ?? 'auto'}" data-style="${spec.selection.styleId}" data-device="${options.device ?? 'web'}" data-effect="${spec.selection.effect}" data-palette="${spec.selection.palette}">${sidebar}<main class="sample-main"><div class="visual-content">${top}${body}<p class="visual-status" role="status" aria-live="polite"></p></div></main><dialog class="gallery-modal-card"><h2>Ready to continue?</h2><p>${description}</p><div class="visual-actions"><button class="sample-button sample-primary" data-close-dialog>Continue</button><button class="sample-button sample-secondary" data-close-dialog>Cancel</button></div></dialog></div>__EM_VISUAL_RUNTIME__</body></html>`;
    if ((options.locale ?? spec.selection.locale) !== 'en') {
        const copy: Record<string, string> = { "Design system": "设计体系", "Mobile app": "移动应用", "Create project": "新建项目", "In progress": "进行中", "Get started": "开始使用", "Start creating": "开始创建", "Room for what matters.": "为重要的事留出空间。", "Ready to continue?": "准备好继续了吗？", "Open dialog": "打开弹窗", "Receive updates": "接收更新", "Your name": "你的名字", "Added later": "后来加入", "Projects": "项目", "Progress": "进度", "Team": "团队", "Name": "名称", "Status": "状态", "Ready": "就绪", "Website": "网站", "Email": "邮箱", "Notes": "备注", "Category": "分类", "Save": "保存", "Cancel": "取消", "Design": "设计", "Development": "开发", "Documents": "文档", "Buttons": "按钮", "Primary": "主要按钮", "Secondary": "次要按钮", "Disabled": "禁用", "Inputs": "输入", "Message": "消息", "Selection": "选择", "Code": "开发", "Selected": "已选", "Optional": "可选", "Menu & layers": "菜单与浮层", "Overview": "概览", "Explore": "探索", "Continue": "继续", "Details": "详情", "Assets": "素材", "Settings": "设置" };
        for (const [from, to] of Object.entries(copy).sort((a, b) => b[0].length - a[0].length))
            html = html.replaceAll(from, to);
    }
    const replacements: Record<string, string> = { TITLE: escapeHtml(options.title || spec.selection.projectName || 'Studio'), DESCRIPTION: escapeHtml(options.description || spec.selection.projectDescription || (spec.selection.locale === 'en' ? 'A place to make your next idea real.' : '将想法变为现实，让每一步清晰可见。')), CSS: css, RUNTIME: runtime };
    return html.replace(/__EM_VISUAL_(TITLE|DESCRIPTION|CSS|RUNTIME)__/g, (_match, key: string) => replacements[key]!);
}
