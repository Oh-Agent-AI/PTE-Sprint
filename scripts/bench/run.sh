#!/bin/bash
# Spoken-scoring benchmark: synthesise a labelled corpus with macOS `say`, transcribe with the
# real on-device recognizer (src-tauri/swift/Speech.swift), then score and compare with ground truth.
#   bash scripts/bench/run.sh [outdir]     (default /tmp/ptebench; reruns reuse existing audio)
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:-/tmp/ptebench}
mkdir -p "$OUT"
npx vite-node scripts/bench/make-corpus.ts -- "$OUT"
cat > "$OUT/info.plist" <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>app.ptesprint.bench</string>
<key>NSSpeechRecognitionUsageDescription</key><string>benchmark</string>
</dict></plist>
PL
cp scripts/bench/batch-asr.swift "$OUT/main.swift"
xcrun swiftc -O src-tauri/swift/Speech.swift "$OUT/main.swift" -o "$OUT/batch" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$OUT/info.plist"
"$OUT/batch" "$OUT/list.txt" > "$OUT/asr.jsonl"
npx vite-node scripts/bench/eval.ts -- "$OUT"
