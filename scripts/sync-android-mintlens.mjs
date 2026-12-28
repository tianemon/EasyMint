// One-way import. Normal builds/checks use vendored sources and never require
// another checkout. Maintainers can compare with a particular Android revision.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const mobile = path.resolve(
  process.argv.find((v) => v.startsWith('--mobile='))?.slice(9) || path.join(root, '../EasyMintMobile'),
);
const dest = path.join(root, 'resources/visual-design');
const modulePath = 'modules/mint-lens';
const check = process.argv.includes('--check');
const files = new Map([
  [modulePath + '/android/src/main/assets/em-liquid-material.agsl', 'liquid-material.agsl'],
  [modulePath + '/android/src/main/assets/em-liquid-app.json', 'liquid-app-preset.json'],
  [modulePath + '/android/src/main/java/em/lens/LensModule.kt', 'liquid-android-reference.kt'],
  [modulePath + '/android/build.gradle', 'mint-lens/build.gradle'],
  [modulePath + '/android/src/main/AndroidManifest.xml', 'mint-lens/AndroidManifest.xml'],
  [modulePath + '/expo-module.config.json', 'mint-lens/expo-module.config.json'],
  ['src/components/LensBackdrop.tsx', 'mint-lens/LensBackdrop.tsx'],
  ['src/theme/appearance-jelly.ts', 'mint-lens/appearance-jelly.ts'],
  ['LICENSE', 'mint-lens/LICENSE'],
]);
const revision = execFileSync('git', ['-C', mobile, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim();
const planned = [];
for (const [source, name] of files) {
  let text = fs.readFileSync(path.join(mobile, source), 'utf8');
  if (name === 'liquid-android-reference.kt') {
    // Keep LensView, CastShadeView and Optics byte for byte. The keyboard,
    // pull gesture and list masks belong to other features of the host App.
    const first = text.indexOf('    Constant("supportsChatImeDock")');
    const last = text.indexOf('\n  }\n}\n\nclass LensView', first);
    if (first < 0 || last < 0 || !text.includes('class CastShadeView') || !text.includes('private object Optics')) {
      throw Error('Review the Android view registrations before updating the lens snapshot.');
    }
    text = text.slice(0, first).trimEnd() + text.slice(last);
  }
  planned.push([name, text]);
}
const drift = planned.filter(([name, text]) => {
  const to = path.join(dest, name);
  return !fs.existsSync(to) || fs.readFileSync(to, 'utf8') !== text;
});
if (check && drift.length)
  throw Error('MintLens differs from ' + revision + ': ' + drift.map(([name]) => name).join(', '));
if (!check)
  for (const [name, text] of drift) {
    const to = path.join(dest, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
  }
console.log(
  'MintLens · EasyMintMobile ' +
    revision +
    ' · ' +
    planned.length +
    ' sources · ' +
    (check ? 'verified' : drift.length + ' updated'),
);
