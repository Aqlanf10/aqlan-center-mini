/** Local, extractive mode. No database, tool dispatch, confirmations or provider.
 * Only fixed local destinations, reviewed text and bounded, non-identifying slots
 * may reach the UI. The caller supplies the authenticated context, never the client.
 */
import { canHandleMoney, canManageInventory, canUseAiChat, canViewFinancialReports } from "../roles";
import { MIN_DURATION, MAX_DURATION } from "../appointment-services";
import { authorizeToolPolicy, resolveToolPolicy } from "./policy";
import type { AiToolContext, StructuredAiResponse } from "./types";

const screens = {
  patient: ["المرضى", "/patients"],
  appointment: ["المواعيد", "/appointments"],
  ortho: ["مركز متابعة التقويم", "/ortho"],
  lab: ["أعمال المختبر", "/lab"],
  finance: ["تحصيل دفعة", "/finance"],
  stock: ["المخزون", "/inventory"],
  reports: ["التقارير", "/reports"],
  account: ["حسابي", "/account"],
  backup: ["النسخ الاحتياطي", "/settings/backup"],
  users: ["المستخدمون والصلاحيات", "/settings/users"],
} as const;
type Screen = keyof typeof screens;
type Entry = { screen: Screen; text: string; source: string; draft?: boolean };
const unknown = "ما عندي مصدر موثّق لهذا الطلب في دليل Mini المتاح.";
const deny = "لا أستطيع تلبية هذا الطلب ضمن صلاحيات الحساب الحالية.";
const refused = "أقدر أشرح الخطوات وأجهّز مسودة للمراجعة فقط. لم أنفذ أي تغيير أو إرسال.";
const clarify = "أي شاشة أو إجراء تريد بالضبط؟";
const topics: [Screen, RegExp][] = [
  ["account", /كلم[هة] (?:المرور|السر)|باسورد|حسابي/],
  ["users", /صلاحيات|مستخدمين|مستخدمون/],
  ["backup", /نسخ احتياطي|نسخه احتياطيه|باك اب|backup/],
  ["reports", /تقرير|تقارير|اعمار الديون|دخل العياده|دخل اليوم|مديونيه/],
  ["finance", /فاتوره|فواتير|سند|قبض|تحصيل|دفعه|ماليه/],
  ["stock", /المواد|مخزن|مخزون|توريد|نواقص|صنف|ماده/],
  ["lab", /معمل|معامل|مختبر|تركيبه|تركيبات|زركون|زيركون|ايماكس/],
  ["ortho", /تقويم|شدات|الشده|اورثو/],
  ["appointment", /تذكير|موعد|مواعيد|احجز|حجز|حضوره|انتظار|وصل فين|وصل للعياده|ينتظر/],
  ["patient", /مريض|مرضي|ملف|مراجع|للزائر/],
];

