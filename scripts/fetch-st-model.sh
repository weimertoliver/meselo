#!/bin/sh
# A Supertonic 3 hangmodell (int8) letöltése a sherpa-onnx kiadásából a vendor/st/ mappába.
# A modell licence OpenRAIL-M (Supertone Inc.): https://huggingface.co/Supertone/supertonic-3
set -e
cd "$(dirname "$0")/.."
mkdir -p vendor/st
tmp=$(mktemp -d)
curl -sSL -o "$tmp/m.tar.bz2" https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2
tar -xjf "$tmp/m.tar.bz2" -C "$tmp"
d="$tmp/sherpa-onnx-supertonic-3-tts-int8-2026-05-11"
for f in duration_predictor text_encoder vector_estimator vocoder; do cp "$d/$f.int8.onnx" vendor/st/; done
cp "$d/tts.json" "$d/unicode_indexer.bin" "$d/voice.bin" vendor/st/
rm -rf "$tmp"
echo "kész: vendor/st/"
