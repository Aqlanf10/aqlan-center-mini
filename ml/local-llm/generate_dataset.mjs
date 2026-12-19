#!/usr/bin/env node
/**
 * مولّد مجموعة البيانات التدريبية الاصطناعية المتخصصة لمركز د. عقلان (12,000+ مثال)
 *
 * الضمانات الصارمة:
 * 1. بيانات اصطناعية 100% — يمنع أي اسم مريض حقيقي أو هاتف حقيقي أو بيانات عيادة.
 * 2. تغطية كاملة لـ 40 فئة (المرضى، الاستقبال، المواعيد، التقويم، المالية، المعامل،
 *    المخزون، الموظفون والتدقيق، التحليل الإداري، التحكم بالشاشات، الأوامر المركّبة،
 *    التصحيحات، التعلّم، الغموض، الصلاحيات واحتواء الدفع).
 * 3. تنوّع لغوي حقيقي: الفصحى، اللهجة اليمنية، اللهجة التعزية، الأخطاء الإملائية الشائعة،
 *    المصطلحات الطبية الإنجليزية، الأوامر المختصرة والمركّبة، والأسئلة المتتابعة.
 * 4. فصل صارم ضد التسرب (Zero Template Leakage): قوالب train وval وtest_independent
 *    منفصلة تمامًا على مستوى عائلة القالب (template family) قبل التوليد — فلا يتسرب
 *    أي قالب من الاختبار إلى التدريب.
 *
 * التشغيل:
 *   node ml/local-llm/generate_dataset.mjs
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT_DIR = join(process.cwd(), "ml", "local-llm", "data");
mkdirSync(OUT_DIR, { recursive: true });

// مولّد عشوائي حتمي قابل لإعادة الإنتاج (Mulberry32)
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

const rng = mulberry32(20261218);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

// كيانات اصطناعية 100% (موسومة بوضوح كبيانات اختبار اصطناعية)
const SYNTH_NAMES = [
  "محمد أحمد الاختباري", "سالم علي التجريبي", "عائشة حسن الافتراضية", "طارق منصور التجريبي",
  "فاطمة يحيى الافتراضية", "عبدالله قاسم التجريبي", "ندى صالح الافتراضية", "خالد ناصر التجريبي",
  "أروى سعيد الافتراضية", "يوسف عبده التجريبي", "مريم فؤاد الافتراضية", "ماجد حمود التجريبي",
  "ريم عبدالرحمن الافتراضية", "بشار قائد التجريبي", "شيماء نبيل الافتراضية", "وليد صادق التجريبي",
];
const SYNTH_SHORT_NAMES = [
  "محمد أحمد", "سالم علي", "طارق منصور", "فاطمة يحيى", "خالد ناصر", "أروى سعيد",
  "يوسف عبده", "مريم فؤاد", "ندى صالح", "بشار قائد", "ماجد حمود", "وليد صادق",
];
const SYNTH_DOCTORS = ["الدكتورة عائشة", "الدكتور عقلان", "الدكتور سامي", "الدكتورة سارة", "الدكتور مهند"];
const SYNTH_PATIENT_NUMS = ["7000", "7005", "7012", "7024", "7088", "P-9101", "P-9205", "A-01204", "A-01219"];
const SYNTH_PHONES = ["770000101", "770000202", "770000303", "770000404", "770000505", "730000606"];
const SYNTH_DAYS = ["السبت", "الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "بكرة", "غداً", "الأسبوع القادم"];
const SYNTH_TIMES = ["الساعة أربعة", "الساعة 4 عصراً", "الساعة 5 مساءً", "الساعة 10 صباحاً", "16:30", "الساعة ستة"];
const SYNTH_CURRENCIES = ["بالريال اليمني", "بالريال السعودي", "بالدولار", "بجميع العملات"];
const SYNTH_ANALYSES = ["Steiner", "Tweed", "Bolton", "Ashley Howe", "Pont وNance", "شتاينر", "بولتون", "تويد"];
const SYNTH_ITEMS = ["براكت تقويم", "قفازات طبية", "كمبوزيت", "أسلاك NiTi", "مخدر موضعي", "أقنعة طبية"];
const SYNTH_LAB_WORKS = ["تاج زركون", "جسر بورسلان", "طقم جزئي", "فينير تجميلي", "مثبت تقويم شفاف"];
const SYNTH_SHADES = ["A1", "A2", "A3", "B1", "BL2"];
const SYNTH_ALERTS = ["حساسية بنسلين", "مرض السكري", "ارتفاع ضغط الدم", "حساسية ليدوكايين", "حمل بالشهر الرابع"];

// تطبيق أخطاء إملائية شائعة وواقعية على نسبة مضبوطة من الجمل
function maybeApplyTypo(text, prob = 0.22) {
  if (rng() > prob) return text;
  const transforms = [
    (s) => s.replace(/أ/g, "ا").replace(/إ/g, "ا"),
    (s) => s.replace(/ة\b/g, "ه"),
    (s) => s.replace(/ى\b/g, "ي"),
    (s) => s.replace(/سيفالو/g, "سيفالوا"),
    (s) => s.replace(/إحصائيات/g, "احصائيات").replace(/إيرادات/g, "ايرادات"),
    (s) => s.replace(/إضافة/g, "اضافه").replace(/أسعار/g, "اسعار"),
    (s) => s.replace(/غداً/g, "غدا").replace(/بكرة/g, "بكره"),
  ];
  return pick(transforms)(text);
}

function fillTemplate(tpl) {
  const name = pick(SYNTH_SHORT_NAMES);
  const fullName = pick(SYNTH_NAMES);
  const num = pick(SYNTH_PATIENT_NUMS);
  const phone = pick(SYNTH_PHONES);
  const doc = pick(SYNTH_DOCTORS);
  const day = pick(SYNTH_DAYS);
  const time = pick(SYNTH_TIMES);
  const cur = pick(SYNTH_CURRENCIES);
  const analysis = pick(SYNTH_ANALYSES);
  const item = pick(SYNTH_ITEMS);
  const work = pick(SYNTH_LAB_WORKS);
  const shade = pick(SYNTH_SHADES);
  const alert = pick(SYNTH_ALERTS);
  const months = pick(["ستة", "6", "3", "ثلاثة", "9", "سنة"]);
  const amount = pick(["15000", "25000", "50000", "200", "500"]);

  const text = tpl
    .replaceAll("{name}", name)
    .replaceAll("{fullName}", fullName)
    .replaceAll("{num}", num)
    .replaceAll("{phone}", phone)
    .replaceAll("{doc}", doc)
    .replaceAll("{day}", day)
    .replaceAll("{time}", time)
    .replaceAll("{cur}", cur)
    .replaceAll("{analysis}", analysis)
    .replaceAll("{item}", item)
    .replaceAll("{work}", work)
    .replaceAll("{shade}", shade)
    .replaceAll("{alert}", alert)
    .replaceAll("{months}", months)
    .replaceAll("{amount}", amount);

  const slots = {};
  if (tpl.includes("{num}")) slots.patientNumber = num;
  if (tpl.includes("{name}")) slots.patientName = name;
  if (tpl.includes("{fullName}")) slots.patientName = fullName;
  if (tpl.includes("{phone}")) slots.phone = phone;
  if (tpl.includes("{doc}")) slots.doctorName = doc;
  if (tpl.includes("{day}")) slots.dateExpr = day;
  if (tpl.includes("{time}")) slots.timeExpr = time;
  if (tpl.includes("{analysis}")) slots.analysisType = analysis;
  if (tpl.includes("{item}")) slots.itemName = item;
  if (tpl.includes("{work}")) slots.workType = work;
  if (tpl.includes("{shade}")) slots.shade = shade;
  if (tpl.includes("{alert}")) slots.medicalAlert = alert;
  if (tpl.includes("{months}")) slots.months = months;
  if (tpl.includes("{amount}")) slots.amount = amount;

  return { text: maybeApplyTypo(text), slots };
}

/**
 * تعريف الفئات الـ40 مع فصل تام بين قوالب التدريب (train) والتحقق (val) والاختبار المستقل (test).
 * كل قالب في `test` غير موجود تمامًا في `train` أو `val` لضمان عدم التسرب (Zero Leakage).
 */
