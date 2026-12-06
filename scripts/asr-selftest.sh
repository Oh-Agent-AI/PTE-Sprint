#!/bin/bash
# Exercise the desktop ASR path end to end (webview → Rust → Swift SpeechAnalyzer → scoring)
# using `say`-generated audio. Requires a built app: npx tauri build --bundles app
set -euo pipefail
APP_BIN="src-tauri/target/release/bundle/macos/PTE Sprint.app/Contents/MacOS/pte-sprint"
TMP=$(mktemp -d)
say -v Samantha -o "$TMP/full.aiff" "Please submit your assignment before the end of the week."
say -v Samantha -o "$TMP/miss.aiff" "Please submit assignment before end of week."
for f in full miss; do afconvert -f WAVE -d LEI16@16000 -c 1 "$TMP/$f.aiff" "$TMP/$f.wav"; done
for f in full miss; do
  PTE_ASR_SELFTEST="$TMP/$f.wav" PTE_ASR_SELFTEST_Q=rs-001 PTE_ASR_SELFTEST_OUT="$TMP/$f.json" "$APP_BIN" >/dev/null 2>&1 &
  pid=$!
  for _ in $(seq 1 300); do [ -f "$TMP/$f.json" ] && break; sleep 1; done
  kill $pid 2>/dev/null || true
  echo "== $f"; cat "$TMP/$f.json" | python3 -c "import json,sys; d=json.load(sys.stdin); print('text:', d['asr'].get('text', d['asr'])); print('score:', d['score'], d.get('verification')); [print(' ', e) for e in d.get('errors') or []]"
done
