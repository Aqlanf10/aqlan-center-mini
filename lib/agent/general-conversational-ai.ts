/**
 * مسار المحادثة التوليدية الحرة والذكاء العام والطبي (General Conversational AI — AQLAN PRIVATE AI)
 *
 * الهدف:
 * - الإجابة الطبيعية المباشرة عن الأسئلة المفتوحة، والكتابة، والترجمة، والتلخيص، وإعداد المحاضرات،
 *   وأسئلة الاختبارات، وتحليل الأبحاث، وحل المشكلات الإدارية، والمعرفة الطبية والتخصصية
 *   دون إجبار السؤال على المرور بأداة إدارية أو تصنيف نوايا جامد!
 * - تزويد النموذج بحقيقة بيئة التشغيل الفعلية من الخادم (هل النموذج الخاص متصل؟ هل نحن في PRIVATE MODE
 *   بلا إنترنت؟ ما النموذج النشط؟) حتى لا يختلق إجابات افتراضية عن هويته أو اتصاله.
 * - إغناء الأسئلة الطبية/السنية بمقاطع مسترجعة من مكتبة المراجع العلمية المحلية (Local Clinical RAG)
 *   مع الإشارة الدقيقة إلى اسم المرجع والصفحة، ومنع اختلاق أي دراسة أو مرجع.
 */

import type { AiToolContext, StructuredAiResponse } from "../ai-tools/types";
import type { AiAnswerSourceOrigin, OwnerLongTermProfile, PrivateAiConfig } from "../ai-private-config";
import { loadOwnerLongTermProfile } from "../ai-private-config";
import { normalizeArabic } from "./arabic-normalizer";
import { callLocalLlmConversation, probeLocalLlm, type LocalLlmMessage } from "../local-llm/client";
import { searchClinicalReferenceLibrary, type ClinicalRagHit } from "../local-llm/clinical-rag";

export type GeneralQueryCategory =
  | "runtime_self_awareness"
  | "greeting_and_chat"
  | "writing_and_translation"
  | "education_and_research"
  | "management_and_strategy"
  | "medical_and_dental_knowledge"
  | "open_general_knowledge";

const CLINIC_OPERATIONAL_SIGNALS = [
  // أرقام ملفات / إجراءات مريض مباشر
  /ملف\s+المريض|المريض\s+رقم|مريض\s+رقم|\b[pa]-\d{3,6}\b|دور\s+لي\s+على\s+المريض|ابحث\s+عن\s+المريض|اخر\s+مريض\s+سجلناه|من\s+المريض\s+التالي/,
  // شاشات وعمليات البرنامج الحية
  /بالانتظار|قائمه\s+الانتظار|شاشه\s+الانتظار|مواعيد\s+اليوم|مواعيد\s+بكره|مواعيد\s+غدا|اقرب\s+موعد\s+فاضي|احجز\s+(?:له|لها|موعد)|غير\s+موعد|اجل\s+موعد|المواعيد\s+المتعارضه/,
  // مالية العيادة الحية
  /كم\s+دخل\s+المركز|كم\s+دخلنا|متحصلات\s+اليوم|حركه\s+الصندوق|كم\s+باقي\s+عليه|كشف\s+حساب|سند\s+قبض|شاشه\s+التحصيل|مستحقات\s+الدكتور|عمولات\s+الاطباء|اعلى\s+عشر\s+مديونيات|اصحاب\s+المديونيات|قارن\s+دخل\s+هذا\s+الشهر/,
  // تقويم حي على مريض
  /متى\s+اخر\s+شده|كم\s+جلسه\s+عملنا|افتح\s+السيفالو|افتح\s+وحده\s+التقويم|شدات\s+المريض|تأخروا\s+عن\s+الشدات|التحاليل\s+السيفالومتريه\s+المحفوظه/,
  // معامل ومخزون وموظفين وتدقيق وتنقل مباشر
  /اشغال\s+بالمعمل|حساب\s+المعمل|طلب\s+زركون|المواد\s+الناقصه|قربت\s+تنتهي|كم\s+معنا\s+براكت|حركه\s+المخزون|من\s+غاب\s+اليوم|تقرير\s+الحضور|مستحقات\s+الموظفين|سجل\s+التدقيق|ملخص\s+اعمال\s+المركز\s+اليوم|تقرير\s+اداء\s+الاسبوع|افتح\s+(?:المرضى|التقارير|المواعيد|الماليه|المخزون|المعمل|الاعدادات|المستخدمين|تبويب|خطه\s+العلاج)/,
];

