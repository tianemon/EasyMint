#!/bin/sh
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
version=$(cat "$here/version")
case "$version" in ""|*[!0-9A-Za-z.-]*|.*) echo "Invalid MiBo build version" >&2; exit 1;; esac
if [ "$#" -gt 0 ] && [ "$1" != "$version" ]; then
  echo "MiBo bundle version does not match the requested MiBo version." >&2
  exit 1
fi
deployment_mode=${2:-}
case "$deployment_mode" in ""|cloud|lan|local) ;; *) echo "Invalid MiBo deployment mode" >&2; exit 1;; esac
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
config="$HOME/.config/easymint-mibo"
if [ -n "$deployment_mode" ]; then
  # Manual configuration already owns the label. Do not add another owner.
  if { systemctl --user cat easymint-mibo.service 2>/dev/null || true; } |
      grep -Eq '^[[:space:]]*[^#;[:space:]].*EASYMINT_MIBO_DEPLOYMENT_MODE' ||
      grep -Eq '^[[:space:]]*EASYMINT_MIBO_DEPLOYMENT_MODE[[:space:]]*=' "$config/service.env" 2>/dev/null; then
    echo "MiBo deployment mode is configured manually in systemd or service.env. Omit the installer mode to preserve it, or update that configuration directly." >&2
    exit 1
  fi
fi
update_only=${EASYMINT_MIBO_UPDATE_ONLY:-0}
if [ "$update_only" = 1 ]; then
  # Updating an existing deployment does not own its unit, drop-ins or environment.
  test -z "$deployment_mode" && test -L "$base/current" && test -x "$base/current/mibo" &&
    test "$(systemctl --user show easymint-mibo.service -p FragmentPath --value)" = "$unit/easymint-mibo.service" &&
    test -f "$unit/easymint-mibo.service" && systemctl --user is-active --quiet easymint-mibo.service ||
    { echo "Cannot verify the existing MiBo user service. Use the original deployment environment." >&2; exit 1; }
  case "$(systemctl --user show easymint-mibo.service -p ExecStart --value)" in
    *"path=$base/current/mibo ;"*) ;;
    *) echo "Custom service launcher: update from the original deployment environment." >&2; exit 1;;
  esac
fi
destination="$base/versions/$runtime_id"
if [ ! -d "$destination" ]; then
  "$node" "$here/install-runtime.cjs" --check
  mkdir -p "$base/versions"
  stage=$(mktemp -d "$base/.install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT HUP INT TERM
  cp -a "$here/resources" "$here/scripts" "$here/package.json" "$here/package-lock.json" \
    "$here/mibo-host.cjs" "$here/mibo" "$here/version" "$here/runtime-id" "$here/runtime-components.json" "$here/install-runtime.cjs" "$stage/"
  "$node" "$stage/install-runtime.cjs"
  if ! mv -T "$stage" "$destination"; then test -d "$destination"; fi
fi
"$node" "$destination/mibo-host.cjs" check-runtime >/dev/null
printf '%s\n' "$node" > "$destination/.node-path-$$"
mv -Tf "$destination/.node-path-$$" "$destination/node-path"
old=$(readlink "$base/current" 2>/dev/null || true)
test -x "$destination/mibo"
if [ "$update_only" != 1 ]; then
mkdir -p "$unit"
cat > "$unit/.easymint-mibo.service-$$" <<'EOF'
[Unit]
Description=EasyMint MiBo
After=network.target

[Service]
Type=simple
EnvironmentFile=-%h/.config/easymint-mibo/deployment.env
EnvironmentFile=-%h/.config/easymint-mibo/service.env
ExecStart=%h/.local/share/easymint-mibo/current/mibo serve
ExecStartPost=%h/.local/share/easymint-mibo/current/mibo health
KillMode=mixed
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF
mv -Tf "$unit/.easymint-mibo.service-$$" "$unit/easymint-mibo.service"
fi
deployment_file="$config/deployment.env"
if [ -n "$deployment_mode" ]; then
  mkdir -p "$(dirname "$deployment_file")"
  if [ -f "$deployment_file" ]; then cp -p "$deployment_file" "$deployment_file.previous-$$"; fi
  printf 'EASYMINT_MIBO_DEPLOYMENT_MODE=%s\n' "$deployment_mode" > "$deployment_file.new-$$"
fi
ln -s "$destination" "$base/.current-$$"
mv -Tf "$base/.current-$$" "$base/current"
if ! (
    if [ -n "$deployment_mode" ]; then mv -Tf "$deployment_file.new-$$" "$deployment_file" || exit 1; fi
    if [ "$update_only" != 1 ]; then systemctl --user daemon-reload && systemctl --user enable easymint-mibo.service || exit 1; fi
    echo MIBO_STAGE=restarting >&2
    systemctl --user restart easymint-mibo.service && systemctl --user is-active --quiet easymint-mibo.service); then
  if [ -n "$deployment_mode" ]; then
    rm -f "$deployment_file.new-$$"
    if [ -f "$deployment_file.previous-$$" ]; then
      mv -Tf "$deployment_file.previous-$$" "$deployment_file"
    else
      rm -f "$deployment_file"
    fi
  fi
  if [ -n "$old" ]; then
    ln -s "$old" "$base/.restore-$$" && mv -Tf "$base/.restore-$$" "$base/current"
    systemctl --user restart easymint-mibo.service || true
  else
    systemctl --user disable --now easymint-mibo.service || true
  fi
  exit 1
fi
if [ -n "$deployment_mode" ]; then rm -f "$deployment_file.previous-$$"; fi
if [ "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true)" = yes ]; then
  echo "MIBO_USER_LINGER=yes" >&2
else
  echo "Service installed. Enable user lingering to keep it running after logout or reboot." >&2
fi
