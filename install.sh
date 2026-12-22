#!/bin/bash
# Installs Murmur on a Mac, or updates it. Paste this into Terminal:
#   curl -fsSL https://raw.githubusercontent.com/peter0604/murmur-v1/main/install.sh | bash
# It needs no password and changes nothing outside:
#   ~/Library/Application Support/Murmur   the program, its own Python and the speech model (about 1.2 GB)
#   Murmur.app in Applications             the icon that starts it
#   ~/Murmur                               your recordings and transcripts (never touched by an update)
set -euo pipefail

REPO="peter0604/murmur-v1"
REF="${MURMUR_REF:-main}"
HOME_DIR="$HOME/Library/Application Support/Murmur"

say_step() { printf '\n\033[1m%s\033[0m\n' "$1"; }
fetch() { curl -fsSL --connect-timeout 15 --retry 5 --retry-all-errors -o "$2" "$1" 2>/dev/null; } # a short gap in the Wi-Fi is not the end
stop() { printf '\n\033[31m%s\033[0m\n' "$1" >&2; exit 1; }

quit_running() {
  local port tries
  for port in 47800 47801 47802 47803 47804 47805; do
    curl -fs --noproxy '*' -m 2 -H 'X-Murmur: 1' "http://127.0.0.1:$port/api/hello" 2>/dev/null | grep -q '"murmur"' || continue
    curl -fs --noproxy '*' -m 5 -X POST -H 'X-Murmur: 1' "http://127.0.0.1:$port/api/quit" >/dev/null || true
    for tries in $(seq 40); do
      curl -fs --noproxy '*' -m 2 -H 'X-Murmur: 1' "http://127.0.0.1:$port/api/hello" >/dev/null 2>&1 || break
      sleep 0.5
    done
  done
  for tries in $(seq 50); do # the page closes first; the program ends once everything is saved
    pgrep -u "$(id -u)" -f 'python -m murmur' >/dev/null || break
    sleep 0.5
  done
}

main() {
  [ "$(uname -s)" = Darwin ] || stop "This installer is for a Mac."
  local need=14 have
  [ "$(uname -m)" = x86_64 ] && need=13
  have="$(sw_vers -productVersion | cut -d. -f1)"
  [ "$have" -ge "$need" ] || stop "Murmur needs macOS $need or newer; this Mac has $(sw_vers -productVersion). Update it in System Settings > General > Software Update, then run this again."
  local free
  free="$(df -m "$HOME" | awk 'NR==2 {print $4}')"
  [ "$free" -ge 3000 ] || stop "Murmur needs about 3 GB of free space to install; this Mac has $((free / 1000)) GB free."
  mkdir -p "$HOME_DIR"

  say_step "1 of 4  Getting Murmur"
  rm -rf "$HOME_DIR/code.new"
  mkdir "$HOME_DIR/code.new"
  fetch "https://github.com/$REPO/archive/$REF.tar.gz" "$HOME_DIR/code.new/all.tar.gz" ||
    stop "Could not download Murmur. Check your internet and run this again."
  tar xzf "$HOME_DIR/code.new/all.tar.gz" --strip-components 1 -C "$HOME_DIR/code.new" 2>/dev/null || stop "The download is damaged. Run this again."
  rm "$HOME_DIR/code.new/all.tar.gz"
  [ -f "$HOME_DIR/code.new/uv.lock" ] || stop "The download is not complete. Run this again."

  say_step "2 of 4  Getting Python and its parts (1-2 minutes)"
  if ! [ -x "$HOME_DIR/bin/uv" ]; then
    { fetch https://astral.sh/uv/0.11.32/install.sh "$HOME_DIR/code.new/uv.sh" &&
      env UV_INSTALL_DIR="$HOME_DIR/bin" UV_NO_MODIFY_PATH=1 sh "$HOME_DIR/code.new/uv.sh" </dev/null >/dev/null 2>&1; } ||
      stop "Could not download the Python installer. Check your internet and run this again."
  fi
  quit_running
  rm -rf "$HOME_DIR/code"
  mv "$HOME_DIR/code.new" "$HOME_DIR/code"
  UV_PYTHON_INSTALL_DIR="$HOME_DIR/python" UV_PROJECT_ENVIRONMENT="$HOME_DIR/venv" UV_CACHE_DIR="$HOME_DIR/cache" UV_NO_CONFIG=1 \
    "$HOME_DIR/bin/uv" sync --quiet --project "$HOME_DIR/code" --frozen --no-dev --no-editable --reinstall-package murmur --managed-python --python 3.12 ||
    stop "Could not install Murmur's parts. Check your internet and run this again."
  rm -rf "$HOME_DIR/cache"

  say_step "3 of 4  Getting the speech model (about 680 MB, once)"
  "$HOME_DIR/venv/bin/python" -m murmur.engine.models || stop "Run this again to go on from where it stopped."
  "$HOME_DIR/venv/bin/python" -m murmur --check || stop "Murmur was installed but did not start properly. The message above says why."

  say_step "4 of 4  Making the Murmur icon"
  make_app
  open "$APP"
  printf '\n\033[32mDone.\033[0m Murmur opens in your browser now.\n'
  printf 'Next time: press Cmd+Space, type Murmur, press Enter. To keep it in the Dock, drag it there from %s.\n\n' "$(dirname "$APP")"
}

make_app() {
  APP="/Applications/Murmur.app"
  if [ -e "$APP" ] && ! grep -q 'local.murmur' "$APP/Contents/Info.plist" 2>/dev/null; then
    APP="$HOME/Applications/Murmur.app" # another app already has this name there: leave it alone
  fi
  [ -w "$(dirname "$APP")" ] || APP="$HOME/Applications/Murmur.app"
  mkdir -p "$(dirname "$APP")"
  rm -rf "$APP"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cp "$HOME_DIR/code/mac/Murmur.icns" "$APP/Contents/Resources/"
  cp "$HOME_DIR/code/mac/Info.plist" "$APP/Contents/"
  cp "$HOME_DIR/code/mac/start" "$APP/Contents/MacOS/Murmur"
  chmod +x "$APP/Contents/MacOS/Murmur"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" >/dev/null 2>&1 || true
}

main # last line on purpose: a download cut off half way runs nothing