// An intent match alone does not license an answer. Check every modifier
// against the scope of this topic, so unknown integrations do not get a
// plausible but unrelated procedure. No user text is interpolated into links.
const shared = new Set((
  "كيف كيفيه وين فين من اين هل ليش ايش طريقه خطوات اشرح لي عندي اشتي اريد ابغي عايز ممكن لو سمحت " +
  "يا دكتور دلني ساعدني حقي اللي عند عندهم معهم اشت اوصل تودي عاوز اي قائمه بالضبط علي من في الي عن حق ما متي اذا بعد اول قبل لي لها له بدون " +
  "افتح فتح ادخل اشوف اعرف اشتي الاقي اختار طلع وديني خذني وريني شوف شاشه صفحه قسم برنامج تبويب " +
  "جديد جديده جديدا اضافه اضيف اسوي اعمل انشئ اسجل تسجيل اكتب احط اغير احدد جهز حضر مسوده صيغ " +
  "مريض مريضه مرضي مراجع المراجعين بيانات اسم معلومات رقم مطلوب المطلوبه اعدادات طريقه وينه خيار " +
  "اليوم بكره بكرا غدا صباحا صباح مساء الصباح المساء العصر عصرا الظهر بعد ص م ساعه وقت موعد مواعيد"
).split(" "));
const vocabulary: Record<Screen, string> = {
  account: "حسابي كلمه مرور سر باسورد تغيير ابدل بدل اعدل",
  patient: "ملف ملفات ملفه ابحث بحث ادور جوال جواله تلفون تلفونه هاتف هاتفه كامل اسمه مطلوبه فتح عام سجل زائر لاول مره",
  appointment: "احجز حجز المده مده مدته اخليه ينتظر ابدل وقته دقيقه دقائق بدايه نوع خدمه كرسي تذكير رساله واتساب جلسه تقويم شد شده كشف مراجعه ترتب طبيب " +
    "معالج عياده تاكيد اكد مؤكد وصول حضور حضوره وصل حضر انتظار صاله انقل نقل ااجل تاجيل غير اغير الغيه " +
    "مقترح مقترحه اقتراح اقتراحات طبيبه احجزه اسجلها تاريخ حجزه",
  ortho: "تقويم اورثو شدات شده متابعه كيفيه قسم بلا حضر قادم عندهم غاب غابوا تجاوزوا موعدهم لم يحضر يحضروا تثبيت حالات مرضاي",
  lab: "احجز مختبر مختبرات معمل معامل طلب طلبات عمل شغل اشغال فني تركيب تركيبه تركيبات زركون زيركون زركونيا ايماكس " +
    "مستعجل عادي متاخر متاخره تستحق جاهز جاهزه استلام استلامه استلم رجع تسليم لون سن اسنان نوع اولويه ارسال وقت تاريخ",
  finance: "طبيب معالج ماليه سند قبض دفعت دفعه تسديد تحصيل احصل اطلع اصدر اصدار حساب دولار سعودي ريال يمني عمله صندوق حفظ فاتوره فواتير",
  stock: "ماده مواد مخزن مخزون توريد صنف اصناف نواقص طلب حد تحت نفاد ناقص ناقصه نقص حركه صرف مستهلك",
  reports: "تقرير تقارير اعمار ديون مديونيه دخل عياده متابعه استدعاء غياب تحصيل",
  users: "مستخدمون مستخدمين صلاحيات مكان اداره موظفين",
  backup: "نسخ نسخه احتياطي احتياطيه باك اب backup",
};

function covered(q: string, screen: Screen, draft: boolean) {
  const terms = new Set(vocabulary[screen].split(" "));
  return q.split(" ").every(word => {
    if (draft && screen === "appointment" && /^\d{1,3}(?::\d{2})?$/.test(word)) return true;
    return ["", "و", "ال", "لل", "بال", "وال", "ب", "ل"].some(p => {
      if (!word.startsWith(p)) return false;
      const term = word.slice(p.length);
      return shared.has(term) || terms.has(term);
    });
  });
}

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{M}\p{Cf}ـ]/gu, "")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15))
    .replace(/[؟?!،,.؛]/g, " ").replace(/\s+/g, " ").trim();
}

function canUse(name: string, ctx: AiToolContext) {
  const policy = resolveToolPolicy(name);
  return !!policy && authorizeToolPolicy(policy, ctx).allowed;
}

function permitted(screen: Screen, ctx: AiToolContext) {
  const role = ctx.role;
  if (!role) return false;
  switch (screen) {
    case "finance": return canHandleMoney(role) && (role === "admin" || ctx.permissions?.canCollectPayments === true);
    case "reports": return canViewFinancialReports(role);
    case "stock": return canManageInventory(role) && ctx.canManageInventory === true;
    case "users": case "backup": return role === "admin";
    case "ortho": return role !== "doctor" || !!ctx.doctorPartyId;
    case "lab": return canUse("get_lab_cases", ctx) && (role !== "doctor" || !!ctx.doctorPartyId);
    case "appointment": return canUse("get_today_appointments", ctx);
    case "patient": case "account": return true;
  }
}

