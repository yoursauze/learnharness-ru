#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

fail() {
  printf '[smoke-ru-package] %s\n' "$*" >&2
  exit 1
}

platform=${1:-}
case "$platform" in
  linux) [[ $(uname -sm) == 'Linux x86_64' ]] || fail 'Linux x64 runner required.' ;;
  mac) [[ $(uname -sm) == 'Darwin arm64' ]] || fail 'Apple Silicon macOS runner required.' ;;
  *) fail 'Usage: bash scripts/smoke-ru-package.sh linux|mac' ;;
esac

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
dist="$PWD/dist"
release="$dist/release"
evidence="$dist/release-evidence"
scratch=$(mktemp -d "${RUNNER_TEMP:-/tmp}/learnharness-ru-package.XXXXXXXX")
mount_point=''
cleanup() {
  if [[ -n "$mount_point" ]]; then
    hdiutil detach -quiet "$mount_point" || hdiutil detach -force "$mount_point" || return 1
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mkdir -p "$release" "$evidence"

check_resources() {
  local resources=$1
  local standalone="$resources/server/standalone"
  [[ -s "$standalone/server.js" && -s "$resources/licenses/AGPL-3.0.txt" ]] || fail "Missing server or license in $resources."
  [[ ! -e "$resources/app-update.yml" ]] || fail "Unexpected automatic update feed in $resources."
  local extra
  for extra in tests .git .github; do
    [[ ! -e "$standalone/$extra" ]] || fail "Unexpected $extra in $standalone."
  done
}

check_providers() {
  node scripts/smoke-provider-runtime.mjs --standalone "$1/server/standalone"
  node scripts/smoke-provider-runtime.mjs --standalone "$1/server/standalone" --runtime "$2"
}

check_linux() {
  local appimages=("$dist"/*.AppImage)
  local debs=("$dist"/*.deb)
  [[ ${#appimages[@]} -eq 1 && ${#debs[@]} -eq 1 ]] || fail 'Expected one AppImage and one Debian package.'
  local image=${appimages[0]} deb=${debs[0]}
  local installed='/opt/LearnHarness RU'
  local executable='learnharness-ru'
  [[ -s "$image" && -s "$deb" && -x "$image" ]] || fail 'Missing or invalid Linux packages.'
  [[ $(dpkg-deb -f "$deb" Package) == "$executable" ]] || fail 'Unexpected Debian package name.'
  [[ $(dpkg-deb -f "$deb" Architecture) == amd64 ]] || fail 'Expected an amd64 Debian package.'
  [[ -n $(dpkg-deb -f "$deb" Maintainer) ]] || fail 'Missing Debian package maintainer.'
  [[ $(dpkg-query -W -f='${db:Status-Status}' "$executable" 2>/dev/null || true) != installed ]] || fail 'The Debian package is already installed on the test runner.'

  sudo apt-get install -y -- "$deb"
  [[ -x "$installed/$executable" && -f "/usr/share/applications/$executable.desktop" ]] || fail 'Debian package did not install its application and desktop launcher.'
  [[ -s "$installed/locales/ru.pak" ]] || fail 'Debian package is missing the Russian Electron locale.'
  check_resources "$installed/resources"
  check_providers "$installed/resources" "$installed/$executable"
  xvfb-run -a node scripts/smoke-ru-desktop.mjs "$installed/$executable" "$evidence/linux-deb"

  (cd -- "$scratch" && "$image" --appimage-extract >/dev/null)
  local appdir="$scratch/squashfs-root"
  [[ -x "$appdir/AppRun" && -x "$appdir/$executable" && -f "$appdir/$executable.desktop" ]] || fail 'AppImage is missing its application or desktop launcher.'
  [[ -s "$appdir/locales/ru.pak" ]] || fail 'AppImage is missing the Russian Electron locale.'
  check_resources "$appdir/resources"
  APPIMAGE_EXTRACT_AND_RUN=1 TMPDIR="$scratch" xvfb-run -a node scripts/smoke-ru-desktop.mjs "$image" "$evidence/linux-appimage"

  cp -- "$image" "$release/LearnHarness-RU-linux-x64.AppImage"
  cp -- "$deb" "$release/LearnHarness-RU-linux-x64.deb"
}

check_mac() {
  set -- "$dist"/*.dmg
  [[ $# -eq 1 && -s "$1" ]] || fail 'Expected one nonempty DMG.'
  local dmg=$1
  if [[ "${LH_MAC_SIGNED:-0}" == 1 ]]; then
    codesign --verify --strict --verbose=2 "$dmg"
    xcrun stapler validate "$dmg"
  fi
  local volume="$scratch/dmg"
  mkdir "$volume"
  hdiutil attach -nobrowse -readonly -mountpoint "$volume" "$dmg"
  mount_point=$volume
  set -- "$volume"/*.app
  [[ $# -eq 1 ]] || fail 'Expected one application on the DMG.'
  local app="$scratch/${1##*/}"
  ditto "$1" "$app"
  hdiutil detach "$volume"
  mount_point=''

  local info="$app/Contents/Info.plist"
  local name mic_message locale binary
  name=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info")
  binary="$app/Contents/MacOS/$name"
  [[ -x "$binary" ]] || fail 'Missing installed macOS executable.'
  mic_message=$(/usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$info")
  [[ "$mic_message" == *микрофон* ]] || fail 'Missing Russian macOS microphone explanation.'
  locale="$app/Contents/Frameworks/Electron Framework.framework/Resources/ru.lproj"
  [[ -d "$locale" ]] || fail 'DMG application is missing the Russian Electron locale.'
  check_resources "$app/Contents/Resources"

  if [[ "${LH_MAC_SIGNED:-0}" == 1 ]]; then
    codesign --verify --deep --strict --verbose=2 "$app"
    xcrun stapler validate "$app"
    spctl --assess --type execute --verbose=4 "$app"
  fi
  check_providers "$app/Contents/Resources" "$binary"
  node scripts/smoke-ru-desktop.mjs "$binary" "$evidence/mac-dmg"
  cp -- "$dmg" "$release/LearnHarness-RU-mac-arm64.dmg"
}

case "$platform" in
  linux) check_linux ;;
  mac) check_mac ;;
esac
