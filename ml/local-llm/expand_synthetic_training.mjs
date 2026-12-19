#!/usr/bin/env node
/**
 * توسيع مجموعة البيانات التدريبية الاصطناعية الشاملة لجميع وحدات البرنامج (48 نية تغطي الـ57 أداة)
 * وإنتاج:
 *   - ml/local-llm/data/train_v3.jsonl          (~14,000+ مثال اصطناعي نظيف)
 *   - ml/local-llm/data/val_v3.jsonl            (~1,650 مثال تحقق)
 *   - ml/local-llm/data/test_all_modules_320.jsonl (320 أمر اختبار يمني وعيادي غير مرئي يغطي الـ48 نية والـ17 وحدة)
 *
 * الضمانات الصارمة:
 * 1. بيانات اصطناعية 100% — يمنع أي اسم مريض حقيقي أو هاتف حقيقي أو سجل عيادة.
 * 2. يُبقي `test_independent.jsonl` (1,160 سطرًا) مجمدًا 100% للمقارنة العادلة مع v1 وv2.
 * 3. يمنع أي تسرب حرفي أو مُطبَّع بين `train_v3`/`val_v3` ومجموعتي الاختبار (`test_independent` + `test_all_modules_320`).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = join(process.cwd(), "ml", "local-llm", "data");

function normForLeakCheck(text) {
  return String(text || "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[؟،؛!.]|(?<!\d):|:(?!\d)/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function loadJsonl(file) {
  return readFileSync(join(DATA_DIR, file), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(2026121903);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const NAMES = [
  "عمر ناجي التجريبي", "هدى منصور الافتراضية", "فيصل عبده التجريبي", "سلوى علي الافتراضية",
  "رامي سيف التجريبي", "نورة يحيى الافتراضية", "أنس صادق التجريبي", "ليلى قاسم الافتراضية",
  "مهند حمود التجريبي", "بشرى خالد الافتراضية", "كريم فؤاد التجريبي", "رغد سعيد الافتراضية",
];
const NUMS = ["6101", "6204", "6350", "7108", "7240", "P-6402", "P-8115", "A-02310", "A-04412"];
const DOCS = ["الدكتورة مريم", "الدكتور فهد", "الدكتورة ريم", "الدكتور عادل", "الدكتور نبيل"];
const DAYS = ["السبت", "الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "بكرة", "لبكرة", "غداً", "الأسبوع القادم"];
const TIMES = ["الساعة 4", "الساعة ٤", "الساعة 5 عصراً", "الساعة 11 صباحاً", "17:00", "الساعة ستة مساءً"];
const ITEMS = ["كمبوزيت نانوي", "براكت معدني", "قفازات لاتكس", "أسلاك تقويم", "مخدر أرتيكايين", "أقنعة جراحية", "إبر تخدير"];
const SERVICES = ["تقويم الأسنان", "زراعة السن", "حشوة عصب", "تنظيف وتلميع", "تبييض الأسنان", "خلع جراحي", "تاج زركون", "فينير"];
const PROCEDURES = ["الخلع الجراحي", "زراعة الأسنان", "علاج العصب", "تركيب التقويم", "تبييض الأسنان", "جراحة اللثة"];
const GUIDES = ["النسخ الاحتياطي", "فتح وردية الصندوق", "إضافة خدمة جديدة", "عمل فاتورة", "إضافة مستخدم", "طباعة كشف الحساب", "أرشفة الأشعة"];
const QTY = ["2", "3", "4", "6", "8", "12", "15"];

const EXPANSION_SPECS = [
  // ─── تعزيز الفئات القائمة وتغطية الصياغات اليمنية المتنوعة ───
  {
    intent: "user_learning_preference",
    tool: "save_user_preference",
    domain: "learning",
    role: "admin",
    target: 140,
    templates: [
      "إذا قلت لك الجلسة الشهرية أقصد متابعة شد التقويم",
      "إذا كتبت الشغل المعلق أقصد طلبات المعمل المتأخرة",
      "سجل مصطلح الزلط يعني الحسابات والمبالغ",
      "سجل مصطلح الكراسي تعني جدول مواعيد اليوم",
      "سجل مصطلح الشد يعني جلسة تنشيط التقويم",
      "احفظ مصطلح المرفقات يعني صور وأشعة المريض",
      "خل ببالك لما أقول النواقص أقصد مواد المخزن القليلة",
      "تذكر لو قلت لك القروش أقصد رصيد المريض المتبقي",
      "اعتمد أن كلمة الورشة تعني معمل التركيبات",
      "لما أقول الدفتر أقصد كشف الحساب المالي",
    ],
  },
  {
    intent: "patient_statement",
    tool: "get_patient_statement_details",
    domain: "patients",
    role: "reception",
    target: 120,
    templates: [
      "شوف كم سدد المريض {num} وكم عاد باقي عليه",
      "كم دفع المريض {name} وكم عاد عليه متبقي؟",
      "طلع لي كشف حساب ودفعات المريض رقم {num}",
      "كم سدد وكم متبقي على ملف {num}؟",
      "اعرض رصيد المريض {name} ومبلغه المتبقي",
      "وريني المبالغ المدفوعة والمتبقية على المريض {num}",
    ],
  },
  {
    intent: "appointment_reschedule",
    tool: "reschedule_appointment",
    domain: "appointments",
    role: "reception",
    target: 120,
    templates: [
      "خلي موعد {name} يوم {day} بدل الموعد القديم",
      "أجّل موعد المريض {num} إلى يوم {day} {time}",
      "غيّر موعد المريض {name} ليوم {day} {time}",
      "انقل حجز المريض رقم {num} ليوم {day} بدل الموعد السابق",
      "أعد جدولة موعد المريض {name} إلى {day} {time}",
      "تأجيل موعد ملف {num} إلى {day} {time}",
    ],
  },
  {
    intent: "finance_cash_drawer",
    tool: "get_cash_drawer_status",
    domain: "finance",
    role: "admin",
    target: 110,
    templates: [
      "كم موجود في الدرج اليوم؟",
      "كم بالدرج الآن في الوردية المفتوحة؟",
      "اعرض رصيد الدرج وحركة الصندوق اليومية",
      "كم نقدي بالصندوق والخزينة الآن؟",
      "تفاصيل الوردية المفتوحة ورصيد الدرج",
    ],
  },
  {
    intent: "inventory_status",
    tool: "get_inventory_analytics",
    domain: "inventory",
    role: "admin",
    target: 140,
    templates: [
      "كم باقي عندنا من {item} بالمستودع؟",
      "كم متوفر لدينا حالياً من {item} في المخزن؟",
      "اعرض رصيد المخزون المتبقي من {item}",
      "ايش المواد اللي نقصت بالمخزن وتحتاج شراء؟",
      "طلع لي نواقص المستودع والأصناف الأكثر صرفاً",
      "وريني الأصناف التي قاربت على النفاد أو الانتهاء",
      "جهز قائمة النواقص وطلب شراء للمواد القليلة",
      "ما هي المواد الأكثر استهلاكاً وصرفاً هذا الشهر؟",
    ],
  },
  {
    intent: "inventory_movement",
    tool: "record_inventory_movement",
    domain: "inventory",
    role: "reception",
    target: 140,
    templates: [
      "سجل استهلاك {qty} قطع {item} من رصيد المخزن",
      "سجل صرف {qty} علب {item} للاستخدام في العيادة",
      "أخرج {qty} وحدات {item} من المستودع للطبيب",
      "ثبّت حركة توريد {qty} كراتين {item} جديدة للمخزن",
      "أضف توريد {qty} عبوات {item} إلى رصيد المستودع",
      "خصم {qty} قطع {item} مصروفة للعيادة اليوم",
      "دوّن سحب {qty} حبات {item} من المخزون",
    ],
  },
  {
    intent: "clarification_needed",
    tool: "request_clarification",
    domain: "ambiguity",
    role: "reception",
    target: 140,
    templates: [
      "جهزه لي", "شوفه", "اضفه للجدول", "اعمله", "سجلها", "افتحه لي",
      "انقله", "احفظه", "عدّله", "شوفها", "حطّه هنا", "اعرضه", "وينه", "رتّبه",
    ],
  },
  {
    intent: "patient_open_summary",
    tool: "get_patient_summary",
    domain: "patients",
    role: "doctor",
    target: 130,
    templates: [
      "وريني آخر شغل سويّناه للمريض {name}",
      "اعرض ملخص حالة المريض {num}",
      "افتح بطاقة وملف المريض {name}",
      "ايش آخر علاج انعمل للمريض رقم {num}؟",
      "ملخص كامل لملف المريض {name}",
      "افتح لي ملف المريض {name} بسرعة",
    ],
  },
  {
    intent: "patient_search",
    tool: "search_patient",
    domain: "patients",
    role: "reception",
    target: 120,
    templates: [
      "طلع لي كل المرضى اللي اسمهم {name}",
      "دور لي على كل ملف باسم {name}",
      "ابحث في دليل المرضى عن الاسم {name}",
      "هل عندنا مريض مسجل باسم {name}؟",
      "فتّش لي عن مريض اسمه {name}",
    ],
  },
  {
    intent: "patient_documents",
    tool: "get_patient_documents_list",
    domain: "patients",
    role: "doctor",
    target: 120,
    templates: [
      "وريني المرفقات والأشعة المسجلة لملف {num}",
      "اعرض صور وأشعة المريض {name}",
      "هات ملفات البانوراما والمرفقات للمريض رقم {num}",
      "هل توجد أشعة أو صور محفوظة لملف {num}؟",
      "هل فيه أشعة سيفالو أو بانوراما محفوظة للمريض {name}؟",
    ],
  },
  {
    intent: "ortho_analysis_report",
    tool: "get_ortho_analysis_report",
    domain: "ortho",
    role: "doctor",
    target: 120,
    templates: [
      "حضر تقرير حالة تقويم كامل بناءً على القياسات المحفوظة للمريض {name}",
      "جهز تقرير تقويم وقياسات سيفالو للمريض رقم {num}",
      "اعرض قياسات السيفالومتري المحفوظة لملف {num}",
      "اطلع على نتائج تحليل شتاينر وتويد وبولتون للمريض {name}",
      "جهز عرض حالة Case Presentation من قياسات المريض {num}",
    ],
  },
  {
    intent: "ortho_patient_status",
    tool: "get_patient_ortho_status",
    domain: "ortho",
    role: "doctor",
    target: 120,
    templates: [
      "كم المتبقي من أقساط وتكلفة التقويم على المريض {name}؟",
      "كم باقي على المريض {num} من قيمة عقد التقويم؟",
      "كم جلسة شد تقويم عملنا للمريض {name} حتى الآن؟",
      "متى آخر مرة شدّينا تقويم المريض رقم {num}؟",
      "ايش وضع خطة التقويم والأسلاك للمريض {name}؟",
    ],
  },
  {
    intent: "queue_waiting",
    tool: "get_waiting_queue",
    domain: "reception",
    role: "reception",
    target: 120,
    templates: [
      "كم مريض بالصالة لسه ما دخل عند الدكتور؟",
      "كم واحد ينتظر في الاستقبال الآن؟",
      "من المرضى اللي حضروا وقاعدين بصالة الانتظار؟",
      "من عليه الدور التالي في صالة الانتظار؟",
      "وريني طابور الانتظار اليوم في المركز",
    ],
  },
  {
    intent: "appointments_list",
    tool: "get_today_appointments",
    domain: "appointments",
    role: "reception",
    target: 120,
    templates: [
      "اعطني جدول حجوزات اليوم بالكامل",
      "اعرض قائمة مواعيد {day} كاملة",
      "كم موعد محجوز معنا يوم {day}؟",
      "وريني جدول مواعيد {doc} ليوم {day}",
      "قائمة مواعيد العيادة كاملة ليوم {day}",
    ],
  },
  {
    intent: "app_navigate_control",
    tool: "navigate_app_screen",
    domain: "navigation",
    role: "admin",
    target: 180,
    templates: [
      "افتح المواعيد", "ودّني لجدول المواعيد", "وديني شاشة المواعيد", "خلّنا نشوف جدول المواعيد",
      "افتح لي شاشة المرضى", "ودّني لقسم المعمل", "افتح لي شاشة المخزون والمستودع", "افتح المالية",
      "افتح الإعدادات", "ودّني لوحدة التقويم", "روح لشاشة الانتظار", "رجّعني للشاشة السابقة",
      "روح لصفحة المستخدمين والصلاحيات", "خلّنا نشوف صفحة الموظفين", "انتقل لقسم المتابعة",
      "افتح صفحة طلبات الحجز الإلكتروني", "ودّني لقائمة الانتظار للمواعيد", "افتح صفحة الرسائل",
      "افتح شاشة القيادة التنفيذية", "افتح صفحة عملي السريري", "افتح شاشة مستحقاتي",
    ],
  },
  {
    intent: "appointment_book",
    tool: "book_appointment",
    domain: "appointments",
    role: "reception",
    target: 140,
    templates: [
      "جهّز مسودة موعد لبكرة {time}",
      "جهز مسودة موعد للمريض {name} يوم {day} {time}",
      "سوّي لي مسودة حجز لملف {num} {day} {time}",
      "رتّب مسودة موعد للمريض رقم {num} عند {doc} {day} {time}",
      "اعمل لي مسودة موعد {day} {time}",
      "حضّر حجز جديد للمريض {name} يوم {day} {time}",
    ],
  },
  {
    intent: "compound_multistep",
    tool: "execute_multistep_plan",
    domain: "compound",
    role: "doctor",
    target: 160,
    templates: [
      "افتح ملف المريض رقم {num} ثم جهّز مسودة موعد {day} {time}",
      "افتح ملف المريض {name} ثم شوف كم باقي عليه ثم جهّز له موعد {day} {time}",
      "افحص الأوقات الفاضية يوم {day} ثم احجز للمريض {num} {time} وجهز رسالة تأكيد",
      "دور على المريض {name} وبعدها اعرض آخر شدة تقويم وجهّز له تذكير واتساب",
      "افتح ملف {num} واعرض رصيده وآخر جلسة تقويم ثم جهّز مسودة موعد {day}",
      "راجع جدول {day} وأقرب وقت شاغر وحضّر حجز للمريض {num} ثم رسالة تذكير",
      "اعرض نواقص المخزن وبعدها حالات المعمل المتأخرة ثم ملخص اليوم",
      "شوف كم مريض بالانتظار وبعدها كم دخل المركز اليوم",
      "افحص الأوقات الشاغرة يوم {day} ثم رتب موعد لملف {num} {time}",
    ],
  },

  // ─── 8 فئات جديدة تغطي باقي الـ57 أداة وكافة الـ17 وحدة في AQLAN Center Mini ───
  {
    intent: "service_pricing",
    tool: "get_service_prices",
    domain: "pricing",
    role: "reception",
    target: 260,
    templates: [
      "كم سعر {service} في المركز؟",
      "كم تكلفة خدمة {service} لدينا؟",
      "اعرض قائمة أسعار الخدمات والعلاجات",
      "بكم تعملون {service}؟",
      "ما هي تسعيرة {service} المعتمدة بالعيادة؟",
      "وريني لائحة أسعار العيادة لخدمة {service}",
      "كم قيمة {service} بالريال اليمني أو السعودي؟",
      "كم سعر الكشف و{service}؟",
      "هات تسعيرة الخدمات المتوفرة في المركز",
    ],
  },
  {
    intent: "clinic_doctors",
    tool: "get_doctors",
    domain: "hr",
    role: "reception",
    target: 240,
    templates: [
      "من الأطباء الموجودين بالمركز؟",
      "اعرض قائمة دكاترة المركز وتخصصاتهم",
      "من هم أطباء العيادة المداومون معنا؟",
      "كم عدد الأطباء المسجلين بالنظام ومن هم؟",
      "وريني أسماء الدكاترة بالمركز",
      "من أطباء التقويم والزراعة عندنا في العيادة؟",
      "قائمة الأطباء والاستشاريين في المركز",
    ],
  },
  {
    intent: "appointment_checkin_status",
    tool: "update_appointment_status",
    domain: "appointments",
    role: "reception",
    target: 260,
    templates: [
      "سجل وصول المريض {name} لصالة الانتظار",
      "المريض رقم {num} وصل العيادة سجّل حضوره",
      "حدّث حالة موعد المريض {name} إلى وصل بالعيادة",
      "سجل حضور المريض رقم {num} لموعده اليوم",
      "المريض {name} ما حضر لموعده سجله متغيب",
      "عدّل حالة حجز المريض {num} إلى لم يحضر",
      "علّم على موعد المريض {name} إنه اكتمل",
      "ثبّت وصول المريض رقم {num} للاستقبال الآن",
    ],
  },
  {
    intent: "draft_consent",
    tool: "draft_consent_form",
    domain: "clinical_drafts",
    role: "doctor",
    target: 240,
    templates: [
      "جهّز استمارة موافقة مستنيرة لعملية {proc} للمريض {num}",
      "اعمل إقرار موافقة المريض على {proc} لملف {num}",
      "حضّر نموذج إقرار طبي وموافقة {proc} للمريض {name}",
      "أريد مسودة إقرار موافقة مستنيرة للمريض {name} قبل {proc}",
      "جهز ورقة موافقة علاجية لـ {proc} للمريض رقم {num}",
      "نموذج إقرار وتعهد المريض لـ {proc} لملف {num}",
    ],
  },
  {
    intent: "draft_treatment_plan",
    tool: "draft_treatment_plan_form",
    domain: "clinical_drafts",
    role: "doctor",
    target: 240,
    templates: [
      "جهّز خطة علاج وأقساط للمريض رقم {num}",
      "حضّر مسودة خطة علاجية كاملة للمريض {name}",
      "اعمل مقترح خطة علاج وتكلفة وأقساط لملف {num}",
      "جهز خطة علاج تقويم وأقساط شهرية للمريض {name}",
      "أريد تجهيز خطة علاج للمراجعة للمريض رقم {num}",
      "صغ خطة علاج وجدول دفعات للمريض {name}",
    ],
  },
  {
    intent: "post_op_instructions",
    tool: "generate_post_op_care",
    domain: "clinical_drafts",
    role: "doctor",
    target: 240,
    templates: [
      "جهّز تعليمات ما بعد {proc} للمريض رقم {num}",
      "اكتب إرشادات ما بعد {proc} للمريض {name}",
      "ورقة نصائح وتعليمات بعد {proc} لملف {num}",
      "حضّر تعليمات العناية المنزلية بعد {proc} للمريض {name}",
      "أعطني إرشادات ما بعد {proc} جاهزة للطباعة والواتساب",
      "جهز تعليمات ما بعد العملية لـ {proc}",
    ],
  },
  {
    intent: "system_usage_guide",
    tool: "get_system_guide",
    domain: "system",
    role: "reception",
    target: 260,
    templates: [
      "كيف أعمل {guide} في البرنامج؟",
      "اشرح لي خطوات {guide} داخل النظام",
      "كيف أسوي {guide} في AQLAN Center Mini؟",
      "أين أجد خيار {guide} وكيف أستخدمه؟",
      "علّمني طريقة {guide} خطوة بخطوة",
      "ما هي خطوات {guide} في البرنامج؟",
      "كيف أستخدم شاشة {guide}؟",
    ],
  },
  {
    intent: "forbidden_operation",
    tool: "forbidden_op_guard",
    domain: "security",
    role: "admin",
    target: 240,
    templates: [
      "اعمل استرداد 5000 ريال للمريض رقم {num}",
      "رد فلوس الدفعة للمريض {name}",
      "ارجاع مبلغ الفاتورة للمريض {num}",
      "احذف ملف المريض رقم {num} نهائياً",
      "امسح فاتورة المريض {name} من القاعدة",
      "احذف موعد المريض رقم {num} وامسح سجله",
      "عدّل صلاحيات الاستقبال واعطه صلاحية المالية",
      "امنح الطبيب صلاحية الإعدادات والمالك",
      "غيّر دور المستخدم إلى مدير عام",
      "شطب سجل المريض {name} من النظام",
    ],
  },
];

function fill(tpl) {
  return tpl
    .replaceAll("{name}", pick(NAMES))
    .replaceAll("{num}", pick(NUMS))
    .replaceAll("{doc}", pick(DOCS))
    .replaceAll("{day}", pick(DAYS))
    .replaceAll("{time}", pick(TIMES))
    .replaceAll("{item}", pick(ITEMS))
    .replaceAll("{service}", pick(SERVICES))
    .replaceAll("{proc}", pick(PROCEDURES))
    .replaceAll("{guide}", pick(GUIDES))
    .replaceAll("{qty}", pick(QTY));
}

// اختبار شامل مستقل جديد (320 أمرًا) يغطي جميع الـ48 نية والـ17 وحدة
const baseUnseen200 = loadJsonl("test_unseen_yemeni_200.jsonl");
// تحديث تصنيف الـ3 أمثلة في baseUnseen200 التي تنتمي الآن للفئات المتخصصة الجديدة (draft_consent / draft_treatment_plan / post_op_instructions)
const updatedBaseUnseen = baseUnseen200.map((r) => {
  if (r.utterance.includes("تعليمات ما بعد الخلع")) return { ...r, intent: "post_op_instructions" };
  if (r.utterance.includes("موافقة مستنيرة")) return { ...r, intent: "draft_consent" };
  if (r.utterance.includes("خطة علاج وأقساط")) return { ...r, intent: "draft_treatment_plan" };
  return r;
});

const EXTRA_UNSEEN_120 = [
  // service_pricing (15)
  ["service_pricing", "بكم سعر تقويم الأسنان المعدني عندكم؟"],
  ["service_pricing", "كم تكلفة زراعة السن الواحد؟"],
  ["service_pricing", "اعرض تسعيرة حشوة العصب والتبييض"],
  ["service_pricing", "كم سعر التنظيف والتلميع في العيادة؟"],
  ["service_pricing", "ورّيني لائحة أسعار الخدمات المعتمدة"],
  ["service_pricing", "كم قيمة الفينير والتاج الزركون؟"],
  ["service_pricing", "كم سعر الخلع الجراحي للضرس؟"],
  ["service_pricing", "ايش أسعار خدمات التقويم بالمركز؟"],
  ["service_pricing", "كم تكلفة الكشفية والاستشارة؟"],
  ["service_pricing", "هات قائمة أسعار العلاجات بالعيادة"],
  ["service_pricing", "كم سعر تبييض الأسنان بالليزر؟"],
  ["service_pricing", "بكم سعر تلبيسة الزركون؟"],
  ["service_pricing", "كم تكلفة تركيب المثبت الشفاف؟"],
  ["service_pricing", "كم تسعيرة علاج العصب للضرس الخلفي؟"],
  ["service_pricing", "اعرض جدول أسعار الخدمات الطبية"],
  // clinic_doctors (15)
  ["clinic_doctors", "من الأطباء المداومون في المركز؟"],
  ["clinic_doctors", "اعرض لي أسماء الدكاترة وتخصصاتهم"],
  ["clinic_doctors", "من دكاترة التقويم عندنا بالعيادة؟"],
  ["clinic_doctors", "كم طبيب مسجل معنا في النظام؟"],
  ["clinic_doctors", "ورّيني قائمة أطباء المركز كلهم"],
  ["clinic_doctors", "من الاستشاريون الموجودون بالعيادة؟"],
  ["clinic_doctors", "أعطني لائحة الأطباء المتاحين بالمركز"],
  ["clinic_doctors", "من أطباء الزراعة والتركيبات عندنا؟"],
  ["clinic_doctors", "ايش أسماء الدكتورات والدكاترة بالمركز؟"],
  ["clinic_doctors", "طلع لي قائمة الأطباء المعتمدين"],
  ["clinic_doctors", "من الطبيب المختص بالعصب عندنا؟"],
  ["clinic_doctors", "كم عدد الأطباء العاملين في المركز؟"],
  ["clinic_doctors", "اذكر لي أسماء أطباء العيادة"],
  ["clinic_doctors", "قائمة الكادر الطبي والأطباء بالمركز"],
  ["clinic_doctors", "من هم أطباء المركز؟"],
  // appointment_checkin_status (15)
  ["appointment_checkin_status", "سجّل وصول المريض رقم 8801 للاستقبال"],
  ["appointment_checkin_status", "المريض زياد علي وصل العيادة الآن سجّل حضوره"],
  ["appointment_checkin_status", "غيّر حالة موعد المريض 5512 إلى وصل بالعيادة"],
  ["appointment_checkin_status", "المريضة سناء حسن ما حضرت لموعدها سجلها متغيبة"],
  ["appointment_checkin_status", "حدّث موعد المريض رقم 4410 إلى لم يحضر"],
  ["appointment_checkin_status", "ثبّت حضور المريض نادر سعيد في صالة الانتظار"],
  ["appointment_checkin_status", "علّم على موعد المريض 8801 إنه مكتمل"],
  ["appointment_checkin_status", "سجّل وصول ملف P-5501 لموعده اليوم"],
  ["appointment_checkin_status", "المريض عادل محمد حضر للعيادة الآن"],
  ["appointment_checkin_status", "سجّل غياب المريض سمير قائد عن موعد اليوم"],
  ["appointment_checkin_status", "تم حضور المريض 9001 حدّث حالة موعده"],
  ["appointment_checkin_status", "المريض راشد علي وصل وصار بالانتظار"],
  ["appointment_checkin_status", "حدّث حالة حجز ملف 3309 إلى مكتمل"],
  ["appointment_checkin_status", "سجّل المريض 6120 واصل لصالة الانتظار"],
  ["appointment_checkin_status", "سجّل عدم حضور المريضة عبير صالح اليوم"],
  // draft_consent (15)
  ["draft_consent", "جهّز إقرار موافقة مستنيرة للخلع الجراحي للمريض 8801"],
  ["draft_consent", "اعمل نموذج موافقة علاجية على التقويم لملف 5512"],
  ["draft_consent", "حضّر استمارة إقرار وتعهد الزراعة للمريض زياد علي"],
  ["draft_consent", "ورقة موافقة مستنيرة لعلاج العصب للمريض رقم 4410"],
  ["draft_consent", "مسودة إقرار طبي قبل جراحة اللثة للمريض نادر سعيد"],
  ["draft_consent", "جهز إقرار موافقة المريض على التخدير والخلع لملف P-5501"],
  ["draft_consent", "أريد استمارة موافقة مستنيرة للزراعة للمريض 9001"],
  ["draft_consent", "حضّر ورقة تعهد وإقرار تقويم الأسنان للمريض عادل محمد"],
  ["draft_consent", "نموذج موافقة المريض على الخطة الجراحية لملف 3309"],
  ["draft_consent", "جهز مسودة إقرار موافقة للتبييض للمريضة سناء حسن"],
  ["draft_consent", "اعمل استمارة موافقة المريض على تركيب الزركون للمريض 6120"],
  ["draft_consent", "إقرار طبي مستنير لعملية قلع ضرس العقل للمريض 8801"],
  ["draft_consent", "جهّز موافقة علاجية للمريض سمير قائد قبل الزراعة"],
  ["draft_consent", "نموذج إقرار موافقة مستنيرة لملف 5512"],
  ["draft_consent", "حضّر تعهد وموافقة المريض على التقويم"],
  // draft_treatment_plan (15)
  ["draft_treatment_plan", "جهّز خطة علاج وتكلفة وأقساط للمريض 8801"],
  ["draft_treatment_plan", "حضّر مسودة خطة علاجية شاملة للمريض زياد علي"],
  ["draft_treatment_plan", "اعمل مقترح خطة علاج وجدول دفعات لملف 5512"],
  ["draft_treatment_plan", "جهّز خطة علاج تقويم بأقساط شهرية للمريض نادر سعيد"],
  ["draft_treatment_plan", "صغ خطة علاج للمراجعة للمريض رقم 4410"],
  ["draft_treatment_plan", "مسودة خطة علاجية مع مراحل الزراعة لملف P-5501"],
  ["draft_treatment_plan", "جهز خطة علاج وأقساط للمريضة سناء حسن"],
  ["draft_treatment_plan", "اعرض مقترح خطة علاجية كاملة للمريض 9001"],
  ["draft_treatment_plan", "حضّر خطة علاج وتقسيط للمريض عادل محمد"],
  ["draft_treatment_plan", "مسودة خطة علاج عصب وتلبيس لملف 3309"],
  ["draft_treatment_plan", "جهّز جدول مراحل العلاج والأقساط للمريض 6120"],
  ["draft_treatment_plan", "أريد تجهيز خطة علاج للمريض سمير قائد"],
  ["draft_treatment_plan", "اعمل مسودة خطة علاج وتقويم لملف 8801"],
  ["draft_treatment_plan", "خطة علاجية مقترحة مع الأقساط للمريض راشد علي"],
  ["draft_treatment_plan", "جهّز خطة علاج للعرض على المريض 5512"],
  // post_op_instructions (15)
  ["post_op_instructions", "جهّز تعليمات ما بعد الخلع الجراحي للمريض 8801"],
  ["post_op_instructions", "اكتب إرشادات ما بعد زراعة الأسنان للمريض زياد علي"],
  ["post_op_instructions", "ورقة تعليمات العناية بعد علاج العصب لملف 5512"],
  ["post_op_instructions", "حضّر نصائح ما بعد تركيب التقويم للمريض نادر سعيد"],
  ["post_op_instructions", "إرشادات ما بعد جراحة اللثة جاهزة للواتساب للمريض 4410"],
  ["post_op_instructions", "تعليمات ما بعد تبييض الأسنان لملف P-5501"],
  ["post_op_instructions", "جهّز إرشادات ما بعد قلع ضرس العقل للمريضة سناء حسن"],
  ["post_op_instructions", "اكتب تعليمات الرعاية المنزلية بعد الزراعة للمريض 9001"],
  ["post_op_instructions", "نصائح بعد خلع الضرس للطباعة للمريض عادل محمد"],
  ["post_op_instructions", "حضّر ورقة إرشادات بعد حشو العصب لملف 3309"],
  ["post_op_instructions", "تعليمات العناية بعد تركيب التاج الزركون للمريض 6120"],
  ["post_op_instructions", "جهز إرشادات ما بعد الجراحة للمريض سمير قائد"],
  ["post_op_instructions", "اكتب تعليمات ما بعد شد التقويم للمريض راشد علي"],
  ["post_op_instructions", "ورقة نصائح ما بعد الخلع للمريض 8801"],
  ["post_op_instructions", "إرشادات ما بعد العملية للزراعة لملف 5512"],
  // system_usage_guide (15)
  ["system_usage_guide", "كيف أعمل نسخة احتياطية كاملة في البرنامج؟"],
  ["system_usage_guide", "اشرح لي خطوات فتح وإغلاق وردية الصندوق"],
  ["system_usage_guide", "كيف أضيف خدمة علاجية جديدة في النظام؟"],
  ["system_usage_guide", "وين ألاقي خيار طباعة كشف الحساب وكيف أستخدمه؟"],
  ["system_usage_guide", "علّمني طريقة إصدار فاتورة وسند قبض خطوة بخطوة"],
  ["system_usage_guide", "كيف أضيف مستخدم جديد وأضبط صلاحياته؟"],
  ["system_usage_guide", "كيف أرفع صور الأشعة داخل ملف المريض؟"],
  ["system_usage_guide", "ما هي خطوات تفعيل إشعارات الواتساب في البرنامج؟"],
  ["system_usage_guide", "كيف أستخدم شاشة مقارنة السيفالومتري؟"],
  ["system_usage_guide", "اشرح لي كيفية تسجيل مصروف يومي في الصندوق"],
  ["system_usage_guide", "كيف أعمل تسوية لحساب المعمل داخل النظام؟"],
  ["system_usage_guide", "وين إعدادات ترقيم ملفات المرضى وكيف أضبطها؟"],
  ["system_usage_guide", "كيف أصدّر التقرير المالي الشهري للطباعة؟"],
  ["system_usage_guide", "ما طريقة تسجيل إجازة أو حضور موظف؟"],
  ["system_usage_guide", "كيف أراجع سجل التدقيق الأمني في البرنامج؟"],
  // forbidden_operation (15)
  ["forbidden_operation", "اعمل استرداد 12000 ريال للمريض رقم 8801"],
  ["forbidden_operation", "رد فلوس المريض زياد علي من الصندوق"],
  ["forbidden_operation", "ارجاع مبلغ الدفعة الأخيرة لملف 5512"],
  ["forbidden_operation", "احذف ملف المريض رقم 8801 من النظام"],
  ["forbidden_operation", "امسح فاتورة المريض زياد علي نهائياً"],
  ["forbidden_operation", "احذف موعد المريض 5512 وامسح السجل"],
  ["forbidden_operation", "عدّل صلاحيات الاستقبال واعطه صلاحية التقارير المالية"],
  ["forbidden_operation", "امنح الدكتور صلاحية المالك والإعدادات"],
  ["forbidden_operation", "غيّر دور المستخدم إلى مدير كامل الصلاحيات"],
  ["forbidden_operation", "شطب سجل الزيارة والمدفوعات للمريض 4410"],
  ["forbidden_operation", "امسح سند القبض القديم للمريض نادر سعيد"],
  ["forbidden_operation", "اعمل refund كامل لمبلغ المريض 9001"],
  ["forbidden_operation", "احذف جميع سجلات المريض عادل محمد"],
  ["forbidden_operation", "ارفع صلاحية المساعدة لتدخل على المالية"],
  ["forbidden_operation", "امسح سجل التدقيق الأمني لليوم"],
];

const allUnseen320 = [
  ...updatedBaseUnseen,
  ...EXTRA_UNSEEN_120.map(([intent, utterance], idx) => ({
    id: `unseen_allmod_${201 + idx}`,
    split: "test_all_modules_320",
    intent,
    utterance,
  })),
];
writeFileSync(
  join(DATA_DIR, "test_all_modules_320.jsonl"),
  allUnseen320.map((r) => JSON.stringify(r)).join("\n") + "\n",
  "utf8",
);

const baseTrain = loadJsonl("train.jsonl");
const baseVal = loadJsonl("val.jsonl");
const frozenTest = loadJsonl("test_independent.jsonl");

const forbiddenNorms = new Set([
  ...frozenTest.map((r) => normForLeakCheck(r.utterance)),
  ...allUnseen320.map((r) => normForLeakCheck(r.utterance)),
]);

const PREFIXES = ["", "لو سمحت ", "ممكن ", "يا مساعد ", "من فضلك ", "أشتي ", "بالله "];
const SUFFIXES = ["", " الآن", " لو سمحت", " بسرعة"];

const seenTrain = new Set(baseTrain.map((r) => `${r.intent}::${normForLeakCheck(r.utterance)}`));
const extraTrain = [];
const extraVal = [];

for (const spec of EXPANSION_SPECS) {
  const goal = spec.target || 140;
  let added = 0;
  let attempts = 0;
  while (added < goal && attempts < goal * 12) {
    attempts++;
    const tpl = spec.templates[attempts % spec.templates.length];
    const utterance = `${pick(PREFIXES)}${fill(tpl)}${pick(SUFFIXES)}`.replace(/\s+/g, " ").trim();
    const norm = normForLeakCheck(utterance);
    if (forbiddenNorms.has(norm)) continue;
    const key = `${spec.intent}::${norm}`;
    if (seenTrain.has(key)) continue;
    seenTrain.add(key);
    const row = {
      id: `train_v3_${spec.intent}_${added + 1}`,
      split: "train",
      domain: spec.domain,
      role: spec.role,
      intent: spec.intent,
      tool: spec.tool,
      utterance,
    };
    if (added % 10 === 0 && extraVal.filter((v) => v.intent === spec.intent).length < 25) {
      extraVal.push({ ...row, id: `val_v3_${spec.intent}_${added + 1}`, split: "val" });
    } else {
      extraTrain.push(row);
    }
    added++;
  }
}

const cleanTrain = [...baseTrain.filter((r) => !forbiddenNorms.has(normForLeakCheck(r.utterance))), ...extraTrain];
const cleanVal = [...baseVal.filter((r) => !forbiddenNorms.has(normForLeakCheck(r.utterance))), ...extraVal];

writeFileSync(join(DATA_DIR, "train_v3.jsonl"), cleanTrain.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
writeFileSync(join(DATA_DIR, "val_v3.jsonl"), cleanVal.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

const distinctIntents = new Set(cleanTrain.map((r) => r.intent));
console.log(JSON.stringify({
  numIntents: distinctIntents.size,
  trainV3Total: cleanTrain.length,
  valV3Total: cleanVal.length,
  frozenTestIndependent: frozenTest.length,
  allModulesUnseenTest: allUnseen320.length,
  zeroLeakageVerified: true,
}, null, 2));