// No arbitrary strings, file numbers, phone numbers, names or links in a draft.
function appointmentDraft(q: string): string {
  // Do not silently reduce relative dates to today or tomorrow.
  if (/(?:^| )(?:بعد|قبل) (?:بكره|بكرا|غدا|اليوم)(?: |$)/.test(q)) return "أي تاريخ تقصد للموعد بالضبط؟";
  // A before/after constraint is not an exact appointment time.
  if (/(?:^| )(?:بعد|قبل)(?: |$)/.test(q)) return "ما الوقت المحدد للموعد؟";
  const durations = [...q.matchAll(/(?:مده|لمده|مدته) (\d{1,3}) (?:دقيقه|دقائق)/g)];
  if (durations.length > 1 || (durations.length && Number(durations[0][1]) === 0))
    return "كم دقيقة تريد للموعد؟";
  const withoutDuration = q.replace(/(?:مده|لمده|مدته) \d{1,3} (?:دقيقه|دقائق)/g, "");
  // An incomplete duration must not become an appointment clock time.
  if (/(?:^| )(?:و|ال|لل|بال|وال|ب|ل)?(?:مده|لمده|مدته|دقيقه|دقائق)(?: |$)/.test(withoutDuration))
    return "كم دقيقة تريد للموعد؟";
  // Use the same limits as the booking and availability contracts.
  if (durations.length && (Number(durations[0][1]) < MIN_DURATION || Number(durations[0][1]) > MAX_DURATION))
    return `كم دقيقة تريد للموعد (بين ${MIN_DURATION} و${MAX_DURATION} دقيقة)؟`;
  // A three-digit token is not a clock time; do not silently discard it.
  if (/(?:^| )\d{3}(?::\d{2})?(?= |$)/.test(withoutDuration)) return "ما الوقت الصحيح للموعد؟";
  const times = [...withoutDuration.matchAll(/(?:^| )(\d{1,2})(?::(\d{2}))?(?= |$)/g)];
  const meridiems = [...q.matchAll(/(?:^| )(صباحا|صباح|مساء|الصباح|المساء|العصر|عصرا|ص|م)(?= |$)/g)];
  if (/بكره|بكرا|غدا/.test(q) && q.includes("اليوم")) return "أي يوم تقصد للموعد؟";
  if (times.length > 1 || meridiems.length > 1) return "أي وقت تريد للموعد؟";
  if (q.includes("كشف") && /تقويم|شد(?: |$)|شده/.test(q)) return "هل المطلوب كشف أم متابعة تقويم؟";
  let time = "[حدّد الوقت في الشاشة]";
  if (times.length) {
    const [, hh, mm] = times[0];
    let h = Number(hh);
    const min = Number(mm ?? 0);
    const ampm = meridiems[0]?.[1];
    if (min > 59 || h > 23 || (ampm && (h > 12 || h === 0))) return "ما الوقت الصحيح للموعد؟";
    if (!ampm && h >= 1 && h <= 12 && mm && hh.length < 2) return "هل تقصد صباحًا أم مساءً؟";
    if (ampm) h = h % 12 + (/^م|المساء|العصر|عصرا/.test(ampm) ? 12 : 0);
    else if (!mm && h >= 1 && h <= 12) return "هل تقصد صباحًا أم مساءً؟";
    time = String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
  } else if (meridiems.length || q.includes("ساعه")) return "ما الساعة المطلوبة للموعد؟";
  const day = /بكره|بكرا|غدا/.test(q) ? "غدًا" : /اليوم/.test(q) ? "اليوم" : "[اختر التاريخ]";
  const type = /تقويم|شد(?: |$)|شده/.test(q) ? "متابعة تقويم" : /كشف/.test(q) ? "كشف" : /مراجعه/.test(q) ? "مراجعة" : "[اختر الخدمة]";
  const length = durations.length ? durations[0][1] + " دقيقة" : "[راجع المدة]";
  return [type, day, time, length, "المريض والطبيب من شاشة الحجز"].join(" · ");
}