const GENERAL_CONVERSATIONAL_PATTERNS: Array<{ category: GeneralQueryCategory; re: RegExp }> = [
  {
    category: "runtime_self_awareness",
    re: /(?:هل\s+تعمل\s+بدون\s+انترنت|هل\s+انت\s+متصل\s+بالانترنت|بدون\s+نت|اوفلاين|offline|ما\s+الذي\s+تستطيع\s+القيام\s+به|ايش\s+تقدر\s+تسوي|من\s+انت|ما\s+اسم\s+النموذج|اي\s+نموذج\s+تستخدم|هل\s+ترسل\s+البيانات|خصوصيه\s+البيانات|private\s+mode)/i,
  },
  {
    category: "greeting_and_chat",
    re: /^(?:اهلا|أهلا|مرحبا|السلام\s+عليكم|صباح\s+الخير|مساء\s+الخير|كيف\s+حالك|كيفك|شلونك|اخبارك|أخبارك|هلا|hello|hi|hey|how\s+are\s+you)(?:[\s؟?!.,،]*)$/i,
  },
  {
    category: "writing_and_translation",
    re: /(?:ترجم|ترجمه|translate|اكتب\s+لي\s+(?:رساله|خطاب|ايميل|تقرير|مقال|اعلان|بوست)|صغ\s+لي|اعد\s+صياغه|لخص\s+لي|تلخيص|write\s+(?:a|an)\s+(?:report|email|letter|summary))/i,
  },
  {
    category: "education_and_research",
    re: /(?:ساعدني\s+في\s+اعداد\s+محاضره|اعداد\s+محاضره|اسئله\s+اختبار|اسئله\s+امتحان|اشرح\s+لي\s+(?:هذا\s+البحث|البحث\s+العلمي|الذكاء\s+الاصطناعي|مفهوم|نظريه|الفرق\s+بين)|منهجيه\s+البحث|pico|meta-?analysis|systematic\s+review|evidence-?based|طب\s+الاسنان\s+المبني\s+على\s+الدليل)/i,
  },
  {
    category: "management_and_strategy",
    re: /(?:اقترح\s+خطه\s+لتطوير\s+المركز|ساعدني\s+في\s+حل\s+مشكله\s+اداريه|استراتيجيه\s+تطوير|تحسين\s+تجربه\s+المريض|خطه\s+تسويق|اداره\s+الوقت|تنظيم\s+فريق\s+العمل|حلل\s+هذه\s+المعلومات)/i,
  },
  {
    category: "medical_and_dental_knowledge",
    re: /(?:قارن\s+بين\s+طريقتين|ما\s+هو\s+تحليل|اشرح\s+تحليل|steiner|tweed|bolton|moyers|nance|pont|ashley\s*howe|cvm|growth\s+modification|rpe|niti|stainless\s+steel|periodont|endodont|prosthodont|oral\s+surgery|pharmacology|dental\s+materials|التهاب\s+اللب|جراحه\s+الفم|امراض\s+اللثه|ميكانيكا\s+التقويم|الاسلاك\s+التقويميه|التركيبات\s+السنيه|الزركون|e\.?max|تعديل\s+النمو|المضاد\s+الحيوي|تخدير\s+موضعي|حشو\s+العصب)/i,
  },
];

export function hasClinicOperationalIntent(query: string): boolean {
  const norm = normalizeArabic(query);
  return CLINIC_OPERATIONAL_SIGNALS.some((re) => re.test(norm));
}

