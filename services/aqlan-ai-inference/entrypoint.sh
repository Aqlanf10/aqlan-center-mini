#!/usr/bin/env bash
set -euo pipefail

MODEL_DIR="${MODEL_DIR:-/models}"
MODEL_PROFILE="${MODEL_PROFILE:-qwen2.5-1.5b-instruct-q4_k_m}"
PORT="${PORT:-8080}"
CTX_SIZE="${CTX_SIZE:-4096}"
LLM_THREADS="${LLM_THREADS:-2}"

mkdir -p "${MODEL_DIR}"

# خريطة النماذج المفتوحة المصدر المعتمدة (Apache-2.0 / Qwen Research)
case "${MODEL_PROFILE}" in
  qwen2.5-0.5b-instruct-q4_k_m)
    DEFAULT_FILE="qwen2.5-0.5b-instruct-q4_k_m.gguf"
    DEFAULT_URL="https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf"
    ;;
  qwen2.5-1.5b-instruct-q4_k_m)
    DEFAULT_FILE="qwen2.5-1.5b-instruct-q4_k_m.gguf"
    DEFAULT_URL="https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf"
    ;;
  qwen2.5-3b-instruct-q4_k_m)
    DEFAULT_FILE="qwen2.5-3b-instruct-q4_k_m.gguf"
    DEFAULT_URL="https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf"
    ;;
  qwen2.5-7b-instruct-q4_k_m)
    DEFAULT_FILE="qwen2.5-7b-instruct-q4_k_m.gguf"
    DEFAULT_URL="https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-instruct-q4_k_m.gguf"
    ;;
  *)
    DEFAULT_FILE="${MODEL_FILE:-custom-model.gguf}"
    DEFAULT_URL="${MODEL_URL:-}"
    ;;
esac

TARGET_FILE="${MODEL_DIR}/${MODEL_FILE:-${DEFAULT_FILE}}"
DOWNLOAD_URL="${MODEL_URL:-${DEFAULT_URL}}"

verify_model_sha256() {
  local file_path="$1"
  if [ -n "${MODEL_SHA256:-}" ]; then
    echo "[aqlan-ai-inference] Verifying SHA-256 checksum for ${file_path}..."
    if ! printf '%s  %s\n' "${MODEL_SHA256}" "${file_path}" | sha256sum -c -; then
      echo "[aqlan-ai-inference] ERROR: SHA-256 checksum mismatch for ${file_path}!" >&2
      return 1
    fi
    echo "[aqlan-ai-inference] SHA-256 checksum verified."
  elif [ "${REQUIRE_MODEL_SHA256:-false}" = "true" ]; then
    echo "[aqlan-ai-inference] ERROR: REQUIRE_MODEL_SHA256=true but MODEL_SHA256 is not set." >&2
    return 1
  else
    echo "[aqlan-ai-inference] WARNING: MODEL_SHA256 is not set; skipping model integrity verification." >&2
  fi
}

if [ ! -f "${TARGET_FILE}" ]; then
  if [ -z "${DOWNLOAD_URL}" ]; then
    echo "[aqlan-ai-inference] ERROR: Model file ${TARGET_FILE} not found and MODEL_URL is empty." >&2
    exit 1
  fi
  echo "[aqlan-ai-inference] Downloading ${MODEL_PROFILE} to persistent volume ${TARGET_FILE}..."
  curl -L --fail --retry 3 --connect-timeout 30 -o "${TARGET_FILE}.tmp" "${DOWNLOAD_URL}"
  if ! verify_model_sha256 "${TARGET_FILE}.tmp"; then
    rm -f "${TARGET_FILE}.tmp"
    exit 1
  fi
  mv "${TARGET_FILE}.tmp" "${TARGET_FILE}"
  echo "[aqlan-ai-inference] Download complete: $(du -h "${TARGET_FILE}" | cut -f1)"
else
  echo "[aqlan-ai-inference] Using cached model on volume: ${TARGET_FILE}"
  verify_model_sha256 "${TARGET_FILE}"
fi

if [ -z "${LOCAL_LLM_API_KEY:-}" ] && [ "${ALLOW_UNAUTHENTICATED_LOCAL_LLM:-false}" != "true" ]; then
  echo "[aqlan-ai-inference] ERROR: LOCAL_LLM_API_KEY must be configured (set ALLOW_UNAUTHENTICATED_LOCAL_LLM=true only for isolated local development)." >&2
  exit 1
fi

ARGS=(
  --model "${TARGET_FILE}"
  --alias "${MODEL_PROFILE}"
  --host "::"
  --port "${PORT}"
  --ctx-size "${CTX_SIZE}"
  --threads "${LLM_THREADS}"
  --jinja
)

if [ -n "${LOCAL_LLM_API_KEY:-}" ]; then
  ARGS+=(--api-key "${LOCAL_LLM_API_KEY}")
fi

echo "[aqlan-ai-inference] Starting private llama-server on [::]:${PORT} with profile=${MODEL_PROFILE}..."
exec /app/llama-server "${ARGS[@]}"
