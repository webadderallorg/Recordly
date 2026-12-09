#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: sh scripts/smoke-installed-deb.sh path/to/package.deb" >&2
  exit 1
fi

package_path=$(realpath "$1")
sudo apt-get install -y "$package_path"
test "$(dpkg-query -W -f='${Status}' recordly)" = 'install ok installed'
test -x /usr/bin/recordly

smoke_dir=$(mktemp -d)
trap 'rm -rf "$smoke_dir"' EXIT HUP INT TERM
mkdir -p "$smoke_dir/config" "$smoke_dir/cache"
export XDG_CONFIG_HOME="$smoke_dir/config"
export XDG_CACHE_HOME="$smoke_dir/cache"
export XDG_SESSION_TYPE=x11
export RECORDLY_DISABLE_AUTO_UPDATES=1
smoke_log="$smoke_dir/recordly.log"

if timeout --kill-after=5s 120s xvfb-run -a -e /dev/stderr \
  node "$(dirname "$0")/smoke-packaged-onboarding.mjs" /usr/bin/recordly --installed-deb \
  > "$smoke_log" 2>&1 && grep -Fq "HUD Window: renderer-ready" "$smoke_log"; then
  cat "$smoke_log"
  echo "Installed Recordly completed onboarding and its HUD renderer became ready."
else
  cat "$smoke_log" >&2
  echo "Installed Recordly did not complete onboarding and reach HUD renderer readiness." >&2
  exit 1
fi
