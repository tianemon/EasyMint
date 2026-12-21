// Linux deployment helper. The kernel releases the directory lock after the
// last inherited writer exits, including on SIGKILL. Never enumerate ~/.cache
// or old em-mibo-* folders. A surprise directory/file is left untouched.
export const linuxMiBoSshStage = [
  'set -eu; umask 077',
  'spool="$HOME/.cache/easymint-mibo-ssh-v1"; stage=""; managed=0; fallback_id=""',
  'plain_dir() { test -d "$1" && test ! -L "$1"; }',
  'plain_file() { test -f "$1" && test ! -L "$1"; }',
  'owned_slot() { plain_dir "$spool" && plain_dir "$spool/payload" && plain_file "$spool/identity" && test "$(cat "$spool/identity")" = "$(stat -c %d:%i "$spool/payload")"; }',
  'if command -v flock >/dev/null 2>&1 && mkdir -p "$HOME/.cache" && plain_dir "$HOME/.cache"; then',
  '  if mkdir "$spool" 2>/dev/null; then printf "%s\\n" em-mibo-upload-v1 > "$spool/owner"; fi',
  '  if plain_dir "$spool" && plain_file "$spool/owner" && test "$(cat "$spool/owner")" = em-mibo-upload-v1; then',
  '    exec 9<"$spool"; flock -nx 9 || { echo "Another MiBo deployment is already using its staging directory." >&2; exit 1; }',
  '    if owned_slot; then rm -rf -- "$spool/payload"; fi',
  '    if test ! -e "$spool/payload" && test ! -L "$spool/payload" && { ! test -e "$spool/identity" || plain_file "$spool/identity"; } && test ! -L "$spool/identity"; then',
  '      stage="$spool/payload"; mkdir "$stage"; stat -c %d:%i "$stage" > "$spool/identity"; managed=1',
  '    fi',
  '  fi',
  'fi',
  // Keep compatibility with hosts that have no flock, or where the namespace is not ours.
  'if test "$managed" = 0; then stage=$(mktemp -d "${TMPDIR:-/tmp}/em-mibo-ssh.XXXXXXXX"); fallback_id=$(stat -c %d:%i "$stage"); fi',
  'cleanup() { if test "$managed" = 1; then if owned_slot; then rm -rf -- "$spool/payload" && rm -f -- "$spool/identity"; fi; elif plain_dir "$stage" && test "$(stat -c %d:%i "$stage")" = "$fallback_id"; then rm -rf -- "$stage"; fi; }',
  'trap cleanup EXIT; trap "exit 1" HUP INT TERM',
  'cd "$stage"',
].join("\n")+"\n";
