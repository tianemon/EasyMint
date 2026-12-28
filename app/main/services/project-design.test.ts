import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { type DesignOutput, designOutputPath, safeProjectDesignSection, saveProjectDesign, readProjectDesign, projectDesignSection, ensureProjectDesign, loadVisualAssets, recoverProjectDesign } from './project-design';
import { createVisualSpec, visualVariables, presetFromVisualSpec, parseVisualSpec, BRAND_REFERENCES } from '../../shared/visual-design/spec';
import { STYLE_PRESETS } from '../../shared/visual-design/presets';
import { deriveThemeCss, renderVisualDocument } from '../../shared/visual-design/document';
vi.mock('electron', () => ({ app: { isPackaged: false } }));
const roots: string[] = [];
const root = () => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'em-design-')); roots.push(r); return r; };
const resources = path.resolve('resources');
const emit = (project:string, output: DesignOutput) => {
    const spec = readProjectDesign(project)!;
    saveProjectDesign(project,spec.selection,undefined,resources,undefined,output);
    return path.join(project, designOutputPath(output));
};
afterEach(() => { vi.restoreAllMocks(); for (const r of roots.splice(0))
    fs.rmSync(r, { recursive: true, force: true }); });
describe('project visual pipeline', () => {
    it('ships the shared WebGL kernel, platform presets and native references with the liquid template', () => {
        const r = root();
        saveProjectDesign(r, {styleId:'liquid-glass'}, 'technical', resources);
        const dir = path.join(r,'.easymint/design');
        expect(fs.existsSync(path.join(dir,'LIQUID-USAGE.md'))).toBe(false);
        emit(r,'liquid-kit');
        for (const file of ['LIQUID-USAGE.md','liquid-material.agsl','liquid-material-source.ts','liquid-webgl.ts','liquid-android-reference.kt','liquid-app-preset.json','liquid-template-preset.json']) {
            expect(fs.existsSync(path.join(dir,file))).toBe(true);
        }
        expect(fs.existsSync(path.join(dir,'LIQUID-GLASS.md'))).toBe(false);
        const usage = fs.readFileSync(path.join(dir,'LIQUID-USAGE.md'),'utf8');
        expect(usage).toContain('# Liquid Glass integration');
        for (const guidance of ['Web / Electron', '真实 DOM', '安卓原生 App', 'iOS 原生 App', '鸿蒙原生 App', '可能卡顿、延迟', '磨砂', '不含折射与色散']) {
            expect(usage).toContain(guidance);
        }
        expect(usage).toBe(fs.readFileSync(path.join(resources,'visual-design/liquid-usage.md'),'utf8'));
        expect(usage).not.toContain('private_docs');
        expect(usage).not.toContain('## Capture continuity and surface use');
        expect(usage).not.toContain('已确认的视觉经验');
        const app = JSON.parse(fs.readFileSync(path.join(dir,'liquid-app-preset.json'),'utf8'));
        const web = JSON.parse(fs.readFileSync(path.join(dir,'liquid-template-preset.json'),'utf8'));
        expect(app.parameters.blur).toBe(2.5);
        expect(web.parameters.blur).toBe(0.2);
        const contract = JSON.parse(fs.readFileSync(path.join(dir,'scene-contract.json'),'utf8'));
        expect(contract.opticalMaterial.primaryWebBackend).toBe('webgl2');
        expect(fs.readFileSync(path.join(dir,'DESIGN.md'),'utf8')).toContain('Read LIQUID-USAGE.md');
        expect(fs.readFileSync(path.join(dir,'PORTING.md'),'utf8')).toContain('Android AGSL source');
        expect(fs.readFileSync(path.join(dir,'liquid-webgl.ts'),'utf8')).toContain("'./liquid-template-preset.json'");
    });

    it('selects the native Android implementation before export and ships a self-contained MintLens module', () => {
        const r=root(),dir=path.join(r,'.easymint/design');
        const file=(name:string)=>fs.readFileSync(path.join(dir,name),'utf8');
        saveProjectDesign(r,{styleId:'liquid-glass',effect:'standard',targets:['android-mobile']},undefined,resources);
        expect(projectDesignSection(r)).toContain('Android MintLens');
        for(const name of ['DESIGN.md','PORTING.md']){
            expect(file(name)).toContain('EasyMint Android / MintLens');
            expect(file(name)).toContain('mint-lens/android/src/main/java/em/lens/LensModule.kt');
        }
        const native=JSON.parse(file('native-tokens.json')).material;
        expect(native.blur).toBe(2.5);
        expect(native.liquidGlass.travel).toBe(2.15);
        expect(native.android.frostOpacity).toBe(.5);
        const optical=JSON.parse(file('scene-contract.json')).opticalMaterial;
        expect(optical.platforms.web.mobileHtmlIsNative).toBe(false);
        expect(optical.platforms.android.minimumOpticalApi).toBe(33);
        expect(JSON.parse(file('scene-contract.json')).workflow.join(' ')).toContain('Use native MintLens for Android');
        expect(file('DESIGN.md')).toContain('Use platform-native motion');
        expect(optical.platforms.android.resolvedOverrides).toEqual(native.android.resolvedOverrides);
        expect(fs.existsSync(path.join(dir,'mint-lens'))).toBe(false);
        emit(r,'liquid-kit');
        const module=file(native.android.source);
        expect(module).not.toContain('ChatImeDockView');
        expect(module).not.toContain('ContentEdgeView');
        expect(module).toContain('RenderEffect.createChainEffect(lens, blur)');
        expect(module).toContain('selectionShader');
        expect(JSON.parse(file('mint-lens/expo-module.config.json')).android.modules).toEqual(['em.lens.LensModule']);
        const inputAssets = [...module.matchAll(/context\.assets\.open\("([^"]+)"\)/g)];
        expect(inputAssets.map(asset=>asset[1]).sort()).toEqual(['em-liquid-app.json','em-liquid-material.agsl']);
        for(const asset of inputAssets){
            expect(file('mint-lens/android/src/main/assets/'+asset[1])).not.toEqual('');
        }
        expect(file(native.android.rawPreset)).toEqual(file('liquid-app-preset.json'));
        expect(JSON.parse(file(native.android.rawPreset)).parameters.travel).toBe(.86);
        expect(file(native.android.shader)).toEqual(file('liquid-material.agsl'));
        expect(file('liquid-webgl.ts')).toContain("'./liquid-optics.json'");
        expect(file('mint-lens/LICENSE')).toContain('MIT License');
        expect(file('mint-lens/LiquidSurface.tsx')).toContain('LensBackdrop');
        expect(file(native.android.binding)).toContain('requireNativeViewManager');
        fs.appendFileSync(path.join(dir,native.android.source),'\n// custom adapter');
        expect(()=>emit(r,'liquid-kit')).toThrow('user changes');
        expect(file(native.android.source)).toContain('custom adapter');
    });
    it.each(STYLE_PRESETS.map(style=>style.id))('persists the actual %s preview theme, optional standalone layout, controls and native projection', styleId => {
        const r = root(), spec = saveProjectDesign(r, { styleId, targets: ['web', 'ios-mobile'] }, 'technical', resources);
        const dir = path.join(r, '.easymint/design');
        expect(readProjectDesign(r)).toEqual(spec);
        const theme = deriveThemeCss(spec, loadVisualAssets(resources).photo);
        expect(fs.readFileSync(path.join(dir, 'theme.css'), 'utf8')).toBe(theme);
        if (styleId === 'luxury' || styleId === 'editorial') {
            const sheet = styleId === 'luxury' ? 'atelier' : 'architecture';
            const photo = fs.readFileSync(path.resolve('assets/visual-photos', sheet + '.webp'), 'base64');
            expect(() => deriveThemeCss(spec)).toThrow('Missing scene photo provider');
            expect(theme).toContain('data:image/webp;base64,' + photo);
            expect(fs.readFileSync(emit(r, 'export-web'), 'utf8')).toContain(theme);
        } else expect(theme).not.toContain('data:image/webp');
        expect(fs.existsSync(path.join(dir,'templates'))).toBe(false);
        const html = fs.readFileSync(emit(r,'form'), 'utf8');
        expect(fs.readdirSync(path.join(dir,'templates'))).toEqual(['template-form.html']);
        expect(html).toContain(theme);
        expect(html).toContain(`data-style="${styleId}"`);
        expect(html).toContain('sample-button');
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'native-tokens.json'), 'utf8')).components).toEqual(presetFromVisualSpec(spec).recipes);
        expect(ensureProjectDesign(r)).toBe(true);
        expect(projectDesignSection(r)).toContain('visual-spec.json');
        expect(JSON.parse(fs.readFileSync(path.join(r, '.easymint/project-profile.json'), 'utf8')).platformSpec).toBe('technical');
    });
    it('does not convert a historical standalone showcase into a file that needs external assets', () => {
        const r=root(), spec=saveProjectDesign(r,{styleId:'flat'},undefined,resources);
        const dir=path.join(r,'.easymint/design'), key='.easymint/design/showcase.html';
        const legacy=renderVisualDocument(spec,loadVisualAssets(resources),{layout:'showcase',title:path.basename(r)});
        fs.writeFileSync(path.join(r,key),legacy);
        const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
        manifest.files[key]=createHash('sha256').update(legacy).digest('hex');
        fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));
        saveProjectDesign(r,{styleId:'glass'},undefined,resources);
        expect(fs.readFileSync(path.join(r,key),'utf8')).toContain('data-easymint-runtime');
        expect(fs.readFileSync(path.join(dir,'showcase-mobile.html'),'utf8')).toContain('src="runtime.js"');
    });
    it('leaves used material sources intact when switching styles and does not invent unused sources', () => {
        const r=root(), dir=path.join(r,'.easymint/design');
        saveProjectDesign(r,{styleId:'liquid-glass'},undefined,resources);
        saveProjectDesign(r,{styleId:'flat'},undefined,resources);
        expect(fs.existsSync(path.join(dir,'liquid-material.agsl'))).toBe(false);
        saveProjectDesign(r,{styleId:'liquid-glass'},undefined,resources);
        emit(r,'liquid-kit');
        const kernel=path.join(dir,'liquid-material.agsl');
        fs.appendFileSync(kernel,'\n// local edits');
        saveProjectDesign(r,{styleId:'flat'},undefined,resources);
        expect(fs.readFileSync(kernel,'utf8')).toContain('local edits');
        expect(JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8')).files['.easymint/design/liquid-material.agsl']).toBeTruthy();
        expect(()=>saveProjectDesign(r,{styleId:'liquid-glass'},undefined,resources)).toThrow('user changes');
    });

    it('marks a custom brief without presenting the neutral base as the selected style', () => {
        const r = root(), spec = saveProjectDesign(r, { styleId: 'A calm editorial banking app' }, undefined, resources);
        expect(spec.selection.styleId).toBe('minimalism');
        expect(spec.selection.brief).toContain('banking');
        const dir = path.join(r, '.easymint/design');
        const contract = JSON.parse(fs.readFileSync(path.join(dir, 'scene-contract.json'), 'utf8'));
        expect(contract.mode).toBe('brief');
        expect(contract.note).toContain('not the selected style');
        expect(fs.readFileSync(path.join(dir, 'PORTING.md'), 'utf8')).toContain('not an implementation to copy');
        const design = fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8');
        expect(design).toContain('# Direction: user brief');
        expect(design).toContain('neutral structural');
        expect(design).not.toContain('# Selected scene:');
        const prompt = projectDesignSection(r);
        expect(prompt).toContain('brief-driven project');
        expect(prompt).not.toContain('primary reference is the actual selected scene');
        const preset = saveProjectDesign(root(), { styleId: 'flat' }, undefined, resources);
        expect(preset.selection.brief).toBe('');
        const undescribedRoot = root();
        const undescribed = saveProjectDesign(undescribedRoot, { styleId: 'custom' }, undefined, resources);
        expect(undescribed.selection.brief).toBe('custom');
        expect(projectDesignSection(undescribedRoot)).toContain('without a description');
    });
    it('does not impose preset composition or animation on a static custom brief', () => {
        const r = root();
        const brief = '纯黑白静态界面，不使用入场动画';
        saveProjectDesign(r, { styleId: brief }, undefined, resources);
        const dir = path.join(r, '.easymint/design');
        const contract = JSON.parse(fs.readFileSync(path.join(dir, 'scene-contract.json'), 'utf8'));
        expect(contract.brief).toBe(brief);
        expect(contract).not.toHaveProperty('motion');
        expect(contract).not.toHaveProperty('composition');
        expect(contract.neutralBase.motion).toBeDefined();
        expect(contract.neutralBase.usage).toContain('Optional reference only');
        expect(contract.workflow.join(' ')).not.toContain('Treat the scene motion scenario and acceptance criteria as requirements');
        const guide = fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8');
        expect(guide).toContain(brief);
        expect(guide).toContain('explicit static or reduced-motion requests take priority');
        expect(guide).not.toContain('## Motion and scenario requirements');
        expect(guide).not.toContain('Preserve its characteristic hierarchy');
        expect(guide).not.toContain('Do not remove its runtime');
        expect(projectDesignSection(r)).toContain('base composition, materials and motion are optional');
        expect(fs.readFileSync(path.join(dir, 'PORTING.md'), 'utf8')).toContain('including whether animation is needed');
        const presetRoot = root();
        saveProjectDesign(presetRoot, { styleId: 'tech' }, undefined, resources);
        const presetDir = path.join(presetRoot, '.easymint/design');
        expect(JSON.parse(fs.readFileSync(path.join(presetDir, 'scene-contract.json'), 'utf8')).motion).toBeDefined();
        expect(fs.readFileSync(path.join(presetDir, 'DESIGN.md'), 'utf8')).toContain('## Motion and scenario requirements');
    });
    it('updates the theme while retaining technical metadata and legacy/custom files', () => { const r = root(); fs.mkdirSync(path.join(r, '.easymint/templates'), { recursive: true }); fs.writeFileSync(path.join(r, '.easymint/templates/template-form.html'), 'user legacy'); saveProjectDesign(r, { styleId: 'flat' }, 'technical', resources); const updated = saveProjectDesign(r, { styleId: 'glass', effect: 'subtle', brandId: 'apple' }, undefined, resources); expect(updated.selection.styleId).toBe('glass'); expect(readProjectDesign(r)).toEqual(updated); expect(fs.readFileSync(path.join(r, '.easymint/templates/template-form.html'), 'utf8')).toBe('user legacy'); expect(JSON.parse(fs.readFileSync(path.join(r, '.easymint/project-profile.json'), 'utf8')).platformSpec).toBe('technical'); });
    it('updates managed prototype style blocks and preserves actual user content', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, 'tech', resources); fs.mkdirSync(path.join(r, 'prototype')); const template = fs.readFileSync(emit(r,'dashboard'), 'utf8').replace('YOUR WORKSPACE', 'USER CONTENT'); fs.writeFileSync(path.join(r, 'prototype/index.html'), template); const spec = saveProjectDesign(r, { styleId: 'glass' }, undefined, resources); const output = fs.readFileSync(path.join(r, 'prototype/index.html'), 'utf8'); expect(output).toContain('USER CONTENT'); expect(output.match(/<div class="sample-app[^>]+>/)?.[0]).toContain('data-style="glass"'); expect(output.match(/<div class="sample-app[^>]+>/)?.[0]).not.toContain('data-style="flat"'); expect(output).toContain(deriveThemeCss(spec)); expect(output).not.toContain(deriveThemeCss(createVisualSpec({ styleId: 'flat' }))); });
    it('updates a prototype importing canonical project files and preserves its body', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, 'tech', resources); fs.mkdirSync(path.join(r, 'prototype')); let template = fs.readFileSync(emit(r,'dashboard'), 'utf8'); for (const [marker, tag, file] of [['theme', 'style', 'theme.css'], ['components', 'style', 'components.css'], ['runtime', 'script', 'runtime.js']])
        template = template.replace(new RegExp(`<${tag} data-easymint-${marker}>[\\s\\S]*?</${tag}>`), tag === 'style' ? `<link rel="stylesheet" href="../.easymint/design/${file}">` : `<script src="../.easymint/design/${file}"></script>`); fs.writeFileSync(path.join(r, 'prototype/index.html'), template); saveProjectDesign(r, { styleId: 'glass' }, undefined, resources); expect(fs.readFileSync(path.join(r, 'prototype/index.html'), 'utf8').match(/<div class="sample-app[^>]+>/)?.[0]).toContain('data-style="glass"'); });
    it('allows a layout merge using an existing alternative template then adopts it atomically', () => { const r = root(); saveProjectDesign(r, { styleId: 'glass', layout: 'dashboard' }, 'tech', resources); fs.mkdirSync(path.join(r, 'prototype')); const file = path.join(r, 'prototype/index.html'); fs.writeFileSync(file, fs.readFileSync(emit(r,'dashboard'), 'utf8')); expect(() => saveProjectDesign(r, { styleId: 'glass', layout: 'form' }, undefined, resources)).toThrow('content merge'); const merged = fs.readFileSync(emit(r,'form'), 'utf8').replace('Studio', 'MERGED USER CONTENT'); fs.writeFileSync(file, merged); saveProjectDesign(r, { styleId: 'glass', layout: 'form' }, undefined, resources); expect(readProjectDesign(r)?.selection.layout).toBe('form'); expect(fs.readFileSync(file, 'utf8')).toContain('MERGED USER CONTENT'); });
    it('ships the selected scene, mobile source and implementation guide without a motion destination',()=>{
        for(const style of STYLE_PRESETS){const r=root();saveProjectDesign(r,{styleId:style.id},undefined,resources);
            const dir=path.join(r,'.easymint/design');
            const contract=JSON.parse(fs.readFileSync(path.join(dir,'scene-contract.json'),'utf8'));
            expect(contract.styleId).toBe(style.id);expect(contract.sources.mobile).toBe('showcase-mobile.html');
            expect(fs.readFileSync(path.join(dir,'DESIGN.md'),'utf8')).toContain('same renderers');
            expect(fs.readFileSync(path.join(dir,'showcase-mobile.html'),'utf8')).toContain('data-device="mobile"');
            expect(fs.existsSync(path.join(dir,'motion.html'))).toBe(false);
        }
    });
    it('keeps a scene prototype linked while updating its effect and preserving edited content',()=>{
        const r=root();saveProjectDesign(r,{styleId:'flat'},undefined,resources);fs.mkdirSync(path.join(r,'prototype'));
        const file=path.join(r,'prototype/index.html');fs.writeFileSync(file,fs.readFileSync(emit(r,'export-web'),'utf8').replace('日常精选','USER COLLECTION'));
        saveProjectDesign(r,{styleId:'flat',effect:'subtle'},undefined,resources);
        const html=fs.readFileSync(file,'utf8');expect(html).toContain('USER COLLECTION');expect(html).toContain('data-style="flat" data-effect="subtle" data-sc-mode="page"');
    });
    it('gives agents the actual scene markup below the read ceiling with lightweight previews and on-demand portable exports', () => {
        const r = root();
        saveProjectDesign(r, { styleId: 'minimalism' }, undefined, resources);
        const dir = path.join(r, '.easymint/design');
        const source = fs.readFileSync(path.join(dir, 'scene-source.html'), 'utf8');
        const preview = fs.readFileSync(path.join(dir, 'showcase.html'), 'utf8');
        expect(Buffer.byteLength(source)).toBeLessThan(50 * 1024);
        expect(source).toContain('href="components.css"');
        expect(source).toContain('src="runtime.js"');
        expect(source.match(/<main class="sample-main">[\s\S]*?<\/main>/u)?.[0])
            .toBe(preview.match(/<main class="sample-main">[\s\S]*?<\/main>/u)?.[0]);
        expect(preview).toContain('href="components.css"');
        expect(preview).not.toContain('data-easymint-runtime');
        for (const output of ['export-web','export-mobile'] as const) {
            const html = fs.readFileSync(emit(r,output),'utf8');
            expect(html).toContain('data-easymint-runtime');
            expect(html).not.toContain('href="components.css"');
        }
    });
    it('can adopt another scene only when its previous scene has no user changes',()=>{
        const r=root();saveProjectDesign(r,{styleId:'flat'},undefined,resources);fs.mkdirSync(path.join(r,'prototype'));
        const file=path.join(r,'prototype/index.html');fs.copyFileSync(emit(r,'export-web'),file);
        saveProjectDesign(r,{styleId:'business'},undefined,resources);expect(fs.readFileSync(file,'utf8')).toContain('data-sc-scene="operations"');
        fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('项目总览','USER WORKSPACE'));
        expect(()=>saveProjectDesign(r,{styleId:'editorial'},undefined,resources)).toThrow('scene has user changes');
        expect(fs.readFileSync(file,'utf8')).toContain('USER WORKSPACE');expect(readProjectDesign(r)?.selection.styleId).toBe('business');
    /** 连写四套 HTML/CSS（每次 saveProjectDesign 都重生成整套资源）。单跑约 1.7s，全量并行时
        磁盘 IO 争用会把它放大到 6s 以上，撞上 vitest 默认 5s —— 断言没失败，只是排队。 */
    }, 15000);
    it('refuses missing assets instead of providing a stale generation contract', () => { const r = root(); saveProjectDesign(r, { styleId: 'glass' }, '', resources); fs.unlinkSync(path.join(r, '.easymint/design/theme.css')); expect(() => projectDesignSection(r)).toThrow('asset missing'); });
    it('exports native component states and normalizes brand primitives without losing flat geometry', () => { const r = root(); const spec = saveProjectDesign(r, { styleId: 'flat', brandId: 'apple' }, '', resources); expect(spec.primitive.radius.primary).toBe('0px'); expect(spec.semantic.controls.primary.border).toContain(spec.semantic.accent); expect(spec.provenance.traits).toBeDefined(); expect(JSON.parse(fs.readFileSync(path.join(r, '.easymint/design/native-tokens.json'), 'utf8')).states).toEqual(spec.states); });
    it('refuses to leave an existing unlinked prototype silently unchanged', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, '', resources); fs.mkdirSync(path.join(r, 'prototype')); fs.writeFileSync(path.join(r, 'prototype/index.html'), '<h1>User prototype</h1>'); expect(() => saveProjectDesign(r, { styleId: 'glass' }, '', resources)).toThrow('not linked'); expect(readProjectDesign(r)?.selection.styleId).toBe('flat'); expect(fs.readFileSync(path.join(r, 'prototype/index.html'), 'utf8')).toBe('<h1>User prototype</h1>'); });
    it('refuses to overwrite any user-edited managed file, without partially changing the spec', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, '', resources); const before = readProjectDesign(r); fs.appendFileSync(path.join(r, '.easymint/design/components.css'), '\n/* user */'); expect(() => saveProjectDesign(r, { styleId: 'glass' }, '', resources)).toThrow('user changes'); expect(readProjectDesign(r)).toEqual(before); });
    it('recovers an interrupted update and never follows a managed symlink outside the project', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, '', resources); const file = path.join(r, '.easymint/design/theme.css'), before = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, 'partial'); fs.writeFileSync(path.join(r, '.easymint/design/.transaction.json'), JSON.stringify([{ relative: '.easymint/design/theme.css', before, after: 'partial' }])); recoverProjectDesign(r); expect(fs.readFileSync(file, 'utf8')).toBe(before); const outside = root(); fs.unlinkSync(file); fs.symlinkSync(path.join(outside, 'escape'), file); expect(() => saveProjectDesign(r, { styleId: 'glass' }, '', resources)).toThrow(); expect(fs.existsSync(path.join(outside, 'escape'))).toBe(false); });
    it('rolls back every file after a write failure and permits retry', () => { const r = root(); saveProjectDesign(r, { styleId: 'flat' }, 'tech', resources); const before = readProjectDesign(r); const rename = fs.renameSync; let failed = false; vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (!failed && path.basename(String(to)) === 'theme.css') {
        failed = true;
        throw Error('disk error');
    } return rename(from, to); }); expect(() => saveProjectDesign(r, { styleId: 'glass' }, 'tech', resources)).toThrow('disk error'); expect(readProjectDesign(r)).toEqual(before); vi.restoreAllMocks(); expect(saveProjectDesign(r, { styleId: 'glass' }, undefined, resources).selection.styleId).toBe('glass'); });
    it('keeps dark brand references readable on the selected light component material', () => { for (const brandId of ['framer', 'linear.app']) {
        const spec = createVisualSpec({ styleId: 'minimalism', brandId });
        const controls = presetFromVisualSpec(spec).recipes;
        expect(controls.card.color).not.toBe('#ffffff');
        expect(controls.input.color).not.toBe('#ffffff');
        expect(controls.card.background).toBe('#ffffff');
        expect(spec.provenance.traits).toBeDefined();
    } expect(createVisualSpec({ styleId: 'glass', effect: 'subtle' }).material.blur).toBe(4); });
    it('normalizes references with explicit quality, and rejects text-only references and CSS injection', () => { expect(BRAND_REFERENCES).toHaveLength(74); for (const brand of BRAND_REFERENCES) {
        if (brand.quality === 'reference')
            expect(() => createVisualSpec({ brandId: brand.id })).toThrow();
        else
            expect(createVisualSpec({ brandId: brand.id }).provenance.reference).toBe(brand.source);
    } const spec = createVisualSpec({ styleId: 'glass' }); spec.semantic.accent = 'red; color: black'; expect(() => parseVisualSpec(spec)).toThrow('Unsafe'); });
    it('keeps brand foregrounds readable on every solid component surface across all built-in styles',()=>{
        const luminance=(hex:string)=>{const channels=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return channels[0]!*.2126+channels[1]!*.7152+channels[2]!*.0722};
        for(const base of STYLE_PRESETS)for(const brand of BRAND_REFERENCES.filter(brand=>brand.quality!=='reference')) {
            const spec=createVisualSpec({styleId:base.id,brandId:brand.id});
            for(const recipe of Object.values(presetFromVisualSpec(spec).recipes))if(/^#[a-f0-9]{6}$/i.test(recipe.background)&&/^#[a-f0-9]{6}$/i.test(recipe.color)) {
                const values=[luminance(recipe.background),luminance(recipe.color)].sort((a,b)=>b-a);
                expect((values[0]!+.05)/(values[1]!+.05),`${base.id}/${brand.id}`).toBeGreaterThanOrEqual(4.5);
            }
        }
    });
    it('produces standalone HTML without project-name injection and deterministic shared CSS', () => { const s = createVisualSpec({ styleId: 'glass' }), assets = loadVisualAssets(resources); const html = renderVisualDocument(s, assets, { title: '<script>alert(1)</script>' }); expect(html).toContain('&lt;script&gt;'); expect(html).toContain(deriveThemeCss(s)); expect(visualVariables(s)['--sample-card-shadow']).toBe(presetFromVisualSpec(s).recipes.card.shadow); expect(createHash('sha256').update(deriveThemeCss(s)).digest('hex')).toBe(createHash('sha256').update(deriveThemeCss(createVisualSpec({ styleId: 'glass' }))).digest('hex')); });
});

it("preserves an unfinished design transaction while assembling read-only worker context", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "em-role-design-"));
    try {
        const dir = path.join(cwd, ".easymint/design");
        fs.mkdirSync(dir, {recursive:true});
        const css = path.join(dir,"theme.css"), journal = path.join(dir,".transaction.json");
        fs.writeFileSync(css,"after");
        fs.writeFileSync(journal, JSON.stringify([{relative:".easymint/design/theme.css",before:"before",after:"after"}]));
        expect(safeProjectDesignSection(cwd,true)).toContain("待恢复");
        expect(fs.readFileSync(css,"utf8")).toBe("after");
        expect(fs.existsSync(journal)).toBe(true);
        safeProjectDesignSection(cwd);
        expect(fs.readFileSync(css,"utf8")).toBe("before");
        expect(fs.existsSync(journal)).toBe(false);
    } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
});
