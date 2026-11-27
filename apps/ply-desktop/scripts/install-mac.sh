#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

bundle_id() {
  plutil -extract CFBundleIdentifier raw -o - "$1/Contents/Info.plist" 2>/dev/null
}

source_app=$1
install_dir=$(cd -- "$2" && pwd -P) || fail "Install directory does not exist: $2"
destination="$install_dir/ply.app"

[ "$(bundle_id "$source_app")" = com.emdash.stable ] &&
  [ -x "$source_app/Contents/MacOS/ply" ] || fail "Packaged ply.app not found: $source_app"

if [ -e "$destination" ] || [ -L "$destination" ]; then
  [ ! -L "$destination" ] && [ "$(bundle_id "$destination")" = com.emdash.stable ] ||
    fail "Refusing to replace an unexpected item: $destination"
fi

# Copy on the destination volume before touching the installed bundle.
stage=$(mktemp -d "$install_dir/.ply-install.XXXXXXXX") ||
  fail "Cannot stage ply.app in $install_dir. Check directory permissions."
installed=false
cleanup() {
  if [ "$installed" = false ] && [ -d "$stage/previous.app" ]; then
    if [ -e "$destination" ] || [ -L "$destination" ] ||
      ! mv "$stage/previous.app" "$destination"; then
      printf 'Could not restore the previous installation. Backup: %s\n' "$stage/previous.app" >&2
      return
    fi
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

ditto "$source_app" "$stage/ply.app"
if pgrep -x ply >/dev/null; then
  fail 'Quit ply before installing, then run make install again.'
fi

if [ -d "$destination" ]; then
  mv "$destination" "$stage/previous.app"
fi
mv "$stage/ply.app" "$destination"
installed=true
printf 'Installed %s\n' "$destination"
