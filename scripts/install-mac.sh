#!/bin/bash
# Builds Daybreak.app and puts it in /Applications, replacing the installed one.
set -euo pipefail
cd "$(dirname "$0")/.."

# Two copies of the app would both run the scheduled routines.
if pgrep -f "$(pwd)/node_modules/electron" >/dev/null; then
  echo "Daybreak runs in dev mode (npm run dev). Quit it first." >&2
  exit 1
fi

npm run build:mac

# The preload runs sandboxed and can only load electron. Anything else gives a
# white window, so stop before replacing the working app.
extra=$(grep -o 'require("[^"]*")' out/preload/index.js | grep -v 'require("electron")' || true)
if [ -n "$extra" ]; then
  echo "The preload loads packages it can't load when sandboxed: $extra" >&2
  exit 1
fi

app=dist/mac-arm64/Daybreak.app
# There is no Developer ID, and the build leaves a broken signature. An ad-hoc
# signature changes with every build, so macOS sees a new app each time and drops
# its permissions (Accessibility). The local certificate from setup-signing.sh
# keeps them; ad-hoc is the fallback until it exists.
identity="Daybreak Local Signing"
if ! security find-identity -p codesigning | grep -q "\"$identity\""; then
  echo "No \"$identity\" certificate (run scripts/setup-signing.sh); signing ad-hoc." >&2
  identity=-
fi
# The activity helper lives in Resources, where --deep doesn't look, so it is signed
# first, on its own; the app's signature then seals it.
codesign --force --sign "$identity" --identifier com.rafaelcosta.daybreak.activity-helper \
  "$app/Contents/Resources/daybreak-activity-helper"
codesign --force --deep --sign "$identity" "$app"

if pgrep -x Daybreak >/dev/null; then
  osascript -e 'tell application "Daybreak" to quit'
  for _ in $(seq 1 20); do pgrep -x Daybreak >/dev/null || break; sleep 0.5; done
fi

mkdir -p ~/.Trash
if [ -d /Applications/Daybreak.app ]; then
  mv /Applications/Daybreak.app ~/.Trash/"Daybreak $(date +%Y-%m-%d-%H%M%S).app"
fi
cp -R "$app" /Applications/
open /Applications/Daybreak.app
echo "Installed /Applications/Daybreak.app"

# The `daybreak` command line, on the PATH. A file there that isn't this link is left alone.
cli=~/.local/bin/daybreak
mkdir -p ~/.local/bin
if [ -L "$cli" ] || [ ! -e "$cli" ]; then
  ln -sfn /Applications/Daybreak.app/Contents/Resources/cli/daybreak "$cli"
  echo "Linked $cli"
else
  echo "$cli exists and is not a link; the daybreak command was not installed." >&2
fi