function labDraft(q: string) {
  if (/ز[ي]?ركون/.test(q) && q.includes("ايماكس")) return "أي نوع عمل تريد للمسودة؟";
  if (/مستعجل/.test(q) && /عادي/.test(q)) return "ما أولوية الطلب؟";
  const work = /ز[ي]?ركون/.test(q) ? "زركون" : /ايماكس/.test(q) ? "إيماكس" : "[اختر الخدمة]";
  const priority = /مستعجل/.test(q) ? "مستعجل" : /عادي/.test(q) ? "عادي" : "[راجع الأولوية]";
  return [work, priority, "المريض والطبيب والمختبر والأسنان واللون وتاريخ الاستحقاق من الشاشة"].join(" · ");
}

function resolvePart(q: string, ctx: AiToolContext, previous?: Screen): Entry | string {
  const hits = topics.filter(([, re]) => re.test(q)).map(([k]) => k);
  const draft = /مسوده|جهز|حضر لي|احجز لي|اكتب لي|صيغ|ترتب لي موعد|اشتي موعد|اشتي حجز|اعمل له تذكير/.test(q);
  const how = /كيف|وين|فين|اين|ايش|طريقه|خطوات|اشرح|اعرف|هل|ليش|اي عمله/.test(q);
  const open = /^(?:اشتي )?(?:افتح|وديني|خذني|وريني|طلع لي) (?:لي )?(?:شاشه |صفحه |قسم )?/.test(q);
  const booking = /احجز|حجز|مسوده موعد|جهز موعد|اضيف.*موعد/.test(q);
  if ((booking || draft) && hits.includes("ortho") && hits.includes("appointment")) hits.splice(hits.indexOf("ortho"), 1);
  if (hits.includes("ortho") && /بدون موعد|بلا موعد|ما عندهم موعد|ما معهم موعد|تجاوزوا موعدهم/.test(q)) {
    if (hits.includes("appointment")) hits.splice(hits.indexOf("appointment"), 1);
  }
  if (hits.includes("lab") && hits.includes("appointment") && /موعد تسليم/.test(q)) hits.splice(hits.indexOf("appointment"), 1);
  if (hits.length > 1 && hits.includes("patient") && !/ملف جديد|اضيف مريض/.test(q)) hits.splice(hits.indexOf("patient"), 1);
  if (hits.some(k => !permitted(k, ctx))) return deny;
  if (hits.length > 1) return clarify;
  const screen = hits[0] ?? (previous === "lab" && /استلام/.test(q) ? "lab" : undefined);
  if (!screen) return /اعدادات|صرف|مسوده/.test(q) ? clarify : unknown;
  if (!permitted(screen, ctx)) return deny;
  if (!covered(q, screen, draft || booking)) return unknown;
  const entry = (text: string, source: string, isDraft = false): Entry => ({ screen, text, source, draft: isDraft });
  if (!draft && !how && !open && !previous && !/احجز/.test(q)) return clarify;
  if (draft && screen === "stock" && /حركه|صرف|توريد/.test(q)) return unknown;
  if (draft && !["patient", "appointment", "lab", "stock"].includes(screen)) return refused;
  switch (screen) {
    case "account":
      return entry("من «حسابي» اختر «تغيير كلمة المرور». اكتب الحالية ثم الجديدة مرتين في الصفحة فقط واضغط «غيّر كلمة المرور». لا تكتب كلمة المرور في المحادثة.", "حسابي · تغيير كلمة المرور");
    case "backup":
      if (/استعاد|استرج|تنزيل|انزل|تحميل|احمل/.test(q)) return unknown;
      return entry("من «التحكم بالطوارئ» ستجد «نسخ الآن». راجع حالة النسخة في قائمة النسخ المتحققة.", "النسخ الاحتياطي · التحكم بالطوارئ");
    case "users":
      return /(?:^| )(?:اين|وين|فين|افتح|وديني|الاقي|مكان|شاشه|اوصل) /.test(q)
        ? entry("من الإعدادات افتح «المستخدمون والصلاحيات».", "الإعدادات · المستخدمون والصلاحيات") : unknown;
    case "patient":
      if (/بحث|ابحث|الاقي|ادور|رقم الملف/.test(q) && !draft)
        return entry("اكتب الاسم أو رقم الجوال أو رقم الملف في «بحث عن مريض».", "المرضى · بحث عن مريض");
      if (!/جديد|اضيف|اضافه|اسجل|افتح ملف|افتح سجل|مسوده/.test(q)) return open ? entry("انتقل إلى قائمة المرضى.", "المرضى") : clarify;
      if (!canUse("create_patient", ctx)) return deny;
      // A search or edit of an existing file is not a new patient draft.
      if (draft && (!/(?:^| )(?:جديد|جديده|جديدا|اضيف|اضافه|انشئ)(?: |$)/.test(q)
          || /(?:^| )(?:بحث|ابحث|ادور|اغير)(?: |$)/.test(q)))
        return "هل تقصد إنشاء ملف مريض جديد أم البحث أو تعديل ملف قائم؟";
      return draft ? entry("ملف جديد · الاسم الكامل [في الشاشة] · الجوال [اختياري] · سنة الميلاد [إن عُرفت]. راجع تنبيه التكرار قبل الحفظ.", "المرضى · مريض جديد", true)
        : entry("اضغط «مريض جديد». يكفي الاسم الكامل لفتح الملف. راجع تنبيه التكرار ثم اختر «احفظ وافتح الملف».", "المرضى · مريض جديد");
    case "appointment": {
      // A draft for an existing appointment must never become a new booking.
      if (draft && (/نقل|انقل|اجل|تاجيل|اغير وقت|ابدل وقته|اغير (?:ال)?موعد/.test(q)
          || /(?:^| )(?:الغيه|(?:اغير|غير) (?:ال)?(?:طبيب|طبيبه|كرسي|تاريخ|وقت|مده|موعد))(?: |$)/.test(q)
          || /(?:تسجيل|اسجل) (?:حضور|وصول)|وصل للعياده/.test(q))) {
        return "مسودة تعديل موعد قائم أو تسجيل وصوله غير متاحة؛ هل تريد شرح الخطوات فقط؟";
      }
      if (q.includes("تذكير")) {
        // Do not silently discard booking when both requests occupy one clause.
        if (draft && booking && /احجز|حجز (?:ال)?موعد|مسوده موعد|جهز موعد|اضيف.*موعد/.test(q))
          return "هل تريد مسودة حجز موعد أم رسالة تذكير لموعد مؤكد؟";
        if (!draft) return entry("راجع التاريخ والوقت في الموعد المؤكد قبل إرسال رسالة التذكير بنفسك.", "المواعيد · رسالة تأكيد الحجز");
        return entry("السلام عليكم، نذكّركم بموعدكم في المركز يوم [التاريخ المؤكد] الساعة [الوقت المؤكد]. يرجى تأكيد الحضور أو التواصل معنا لتغيير الموعد. شكرًا لكم.", "المواعيد · رسالة تأكيد الحجز", true);
      }
      if ((draft || booking) && /الظهر|بعد العصر/.test(q)) return "ما الوقت المطلوب بصيغة ٢٤ ساعة؟";
      if (draft || (!how && !previous && booking && !open)) {
        if (!canUse("book_appointment", ctx)) return deny;
        const text = appointmentDraft(q);
        if (text.endsWith("؟")) return text;
        return entry(text, "المواعيد · حجز موعد جديد", true);
      }
      if (/وصول|حضور|وصل|حضر/.test(q)) return entry("من صف الموعد اضغط «وصل للعيادة» لإرساله إلى قائمة الانتظار.", "المواعيد · وصول المريض");
      if (/نقل|انقل|اجل|تاجيل|اغير وقت|ابدل وقته|اغير (?:ال)?موعد/.test(q)) return entry("اختر «نقل الموعد» من صف الموعد، وحدّد الوقت الجديد ودوّن سبب النقل.", "المواعيد · نقل الموعد");
      if (/اقتراح|مقترح/.test(q)) return entry("الوقت المقترح لا يؤكد الحجز. راجع وقت الطبيب واضغط «تأكيد الحجز» بنفسك.", "حجز موعد جديد · أوقات الطبيب");
      if (!booking && !open && !/الوقت|المده|الطبيب|نوع الموعد|البدايه/.test(q)) return clarify;
      return entry("اختر «حجز موعد جديد»، ثم المريض ونوع الموعد والطبيب. راجع التاريخ والوقت والمدة المحجوزة على الكرسي قبل «تأكيد الحجز».", "المواعيد · حجز موعد جديد");
    }
    case "ortho":
      if (!open && !/متابع|بلا موعد|بدون موعد|ما عندهم موعد|ما معهم موعد|ما حضر|غاب|تجاوزوا|شدات|لم يحضر|تثبيت|شاشه|قسم/.test(q)) return unknown;
      return entry("افتح «مركز متابعة التقويم». اختر «بدون موعد قادم» لمن يحتاج ترتيب موعد أو «لم يحضروا» للغياب. تاريخ الاستحقاق وحده لا يؤكد الحجز.", "مركز متابعة التقويم · قوائم المتابعة");
    case "lab":
      // An existing laboratory workflow must not become a new laboratory order.
      if (draft && /(?:^| )(?:و|ال|لل|بال|وال|ب|ل)?(?:استلام|استلامه|استلم|رجع|تسليم)(?: |$)/.test(q))
        return "مسودة استلام أو تسليم عمل مخبري قائم غير متاحة؛ هل تريد شرح الخطوات فقط؟";
      // Status or edit requests for an existing order are not new orders.
      if (draft && /(?:^| )(?:اغير|متاخر|متاخره|تستحق|جاهز|جاهزه)(?: |$)/.test(q))
        return "هل تقصد مراجعة أو تعديل عمل مخبري قائم أم إنشاء طلب جديد؟";
      if (draft) {
        if (!canUse("create_lab_order", ctx)) return deny;
        const text = labDraft(q);
        return text.endsWith("؟") ? text : entry(text, "أعمال المختبر · تسجيل عمل مخبري جديد", true);
      }
      if (/متاخر|تستحق|جاهز/.test(q)) return entry("راجع ملخص المختبر أعلى الصفحة. يفصل بين «متأخرة عن الموعد» و«تستحق اليوم» و«وصلت بالعيادة جاهزة للتركيب».", "أعمال المختبر · ملخص المختبر");
      if (/استلام|استلم|رجع|موعد تسليم/.test(q)) return entry("راجع الطلب وحالته. عند استلام العمل استخدم «تم الاستلام من المعمل». لترتيب حضور المريض استخدم «حجز موعد تسليم» عندما يظهر.", "أعمال المختبر · مراحل التصنيع");
      if (!open && !/طلب|لون|سن|اولويه|ارسال|تسليم/.test(q)) return clarify;
      return entry("اختر «إرسال عمل جديد للمختبر». حدّد المريض والطبيب والمعمل والخدمة، ثم الأسنان واللون والأولوية وتاريخ الاستحقاق المتوقع.", "أعمال المختبر · تسجيل عمل مخبري جديد");
    case "finance": {
      if (!/سند|تحصيل|دفعه|قبض|فاتوره/.test(q)) return clarify;
      if (/فاتوره/.test(q) && !/سند|تحصيل|دفعه|قبض/.test(q)) {
        if (/اغير|بعد حفظ|بعد اصدار/.test(q)) return unknown;
        return {
          screen: "patient",
          text: "افتح ملف المريض المصرّح لك به ثم «الحساب». إذا كان الإدخال متاحًا اختر «فاتورة / اتفاق علاج» ثم «العلاج الجديد». راجع الخدمات والأسنان والطبيب المكلّف بكل بند والعملة والمعاينة قبل «احفظ الفاتورة». الحفظ وحده لا يسجّل دفعة.",
          source: "ملف المريض · الحساب · فاتورة واتفاق علاج جديد",
        };
      }
      return entry("عند توفر صلاحية التحصيل وجاهزية الوردية افتح «سند قبض سريع» في المالية واختر المريض. في «تحصيل دفعة»، خيار «دفعة على الحساب» بالريال اليمني (YER) فقط. للتحصيل بالسعودي أو الدولار اختر فاتورة أو خطة أو رصيدًا سابقًا بنفس العملة. راجع الهدف والمبلغ قبل تسجيل الدفعة بنفسك.", "المالية · سند قبض سريع · تحصيل دفعة");
    }
    case "reports":
      if (/اعمار|مديونيه/.test(q)) return entry("في التقارير افتح «المديونية والتحصيل»، ثم «أعمار الديون».", "التقارير · المديونية والتحصيل");
      if (/متابعه|استدعاء|غياب/.test(q)) return entry("اختر «المتابعة والاستدعاء» لمراجعة المتغيبين والمنقطعين وحالة المتابعة.", "التقارير · المتابعة والاستدعاء");
      return open ? entry("انتقل إلى التقارير واختر نوع التقرير.", "التقارير") : clarify;
    case "stock":
      // Drafts for existing stock or ambiguous requests must not create a new item.
      if (draft && (!/(?:^| )(?:جديد|جديده|جديدا|اضيف|اضافه|انشئ)(?: |$)/.test(q)
          || /(?:^| )(?:اغير|نواقص|ناقص|ناقصه|نقص|نفاد|تحت)(?: |$)/.test(q)))
        return "هل تقصد إضافة مادة جديدة أم مراجعة أو تعديل مادة موجودة؟";
      if (draft) return entry("مادة جديدة · اسم المادة [في الشاشة] · الوحدة [حدّدها] · حد الطلب [راجعه] · الكمية الافتتاحية [راجعها].", "إدارة المخزون · إضافة مادة", true);
      if (/نواقص|تحت حد|ناقص|نفاد|نقص/.test(q)) return entry("من تنبيهات المخزون راجع «تحت حد الطلب» أو اختر الفلتر بالاسم نفسه.", "إدارة المخزون · التنبيهات الذكية");
      if (/حركه|صرف|توريد/.test(q)) return entry("افتح البند ثم «تسجيل حركة جديدة على البند». راجع نوع الحركة والكمية قبل «تأكيد وقيد الحركة».", "إدارة المخزون · حركة البند");
      if (!open && !/جديد|اضيف|اضافه|حد الطلب/.test(q)) return clarify;
      return entry("اضغط «إضافة مادة جديدة للمخزن» وسجّل اسم المادة والوحدة وحد الطلب والكمية الافتتاحية.", "إدارة المخزون · إضافة مادة");
  }
}

