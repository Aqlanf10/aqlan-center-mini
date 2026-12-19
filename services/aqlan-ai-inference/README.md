# خدمة الاستدلال الذكي الخاصة لمركز د. عقلان (`aqlan-ai-inference`)

هذه الخدمة تُشغّل نموذجًا لغويًا توليديًا مفتوح المصدر (`Qwen2.5` بصيغة `GGUF Q4_K_M`) **من جهة الخادم 24/7** داخل مشروع Railway نفسه، دون أي اعتماد على جهاز المالك الشخصي أو تثبيت Ollama لدى المستخدمين.

## قواعد الأمان والعزل
1. **لا تُفعّل Public Domain** لهذه الخدمة على Railway — تبقى داخلية بالكامل على شبكة Railway الخاصة (`*.railway.internal`).
2. اربط **Railway Volume** بحجم `3–5 GB` على المسار `/models` لحفظ وزن النموذج بشكل دائم.
3. عيّن رمز مصادقة داخلي قوي في `LOCAL_LLM_API_KEY` على كلٍ من خدمة الاستدلال وخدمة التطبيق `aqlan-center-mini`.

## متغيرات البيئة المطلوبة في خدمة التطبيق (`aqlan-center-mini`) عند موافقة المالك
```env
LOCAL_LLM_ENABLED=true
LOCAL_LLM_RUNTIME=llamacpp
LOCAL_LLM_BASE_URL=http://aqlan-ai-inference.railway.internal:8080
LOCAL_LLM_MODEL=qwen2.5-1.5b-instruct-q4_k_m
LOCAL_LLM_API_KEY=<نفس الرمز السري الداخلي>
LOCAL_LLM_TIMEOUT_MS=30000
```

## التراجع التلقائي الآمن (Zero-Downtime Fallback)
إذا توقفت خدمة الاستدلال أو لم تُنشأ بعد، يستمر المساعد الذكي بالعمل 24/7 تلقائيًا عبر المحرك المدمج داخل تطبيق Next.js (`aqlan-local-nlu-softmax-v1` + الوكيل الهجين + 57 أداة) دون أي توقف لخدمات المركز.
