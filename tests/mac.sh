#!/bin/bash
# Installs Murmur on this Mac exactly as a person would, opens the icon and transcribes a spoken recording.
# Meant for a throwaway Mac (GitHub's): it writes to the real Applications folder and to ~/Murmur.
set -euo pipefail
cd "$(dirname "$0")/.."
API=http://127.0.0.1:47800/api
ask() { curl -fsS -m 20 -H 'X-Murmur: 1' "$@"; }
ok() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; cat "$HOME/Library/Application Support/Murmur/"*.log 2>/dev/null | tail -40; exit 1; }
wait_open() { for _ in $(seq 90); do ask "$API/hello" 2>/dev/null | grep -q murmur && return; sleep 1; done; fail "$1"; }
wait_closed() { for _ in $(seq 40); do pgrep -f 'python -m murmur' >/dev/null || return 0; sleep 1; done; fail "$1"; }
field() { ask "$API/files/$1" | python3 -c "import json,sys; print(json.load(sys.stdin)['$2'])"; }

sw_vers; uname -m
bash < install.sh || fail "install"
wait_open "the icon starts Murmur"; ok "installed, and the icon starts Murmur"
plutil -lint /Applications/Murmur.app/Contents/Info.plist
sips -g pixelWidth /Applications/Murmur.app/Contents/Resources/Murmur.icns | grep -q pixelWidth && ok "the icon picture is readable"
[ "$(pgrep -f 'python -m murmur' | wc -l)" -eq 1 ] || fail "one Murmur is running"
sleep 5; ask "$API/hello" >/dev/null && ok "it keeps running after the icon's own process has ended"
open /Applications/Murmur.app; sleep 5
[ "$(pgrep -f 'python -m murmur' | wc -l)" -eq 1 ] && ok "a second click does not start a second one" || fail "second click"

T="$(mktemp -d)"
curl -fsSL -o "$T/a.wav" https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav # 11 s of Kennedy's 1961 speech
afconvert -f m4af -d aac "$T/a.wav" "$T/a.m4a" # the format of iPhone voice memos
afinfo "$T/a.m4a" | grep -i duration
ID="$(ask -X POST --data-binary "@$T/a.m4a" "$API/files?name=Lecture%201.m4a&settings=%7B%22speakers%22%3A%22auto%22%7D" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")"
for _ in $(seq 120); do S="$(field "$ID" status)"; if [ "$S" = done ] || [ "$S" = error ]; then break; fi; sleep 1; done
ask "$API/files/$ID"; echo
TEXT="$HOME/Murmur/Transcripts/Lecture 1.txt"
[ "$S" = done ] && [ -s "$TEXT" ] || fail "an iPhone-style recording is transcribed"
cat "$TEXT"
for word in "fellow Americans" "ask not" "your country"; do grep -qi "$word" "$TEXT" || fail "the transcript has \"$word\""; done
ok "an iPhone-style recording is transcribed"

bash < install.sh >/dev/null || fail "update while Murmur is open"
wait_open "Murmur opens after an update"
[ "$(field "$ID" status)" = done ] && [ -s "$TEXT" ] && ok "an update keeps the files"
ask -X POST "$API/quit" >/dev/null; wait_closed "quit"; ok "quit closes it"
for _ in 1 2 3; do /Applications/Murmur.app/Contents/MacOS/Murmur & done; wait
wait_open "Murmur opens after three quick clicks"; sleep 5
[ "$(pgrep -f 'python -m murmur' | wc -l)" -eq 1 ] && ok "three quick clicks open one Murmur" || fail "three quick clicks"
ask -X POST "$API/quit" >/dev/null; wait_closed "quit"
ls -R "$HOME/Murmur"; du -sh "$HOME/Library/Application Support/Murmur"
