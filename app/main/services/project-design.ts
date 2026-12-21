import { LIQUID_PRESETS } from '../../shared/visual-design/liquid-contract';
import { createSceneContract, sceneImplementationGuide } from "../../shared/visual-design/scene-contract";
import { showcaseRuntimeSource } from "../../shared/visual-design/showcase-runtime";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { getResourcesDir } from "../utils/paths";
import { createVisualSpec, parseVisualSpec, resolvedComponents, visualSpecPrompt, VISUAL_LAYOUTS, VISUAL_SPEC_VERSION, STYLE_PACK_VERSION, type VisualSelection, type VisualSpec } from "../../shared/visual-design/spec";
import { deriveThemeCss, renderVisualDocument, VISUAL_STYLE_FILES, type VisualAssets } from "../../shared/visual-design/document";
import { updatePrototypeHtml } from "./project-design-html";
const DIR = '.easymint/design';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
const allowed = (relative: string) => relative === 'prototype/index.html' || relative === '.easymint/project-profile.json' || /^\.easymint\/design\/(?:visual-spec\.json|theme\.css|components\.css|runtime\.js|native-tokens\.json|LIQUID-(?:GLASS|USAGE)\.md|liquid-material\.agsl|liquid-material-source\.ts|liquid-webgl\.ts|liquid-android-reference\.kt|liquid-(?:app|template)-preset\.json|PORTING\.md|gallery\.html|export-(?:web|mobile)\.html|showcase(?:-mobile)?\.html|scene-source\.html|scene-contract\.json|DESIGN\.md|motion\.html|manifest\.json|templates\/template-(?:landing|dashboard|form|detail)\.html)$/.test(relative);
function target(root: string, relative: string): string {
    if (!allowed(relative))
        throw new Error('Invalid managed design path');
    const full = path.resolve(root, relative);
    let current = root;
    for (const part of path.relative(root, full).split(path.sep)) {
        current = path.join(current, part);
        try {
            if (fs.lstatSync(current).isSymbolicLink())
                throw new Error('Design path must not be a symbolic link');
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                throw error;
        }
    }
    return full;
}
function atomic(file: string, text: string) { fs.mkdirSync(path.dirname(file), { recursive: true }); const temp = file + '.' + randomUUID() + '.tmp'; try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
}
finally {
    if (fs.existsSync(temp))
        fs.unlinkSync(temp);
} }
interface Change {
    relative: string;
    before: string | null;
    after: string;
}
function journalPath(root: string) { const file = path.join(root, DIR, '.transaction.json'); target(root, `${DIR}/manifest.json`); try {
    if (fs.lstatSync(file).isSymbolicLink())
        throw new Error('Invalid design journal');
}
catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw error;
} return file; }
export function recoverProjectDesign(root: string): void {
    const journal = journalPath(root), raw = read(journal);
    if (raw === null)
        return;
    const changes = JSON.parse(raw) as Change[];
    if (!Array.isArray(changes) || changes.some(c => !allowed(c.relative) || (c.before !== null && typeof c.before !== 'string') || typeof c.after !== 'string'))
        throw new Error('Invalid design transaction');
    for (const c of changes) {
        const now = read(target(root, c.relative));
        if (now !== c.before && now !== c.after)
            throw new Error('Design recovery conflicts with a changed file; original files and transaction retained');
    }
    for (const c of [...changes].reverse()) {
        const file = target(root, c.relative);
        if (c.before === null) {
            if (fs.existsSync(file))
                fs.unlinkSync(file);
        }
        else
            atomic(file, c.before);
    }
    fs.unlinkSync(journal);
}
export function loadVisualAssets(resources = getResourcesDir()): VisualAssets {
    const dir = path.join(resources, 'visual-design');
    return { css: VISUAL_STYLE_FILES.map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n'), runtime: fs.readFileSync(path.join(dir, 'runtime.js'), 'utf8') + '\n' + showcaseRuntimeSource() };
}
export function readProjectDesign(root: string, readOnly = false): VisualSpec | null {
    if (!readOnly) recoverProjectDesign(root);
    else if (fs.existsSync(journalPath(root))) throw new Error('Project design recovery pending in read-only mode');
    const readProfile = () => {
        const profileText = read(target(root, '.easymint/project-profile.json'));
        return profileText === null ? undefined : JSON.parse(profileText);
    };
    // Only an explicit opt-out overrides an existing, independently usable spec.
    try { if (readProfile()?.visualSpec === null) return null; }
    catch { /* An unreadable auxiliary profile cannot invalidate the spec. */ }
    const text = read(target(root, `${DIR}/visual-spec.json`));
    if (text === null) {
        if (readProfile()?.visualSpec)
            throw new Error('Project visual specification is missing');
        return null;
    }
    return parseVisualSpec(JSON.parse(text));
}
export function projectDesignSection(root: string, readOnly = false): string {
    const spec = readProjectDesign(root, readOnly);
    if (spec && !readOnly)
        ensureProjectDesign(root);
    return spec ? `\n<easymint_project_visual>\n## Project visual system\n${visualSpecPrompt(spec)}\nThe code and files in this project are authoritative. Preserve user-edited files. Never switch to the legacy blue seed templates when this contract exists.\n</easymint_project_visual>\n` : '';
}
/** 视觉资源不可用时保留对话，并向模型明确说明约束缺失；不把文件内容或异常原文注入提示词。 */
export function safeProjectDesignSection(root: string, readOnly = false): string {
    try { return projectDesignSection(root, readOnly); }
    catch (error) {
        console.warn('[project-design] 视觉资源不可用：', error instanceof Error ? error.message : String(error));
        const conflict = error instanceof Error && error.message === 'Design recovery conflicts with a changed file; original files and transaction retained';
        const reason = conflict ? '视觉资源恢复与现有文件发生冲突，原文件和事务记录已保留。' : readOnly && error instanceof Error && error.message === 'Project design recovery pending in read-only mode' ? '项目有待恢复的视觉资源事务，当前只读执行保留原文件。' : '视觉配置或资源缺失、损坏或无法读取。';
        return `\n<easymint_project_visual>\n项目视觉约束暂不可用：${reason} 对普通对话继续处理；如果任务涉及设计或界面，先告知用户视觉约束未生效，检查现有项目文件并保留用户改动，不要假定默认视觉方案或擅自覆盖、删除设计资源。\n</easymint_project_visual>\n`;
    }
}
/** Optional, portable outputs. Reading a spec or entering design mode never creates them. */
export const designOutputs = [...VISUAL_LAYOUTS, 'gallery', 'export-web', 'export-mobile', 'liquid-kit'] as const;
export type DesignOutput = (typeof designOutputs)[number];
export function designOutputPath(kind: DesignOutput): string {
    if (kind === 'liquid-kit') return `${DIR}/LIQUID-USAGE.md`;
    if (kind === 'gallery' || kind === 'export-web' || kind === 'export-mobile') return `${DIR}/${kind}.html`;
    return `${DIR}/templates/template-${kind}.html`;
}
export function saveProjectDesign(root: string, selection: VisualSelection, platformSpec?: string, resources = getResourcesDir(), retainRollback?: (rollback: () => void) => void, output?: DesignOutput): VisualSpec {
    root = path.resolve(root);
    if (!fs.statSync(root).isDirectory())
        throw new Error('Project directory does not exist');
    recoverProjectDesign(root);
    const snapshot = new Map<string, string | null>();
    const before = (relative: string) => { if (!snapshot.has(relative))
        snapshot.set(relative, read(target(root, relative))); return snapshot.get(relative)!; };
    const assets = loadVisualAssets(resources), spec = createVisualSpec(selection), files = new Map<string, string>();
    const previous = before(`${DIR}/manifest.json`);
    const manifest = previous ? JSON.parse(previous) as {
        files: Record<string, string>;
    } : { files: {} };
    files.set(`${DIR}/visual-spec.json`, JSON.stringify(spec, null, 2) + '\n');
    files.set(`${DIR}/theme.css`, deriveThemeCss(spec));
    files.set(`${DIR}/components.css`, assets.css);
    files.set(`${DIR}/runtime.js`, assets.runtime);
    files.set(`${DIR}/native-tokens.json`, JSON.stringify({ schemaVersion: 1, source: 'visual-spec.json', platforms: spec.selection.targets, primitive: spec.primitive, semantic: spec.semantic, components: resolvedComponents(spec), states: spec.states, material: { ...spec.material, ...(spec.selection.styleId === 'liquid-glass' ? { liquidGlass: LIQUID_PRESETS.app.parameters } : {}) } }, null, 2) + '\n');
    files.set(`${DIR}/PORTING.md`, '# Visual implementation contract\n\nWeb/Electron: reuse theme.css, components.css and runtime.js. Read DESIGN.md and scene-contract.json first. Read scene-source.html for the matching markup and use showcase.html and showcase-mobile.html to preview both sizes. In preset mode they are the selected complete product scene: reuse its defining layout, useful controls and material layers. In brief mode they are an optional neutral base; the user brief determines composition, materials and motion, including whether animation is needed. Templates and gallery are legacy compatibility starters, not the selected direction. There is no per-style motion destination. Link the project-relative files from a prototype, or request set_project_design(output: export-web or export-mobile) for a self-contained HTML file. Preserve the CSS classes, component states and material layers.\n\nNative Flutter/SwiftUI/Compose/React Native: the HTML showcase is a visual and interaction reference, not an implementation to copy. Use native-tokens.json as the decision source. Translate semantic colors, typography, spacing, radii, shadows and component states into the target toolkit; prefer platform navigation, controls and motion over reproducing DOM structure. Do not copy CSS strings into native properties. Declare unsupported effects instead of silently switching styles; provide the actual target preview before claiming parity.\n\n| Web effect | Native treatment |\n| --- | --- |\n| glass / liquid-glass blur and refraction | system material or blur+tint, with a declared fallback; refraction only when the target can draw it |\n| claymorphism / skeuomorphism layered shadows and texture | native elevation/shadow layers and asset textures |\n| retro print grain / halftone | static texture asset, not a runtime CSS filter |\n| tech canvas / 3D scan | simplified static or native-rendered equivalent; declare unsupported motion |\n\nTo change an existing prototype layout, request its layout via set_project_design(output) to generate only that standalone template, then merge its content, keeping data-easymint-root and data-layout, then call set_project_design with that layout. This adoption is checked before saving.\n\nUpdate appearance through set_project_design. It preserves edited managed files by reporting a conflict. User overrides belong in a separate project stylesheet, not in the generated theme. Brand references are inspirations; use the same available font stack in preview and implementation.\n');
    const title = spec.selection.projectName || path.basename(root);
    // Old saves already promised these exact paths as standalone exports. Only compact
    // newly created/previously linked previews: existing consumers may copy a single file.
    const linkedPreview = (file: string) => !before(`${DIR}/${file}`)?.includes('<style data-easymint-components>');
    files.set(`${DIR}/showcase.html`, renderVisualDocument(spec, assets, { layout: 'showcase', title, linkProjectAssets: linkedPreview('showcase.html') }));
    files.set(`${DIR}/scene-source.html`, renderVisualDocument(spec, assets, { layout: 'showcase', title, linkProjectAssets: true }));
    files.set(`${DIR}/showcase-mobile.html`, renderVisualDocument(spec, assets, { layout: 'showcase', device: 'mobile', title, linkProjectAssets: linkedPreview('showcase-mobile.html') }));
    // Once an output has been explicitly materialized, maintain it in place while it exists.
    // Do not recreate old user-deleted exports. Unmanaged existing files retain conflict protection.
    const wanted = (kind: DesignOutput) => output === kind ||
        (Object.hasOwn(manifest.files, designOutputPath(kind)) && before(designOutputPath(kind)) !== null);
    for (const kind of ['export-web','export-mobile'] as const) if (wanted(kind))
        files.set(designOutputPath(kind), renderVisualDocument(spec, assets, {layout:'showcase', title, device:kind==='export-mobile'?'mobile':'web'}));
    if (output==='liquid-kit' && spec.selection.styleId!=='liquid-glass') throw new Error('Liquid Glass reference kit requires the liquid-glass visual style');
    if (spec.selection.styleId === 'liquid-glass' && wanted('liquid-kit')) {
        const materialRoot = path.join(resources, 'visual-design');
        for (const [source, destination] of [
            ['liquid-usage.md','LIQUID-USAGE.md'],
            ['liquid-material.agsl','liquid-material.agsl'],
            ['liquid-app-preset.json','liquid-app-preset.json'],
            ['liquid-template-preset.json','liquid-template-preset.json'],
            ['liquid-android-reference.kt','liquid-android-reference.kt'],
        ]) files.set(`${DIR}/${destination}`, fs.readFileSync(path.join(materialRoot, source!), 'utf8'));
        files.set(`${DIR}/liquid-material-source.ts`, fs.readFileSync(path.join(materialRoot, 'liquid-material-source.txt'), 'utf8'));
        files.set(`${DIR}/liquid-webgl.ts`, fs.readFileSync(path.join(materialRoot, 'liquid-webgl-source.txt'), 'utf8'));
    }
    if (spec.selection.styleId === 'liquid-glass') {
        files.set(`${DIR}/PORTING.md`, files.get(`${DIR}/PORTING.md`)! + '\nLiquid Glass: request set_project_design(output: liquid-kit) only when source integration needs the portable kit, then read LIQUID-USAGE.md before choosing an implementation. WebGL 2 suits directly rendered backgrounds; dynamic DOM capture can lag and may need a frosted fallback. Android AGSL source and the shared kernel are supplied; iOS 26+ can use native system glass with a declared fallback. Harmony native requires a separate platform implementation.\n');
    }
    files.set(`${DIR}/scene-contract.json`, JSON.stringify(createSceneContract(spec), null, 2)+'\n');
    files.set(`${DIR}/DESIGN.md`, sceneImplementationGuide(spec));
    if (wanted('gallery')) files.set(`${DIR}/gallery.html`, renderVisualDocument(spec, assets, { layout: 'gallery', title }));
    for (const layout of VISUAL_LAYOUTS) if (wanted(layout))
        files.set(`${DIR}/templates/template-${layout}.html`, renderVisualDocument(spec, assets, { layout, title }));
    const profileFile = '.easymint/project-profile.json';
    const oldProfile = before(profileFile);
    const profile = oldProfile ? JSON.parse(oldProfile) : {};
    if (platformSpec !== undefined)
        profile.platformSpec = platformSpec;
    profile.visualSpec = `${DIR}/visual-spec.json`;
    files.set(profileFile, JSON.stringify(profile, null, 2) + '\n');
    const prototype = before('prototype/index.html');
    if (prototype !== null) {
        const oldSpec = before(`${DIR}/visual-spec.json`);
        if (!oldSpec) throw new Error('Prototype theme is not linked; establish its project visual specification first. Nothing was overwritten.');
        const updated = updatePrototypeHtml(prototype, {
            root, previous: parseVisualSpec(JSON.parse(oldSpec)), next: spec,
            resources: ([['theme','style','theme.css'],['components','style','components.css'],['runtime','script','runtime.js']] as const).map(([marker,tag,file]) => ({ marker,tag,file,before:before(`${DIR}/${file}`),after:files.get(`${DIR}/${file}`)! })),
            templates: [...VISUAL_LAYOUTS.filter(layout=>files.has(designOutputPath(layout))).map(layout => ({ before: before(`${DIR}/templates/template-${layout}.html`) ?? '', after: files.get(`${DIR}/templates/template-${layout}.html`)! })), { before: before(`${DIR}/showcase.html`)??'', after: files.get(`${DIR}/showcase.html`)! }, { before: before(`${DIR}/showcase-mobile.html`)??'', after: files.get(`${DIR}/showcase-mobile.html`)! }],
        });
        if (updated !== prototype)
            files.set('prototype/index.html', updated);
    }
    for (const [relative, after] of files) {
        if (relative === profileFile || relative === 'prototype/index.html')
            continue;
        const original = before(relative);
        if (original !== null && original !== after && (!manifest.files[relative] || hash(original) !== manifest.files[relative]))
            throw new Error(`Design file has user changes: ${relative}. Nothing was overwritten.`);
    }
    // An inactive material kit can still be imported by app code. Preserve its last
    // known ownership without touching disk. A later re-selection must still detect edits.
    const retained = Object.entries(manifest.files).filter(([r]) => r.startsWith(DIR + '/') && allowed(r) && !files.has(r));
    const managed = [...files].filter(([r]) => r !== profileFile && r !== 'prototype/index.html')
        .map(([r,text]) => [r,hash(text)]);
    files.set(`${DIR}/manifest.json`, JSON.stringify({ schemaVersion: VISUAL_SPEC_VERSION,
        packVersion: STYLE_PACK_VERSION, files: Object.fromEntries([...retained, ...managed]) }, null, 2) + '\n');
    const changes: Change[] = [...files].map(([relative, after]) => ({ relative, before: before(relative), after })).filter(c => c.before !== c.after);
    if (!changes.length)
        return spec;
    const journal = journalPath(root);
    atomic(journal, JSON.stringify(changes));
    try {
        for (const c of changes) {
            const file = target(root, c.relative);
            if (read(file) !== c.before)
                throw new Error('Project design changed during save');
            atomic(file, c.after);
        }
        fs.unlinkSync(journal);
    }
    catch (error) {
        recoverProjectDesign(root);
        throw error;
    }
    retainRollback?.(() => {
        if (read(journal) !== null || changes.some(c => read(target(root, c.relative)) !== c.after)) {
            throw new Error('Design recovery conflicts with a changed file; original files and transaction retained');
        }
        atomic(journal, JSON.stringify(changes));
        recoverProjectDesign(root);
    });
    return spec;
}

/** Save the assets for the creation flow and return a guarded undo until rules commit. */
export function saveCreationProjectAssets(root: string, platformSpec: string, selection?: VisualSelection, resources?: string): () => void {
    if (selection) {
        let rollback = () => {};
        saveProjectDesign(root, selection, platformSpec, resources, undo => { rollback = undo; });
        return rollback;
    }
    recoverProjectDesign(root);
    const file = target(root, '.easymint/project-profile.json');
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('项目配置不是普通文件，已保留原件；未应用新配置');
    const previous = read(file);
    const content = JSON.stringify({ ...(previous === null ? {} : JSON.parse(previous)), platformSpec, visualSpec: null, savedAt: Date.now() }, null, 2);
    atomic(file, content);
    return () => {
        const current = target(root, '.easymint/project-profile.json');
        if (read(current) !== content) throw new Error('项目配置已被其他程序修改，保留当前内容');
        if (previous === null) fs.unlinkSync(current);
        else atomic(current, previous);
    };
}
export function ensureProjectDesign(root: string): boolean {
    const spec = readProjectDesign(root);
    if (!spec)
        return false;
    for (const name of ['theme.css', 'components.css', 'runtime.js', 'native-tokens.json'])
        if (!fs.existsSync(target(root, `${DIR}/${name}`)))
            throw new Error(`Project visual asset missing: ${name}. Restore the project design before generation.`);
    const scene = read(target(root, `${DIR}/scene-contract.json`));
    if (scene === null) {
        // Early visual packs use the four project-local layouts in place of scene sources.
        for (const layout of VISUAL_LAYOUTS) {
            const name = `templates/template-${layout}.html`;
            if (!fs.existsSync(target(root,`${DIR}/${name}`))) throw new Error(`Project visual asset missing: ${name}. Restore the project design before generation.`);
        }
    } else {
        const names = ['DESIGN.md', 'showcase.html', 'showcase-mobile.html'];
        if (JSON.parse(scene).sources?.markup === 'scene-source.html') names.push('scene-source.html');
        for (const name of names)
            if (!fs.existsSync(target(root, `${DIR}/${name}`)))
                throw new Error(`Project visual asset missing: ${name}. Restore the project design before generation.`);
    }
    return true;
}
