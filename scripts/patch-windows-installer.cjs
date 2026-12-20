// Electron-builder 26.15.3 recreates links on a manual overlay if the installer
// has a directory picker, even when the user keeps their original location.
// Keep stock URLs/arguments, install modes and directory-move behavior. Leave
// other consumers of app-builder-lib untouched unless their include opts in.
const fs = require('node:fs');
const path = require('node:path');
const base = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
const marker = 'EASYMINT_KEEP_SAME_DIR_LINKS';
function patch(file, before, after) {
  const dest = path.join(base, file);
  const orig = fs.readFileSync(dest, 'utf8');
  const newline = orig.includes('\r\n') ? '\r\n' : '\n';
  const text = orig.replaceAll('\r\n', '\n');
  if (text.includes(after)) return;
  if (text.split(before).length !== 2) throw Error('Review NSIS template change: ' + file);
  fs.writeFileSync(dest, text.replace(before, () => after).replaceAll('\n', newline));
}
// These are separate scopes: the second call may uninstall a different prior
// per-user install when the new one is per-machine. Use that call's exact path.
for (const [file, oldPath] of [
  ['installSection.nsh', null],
  ['include/installUtil.nsh', '$installationDir'],
]) {
  const anchor = '!insertMacro setIsTryToKeepShortcuts';
  patch(file, anchor, anchor + '\n!ifdef ' + marker + '\n' +
    (oldPath ? '' : '  ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation\n') +
    '  ${if} $INSTDIR == "' + (oldPath || '$R1') + '"\n' +
    '    StrCpy $isTryToKeepShortcuts "true"\n  ${endIf}\n!endif');
}
