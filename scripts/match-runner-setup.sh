#!/usr/bin/env bash
set -euo pipefail

mkdir -p "$RADAR_MODEL_DIR"
cd "$RADAR_MODEL_DIR"
download() {
  local file=$1 url=$2 sha=$3
  if [[ ! -s "$file" ]]; then
    curl --fail --location --retry 3 --retry-all-errors --output "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  echo "$sha  $file" | sha256sum --check --status
}

release=b11569
download llama.tar.gz "https://github.com/ggml-org/llama.cpp/releases/download/$release/llama-$release-bin-ubuntu-x64.tar.gz" ad8acc130fa5337b7c044c8d4fef4ce0a6efb3543b8495b272b0a7f6848b6224
embed='https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2/resolve/e8f8c211226b894fcb81acc59f3b34ba3efd5f42'
download encoder.onnx "$embed/onnx/model_quint8_avx2.onnx" 98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f
if [[ ! -s tokenizer.json ]]; then
  curl --fail --location --retry 3 --output tokenizer.part "$embed/tokenizer.json"
  mv tokenizer.part tokenizer.json
fi
download judge.gguf 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/892322e1c0d25bf63f43c26df479b666d74e7a1b/Qwen3-4B-Instruct-2507-Q4_K_M.gguf' 3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597
tar -xzf llama.tar.gz -C "$RUNNER_TEMP"
python3 -m venv "$RUNNER_TEMP/radar-python"
"$RUNNER_TEMP/radar-python/bin/pip" install -q --disable-pip-version-check --only-binary=:all: numpy==2.2.6 onnxruntime==1.22.1 tokenizers==0.21.4
