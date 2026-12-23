#!/usr/bin/env bash
# تحويل محوّل LoRA المُدرَّب إلى ملف GGUF مكمَّم (Q4_K_M) وتسجيله في Ollama
# لا ترفع ملفات *.gguf إلى GitHub أبدًا.
set -euo pipefail

BASE_MODEL="${BASE_MODEL:-Qwen/Qwen2.5-3B-Instruct}"
ADAPTER_DIR="${ADAPTER_DIR:-ml/local-llm/outputs/aqlan-qwen2.5-3b-qlora/lora_adapter}"
MERGED_DIR="${MERGED_DIR:-ml/local-llm/outputs/merged-fp16}"
GGUF_FP16="${GGUF_FP16:-ml/local-llm/models/aqlan-assistant-f16.gguf}"
GGUF_Q4="${GGUF_Q4:-ml/local-llm/models/aqlan-assistant-q4_k_m.gguf}"
LLAMA_CPP_DIR="${LLAMA_CPP_DIR:-../llama.cpp}"

mkdir -p "$(dirname "$GGUF_Q4")"

echo "[1/3] Merging LoRA adapter into base model..."
python3 - <<PY
import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

base = AutoModelForCausalLM.from_pretrained("${BASE_MODEL}", torch_dtype=torch.float16, device_map="cpu")
tok = AutoTokenizer.from_pretrained("${BASE_MODEL}")
merged = PeftModel.from_pretrained(base, "${ADAPTER_DIR}").merge_and_unload()
merged.save_pretrained("${MERGED_DIR}", safe_serialization=True)
tok.save_pretrained("${MERGED_DIR}")
print("Merged model saved to ${MERGED_DIR}")
PY

echo "[2/3] Converting to GGUF FP16 & quantizing to Q4_K_M..."
python3 "${LLAMA_CPP_DIR}/convert_hf_to_gguf.py" "${MERGED_DIR}" --outfile "${GGUF_FP16}" --outtype f16
"${LLAMA_CPP_DIR}/build/bin/llama-quantize" "${GGUF_FP16}" "${GGUF_Q4}" Q4_K_M

echo "[3/3] Creating local Ollama model 'aqlan-assistant'..."
ollama create aqlan-assistant -f ml/local-llm/Modelfile.aqlan
echo "Done! Run: ollama run aqlan-assistant"
