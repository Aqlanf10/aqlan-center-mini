# دليل المساعد الذكي المحلي المتكامل — AQLAN Center Mini (`feat/aqlan-local-ai-super-agent`)

**صاحب المشروع:** الدكتور عقلان علي مقبل قائد الكامل — استشاري تقويم الأسنان  
**المركز:** مركز الدكتور عقلان الكامل لتقويم وزراعة وتجميل الأسنان — اليمن — تعز  
**الفرع الأساس:** `feat/ortho-studio-reports-review-d97733c` (`303b128707fbf644876766255f0a73d03df33941`)  
**فرع التطوير:** `feat/aqlan-local-ai-super-agent`

---

## 1. المعمارية الهجينة للمساعد الذكي المحلي

يعمل المساعد الجديد ضمن نفس بنية البرنامج وصلاحياته دون تغيير تصميم الواجهة أو المساس بوحدة التقويم أو محرر السيفالومتري، ويتكون من 4 طبقات متكاملة:

1. **التطبيع العربي واللهجة اليمنية/التعزية (`lib/agent/arabic-normalizer.ts`)**:
   - توحيد الهمزات والتاء المربوطة والألف المقصورة والأرقام العربية الهندية (`٠–٩` → `0–9`) وإزالة التشكيل.
   - قاموس اللهجة اليمنية والتعزية (`اشتي، شوف لي، طلع لي، دور لي، بكرة، الشدات، كم عليه، ايش، معنا، خليه، فاضي، أشغال`) مع دمج تفضيلات المستخدم المتعلَّمة.
   - محلّل التواريخ النسبية وأيام الأسبوع (`السبت..الجمعة، الأسبوع القادم، بعد 3 أيام، منذ 6 أشهر`) والأوقات العربية (`الساعة أربعة`) ومقسّم الأوامر المركّبة.
2. **النموذج المحلي المُدرَّب للنوايا + الاسترجاع الهجين (`lib/local-llm/nlu-classifier.ts`, `lib/local-llm/rag.ts`)**:
   - نموذج محلي حقيقي (`aqlan-local-nlu-softmax-v1`، حجمه `495.8 KB` في `lib/local-llm/trained-nlu-weights.json`) دُرّب فعليًا عبر `ml/local-llm/train_local_nlu.py` على **9,785 مثالًا اصطناعيًا** (40 فئة) دون الحاجة لـ GPU أو اشتراك خارجي، بزمن استدلال `< 1 ms`.
   - استرجاع هجين (BM25 + ثلاثيات الأحرف) لجميع شاشات البرنامج وتقارير التقويم المصرح بها حسب الدور.
3. **عميل النموذج اللغوي المحلي (`lib/local-llm/config.ts`, `lib/local-llm/client.ts`)**:
   - يدعم **Ollama** (`/api/chat`, `/api/tags`, `/api/embed`) و**llama.cpp / OpenAI-compatible** (`/v1/chat/completions`, `/v1/models`, `/v1/embeddings`) مع استدعاء الأدوات المهيكل (`tools` / `tool_calls`).
   - مقفول افتراضيًا (`LOCAL_LLM_ENABLED=false`) ولا يُضعف حارس SSRF في `lib/safe-outbound-url.ts`.
   - يرى النموذج المحلي **فقط** الأدوات المصرح بها لدور المستخدم الحالي (`getAuthorizedLocalToolSchemas`).
4. **مخطط المهام المركّبة والذاكرة المعزولة (`lib/agent/super-agent.ts`, `lib/agent/memory-store.ts`)**:
   - يقسّم الأمر المركّب إلى خطوات مرتّبة، يربط مخرجات خطوة بمدخلات التالية، يمنع التكرار، يتوقف عند التأكيد الموقّع HMAC (المستوى 3)، ويعرض بوضوح **ما تم وما لم يتم**.
   - ذاكرة معزولة لكل مستخدم وجلسة ومريض مع إعادة التحقق عبر `canAccessPatient` عند كل استرجاع، وتعلّم تفضيلات المستخدم بصورة قابلة للمراجعة والحذف والتصدير منزوع الهوية للمدير فقط (`/api/ai/memory`).

---

## 2. تشغيل النموذج اللغوي المحلي على جهاز المركز (بدون اشتراك مدفوع)

