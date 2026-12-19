import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { Brain } from 'lucide-react';

const source = new URL('../src/ui/components/icons.tsx', import.meta.url);
const web = readFileSync(source, 'utf8');
const desktop = new URL('../../../app/renderer/src/components/', import.meta.url);
const native = new URL('../../../../EasyMintMobile/src/components/icons.tsx', import.meta.url);
const { module: icons } = await runnerImport(fileURLToPath(source), { configFile: false, envDir: false });
const render = (component, props) => renderToStaticMarkup(createElement(component, props));
const paths = s => [...s.matchAll(/<path\s+d="([^"]+)"/gi)].map(m => m[1]);

test('thinking selector and status use the complete official Brain', () => {
  const expected = render(Brain, { size: 15 });
  assert.equal(render(icons.Icon, { name: 'think', size: 15 }), expected);
  assert.equal(render(icons.ComposerIcon, { kind: 'thinking' }), expected);
  assert.match(readFileSync(new URL('ThinkingIcon.tsx', desktop), 'utf8'), /<Brain\b/);
});

// Compare tool names and icon identities, not whitespace, JSX props or the order of switch branches.
function tools(text, entry = 'ToolIcon') {
  const body = text.split('function ' + entry + '(')[1].split('\n}')[0];
  const map = {};
  for (const [group, icon] of body.matchAll(/(?:case ['"][^'"]+['"]:\s*)+return\s+\(?\s*<?(\w+)/g)) {
    for (const [, name] of group.matchAll(/case ['"]([^'"]+)['"]/g)) {
      map[name] = /^(WorldSearch|WorldDownload|PhotoAi)$/.test(icon) ? 'svg' : icon.replace(/^ImageIcon$/, 'Image');
    }
  }
  assert.equal(Object.keys(map).length, [...body.matchAll(/case ['"]/g)].length);
  assert.equal(map.task, 'Bot');
  return map;
}

test('web tool glyphs match desktop, retaining the three Tabler geometries', () => {
  const chat = readFileSync(new URL('ChatBlocks.tsx', desktop), 'utf8');
  const names = tools(web);
  assert.deepEqual(names, tools(chat));
  const tabler = ['web_search', 'web_fetch', 'describe_image'];
  assert.equal(paths(web).filter(path => path !== "M1 1l14 7-14 7 4-7-4-7z").length, 19);
  for (const name of tabler) {
    const block = chat.split(`case "${name}":`)[1].split('</svg>')[0];
    assert.deepEqual(paths(render(icons.ToolIcon, { name })), paths(block), name);
  }
  for (const [name, icon] of Object.entries(names)) {
    const html = render(icons.ToolIcon, { name });
    assert.match(html, /aria-hidden="true"/, name);
    assert.match(html, /width="13" height="13"/, name);
    assert.equal(html.includes('lucide-'), icon !== 'svg', name);
  }
  for (const name of ['mcp__example__tool', 'search_mcp_tools', 'call_mcp_tool']) {
    assert.match(render(icons.ToolIcon, { name }), /lucide-plug/);
  }
  assert.equal(render(icons.ToolIcon, { name: 'unknown' }), '');
});

test('native tool and thinking icons stay aligned when its checkout is present', { skip: !existsSync(native) }, () => {
  const mobile = readFileSync(native, 'utf8');
  assert.match(mobile, /brain:.*component: Brain/);
  assert.deepEqual(paths(mobile.split('function WorldSearch(')[1].split('function toolIconShape(')[0]), paths(web).filter(path => path !== "M1 1l14 7-14 7 4-7-4-7z"));
  assert.deepEqual(tools(mobile, 'toolIconShape'), tools(web));
});

test('all explicit UI icon names render accessible decorative SVGs', () => {
  const src = new URL('../src/', import.meta.url);
  for (const file of readdirSync(src, { recursive: true }).filter(file => file.endsWith('.tsx'))) {
    const text = readFileSync(new URL(file, src), 'utf8');
    for (const [, name] of text.matchAll(/<Icon\s+name="([^"]+)"/g)) {
      const html = render(icons.Icon, { name });
      assert.match(html, /lucide-/, name);
      assert.match(html, /aria-hidden="true"/, name);
    }
  }
});

test('model motion is opt-in and permission, send and stop stay distinct', () => {
  assert.match(render(icons.ModelGlyph, { animated: true }), /lucide-share-2 model-glyph is-animated/);
  assert.doesNotMatch(render(icons.ComposerIcon, { kind: 'model' }), /is-animated/);
  for (const [permission, glyph] of Object.entries({ readonly: 'lock', standard: 'check', full: 'alert' })) {
    assert.match(render(icons.ComposerIcon, { kind: 'permission', permission }), new RegExp('lucide-shield-' + glyph));
  }
  assert.match(render(icons.SendIcon, { stop: false }), /width="14".*M1 1l14 7-14 7 4-7-4-7z/);
  assert.match(render(icons.SendIcon, { stop: true }), /width="16".*lucide-square/);
});
