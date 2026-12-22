#!/bin/bash
# Builds the Swift activity helper into native/activity-helper/build/.
# Skips the build when the program is newer than its sources, unless --force.
# The packaged app gets it through extraResources (electron-builder.yml).
set -euo pipefail
cd "$(dirname "$0")/.."

dir=native/activity-helper
out=$dir/build/daybreak-activity-helper
sources=("$dir"/*.swift)
plist=$dir/Info.plist

if [ "${1:-}" != "--force" ] && [ -x "$out" ]; then
  stale=
  for each in "${sources[@]}" "$plist"; do
    [ "$each" -nt "$out" ] && stale=1
  done
  [ -z "$stale" ] && exit 0
fi

mkdir -p "$(dirname "$out")"
# Built under its real name, so its signature's identifier is the program's name.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# The embedded Info.plist carries the calendar usage text, which macOS wants
# from the program that asks, also when it runs from a terminal in dev.
swiftc -O -target "$(uname -m)-apple-macos13.0" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$plist" \
  -o "$tmp/$(basename "$out")" "${sources[@]}"
mv "$tmp/$(basename "$out")" "$out"
echo "Built $out"
