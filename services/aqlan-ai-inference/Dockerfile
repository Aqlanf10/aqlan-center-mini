# AQLAN Center Mini — Private AI Inference Service (Railway Internal Network Only)
#
# يعتمد على صورة llama.cpp الرسمية مفتوحة المصدر لتشغيل نماذج Qwen2.5 (GGUF Q4_K_M)
# داخل الشبكة الداخلية الخاصة على Railway (*.railway.internal) دون تعريضه للإنترنت العام
# ودون أي اعتماد على جهاز المالك الشخصي أو اشتراكات OpenAI / Gemini / Claude.

FROM ghcr.io/ggml-org/llama.cpp:server

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /models /opt/aqlan-ai

COPY entrypoint.sh /opt/aqlan-ai/entrypoint.sh
RUN chmod +x /opt/aqlan-ai/entrypoint.sh

ENV PORT=8080 \
    MODEL_DIR=/models \
    MODEL_PROFILE=qwen2.5-1.5b-instruct-q4_k_m \
    CTX_SIZE=4096 \
    LLM_THREADS=2

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/health || exit 1

ENTRYPOINT ["/opt/aqlan-ai/entrypoint.sh"]