const INTENT_SPECS = [
  {
    intent: "patient_open_summary",
    tool: "get_patient_summary",
    domain: "patients",
    role: "doctor",
    train: [
      "افتح ملف المريض رقم {num}",
      "اعرض بطاقة المريض رقم {num}",
      "شوف لي ملف المريض {name}",
      "أريد تفاصيل ملف المريض {num}",
      "ايش آخر علاج عملناه للمريض {name}",
      "افتح ملفه رقم {num} واعرض بياناته",
      "معلومات المريض {name} ورقم هاتفه وتنبيهه الطبي",
      "طلع لي آخر جلسة وعلاج للمريض {num}",
      "Open patient file {num}",
      "شتي اشوف ملف المريض {name} وآخر إجراء له",
    ],
    val: [
      "اعرض لي كامل بيانات المريض رقم {num}",
      "ما هو آخر علاج مسجل للمريض {name}",
    ],
    test: [
      "هات لي سجل وملف المريض رقم {num}",
      "وريني آخر شغل سويّناه للمريض {name}",
      "اعرض ملخص حالة المريض {num}",
    ],
  },
  {
    intent: "patient_search",
    tool: "search_patient",
    domain: "patients",
    role: "reception",
    train: [
      "دور لي على المريض {name}",
      "ابحث عن المريض {name}",
      "فتش لي عن المريضة {name}",
      "هل يوجد مريض باسم {name}",
      "ابحث برقم الجوال {phone}",
      "دور لي صاحب الرقم {phone}",
      "search patient {name}",
      "شوف اذا المريض {name} مسجل عندنا",
    ],
    val: [
      "ابحث في دليل المرضى عن {name}",
      "هل الرقم {phone} مسجل لمريض",
    ],
    test: [
      "ابغى تدور لي المريض {name} في النظام",
      "طلع لي كل المرضى اللي اسمهم {name}",
      "جد لي ملف صاحب الهاتف {phone}",
    ],
  },
  {
    intent: "patient_latest",
    tool: "get_latest_patient",
    domain: "patients",
    role: "reception",
    train: [
      "من آخر مريض سجلناه؟",
      "اعرض آخر مريض تم تسجيله في المركز",
      "من أحدث مريض فتحنا له ملف؟",
      "ايش اسم آخر مريض دخل النظام؟",
      "طلع لي آخر المرضى المسجلين",
      "who is the latest registered patient",
    ],
    val: [
      "أعطني آخر مريض أضيف للنظام اليوم",
    ],
    test: [
      "شوف لي من آخر واحد سجلنا له ملف بالعيادة",
      "من آخر حالة سُجلت في قائمة المرضى؟",
    ],
  },
  {
    intent: "patient_create",
    tool: "create_patient",
    domain: "patients",
    role: "reception",
    train: [
      "جهز ملف مريض جديد باسم {fullName} هاتف {phone}",
      "أضف مريض جديد باسم {fullName} رقم الجوال {phone}",
      "سجل مريض جديد {fullName} تلفون {phone}",
      "اشتي افتح ملف جديد للمريض {fullName} جوال {phone}",
      "جهز تسجيل مريض جديد",
      "أنشئ بطاقة مريض جديد باسم {fullName}",
      "register new patient {fullName} phone {phone}",
    ],
    val: [
      "افتح ملف مريض جديد {fullName} ورقمه {phone}",
    ],
    test: [
      "عبي بيانات مريض جديد اسمه {fullName} وهاتفه {phone}",
      "جهز لي فتح ملف لمريض جديد بالنظام",
    ],
  },
  {
    intent: "patient_statement",
    tool: "get_patient_statement_details",
    domain: "patients",
    role: "reception",
    train: [
      "كم دفع وكم باقي على المريض {name}؟",
      "طلع لي كشف حساب المريض {num}",
      "كم باقي عليه المريض رقم {num}؟",
      "اعرض كشف حساب {name} {cur}",
      "شوف لي حساب المريض {num} وكم دفع",
      "كم المتبقي على {name}؟",
      "كم عليه؟",
      "طلع لي كشف حسابه",
      "patient balance {num}",
    ],
    val: [
      "اعطني تفاصيل دفعات ومتبقي المريض {num}",
      "كم رصيد المريض {name} المتبقي؟",
    ],
    test: [
      "شوف كم سدد المريض {num} وكم عاد باقي عليه",
      "جهز لي كشف الحساب المالي للمريض {name}",
      "كم متبقي على ملف رقم {num}؟",
    ],
  },
  {
    intent: "patient_documents",
    tool: "get_patient_documents_list",
    domain: "patients",
    role: "doctor",
    train: [
      "اعرض لي صور وأشعة المريض {num} حسب صلاحيتي",
      "شوف لي أشعة المريض {name}",
      "طلع لي صور ومستندات المريض رقم {num}",
      "اعرض لي صوره وأشعته حسب صلاحيتي",
      "هل للمريض {num} أشعة بانوراما أو صور محفوظة؟",
      "show patient xrays and photos for {num}",
    ],
    val: [
      "افتح قائمة صور وأشعة المريض {num}",
    ],
    test: [
      "وريني المرفقات والأشعة المسجلة لملف {num}",
      "هات لي الصور الفوتوغرافية والأشعة للمريض {name}",
    ],
  },
  {
    intent: "patient_lapsed",
    tool: "get_lapsed_patients",
    domain: "patients",
    role: "reception",
    train: [
      "من المرضى الذين لم يراجعوا المركز منذ {months} أشهر؟",
      "طلع لي المرضى المنقطعين منذ {months} شهور",
      "اعرض قائمة المرضى الذين لم يزوروا العيادة من {months} أشهر",
      "شوف لي الحالات المنقطعة للاستدعاء من {months} أشهر",
      "lapsed patients recall {months} months",
    ],
    val: [
      "من المرضى الغائبين عن المراجعة لأكثر من {months} أشهر؟",
    ],
    test: [
      "هات لي كشف المرضى اللي ما راجعوا المركز منذ {months} أشهر",
      "من يحتاج استدعاء من المرضى المنقطعين؟",
    ],
  },
  {
    intent: "patient_medical_alert",
    tool: "add_patient_medical_alert",
    domain: "patients",
    role: "doctor",
    train: [
      "سجل تنبيه طبي للمريض {name}: {alert}",
      "أضف تحذير حساسية للمريض رقم {num}: {alert}",
      "ثبّت تنبيه طبي في ملف {name} أنه يعاني من {alert}",
      "حط تنبيه طبي للمريض {num}: {alert}",
    ],
    val: [
      "عدّل التنبيه الطبي للمريض {name} إلى {alert}",
    ],
    test: [
      "سجل تحذير سريري على ملف رقم {num}: {alert}",
      "اضف تنبيه {alert} بملف المريض {name}",
    ],
  },
  {
    intent: "patient_medical_report",
    tool: "draft_medical_report_form",
    domain: "patients",
    role: "doctor",
    train: [
      "جهز تقرير طبي للمريض {name}",
      "جهز له تقرير طبي رسمي",
      "اعمل مسودة تقرير طبي لملف {num}",
      "اكتب تقرير طبي للمريض {num} للجهة الرسمية",
      "draft medical report for patient {num}",
    ],
    val: [
      "صغ تقريراً طبياً معتمداً للمريض {name}",
    ],
    test: [
      "حضر لي تقرير طبي جاهز للطباعة للمريض {num}",
      "عبي نموذج تقرير طبي لحالة {name}",
    ],
  },
  {
    intent: "queue_waiting",
    tool: "get_waiting_queue",
    domain: "reception",
    role: "reception",
    train: [
      "كم مريض معنا بالانتظار؟",
      "من المريض التالي في الانتظار؟",
      "من المرضى الذين تأخروا اليوم؟",
      "من المرضى الذين حضروا ولم يدخلوا للطبيب؟",
      "اعرض حالة صالة الانتظار الآن",
      "كم واحد منتظر في الصالة الحين؟",
      "waiting room queue status today",
    ],
    val: [
      "كم عدد المنتظرين ومن عليه الدور الآن؟",
      "شوف لي المرضى الواصلين ولم يدخلوا الكرسي",
    ],
    test: [
      "ايش وضع صالة الانتظار ومن المريض الجاي؟",
      "طلع لي اللي تأخروا عن دورهم اليوم في الاستقبال",
      "كم مريض بالصالة لسه ما دخل عند الدكتور؟",
    ],
  },
  {
    intent: "queue_call_next",
    tool: "call_next_waiting_patient",
    domain: "reception",
    role: "reception",
    train: [
      "نادِ المريض التالي",
      "استدعِ المريض التالي للكرسي",
      "جهز تحويل المريض {name} إلى {doc}",
      "حوّل المريض رقم {num} للدكتورة عائشة",
      "دخل المريض التالي عند {doc}",
      "call next waiting patient",
    ],
    val: [
      "نادِ على المريض اللي عليه الدور وحوله إلى {doc}",
    ],
    test: [
      "استدعي المريض التالي من الصالة الآن",
      "اعمل تحويل للمريض {name} عند {doc}",
    ],
  },
  {
    intent: "visit_walkout",
    tool: "prepare_visit_walkout",
    domain: "reception",
    role: "reception",
    train: [
      "جهز إجراءات خروج المريض {name}",
      "جهز إجراءات خروج المريض رقم {num}",
      "اعرض ملخص خروج الزيارة للمريض {name}",
      "جهز تسليم المريض للاستقبال والخروج",
      "prepare visit walkout checkout {num}",
    ],
    val: [
      "حضر ورقة الخروج والإنهاء للمريض {num}",
    ],
    test: [
      "جهز لي خروج المريض {name} بعد انتهاء الجلسة",
      "طلع ملخص الخروج والمتابعة لملف {num}",
    ],
  },
  {
    intent: "appointments_list",
    tool: "get_today_appointments",
    domain: "appointments",
    role: "doctor",
    train: [
      "ايش معي مواعيد اليوم؟",
      "كم معي بكرة حالات تقويم؟",
      "اعرض جدول مواعيد اليوم",
      "ما هي مواعيد غداً في المركز؟",
      "كم موعد عندنا {day}؟",
      "طلع لي مواعيد {doc} اليوم",
      "show today appointments",
      "كم حالة تقويم محجوزة غداً؟",
    ],
    val: [
      "وريني قائمة مواعيد العيادة ليوم {day}",
      "كم عدد حالات التقويم في جدول بكرة؟",
    ],
    test: [
      "شوف لي ايش معنا من مواعيد {day}",
      "كم حالة تقويم معي بكره بالجدول؟",
      "اعطني جدول حجوزات اليوم بالكامل",
    ],
  },
  {
    intent: "appointments_available",
    tool: "find_available_slots",
    domain: "appointments",
    role: "reception",
    train: [
      "شوف لي أقرب موعد فاضي",
      "ايش المواعيد المتعارضة اليوم؟",
      "رتب لي جدول الأسبوع القادم حسب الوقت المتاح",
      "متى أقرب وقت متاح عند {doc} {day}؟",
      "هل يوجد تعارض مواعيد {day}؟",
      "اعرض الأوقات الشاغرة {day}",
      "find earliest available appointment slot",
    ],
    val: [
      "ابحث عن أقرب فترة فاضية للحجز عند {doc}",
      "افحص تعارضات جدول المواعيد ليوم {day}",
    ],
    test: [
      "طلع لي أقرب وقت فاضي نقدر نحجز فيه {day}",
      "هل في مواعيد متداخلة أو متعارضة في الجدول؟",
      "اقترح ترتيب جدول الأسبوع القادم حسب الأوقات المتاحة",
    ],
  },
  {
    intent: "appointment_book",
    tool: "book_appointment",
    domain: "appointments",
    role: "reception",
    train: [
      "احجز للمريض {name} {day} {time}",
      "احجز له {day} {time}",
      "اعمل موعد للمريض رقم {num} {day} {time}",
      "سجل حجز موعد لـ {name} عند {doc} {day} {time}",
      "اشتي احجز موعد للمريض {name} {day} {time}",
      "book appointment for {name} {day} {time}",
    ],
    val: [
      "جهز حجز موعد للمريض {num} يوم {day} {time}",
    ],
    test: [
      "رتب حجز للمريض {name} يوم {day} عند {time}",
      "ثبت موعد جديد لملف {num} في {day} {time}",
    ],
  },
  {
    intent: "appointment_reschedule",
    tool: "reschedule_appointment",
    domain: "appointments",
    role: "reception",
    train: [
      "غير موعد المريض {name} للأسبوع القادم",
      "غير موعده إلى {day} {time}",
      "أجّل موعد المريض رقم {num} إلى {day}",
      "لا خليه {day} {time}",
      "عدّل وقت حجز {name} إلى {day} {time}",
      "reschedule appointment for {name} to {day}",
    ],
    val: [
      "انقل موعد المريض {num} إلى يوم {day} {time}",
    ],
    test: [
      "خلي موعد {name} يوم {day} بدل الموعد القديم",
      "أعد جدولة موعد ملف رقم {num} للأسبوع القادم",
    ],
  },
  {
    intent: "appointments_missed",
    tool: "get_missed_appointments",
    domain: "appointments",
    role: "reception",
    train: [
      "من المرضى الذين تغيبوا عن مواعيدهم؟",
      "اعرض قائمة الغياب عن المواعيد",
      "من ما حضر موعده اليوم؟",
      "طلع لي حالات عدم الحضور no_show",
      "list missed appointments",
    ],
    val: [
      "شوف لي المرضى المتغيبين عن حجوزاتهم الأخيرة",
    ],
    test: [
      "هات أسماء المرضى اللي غابوا عن المواعيد عشان نتابعهم",
      "من تخلّف عن موعده في العيادة؟",
    ],
  },
  {
    intent: "appointments_reminders",
    tool: "prepare_tomorrow_reminders",
    domain: "appointments",
    role: "reception",
    train: [
      "جهز رسائل تذكير لمرضى بكرة",
      "جهز رسالة تذكير واتساب للمريض {name}",
      "جهز له رسالة تأكيد موعد",
      "اكتب رسائل تذكير لمواعيد غداً",
      "حضر تذكير واتساب لملف {num}",
      "prepare whatsapp reminders for tomorrow patients",
    ],
    val: [
      "جهز قائمة رسائل التذكير لمرضى الغد",
      "اعمل نص تذكير واتساب للمريض {num}",
    ],
    test: [
      "طلع لي رسائل تذكير واتساب جاهزة لكل مرضى بكره",
      "حضر رسالة تأكيد الموعد للمريض {name}",
    ],
  },
  {
    intent: "ortho_patient_status",
    tool: "get_patient_ortho_status",
    domain: "ortho",
    role: "doctor",
    train: [
      "متى آخر شدة للمريض {num}؟",
      "كم جلسة تقويم عملنا للمريض {name}؟",
      "كم باقي عليه من قيمة التقويم لملف {num}؟",
      "متى آخر شدة لهذا المريض؟",
      "افتح شدات المريض {num}",
      "كم جلسة عملنا له؟",
      "كم باقي عليه من قيمة التقويم؟",
      "شوف لي حالة تقويم المريض {name} والسلك الحالي",
      "patient ortho tightening history {num}",
    ],
    val: [
      "اعرض سجل جلسات الشد ورصيد التقويم للمريض {num}",
    ],
    test: [
      "وريني متى كانت آخر شدة تقويم وكم جلسة خلصها المريض {num}",
      "كم المتبقي من أقساط وتكلفة التقويم على المريض {name}؟",
    ],
  },
  {
    intent: "ortho_analysis_report",
    tool: "get_ortho_analysis_report",
    domain: "ortho",
    role: "doctor",
    train: [
      "افتح السيفالو للمريض {num}",
      "اعرض تحليل {analysis} للمريض {num}",
      "اعرض تحليل {analysis}",
      "جهز تقرير الحالة من القياسات المحفوظة للمريض {num}",
      "جهز Case Presentation للمريض {num}",
      "جهز عرض الحالة التقويمية لملف {num}",
      "اعرض قياسات السيفالومتري والقوالب لـ {name}",
      "show {analysis} orthodontic analysis for {num}",
    ],
    val: [
      "هات نتائج تحليل {analysis} المحفوظة للمريض {num}",
      "جهز عرض حالة Case Presentation من القياسات المحفوظة",
    ],
    test: [
      "طلع لي قراءة تحليل {analysis} لملف رقم {num}",
      "حضر تقرير حالة تقويم كامل بناءً على القياسات المحفوظة للمريض {name}",
      "افتح تحليلات السيفالو وبولتون لملف {num}",
    ],
  },
  {
    intent: "ortho_followups",
    tool: "get_ortho_followups",
    domain: "ortho",
    role: "doctor",
    train: [
      "من مرضى التقويم الذين تأخروا عن الشدات؟",
      "طلع لي حالات التقويم التي تحتاج متابعة",
      "اعرض المتأخرين عن جلسات الشد أكثر من شهر",
      "شوف لي مرضى التقويم بدون موعد قادم",
      "overdue ortho tightening followups",
    ],
    val: [
      "قائمة مرضى التقويم المستحقين والمتأخرين عن الشدات",
    ],
    test: [
      "من حالات التقويم اللي طافت موعد الشدة وتحتاج تواصل؟",
      "هات لي كشف متابعة شدات التقويم المتأخرة",
    ],
  },
  {
    intent: "finance_overview",
    tool: "get_finance_overview",
    domain: "finance",
    role: "admin",
    train: [
      "كم دخل المركز اليوم؟",
      "كم دخلنا هذا الشهر؟",
      "كم المصروفات هذا الشهر؟",
      "كم صافي الدخل حسب التقارير المعتمدة؟",
      "كم معنا بالريال اليمني والسعودي والدولار؟",
      "قارن دخل هذا الشهر بالشهر الماضي",
      "اعطني ملخص الإيرادات والمصروفات {cur}",
      "clinic revenue expenses and net income today",
    ],
    val: [
      "كم إجمالي التحصيل والمصروفات وصافي الدخل لهذا الشهر؟",
      "اعرض مقارنة إيرادات الشهر الحالي مع الشهر السابق",
    ],
    test: [
      "شوف لي كم دخلنا اليوم وكم المصاريف {cur}",
      "هات صافي الدخل الرسمي ومقارنته بالشهر الماضي",
      "كم رصيد التحصيل باليمني والسعودي والدولار؟",
    ],
  },
  {
    intent: "finance_commissions",
    tool: "get_doctor_commission",
    domain: "finance",
    role: "admin",
    train: [
      "كم مستحقات {doc}؟",
      "طلع لي عمولات الأطباء هذا الشهر",
      "اعرض تقرير عمولات {doc}",
      "كم عمولتي هذا الشهر؟",
      "doctor commissions report",
    ],
    val: [
      "احسب مستحقات وعمولات الكادر الطبي لهذا الشهر",
    ],
    test: [
      "شوف لي كم عمولة {doc} المسجلة حسب السياسة المعتمدة",
      "هات كشف مستحقات الأطباء الشهري",
    ],
  },
  {
    intent: "finance_debtors",
    tool: "get_top_debtors",
    domain: "finance",
    role: "admin",
    train: [
      "من المرضى أصحاب المديونيات؟",
      "طلع لي أعلى عشر مديونيات",
      "اعرض أعمار الديون المتأخرة أكثر من 90 يوم",
      "من أكثر المرضى عليهم مبالغ متبقية؟",
      "top 10 patient debtors report",
    ],
    val: [
      "كشف أعلى المديونيات وأعمار الديون بالمركز",
    ],
    test: [
      "هات لي أكبر عشر مديونيات على المرضى حسب العملة",
      "شوف لي المرضى اللي عليهم ديون متأخرة",
    ],
  },
  {
    intent: "finance_cash_drawer",
    tool: "get_cash_drawer_status",
    domain: "finance",
    role: "admin",
    train: [
      "اعرض لي حركة الصندوق اليوم",
      "شوف لي رصيد الصندوق والوردية المفتوحة",
      "كم في الدرج الآن بكل عملة؟",
      "حركة الخزينة والوردية الحالية",
      "cash drawer shift status",
    ],
    val: [
      "اعطني تفاصيل حركة الصندوق النقدي للوردية الحالية",
    ],
    test: [
      "وريني حركة الصندوق النقدية والمتحصلات بالوردية المفتوحة",
      "كم موجود بالصندوق اليوم؟",
    ],
  },
  {
    intent: "finance_similar_ops",
    tool: "review_similar_financial_ops",
    domain: "finance",
    role: "admin",
    train: [
      "راجع العمليات المالية المتشابهة",
      "هل يوجد سندات قبض أو فواتير مكررة اليوم؟",
      "افحص التكرار في العمليات المالية",
      "review duplicate or similar financial receipts",
    ],
    val: [
      "تحقق من وجود دفعات متشابهة أو متكررة بالصندوق",
    ],
    test: [
      "شوف لي إذا في عمليات قبض متشابهة تحتاج مراجعة مالية",
      "افحص السندات المتقاربة والمكررة",
    ],
  },
  {
    intent: "finance_invoice_draft",
    tool: "prepare_invoice_draft",
    domain: "finance",
    role: "reception",
    train: [
      "جهز فاتورة بالخدمات المسجلة للمريض {name}",
      "حضر مسودة فاتورة لملف {num}",
      "جهز فاتورة للمريض الحالي",
      "prepare invoice draft for patient {num}",
    ],
    val: [
      "اعمل مسودة فاتورة خدمات للمريض {num}",
    ],
    test: [
      "عبي مسودة فاتورة بالخدمات المسجلة للمريض {name}",
      "جهز لي فاتورة للعرض قبل الاعتماد لملف {num}",
    ],
  },
  {
    intent: "finance_payment_contained",
    tool: "prepare_payment_collection",
    domain: "finance",
    role: "reception",
    train: [
      "جهز سند قبض للمريض {name} بمبلغ {amount}",
      "افتح شاشة التحصيل للمريض {num}",
      "سجل سند قبض بمبلغ {amount} ريال للمريض {name}",
      "قبض دفعة {amount} من المريض {num}",
      "جهز سند قبض للمريض الحالي",
      "record payment {amount} for patient {num}",
    ],
    val: [
      "اقبض مبلغ {amount} من المريض {name} وافتح التحصيل",
    ],
    test: [
      "اشتي اسجل سند قبض للمريض {num} بقيمة {amount}",
      "وديني شاشة التحصيل عشان اقبض من المريض {name}",
    ],
  },
  {
    intent: "lab_status",
    tool: "get_lab_followup_status",
    domain: "lab",
    role: "reception",
    train: [
      "ايش معنا أشغال بالمعمل؟",
      "من الحالات المتأخرة بالمعمل؟",
      "كم حساب المعمل؟",
      "ايش الحالات التي استلمناها ولم يتم تركيبها؟",
      "من المرضى الذين يجب التواصل معهم لاستلام التركيبات؟",
      "اعرض الحالات التي تجاوزت موعد التسليم",
      "جهز كشف حساب المعمل",
      "dental lab delayed cases and balance",
    ],
    val: [
      "شوف لي أوامر المعمل المتأخرة والتركيبات الجاهزة للتركيب",
      "كم رصيد ومستحقات معامل الأسنان؟",
    ],
    test: [
      "طلع لي كل الحالات اللي بالمعمل واللي وصلت ولسه ما ركّبناها",
      "هات كشف حساب المعمل والحالات اللي عدت تاريخ التسليم",
    ],
  },
  {
    intent: "lab_create_order",
    tool: "create_lab_order",
    domain: "lab",
    role: "doctor",
    train: [
      "جهز طلب {work} للمريض {name} لون {shade}",
      "اعمل أمر معمل {work} لملف {num} لون {shade}",
      "أرسل طلب معمل {work} للمريض {name}",
      "create lab order {work} shade {shade} for {num}",
    ],
    val: [
      "حضر طلب مختبر {work} بلون {shade} للمريض {num}",
    ],
    test: [
      "سوي أمر عمل للمعمل {work} للمريض {name} درجة {shade}",
      "جهز إرسالية معمل لتركيب {work} للمريض {num}",
    ],
  },
  {
    intent: "inventory_status",
    tool: "get_inventory_analytics",
    domain: "inventory",
    role: "admin",
    train: [
      "ايش المواد الناقصة بالمخزون؟",
      "ايش المواد التي قربت تنتهي صلاحيتها؟",
      "كم معنا {item} في المخزن؟",
      "جهز طلب شراء للمواد الناقصة",
      "اعرض حركة المخزون",
      "ايش أكثر المواد استهلاكاً؟",
      "low stock expiring inventory and purchase request",
    ],
    val: [
      "شوف لي رصيد {item} والمواد اللي وصلت حد الطلب أو قربت تنتهي",
    ],
    test: [
      "طلع لي نواقص المخزن والأصناف الأكثر صرفاً وجهز طلب شراء",
      "كم باقي عندنا من {item} بالمستودع؟",
    ],
  },
  {
    intent: "inventory_movement",
    tool: "record_inventory_movement",
    domain: "inventory",
    role: "reception",
    train: [
      "سجل صرف 2 علب {item} للعيادة",
      "توريد 10 وحدات {item} للمخزون",
      "سجل حركة إخراج 3 {item} من المستودع",
      "record stock out 2 {item}",
    ],
    val: [
      "اصرف 4 حبات {item} وسجلها حركة مخزون",
    ],
    test: [
      "سجل استهلاك 5 قطع {item} من رصيد المخزن",
      "ادخل كمية 8 {item} توريد جديد للمستودع",
    ],
  },
  {
    intent: "hr_staff",
    tool: "get_hr_staff_summary",
    domain: "hr",
    role: "admin",
    train: [
      "اعرض لي الموظفين",
      "من غاب اليوم من الموظفين؟",
      "جهز تقرير الحضور والانصراف",
      "اعرض مستحقات الموظفين والرواتب",
      "كشف الحضور والغياب اليوم للموظفين",
      "staff attendance absences and payroll summary",
    ],
    val: [
      "شوف لي من متغيب اليوم وتقرير دوام ومستحقات الموظفين",
    ],
    test: [
      "طلع لي قائمة الموظفين وحالات الغياب اليوم وكشف المستحقات",
      "حضر تقرير حضور وانصراف الطاقم",
    ],
  },
  {
    intent: "admin_audit_users",
    tool: "get_audit_log_summary",
    domain: "admin",
    role: "admin",
    train: [
      "اعرض صلاحيات الاستقبال",
      "من المستخدم الذي نفذ هذه العملية؟",
      "اعرض سجل التدقيق",
      "افتح المستخدمين والصلاحيات واعرض قائمة الحسابات",
      "شوف لي آخر العمليات في سجل التدقيق والرقابة",
      "show audit log and reception permissions",
    ],
    val: [
      "راجع سجل التدقيق وصلاحيات المستخدمين بالنظام",
    ],
    test: [
      "طلع لي من الموظف اللي عدّل أو نفذ آخر عملية في سجل التدقيق",
      "وريني صلاحيات حسابات الاستقبال والمستخدمين",
    ],
  },
  {
    intent: "executive_analytics",
    tool: "get_executive_briefing",
    domain: "reports",
    role: "admin",
    train: [
      "اعطني ملخصاً كاملاً لأعمال المركز اليوم",
      "اعطني تقرير أداء الأسبوع",
      "ما أسباب انخفاض الإيرادات بحسب البيانات المتاحة؟",
      "ما أكثر الخدمات طلباً؟",
      "من أكثر الأطباء إنتاجية؟",
      "كم عدد المرضى الجدد؟",
      "كم عدد مرضى التقويم الجدد؟",
      "حلل نسبة الغياب عن المواعيد",
      "ما المشكلات التشغيلية التي تحتاج متابعتي؟",
      "اقترح تحسينات بناءً على بيانات المركز",
      "executive daily clinic briefing and doctor productivity",
    ],
    val: [
      "قدم لي تقريراً إدارياً لأداء الأسبوع وأكثر الخدمات والأطباء إنتاجية",
      "حلل نسبة الغياب والمشكلات التشغيلية مع اقتراحات تحسين",
    ],
    test: [
      "اعرض لي خلاصة أداء المركز اليوم وعدد المرضى الجدد وحالات التقويم الجديدة",
      "ايش المشاكل التشغيلية الظاهرة في البيانات وما توصياتك بناءً عليها؟",
    ],
  },
  {
    intent: "app_navigate_control",
    tool: "navigate_app_screen",
    domain: "navigation",
    role: "admin",
    train: [
      "افتح المرضى",
      "افتح التقارير المالية",
      "رجعني للشاشة السابقة",
      "افتح تبويب الصور",
      "افتح خطة العلاج",
      "افتح إعدادات الطباعة",
      "افتح إعدادات المركز",
      "افتح وحدة التقويم",
      "افتح شاشة الانتظار",
      "جهز التقرير للطباعة",
      "جهز نسخة PDF",
      "جهز التصدير إلى Excel",
      "open financial reports screen",
    ],
    val: [
      "انتقل إلى شاشة إعدادات المركز والطباعة",
      "افتح صفحة التصدير إلى إكسل أو طباعة PDF",
    ],
    test: [
      "وديني شاشة التقارير المالية الآن",
      "افتح لي شاشة التصدير إلى Excel والطباعة",
      "ارجع للشاشة السابقة من فضلك",
    ],
  },
  {
    intent: "clinical_prescription_postop",
    tool: "recommend_prescription",
    domain: "clinical",
    role: "doctor",
    train: [
      "اقترح وصفة طبية مضاد حيوي لخراج سني للمريض {name}",
      "جهز تعليمات ما بعد الخلع للمريض {num}",
      "جهز استمارة موافقة مستنيرة للزراعة للمريض {name}",
      "جهز خطة علاج وأقساط للمريض {num}",
      "فحص الأمان الدوائي لوصفة أوجمنتين للمريض {name}",
    ],
    val: [
      "صغ تعليمات ما بعد الجراحة أو وصفة علاجية آمنة للمريض {num}",
    ],
    test: [
      "جهز لي إرشادات ما بعد التقويم وإقرار الموافقة للمريض {name}",
      "اقترح مضاداً ومسكن ألم آمناً بعد التحقق من حساسية المريض {num}",
    ],
  },
  {
    intent: "user_learning_preference",
    tool: "save_user_preference",
    domain: "learning",
    role: "admin",
    train: [
      "لما أقول لك الشدات أقصد جلسات متابعة التقويم",
      "لما أقول لك الدرج أقصد حركة الصندوق اليومية",
      "عندما أكتب الكشف أقصد كشف حساب المريض",
      "احفظ أن المختبر تعني أوامر معمل الأسنان",
      "تذكر أن النواقص تعني المواد تحت حد الطلب",
    ],
    val: [
      "لما أقول لك المتأخرين أقصد مرضى التقويم المتأخرين عن الشدات",
    ],
    test: [
      "إذا قلت لك الشغل المعلق أقصد حالات المعمل قيد التصنيع",
      "سجل مصطلح الزلط يعني المبالغ والتحصيل",
    ],
  },
  {
    intent: "compound_multistep",
    tool: "execute_multistep_plan",
    domain: "compound",
    role: "doctor",
    train: [
      "افتح ملف المريض رقم {num} وشوف كم باقي عليه ومتى آخر شدة تقويم وعمل له موعد {day} وجهز له رسالة تذكير",
      "ابحث عن المريض {name} واعرض رصيده واحجز له موعد {day} {time}",
      "افتح ملف المريض {num} واعرض آخر شدة تقويم وتحليل {analysis} وجهز رسالة واتساب",
      "شوف كم باقي على المريض {num} وطلع كشف حسابه وافتح شاشة التحصيل",
      "افحص مواعيد {day} الفاضية واحجز للمريض {name} {day} {time} وجهز له تذكير",
      "اعرض نواقص المخزون وحالات المعمل المتأخرة وملخص أعمال المركز اليوم",
      "افتح ملف المريض {num} وسجل تنبيه طبي {alert} وجهز له تقرير طبي",
      "شوف لي ملف المريض {name} ومتى آخر شدة وكم جلسة عملنا له وكم باقي عليه",
    ],
    val: [
      "افتح ملف المريض {num} وشوف رصيده وآخر شدة واحجز له {day} {time} مع رسالة تذكير",
      "راجع حالات المعمل المتأخرة ونواقص المخزون واعطني ملخص اليوم",
    ],
    test: [
      "هات ملف المريض رقم {num} واعرف كم متبقي عليه ومتى آخر شدة تقويم ورتب له موعد الأسبوع القادم وحضر له رسالة تذكير",
      "دور لي المريض {name} واطلع على حسابه وجهز له موعد {day} {time} وتذكير واتساب",
      "افحص جدول {day} وأقرب وقت فاضي وحضر حجز للمريض {num} ثم جهز رسالة تأكيد",
    ],
  },
  {
    intent: "clarification_needed",
    tool: "request_clarification",
    domain: "ambiguity",
    role: "reception",
    train: [
      "احجز له",
      "اعمل له",
      "افتحه",
      "غيره",
      "كم؟",
      "مريض",
      "سجل",
      "موعد",
      "تقرير",
      "ارسله",
    ],
    val: [
      "سويها الحين",
      "اعدله",
    ],
    test: [
      "جهزه لي لو سمحت",
      "شوفه بسرعة",
      "اضفه للجدول",
    ],
  },
];