export function classifyGeneralConversationCategory(query: string): GeneralQueryCategory | null {
  const norm = normalizeArabic(query).trim();
  if (!norm || norm.length < 2) return null;

  // أسئلة الهوية وحالة التشغيل والإنترنت تُعالج دائمًا من حقيقة الخادم مباشرة
  if (GENERAL_CONVERSATIONAL_PATTERNS[0].re.test(norm)) {
    return "runtime_self_awareness";
  }

  // إذا كان الطلب تشغيليًا مباشرًا داخل قاعدة بيانات البرنامج، نتركه للوكيل التنفيذي للأدوات
  if (hasClinicOperationalIntent(norm)) {
    return null;
  }

  for (const item of GENERAL_CONVERSATIONAL_PATTERNS.slice(1)) {
    if (item.re.test(norm)) return item.category;
  }

  // الأسئلة المفتوحة العامة (مثل "ما هو..."، "اشرح..."، "كيف أعمل..."، "لماذا...") التي لا تشير لبيانات البرنامج
  if (/^(?:اشرح|وضح|ما\s+هو|ما\s+هي|كيف\s+(?:يعمل|يمكن|اخطط|ابدا|اتعامل)|لماذا|هل\s+يمكن|اقترح|قارن|اعطني\s+فكره|ساعدني\s+في|what\s+is|how\s+to|explain|compare)\b/i.test(norm)) {
    return "open_general_knowledge";
  }

  return null;
}

export interface LiveRuntimeTruth {
  runtimeMode: "railway_cloud" | "local_server";
  privateModeActive: boolean;
  privateAiEnabled: boolean;
  privateLlmConnected: boolean;
  activeLocalModel: string;
  localTopology: string;
  externalAiEnabled: boolean;
  externalAiFallback: boolean;
  internetAccessAvailable: false;
  patientDataSharingBlocked: true;
  localMemoryEnabled: boolean;
  supervisedLearningEnabled: boolean;
  aiActionsEnabled: boolean;
  voiceAssistantEnabled: boolean;
}