### أ) اختيار النموذج حسب مواصفات جهاز المركز
| النموذج المقترح | العائلة | الحجم (Q4_K_M) | الذاكرة المطلوبة | الترخيص | الأنسب لـ |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `qwen2.5:1.5b-instruct` | Qwen 2.5 | `~1.0 GB` | `4 GB RAM` (CPU فقط) | Apache-2.0 | الأجهزة المحدودة (مثل i7 ثنائي النواة و4–8 GB متاحة) |
| `qwen2.5:3b-instruct` *(الموصى به)* | Qwen 2.5 | `~1.9 GB` | `6 GB RAM` | Qwen / Apache-2.0 | التوازن الأمثل للعربية واللهجة اليمنية واستدعاء الأدوات |
| `qwen2.5:7b-instruct` | Qwen 2.5 | `~4.7 GB` | `10 GB RAM` أو `6 GB VRAM` | Apache-2.0 | محطة عمل المركز ببطاقة NVIDIA |
| `gemma3:4b` | Gemma 3 | `~3.1 GB` | `8 GB RAM` | Gemma Terms | العربية الفصحى والتلخيص الإداري |
| `llama3.2:3b` | Llama 3.2 | `~2.0 GB` | `6 GB RAM` | Llama 3.2 Community | الأوامر المختلطة عربي/إنجليزي |

### ب) خطوات التشغيل المحلي الفوري عبر Ollama (على جهاز المركز)
1. ثبّت Ollama من https://ollama.com (يعمل محليًا على `127.0.0.1:11434` فقط — لا تعرضه على `0.0.0.0`).
2. اسحب النموذج المناسب لعتاد جهازك:
   ```bash
   ollama pull qwen2.5:3b-instruct
   # أو للأجهزة الأقل ذاكرة:
   ollama pull qwen2.5:1.5b-instruct
   ```
3. أنشئ نموذج المركز المخصّص بتعليمات الحوكمة الدستورية:
   ```bash
   ollama create aqlan-assistant -f ml/local-llm/Modelfile.aqlan
   ```
4. فعّل الربط في متغيرات تشغيل البرنامج المحلي:
   ```env
   LOCAL_LLM_ENABLED=true
   LOCAL_LLM_RUNTIME=ollama
   LOCAL_LLM_BASE_URL=http://127.0.0.1:11434
   LOCAL_LLM_MODEL=aqlan-assistant
   LOCAL_LLM_TIMEOUT_MS=25000
   ```
5. تحقّق من الاتصال كمدير عبر المسار المحمي: `GET /api/ai/local-llm/status`.

### ج) فصل تشغيل النموذج على جهاز المركز عن تطبيق Railway (اتصال آمن)
- **لا تفتح منفذ `11434` على الإنترنت العام أبدًا.**
- لتوصيل تطبيق Railway بنموذج يعمل داخل جهاز المركز:
  1. اجعل Ollama يستمع حصريًا على `127.0.0.1:11434`.
  2. ضع أمامه وكيل مصادقة محلي يتحقق من `Authorization: Bearer <LOCAL_LLM_API_KEY>` عبر نفق HTTPS مشفّر خاص (مثل Cloudflare Tunnel أو WireGuard/Tailscale + Reverse Proxy TLS).
  3. في متغيرات Railway أضف فقط:
     ```env
     LOCAL_LLM_ENABLED=true
     LOCAL_LLM_RUNTIME=openai-compatible
     LOCAL_LLM_BASE_URL=https://llm.your-clinic-tunnel.example
     AI_PROVIDER_ALLOWED_HOSTS=llm.your-clinic-tunnel.example
     LOCAL_LLM_API_KEY=<مفتاح-عشوائي-قوي-32-بايت-فأكثر>
     LOCAL_LLM_MODEL=aqlan-assistant
     ```
  4. عند انقطاع النفق أو إيقاف جهاز المركز، يتراجع التطبيق تلقائيًا بهدوء إلى المحرك الهجين + النموذج المحلي المُدرَّب داخل التطبيق دون أي تعطيل للبرنامج.

---

## 3. تحديث النموذج وإعادة التدريب مستقبلاً

### أ) إعادة توليد البيانات الاصطناعية وتدريب المصنّف المحلي (CPU فقط — ~15 ثانية)
```bash
node ml/local-llm/generate_dataset.mjs
python ml/local-llm/train_local_nlu.py
npx tsx ml/local-llm/evaluate_benchmark.ts
```