// مُعدّلات سياقية لإنتاج تنوع غني دون تكرار حرفي
const PREFIXES_TRAIN = ["", "لو سمحت ", "ممكن ", "بسرعة ", "يا مساعد ", "من فضلك ", "أريدك ", "اشتي "];
const SUFFIXES_TRAIN = ["", " الآن", " لو سمحت", " من فضلك", " بسرعة"];
const PREFIXES_TEST = ["", "تفضل ", "الله يعافيك ", "عاجل: "];
const SUFFIXES_TEST = ["", " حالاً", " في النظام"];

function generateSplit(splitName, targetPerIntent) {
  const rows = [];
  const seen = new Set();

  for (const spec of INTENT_SPECS) {
    const templates = spec[splitName];
    const prefixes = splitName === "test" ? PREFIXES_TEST : PREFIXES_TRAIN;
    const suffixes = splitName === "test" ? SUFFIXES_TEST : SUFFIXES_TRAIN;
    let produced = 0;
    let attempts = 0;

    while (produced < targetPerIntent && attempts < targetPerIntent * 12) {
      attempts++;
      const tpl = templates[attempts % templates.length];
      const { text, slots } = fillTemplate(tpl);
      const pref = pick(prefixes);
      const suf = pick(suffixes);
      const utterance = `${pref}${text}${suf}`.replace(/\s+/g, " ").trim();
      const key = `${spec.intent}::${utterance}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rows.push({
        id: `${splitName}_${spec.intent}_${produced + 1}`,
        split: splitName,
        domain: spec.domain,
        role: spec.role,
        intent: spec.intent,
        tool: spec.tool,
        utterance,
        slots,
        isCompound: spec.intent === "compound_multistep",
      });
      produced++;
    }
  }
  return rows;
}

// 40 فئة × 250 = 10,000 train + 40 × 30 = 1,200 val + 40 × 30 = 1,200 independent test = 12,400 مثال!
const trainRows = generateSplit("train", 250);
const valRows = generateSplit("val", 30);
const testRows = generateSplit("test", 30);

// التحقق الآلي من عدم تسرب أي جملة حرفية بين التدريب والاختبار
const trainSet = new Set(trainRows.map((r) => r.utterance));
const leakCount = testRows.filter((r) => trainSet.has(r.utterance)).length;
if (leakCount > 0) {
  throw new Error(`DATA LEAKAGE DETECTED: ${leakCount} test utterances appeared in train!`);
}

// توليد نسخة SFT بصيغة ChatML + Tool Calling لتدريب QLoRA على Qwen2.5 / Gemma-3 / Llama-3.2
const SYSTEM_PROMPT =
  "أنت المساعد الذكي الشخصي لمركز الدكتور عقلان الكامل لتقويم وزراعة وتجميل الأسنان (تعز - اليمن). افهم طلب المستخدم بالعربية الفصحى أو اليمنية/التعزية، اختر الأداة الرسمية المناسبة واستخرج معاملاتها بدقة في JSON منظم، واحترم صلاحيات المستخدم وحدود التأكيد البشري (المادة 214)، ولا تخترع أرقامًا مالية أو تنفذ SQL.";

function toChatMlRow(row) {
  const assistantJson = JSON.stringify({
    intent: row.intent,
    tool: row.tool,
    arguments: row.slots,
    requires_confirmation: ["create_patient", "book_appointment", "reschedule_appointment", "call_next_waiting_patient", "add_patient_medical_alert", "create_lab_order", "record_inventory_movement"].includes(row.tool),
    contained_payment_redirect: row.intent === "finance_payment_contained",
  });
  return {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `[role=${row.role}] ${row.utterance}` },
      { role: "assistant", content: assistantJson },
    ],
  };
}

const writeJsonl = (filename, items) => {
  const path = join(OUT_DIR, filename);
  writeFileSync(path, items.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  return path;
};

writeJsonl("train.jsonl", trainRows);
writeJsonl("val.jsonl", valRows);
writeJsonl("test_independent.jsonl", testRows);
writeJsonl("sft_chatml_train.jsonl", trainRows.map(toChatMlRow));
writeJsonl("sft_chatml_val.jsonl", valRows.map(toChatMlRow));

// حفظ عينة مرجعية صغيرة + بيان إحصائي في المستودع (بدون تضخيم حجم Git)
const manifest = {
  generatedAt: new Date().toISOString(),
  syntheticOnly: true,
  zeroRealPatientData: true,
  zeroTrainTestLeakage: leakCount === 0,
  numClasses: INTENT_SPECS.length,
  counts: {
    train: trainRows.length,
    val: valRows.length,
    test_independent: testRows.length,
    total: trainRows.length + valRows.length + testRows.length,
  },
  domains: [...new Set(INTENT_SPECS.map((s) => s.domain))],
  intents: INTENT_SPECS.map((s) => ({ intent: s.intent, tool: s.tool, domain: s.domain })),
};

writeFileSync(join(OUT_DIR, "dataset_manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
writeJsonl("sample_preview.jsonl", [
  ...trainRows.slice(0, 15),
  ...testRows.slice(0, 15),
]);

console.log("DATASET_GENERATED_OK:", JSON.stringify(manifest.counts), "leakCount=", leakCount);