export function buildRuntimeTruthReply(truth: LiveRuntimeTruth): string {
  const engineLine = truth.privateLlmConnected
    ? `• **النموذج التوليدي الخاص:** متصل ويعمل فعليًا (${truth.activeLocalModel} عبر ${truth.localTopology}).`
    : truth.privateAiEnabled
      ? `• **النموذج التوليدي الخاص:** مفعّل في الإعدادات (${truth.activeLocalModel}) لكنه غير متصل حاليًا؛ يعمل الآن **المحرك المحلي المدمج الاحتياطي** داخل الخادم (ولا يتحوّل إلى أي مزوّد خارجي).`
      : `• **النموذج التوليدي الخاص:** متوقف من لوحة التحكم؛ يعمل الآن **المحرك المحلي المدمج الاحتياطي**.`;

  const externalLine = truth.externalAiEnabled
    ? `• **المزوّد الخارجي:** مفعّل إداريًا بقرار المالك (ومعزول تمامًا عن بيانات المرضى وقاعدة البيانات والسجل المحلي).`
    : `• **المزوّد الخارجي (PRIVATE MODE):** **لا يستخدم المساعد أي مزوّد ذكاء خارجي** (\`EXTERNAL_AI_ENABLED=false\`)، ولا يتحوّل إليه عند تعطل النموذج الخاص حتى لو وُجد مفتاح API محفوظ، ولا يملك تصفحًا للإنترنت.`;

  const hostingLine =
    truth.runtimeMode === "railway_cloud"
      ? `• **الفرق بين الاستضافة والإنترنت (Railway):** برنامج **AQLAN Center Mini** مستضاف حاليًا على **Railway**، لذا **الوصول إلى البرنامج من أجهزة العيادة ما زال يحتاج اتصال إنترنت** — لكن المساعد نفسه يعمل داخل خادم البرنامج **دون استخدام أي مزوّد ذكاء خارجي**.`
      : `• **الفرق بين الاستضافة والإنترنت (خادم محلي):** يعمل البرنامج الآن على **خادم محلي**، وبالتالي يمكن تشغيل التطبيق والمساعد داخل الشبكة المحلية دون إنترنت؛ أما عند استضافة Mini على **Railway** فإن الوصول إلى البرنامج من أجهزة العيادة يظل يحتاج إنترنت حتى مع إيقاف المزوّد الخارجي.`;

  return [
    "### هوية المساعد وحالة التشغيل الحقيقية — AQLAN PRIVATE AI",
    "",
    "أنا **AQLAN PRIVATE AI**، المساعد الشخصي والسريري والتنفيذي المدمج داخل برنامج **AQLAN Center Mini** لمركز الدكتور عقلان الكامل.",
    "",
    "**الحالة الفعلية المقروءة الآن من الخادم (دون تخمين):**",
    engineLine,
    externalLine,
    hostingLine,
    `• **الخصوصية:** مشاركة بيانات المرضى خارجيًا محظورة دائمًا (\`EXTERNAL_PATIENT_DATA_SHARING=false\`)، ولا تُستخدم بيانات المرضى لتدريب الأوزان.`,
    `• **الذاكرة والتعلم:** الذاكرة المحلية المعزولة (${truth.localMemoryEnabled ? "مفعّلة" : "معطّلة"}) · التعلم من التصحيحات المعتمدة (${truth.supervisedLearningEnabled ? "مفعّل" : "معطّل"}).`,
    `• **تنفيذ أوامر البرنامج:** ${truth.aiActionsEnabled ? "مفعّل ضمن صلاحياتك (والحفظ/التعديل/الإرسال بتأكيدك الصريح فقط)" : "معطّل حاليًا (وضع محادثة وقراءة فقط)"}.`,
    "",
    "**ما يعمل الآن بالمحرك المدمج (24/7 بلا نموذج خارجي):**",
    "1. **الأوامر التنفيذية داخل البرنامج (57 أداة ضمن الصلاحيات):** ملفات المرضى، الانتظار، المواعيد، التقويم والشدّات والقياسات المحفوظة، المالية حسب العملات، المعامل، المخزون، الموظفون، التدقيق، والمهام المركّبة مع التأكيد قبل الكتابة.",
    "2. **مكتبة المراجع العلمية المحلية (RAG):** استرجاع المقاطع المضافة بذكر المرجع والصفحة (والقرار السريري النهائي للطبيب دائمًا).",
    "",
    "**ما يحتاج نموذجًا توليديًا خاصًا على سيرفر المركز (أو خدمة مخصصة لاحقًا):**",
    "• المحادثة الحرة المفتوحة بمستوى ChatGPT/Claude (كتابة مقالات ومحاضرات، ترجمة حرة، تلخيص وتحليل مفتوح خارج بيانات البرنامج).",
  ].join("\n");
}