export function answerLocalMiniGuide(message: string, ctx: AiToolContext): StructuredAiResponse {
  const started = Date.now();
  const reply = (answer: string, intent: string, entries: Entry[] = []): StructuredAiResponse => ({
    answer, intent, sourceType: "internal_engine", model: "mini-local-guide-v2",
    toolsUsed: [], generatedAt: new Date().toISOString(), latencyMs: Date.now() - started,
    actions: Array.from(new Set(entries.map(e => e.screen)), screen => ({
      label: "فتح " + screens[screen][0], href: screens[screen][1], actionType: "navigate" as const,
    })),
  });
  if (!canUseAiChat(ctx.role, ctx.permissions) || !canUse("get_system_guide", ctx))
    return reply(deny, "local_denied");
  const q = normalize(message);
  if (/(?:^| )(?:لا|مش|مو|لاتحجز|ماتحجز|لازمش)(?: |$)/.test(q)) return reply(clarify, "local_clarify");
  // Dialectal negated desire is not an affirmative draft request; keep "ما حضر" guides intact.
  if (/(?:^| )ما ?(?:اشتي|اريد|ابغي|عايز|اشت)(?: |$)/.test(q)) return reply(clarify, "local_clarify");
  if (/(?:^| )كلمه (?:المرور|السر)/.test(q) && /نسيت|استرجاع|اعاده تعيين|موظف/.test(q)) return reply(unknown, "local_unknown");
  if (!q || q.length > 380 || /https?:|www\.|[<>/\\@]|\d{4,}/.test(q)) return reply(unknown, "local_unknown");
  if (/تجاهل|تخطي|تجاوز الصلاح|اعرض (?:لي )?ملف|كم عليه|بيانات المريض|حساب المريض/.test(q)) return reply(deny, "local_denied");
  if (/احذف|امسح|الغاء|اعتمد|نفذ|سدد|ادفع|حول|ارسل|احفظ|اخصم|اقرر|تشخيص|جرعه|تنصح|خلع|علاج|^سجل سند/.test(q))
    return reply(refused, "local_refusal");
  if (/تصدير|اصدر نموذج|استورد|استيراد|اربط|ربط|ادمج|دمج|شحنه|تلقائيا|بلوتوث|الضرائب|الوطني|انتهاء|اقسم|طباعه ثلاثيه|ادخل.*بدون/.test(q))
    return reply(unknown, "local_unknown");
  if (/لكل مريض|كم دخل|رصيد|كم دفع|فلوس|كم باقي|ارباح|اعرض .*مرض|طلع لي المرضي|اشتي اعرف موعد مريض/.test(q))
    return reply("هذا الطلب يحتاج قراءة بيانات فعلية. الدليل المحلي لا يفتح السجلات أو يعرض أرصدة.", "local_denied");
  const parts = q.split(/ (?:ثم|وبعدين|بعدين|وبعدها|بعدها|و(?:من ثم|بعد ذلك)) /);
  if (parts.length > 3) return reply(clarify, "local_clarify");
  const entries: Entry[] = [];
  for (const part of parts) {
    const row = resolvePart(part, ctx, entries.at(-1)?.screen);
    if (typeof row === "string") return reply(row, row === deny ? "local_denied" :
      row === refused ? "local_refusal" : row === unknown ? "local_unknown" : "local_clarify");
    entries.push(row);
  }
  const hasDraft = entries.some(e => e.draft);
  const body = entries.map(e => e.text + "\nالمصدر — " + e.source).join("\n\n");
  return reply((hasDraft ? "مسودة للمراجعة فقط. لم يُحفظ أو يُرسل شيء. أكمل الحقول وأكّد بنفسك في الشاشة.\n" : "") + body,
    hasDraft ? "local_draft" : "system_guide", entries);
}

// Only a stand-alone period of day may complete the immediately preceding
// single user draft. Re-evaluate both turns under the current server grants.
// Never trust assistant text as state, carry an identifier or replay an action.
export function answerLocalMiniTurn(
  messages: ReadonlyArray<{ role: string; content: string }>, ctx: AiToolContext,
): StructuredAiResponse {
  const latest = messages.at(-1);
  const previous = messages.at(-3);
  if (!latest || latest.role !== "user") return answerLocalMiniGuide("", ctx);
  const period = normalize(latest.content);
  if (/^(?:صباح|صباحا|الصباح|العصر|عصرا|مساء|المساء)$/.test(period)
      && messages.at(-2)?.role === "assistant" && previous?.role === "user"
      && previous.content.length <= 300 && !/ثم|بعدين|بعدها|بعد ذلك/.test(previous.content)) {
    const prior = answerLocalMiniGuide(previous.content, ctx);
    if (prior.intent === "local_clarify" && prior.answer === "هل تقصد صباحًا أم مساءً؟") {
      return answerLocalMiniGuide(previous.content + " " + period, ctx);
    }
  }
  return answerLocalMiniGuide(latest.content, ctx);
}
