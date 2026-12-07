#!/bin/sh
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
version=$(cat "$here/version")
case "$version" in ""|*[!0-9A-Za-z.-]*|.*) echo "Invalid MiBo build version" >&2; exit 1;; esac
if [ "$#" -gt 0 ] && [ "$1" != "$version" ]; then
  echo "MiBo bundle version does not match the installing EasyMint version." >&2
  exit 1
fi
runtime_id=$(cat "$here/runtime-id")
case "$runtime_id" in
  *[!0-9A-Za-z.-]*|.*) echo "Invalid MiBo runtime ID" >&2; exit 1;;
  "$version"-?*) ;;
  *) echo "Invalid MiBo runtime ID" >&2; exit 1;;
esac
if ! command -v node >/dev/null || ! node --no-warnings -e 'require("node:sqlite")' >/dev/null 2>&1; then
  echo "Install or expose Node.js with node:sqlite for this SSH account." >&2
  exit 1
fi
node=$(node -p 'process.execPath')
if ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "A user-level systemd session is required to install MiBo as a Linux service." >&2
  exit 1
fi
base="$HOME/.local/share/easymint-mibo"
unit="$HOME/.config/systemd/user"
destination="$base/versions/$runtime_id"
if [ ! -d "$destination" ]; then
  "$node" "$here/install-runtime.cjs" --check
  mkdir -p "$base/versions"
  stage=$(mktemp -d "$base/.install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT HUP INT TERM
  cp -a "$here/resources" "$here/scripts" "$here/package.json" "$here/package-lock.json" \
    "$here/mibo-host.cjs" "$here/mibo" "$here/version" "$here/install-runtime.cjs" "$stage/"
  "$node" "$stage/install-runtime.cjs"
  if ! mv -T "$stage" "$destination"; then test -d "$destination"; fi
fi
"$node" "$destination/mibo-host.cjs" help >/dev/null
printf '%s\n' "$node" > "$destination/.node-path-$$"
mv -Tf "$destination/.node-path-$$" "$destination/node-path"
old=$(readlink "$base/current" 2>/dev/null || true)
test -x "$destination/mibo"
mkdir -p "$unit"
cat > "$unit/.easymint-mibo.service-$$" <<'EOF'
[Unit]
Description=EasyMint MiBo
After=network.target

[Service]
Type=simple
EnvironmentFile=-%h/.config/easymint-mibo/service.env
ExecStart=%h/.local/share/easymint-mibo/current/mibo serve
ExecStartPost=%h/.local/share/easymint-mibo/current/mibo health
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF
mv -Tf "$unit/.easymint-mibo.service-$$" "$unit/easymint-mibo.service"
ln -s "$destination" "$base/.current-$$"
mv -Tf "$base/.current-$$" "$base/current"
if ! (systemctl --user daemon-reload && systemctl --user enable easymint-mibo.service &&
    systemctl --user restart easymint-mibo.service && systemctl --user is-active --quiet easymint-mibo.service); then
  if [ -n "$old" ]; then
    ln -s "$old" "$base/.restore-$$" && mv -Tf "$base/.restore-$$" "$base/current"
    systemctl --user restart easymint-mibo.service || true
  else
    systemctl --user disable --now easymint-mibo.service || true
  fi
  exit 1
fi
if [ "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true)" = yes ]; then
  echo "MIBO_USER_LINGER=yes" >&2
else
  echo "Service installed. Enable user lingering to keep it running after logout or reboot." >&2
fi