function buildConversationalSystemPrompt(params: {
  truth: LiveRuntimeTruth;
  ownerProfile: OwnerLongTermProfile;
  role: string;
  ragHits: ClinicalRagHit[];
  category: GeneralQueryCategory;
}): string {
  const { truth, ownerProfile, role, ragHits, category } = params;
  const ragBlock =
    ragHits.length > 0
      ? `\n\nمقاطع مسترجعة من مكتبة المراجع العلمية المحلية المعتمدة (اذكر اسم المرجع ورقم الصفحة عند الاستشهاد بها، ولا تخترع أي مرجع غير موجود):\n` +
        ragHits
          .map(
            (h, i) =>
              `[${i + 1}] المرجع: ${h.documentTitle} | المؤلف: ${h.author} | الصفحة: ${h.pageNumber}\nالمحتوى: ${h.excerpt}`,
          )
          .join("\n\n")
      : "";

  const prefsBlock = [
    ownerProfile.communicationStyle ? `أسلوب التواصل المفضل للمالك: ${ownerProfile.communicationStyle}` : "",
    ownerProfile.managementPreferences.length > 0
      ? `تفضيلات الإدارة: ${ownerProfile.managementPreferences.join(" | ")}`
      : "",
    ownerProfile.standingInstructions.length > 0
      ? `تعليمات المالك المعتمدة: ${ownerProfile.standingInstructions.join(" | ")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  return [
    `أنت AQLAN PRIVATE AI — المساعد الذكي الشخصي والسريري المتكامل داخل برنامج AQLAN Center Mini لمركز الدكتور عقلان الكامل لتقويم وزراعة وتجميل الأسنان (تعز – اليمن).`,
    `تحدث مع المستخدم بطريقة طبيعية وذكية وواضحة (بالعربية الفصحى المريحة أو الإنجليزية عند الطلب) مثل مساعد شخصي محترف وزميل علمي.`,
    ``,
    `حقائق بيئة التشغيل الفعلية من الخادم الآن (التزم بها بدقة ولا تخترع غيرها):`,
    `- الوضع: ${truth.externalAiEnabled ? "محلي خاص مع إمكانية مزود خارجي معزول" : "PRIVATE MODE (محلي خاص 100% — المزودات الخارجية معطلة)"}`,
    `- النموذج المحلي النشط: ${truth.activeLocalModel} (${truth.localTopology})`,
    `- الوصول للإنترنت المباشر أو الأخبار اللحظية: غير متاح (لا تدّعِ امتلاك معلومات حديثة أو تصفح إنترنت).`,
    `- دور المستخدم الحالي: ${role}`,
    `- نوع الطلب الحالي: ${category}`,
    ``,
    `قواعد الأمانة العلمية والمهنية الإلزامية:`,
    `1. إذا كنت لا تعرف معلومة أو كانت خارج معرفتك أو تحتاج مصدرًا حديثًا، صرّح بوضوح بحدود معرفتك ولا تختلق حقائق أو أرقامًا أو دراسات أو مراجع.`,
    `2. في الأسئلة الطبية وطب الأسنان: قدّم تحليلًا علميًا منهجيًا منظمًا، استشهد بالمراجع المحلية أدناه باسم المرجع والصفحة متى توفرت، وأكّد أن القرار السريري النهائي بيد الطبيب المختص.`,
    `3. لا تدّعِ أنك نفّذت عملية حفظ أو تعديل أو حجز داخل البرنامج في مسار المحادثة الحرة.`,
    prefsBlock ? `\nتفضيلات المالك المعتمدة:\n${prefsBlock}` : "",
    ragBlock,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildHonestEmbeddedGeneralFallback(params: {
  query: string;
  category: GeneralQueryCategory;
  truth: LiveRuntimeTruth;
  ragHits: ClinicalRagHit[];
}): string {
  const { category, truth, ragHits } = params;

  if (category === "greeting_and_chat") {
    return [
      "أهلاً وسهلاً دكتور! 👋 أنا **AQLAN PRIVATE AI** جاهز لمساعدتك.",
      "",
      truth.privateLlmConnected
        ? `أعمل الآن عبر النموذج التوليدي الخاص (**${truth.activeLocalModel}**) في وضع الخصوصية الكاملة.`
        : `أعمل حاليًا بـ**المحرك المحلي المدمج الاحتياطي** (النموذج التوليدي الخاص \`${truth.activeLocalModel}\` غير متصل حاليًا). يمكنك سؤالي عن أي شيء في البرنامج، أو تشغيل خدمة النموذج التوليدي الخاص للاستمتاع بالمحادثة الحرة الكاملة والكتابة والترجمة والتحليل المعمّق.`,
    ].join("\n");
  }

  if (ragHits.length > 0) {
    const sections = ragHits.map(
      (h, idx) =>
        `#### ${idx + 1}) ${h.heading || h.documentTitle}\n${h.excerpt}\n> 📚 **المرجع:** ${h.citationLabel}`,
    );
    return [
      "### نتائج من مكتبة المراجع العلمية المحلية المعتمدة",
      "",
      ...sections,
      "",
      `> ℹ️ **ملاحظة تشغيلية صادقة:** أُجيب حاليًا عبر **المحرك المحلي المدمج + مكتبة المراجع المحلية (RAG)** لأن النموذج اللغوي التوليدي الخاص (\`${truth.activeLocalModel}\`) غير متصل الآن والمزود الخارجي معطّل (\`PRIVATE MODE\`). لم يُخترع أي مرجع إضافي خارج المكتبة، والقرار السريري النهائي للطبيب دائمًا.`,
    ].join("\n\n");
  }

  return [
    "### المحادثة التوليدية الحرة — تنبيه حدود المحرك الاحتياطي",
    "",
    `سؤالك سؤالٌ مفتوح/توليدي عام لا يتطلب قاعدة بيانات البرنامج، لكن **النموذج اللغوي التوليدي الخاص (\`${truth.activeLocalModel}\`) غير متصل حاليًا** و**المزودات الخارجية معطّلة لحماية الخصوصية (\`PRIVATE MODE\`)**.`,
    "",
    "لا أختلق إجابات عامة من قوالب ثابتة عندما يكون النموذج التوليدي متوقفًا. يمكنك:",
    "1. تشغيل خدمة **Private Local AI** (مثل `Qwen2.5-7B / 14B` أو `Qwen2.5-1.5B/3B`) من لوحة **الإعدادات ← الذكاء الاصطناعي** للحصول على محادثة طبيعية كاملة (كتابة، ترجمة، محاضرات، تحليل أبحاث، أسئلة عامة وطبية).",
    "2. أو إضافة مراجعك وكتبك الطبية المعتمدة إلى **مكتبة المراجع المحلية (RAG)** في `/settings/ai` ليستخرج منها المساعد المعلومة بالصفحة والمرجع حتى بدون نموذج توليدي.",
    "3. أما جميع أوامر البرنامج التشغيلية (المرضى، المواعيد، التقويم، المالية، المعامل، المخزون، الموظفون) فتعمل الآن بالكامل محليًا 24/7.",
  ].join("\n");
}