### ب) التدريب الدقيق الكامل بـ QLoRA (على جهاز ببطاقة NVIDIA CUDA ≥ 8 GB VRAM)
```bash
node ml/local-llm/generate_dataset.mjs
pip install -r ml/local-llm/requirements.txt
python ml/local-llm/train_qlora.py --config ml/local-llm/config.yaml
bash ml/local-llm/export_gguf.sh
```
> **تنبيه خصوصية:** يُمنع منعًا باتًا إدخال بيانات مرضى حقيقية أو هواتفهم أو صورهم في بيانات التدريب. تصدير التصحيحات من `/api/ai/memory` محصور بالمدير فقط، ولا يُصدّر إلا التصحيحات المعتمدة بعد إزالة الهوية تلقائيًا.

---

## 4. مستويات التنفيذ الأربعة والحماية

- **المستوى الأول (تنفيذ مباشر ضمن الصلاحيات):** القراءة، البحث، التحليل، والتنقل وفتح الشاشات.
- **المستوى الثاني (تجهيز مسودات بدون حفظ نهائي):** تعبئة النماذج، مسودات الفواتير، رسائل التذكير، وتجهيز بيانات التحصيل والتوجيه إلى `/finance`.
- **المستوى الثالث (تأكيد بشري صريح موقّع HMAC):** تسجيل مريض جديد، حجز أو تعديل موعد، استدعاء المريض التالي، إضافة تنبيه طبي، إنشاء أمر معمل، وحركة المخزون.
- **المستوى الرابع (حواجز أصلية ومحتواة):** `record_patient_payment` موقوف نهائيًا عبر المساعد ويُوجّه إلى `/finance`؛ وأدوات HR والتدقيق والمستخدمين محصورة بالمدير؛ والمالية العامة محجوبة عن الاستقبال؛ وأدوات القرار السريري محصورة بالهوية السريرية.


## 6) تشغيل النموذج اللغوي التوليدي المحلي Qwen2.5 على القرص D دون استنزاف القرص C

أثبتنا عمليًا تشغيل نموذج **`Qwen/Qwen2.5-0.5B-Instruct-GGUF`** (`qwen2.5-0.5b-instruct-q4_k_m.gguf`، حجمه **468.6 MB**، ترخيص Apache-2.0) محليًا عبر **`llama.cpp` (`llama-server.exe`)** على القرص **`D:\aqlan-local-llm`** (صفر بايت على القرص `C:`):

```powershell
D:\aqlan-local-llm\bin\llama-server.exe `
  --model D:\aqlan-local-llm\models\qwen2.5-0.5b-instruct-q4_k_m.gguf `
  --host 127.0.0.1 --port 8088 --ctx-size 2048 --threads 4 --jinja `
  --alias qwen2.5-0.5b-instruct-q4_k_m
```

ثم ضبط متغيرات البيئة المحلية (دون تعريض الخادم للإنترنت العام):

```env
LOCAL_LLM_ENABLED=true
LOCAL_LLM_RUNTIME=llamacpp
LOCAL_LLM_BASE_URL=http://127.0.0.1:8088
LOCAL_LLM_MODEL=qwen2.5-0.5b-instruct-q4_k_m
```

### النتائج المقاسة فعليًا على الجهاز الحالي (i7-6600U CPU فقط، 15.89 GB RAM)
- استهلاك الذاكرة: **510.6 MB** عند التشغيل و**600.9 MB** ذروةً أثناء استدعاء الأدوات.
- دقة توليد استدعاءات الأدوات الأصلية (`--jinja`): **8 / 8 (100%)** مع **0** اقتراحات لأدوات خارج الصلاحية.
- زمن الاستجابة الفعلي على المعالج CPU: `p50 = 8,189 ms` و`p95 = 13,049 ms`.
- للترقية إلى نماذج أكبر (`Qwen2.5-3B-Instruct` أو `Qwen2.5-7B-Instruct`) وتنفيذ تدريب **QLoRA 4-bit** الفعلي على البيانات الاصطناعية في `ml/local-llm/data/` (`train.jsonl` / `val.jsonl` / `test_independent.jsonl`)، يُنصح بتشغيل `ml/local-llm/train_qlora.py` ثم `ml/local-llm/export_gguf.sh` على جهاز مركز مزوّد ببطاقة NVIDIA GPU (VRAM ≥ 8 GB) أو بيئة GPU معزولة خاصة بالمركز — **دون رفع بيانات المرضى الحقيقية أو كود المشروع الخاص لأي خدمة خارجية**.