/**
 * محاولة معالجة السؤال في مسار المحادثة التوليدية الحرة (General Conversational AI).
 * يعيد `null` إذا كان السؤال أمرًا تشغيليًا يتعلق ببيانات وأدوات البرنامج.
 */
export async function tryHandleGeneralConversation(params: {
  query: string;
  context: AiToolContext;
  history: Array<{ role: string; content: string }>;
  privateConfig: PrivateAiConfig;
  forceGeneralFallback?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<(StructuredAiResponse & { sourceOrigin: AiAnswerSourceOrigin; ragCitations?: ClinicalRagHit[] }) | null> {
  const started = Date.now();
  const category = classifyGeneralConversationCategory(params.query) ?? (params.forceGeneralFallback ? "open_general_knowledge" : null);
  if (!category) return null;

  const probe = params.privateConfig.privateAiEnabled
    ? await probeLocalLlm({ env: params.env, fetchImpl: params.fetchImpl })
    : { available: false, configured: false, latencyMs: 0, reason: "النموذج التوليدي الخاص موقوف من إعدادات المالك." };

  const runtimeEnv = params.env ?? process.env;
  const truth: LiveRuntimeTruth = {
    runtimeMode:
      runtimeEnv.RAILWAY_PROJECT_ID || runtimeEnv.RAILWAY_ENVIRONMENT || runtimeEnv.RAILWAY_SERVICE_ID
        ? "railway_cloud"
        : "local_server",
    privateModeActive: !params.privateConfig.externalAiEnabled,
    privateAiEnabled: params.privateConfig.privateAiEnabled,
    privateLlmConnected: probe.available,
    activeLocalModel: probe.model || params.privateConfig.activeLocalModel,
    localTopology: probe.topology || "embedded_only",
    externalAiEnabled: params.privateConfig.externalAiEnabled,
    externalAiFallback: params.privateConfig.externalAiFallback,
    internetAccessAvailable: false,
    patientDataSharingBlocked: true,
    localMemoryEnabled: params.privateConfig.localMemoryEnabled,
    supervisedLearningEnabled: params.privateConfig.supervisedLearningEnabled,
    aiActionsEnabled: params.privateConfig.aiActionsEnabled,
    voiceAssistantEnabled: params.privateConfig.voiceAssistantEnabled,
  };

  // أسئلة الهوية والإنترنت وحالة التشغيل تُجاب مباشرة من حقيقة الخادم 100% دون أي احتمال للهلوسة
  if (category === "runtime_self_awareness") {
    return {
      answer: buildRuntimeTruthReply(truth),
      intent: "general_runtime_truth",
      toolsUsed: [],
      sourceType: "internal_engine",
      sourceOrigin: probe.available ? "private_local_llm" : "embedded_fallback",
      model: truth.activeLocalModel,
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }

  // استرجاع المراجع العلمية المحلية عند الأسئلة الطبية/السنية/البحثية
  const isMedicalOrResearch =
    category === "medical_and_dental_knowledge" || category === "education_and_research";
  const ragHits = isMedicalOrResearch
    ? await searchClinicalReferenceLibrary(params.query, 3).catch(() => [])
    : [];

  // إذا كان النموذج التوليدي الخاص مفعّلًا ومتصلًا، نجري المحادثة التوليدية الحرة مباشرةً
  if (params.privateConfig.privateAiEnabled && probe.available) {
    const ownerProfile = await loadOwnerLongTermProfile().catch(() => ({
      communicationStyle: "",
      managementPreferences: [],
      standingInstructions: [],
      updatedAt: "",
    }));
    const systemPrompt = buildConversationalSystemPrompt({
      truth,
      ownerProfile,
      role: String(params.context.role || params.context.userRole || "admin"),
      ragHits,
      category,
    });

    // نمرّر فقط آخر 6 رسائل من السياق المحلي داخل الخادم الخاص (لا تخرج خارجيًا أبدًا)
    const recentHistory: LocalLlmMessage[] = params.privateConfig.localMemoryEnabled
      ? params.history
          .slice(-7, -1)
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({
            role: m.role as "user" | "assistant",
            content: String(m.content || "").slice(0, 1200),
          }))
      : [];

    const messages: LocalLlmMessage[] = [
      { role: "system", content: systemPrompt },
      ...recentHistory,
      { role: "user", content: params.query },
    ];

    const configuredMax = Number(params.env?.LOCAL_LLM_MAX_TOKENS || process.env.LOCAL_LLM_MAX_TOKENS || 768);
    const gen = await callLocalLlmConversation({
      messages,
      modelOverride: params.privateConfig.activeLocalModel,
      temperature: isMedicalOrResearch ? 0.2 : 0.45,
      maxTokens: Number.isFinite(configuredMax) && configuredMax >= 128 ? Math.min(2048, configuredMax) : 768,
      env: params.env,
      fetchImpl: params.fetchImpl,
    });

    if (gen.ok && gen.content) {
      const citationFooter =
        ragHits.length > 0
          ? `\n\n---\n📚 **مراجع مكتبة المركز المستشهد بها:**\n${ragHits.map((h) => `• ${h.citationLabel}`).join("\n")}`
          : "";
      return {
        answer: `${gen.content}${citationFooter}`,
        intent: `general_${category}`,
        toolsUsed: [],
        sourceType: "internal_engine",
        sourceOrigin: "private_local_llm",
        model: gen.model,
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
        ragCitations: ragHits,
        warnings: isMedicalOrResearch
          ? ["المعلومات الطبية للتوجيه العلمي والمرجعي فقط — القرار السريري النهائي للطبيب المختص (المادة 214)."]
          : undefined,
      };
    }
  }

  // عند توقف النموذج التوليدي الخاص:
  // - إذا كانت EXTERNAL_AI_ENABLED=true و EXTERNAL_AI_FALLBACK=true، نترك مسار app/api/ai/chat
  //   يتحقق من خطة التعقيم المعزولة دون إرسال أي سجل محلي أو بيانات مرضى.
  // - وإلا (PRIVATE MODE)، نعيد ردًا محليًا صادقًا من RAG أو توضيح حدود المحرك الاحتياطي.
  return {
    answer: buildHonestEmbeddedGeneralFallback({
      query: params.query,
      category,
      truth,
      ragHits,
    }),
    intent: isMedicalOrResearch ? "clinical_general" : `general_${category}`,
    toolsUsed: [],
    sourceType: "internal_engine",
    sourceOrigin: "embedded_fallback",
    model: "aqlan-embedded-fallback-v1",
    latencyMs: Date.now() - started,
    generatedAt: new Date().toISOString(),
    ragCitations: ragHits,
  };
}
