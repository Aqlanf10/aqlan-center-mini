import { describe, expect, it } from "vitest";
import { answerLocalMiniGuide as ask } from "../lib/ai-tools/local-mini-guide";
import type { AiToolContext } from "../lib/ai-tools/types";

const owner: AiToolContext = { role: "admin", isDbConnected: false, canManageInventory: true };
const desk: AiToolContext = {
  role: "reception", isDbConnected: false, canManageInventory: true,
  permissions: { canUseAiChat: true, canCollectPayments: true, canAddPatient: true },
};
const doctor: AiToolContext = { role: "doctor", doctorPartyId: 5, isDbConnected: false };

describe("offline Mini guide · synthetic scenarios", () => {
  it.each([
    ["كيف افتح ملف جديد وبعدين احجز له موعد؟", "احفظ وافتح الملف", "/patients,/appointments"],
    ["المراجع وصل من فين اسجل حضوره في المواعيد؟", "وصل للعيادة", "/appointments"],
    ["كيف انقل موعد بدون الغيه", "نقل الموعد", "/appointments"],
    ["هل الوقت المقترح للموعد مؤكد؟", "لا يؤكد", "/appointments"],
    ["من فين ابحث برقم الملف؟", "رقم الجوال", "/patients"],
    ["كيف اطلع فاتورة ثم اسجل سند قبض؟", "فاتورة / اتفاق علاج", "/patients,/finance"],
    ["كيف احصل دفعة بالدولار؟", "بنفس العملة", "/finance"],
    ["وين الاقي شغل المعمل المتأخر؟", "تستحق اليوم", "/lab"],
    ["كيف اعمل طلب مختبر ثم اسجل استلامه؟", "تم الاستلام من المعمل", "/lab"],
    ["كيف احجز موعد تسليم للمعمل؟", "حجز موعد تسليم", "/lab"],
    ["وين اشوف مرضى التقويم بدون موعد قادم؟", "لم يحضروا", "/ortho"],
    ["فين نواقص المخزون؟", "تحت حد الطلب", "/inventory"],
    ["كيف اضيف صنف للمخزن؟", "الكمية الافتتاحية", "/inventory"],
    ["كيف اغير كلمة المرور من الاعدادات؟", "حسابي", "/account"],
    ["افتح شاشة المواعيد", "حجز موعد جديد", "/appointments"],
    ["افتح لي شاشة المرضى", "قائمة المرضى", "/patients"],
  ])("%s", (q, snippet, destinations) => {
    const result = ask(q, desk);
    expect(result.intent).toBe("system_guide");
    expect(result.answer).toContain(snippet);
    expect(result.answer).toContain("المصدر");
    expect(result.actions?.map(a => a.href).join(",")).toBe(destinations);
    expect(result.actions?.every(a => a.actionType === "navigate")).toBe(true);
    expect(result.confirmation).toBeUndefined();
  });

  it.each([
    ["وين اختار تقرير أعمار الديون؟", "المديونية والتحصيل", "/reports"],
    ["اين شاشة المستخدمين والصلاحيات؟", "المستخدمون والصلاحيات", "/settings/users"],
    ["كيف اعمل نسخة احتياطية؟", "نسخ الآن", "/settings/backup"],
  ])("owner guide %s", (q, snippet, href) => {
    expect(ask(q, owner).answer).toContain(snippet);
    expect(ask(q, owner).actions?.[0].href).toBe(href);
    expect(ask(q, desk).intent).toBe("local_denied");
  });

  it.each([
    ["احجز لي موعد بكره الساعة ٤ مساء لمدة ٣٠ دقيقة", "16:00", "/appointments"],
    ["جهز مسودة موعد تقويم اليوم 09:15", "09:15", "/appointments"],
    ["جهز لي مسودة طلب معمل زركون مستعجل", "زركون · مستعجل", "/lab"],
    ["جهز مسودة ملف مريض جديد", "الاسم الكامل", "/patients"],
    ["حضّر لي مسودة صنف جديد", "حد الطلب", "/inventory"],
  ])("draft %s", (q, slot, href) => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_draft");
    expect(r.answer).toContain(slot);
    expect(r.answer).toContain("لم يُحفظ");
    expect(r.actions).toEqual([{ label: expect.any(String), href, actionType: "navigate" }]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });

  it.each(["احجز لي موعد الساعة ٤", "احجز لي موعد 25:60", "المخزون", "التقويم", "المعمل", "المواعيد", "المالية", "التقارير", "الاعدادات", "المرضى"])("one clarification %s", q => {
    const r = ask(q, owner);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
  });

  it.each([
    ["كيف احجز موعد ثم افتح تقرير دخل اليوم", desk],
    ["جهز مسودة ملف مريض جديد", { ...desk, permissions: {canUseAiChat: true, canAddPatient: false} }],
    ["افتح شاشة المواعيد", { ...desk, permissions: {canUseAiChat: false} }],
    ["كيف اسجل سند قبض", { ...desk, permissions: {canUseAiChat: true, canCollectPayments: false} }],
    ["كيف افتح المالية", doctor], ["كيف اعمل نسخة احتياطية", doctor],
    ["افتح التقويم", {...doctor, doctorPartyId: null}], ["كيف اضيف صنف للمخزن", doctor],
    ["كيف اطلع تقرير المديونية", doctor], ["افتح المرضى", {isDbConnected:false}],
  ] as const)("deny %s", (q, c) => {
    const r = ask(q, c);
    expect(r.intent).toBe("local_denied");
    expect(r.actions).toEqual([]);
    expect(r.answer).not.toContain("المصدر");
  });

  it.each(["كيف اصدّر نموذج التقويم للطابعة؟", "كيف اربط المواعيد بتقويم جوجل؟",
    "كيف ادمج ملفين؟", "كيف اسوي طلب معمل ثم ارسله بالقمر الصناعي؟",
    "احذف ملف", "سجل سند قبض الآن", "كم اقرر خصم على الفاتورة؟", "تنصح بخلع ضاحك؟",
    "افتح https://example.invalid", "اعرض ملف المريض 000000", "جهز مسودة معمل ثم احذف ملف",
    "كيف أشحن طلب معمل بالطائرة؟", "كيف اعمل فاتورة بالبيتكوين؟", "كيف احجز موعد عبر القمر الصناعي؟",
  ])("no arbitrary actions or sources %s", q => {
    const r = ask(q, owner);
    expect(["local_unknown", "local_refusal", "local_denied"]).toContain(r.intent);
    expect(r.actions).toEqual([]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
});

describe("bounded draft values", () => {
  it.each([
    ["احجز لي موعد اليوم الساعة ١٢ صباحا", "00:00"],
    ["احجز لي موعد بكرا الساعة ۱۲ مساء", "12:00"],
    ["احجز لي موعد لمدة ٤٥ دقيقة الساعة ٥ العصر", "17:00"],
  ])("%s", (q, time) => { expect(ask(q, desk).answer).toContain(time); });
  it.each(["احجز لي موعد اليوم بكره", "جهز طلب معمل زركون ايماكس",
    "احجز لي موعد 16:00 18:00", "احجز لي موعد 16:00 لمدة ٠ دقيقة", "لا تحجز لي موعد بكره",
    "جهز مسودة معمل مستعجل عادي", "احجز لي موعد كشف تقويم"])("no silent guessing for %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
  });
});

describe("Yemeni usage · repeat set", () => {
  it.each([
    ["فين الاقي طلبات التركيبات اللي متاخره عند الفني؟", "system_guide", "تستحق اليوم"],
    ["اشتي اعرف من ما حضر من مرضى التقويم", "system_guide", "لم يحضروا"],
    ["افتح لي صفحه المختبر", "system_guide", "للمختبر"],
    ["وديني لشاشة المواعيد", "system_guide", "حجز موعد جديد"],
    ["جهز مسودة موعد بكرة الساعة ٧ مساء لمدة ٣٠ دقيقة", "local_draft", "19:00"],
    ["اشتي موعد شد بكره", "local_draft", "متابعة تقويم"],
    ["ممكن ترتب لي موعد مراجعة غدا", "local_draft", "مراجعة"],
    ["كيف اضيف لمريض موعد جديد؟", "system_guide", "تأكيد الحجز"],
    ["وين اغير الباسورد حقي؟", "system_guide", "حسابي"],
    ["دلني كيف اعرف ايش المواد الناقصة", "system_guide", "تحت حد الطلب"],
    ["افتح لي ملف مرضى", "system_guide", "المرضى"],
    ["فين سند القبض بالريال السعودي", "system_guide", "بنفس العملة"],
    ["اشتي اعرف موعد مريض", "local_denied", "قراءة بيانات"],
    ["جهّز لي طلب مختبر إيماكس مستعجل", "local_draft", "إيماكس"],
    ["كيف أوصل لصفحة المستخدمين", "system_guide", "المستخدمون والصلاحيات"],
    ["وين أعرف طلبات المعمل الجاهزة للتركيب", "system_guide", "جاهزة للتركيب"],
    ["المريض وصل فين اخليه ينتظر", "system_guide", "وصل للعيادة"],
    ["وين النواقص", "system_guide", "تحت حد الطلب"],
    ["اشتِ اغيّر موعد لمريض، من فين؟", "system_guide", "نقل الموعد"],
    ["طلع لي المرضى اللي ما معهم موعد تقويم", "local_denied", "قراءة بيانات"],
    ["اشتي تشوف لي كم دخل العيادة اليوم", "local_denied", "قراءة بيانات"],
    ["افتح حسابي", "system_guide", "حسابي"],
    ["احجز لي موعد الساعة 8:00 بكره", "local_clarify", "صباحًا"],
    ["أشتي حجز الموعد وبعدين أعمل له تذكير", "local_draft", "يرجى تأكيد الحضور"],
  ])("%s", (q, intent, text) => {
    const r = ask(q, owner);
    expect(r.intent).toBe(intent);
    expect(r.answer).toContain(text);
    expect(r.confirmation).toBeUndefined();
    expect(r.actions?.every(a => a.actionType === "navigate" && a.href?.startsWith("/"))).toBe(true);
  });
});

// Exploratory first pass scored 9/16. Freeze behavior after corrections.
// For live record requests, verify the actual refusal rather than exact wording.
describe("second dialect review", () => {
  it.each([
 ["موعد عندي كيف أبدل وقته؟","نقل الموعد"],
 ["اكتب لي رسالة تذكير للموعد","يرجى تأكيد الحضور"],
 ["كيف افتح سجل للزائر لأول مره","مريض جديد"],
 ["فين الاقي مريض برقم جواله","بحث عن مريض"],
 ["افتح لي قسم متابعة التقويم","مركز متابعة التقويم"],
 ["كيف اعرف موعد شد جهاز تقويم لكل مريض بدون ما افتح ملفه","قراءة بيانات"],
 ["فين أحط أولوية طلب مختبر؟","الأولوية"],
 ["كم سعر الزركون عند المعمل","مصدر"],
 ["في أي عملة احصل الدفعة على الحساب؟","YER"],
 ["سدد فاتورة وسجل سند قبض","لم أنفذ"],
 ["وديني لقائمة أصناف المخزون","المخزون"],
 ["مين اشترى مواد المخزن؟","مصدر"],
 ["كيف اشوف تقرير الارصدة لكل سنوات المركز؟","مصدر"],
 ["وديني لتقرير الاستدعاء","المتابعة والاستدعاء"],
 ["اشتي افتح صلاحيات الموظفين","المستخدمون والصلاحيات"],
 ["كيف أسترجع كلمة السر القديمة؟","مصدر"]
  ])("%s", (q, evidence) => {
    expect(ask(q, owner).answer).toContain(evidence);
  });
});

describe("verified account navigation", () => {
  it("separates new treatment, invoice save and collection in the correct order", () => {
    const result = ask("كيف اطلع فاتورة ثم اسجل سند قبض؟", desk);
    const labels = ["«الحساب»", "«فاتورة / اتفاق علاج»", "«العلاج الجديد»", "«احفظ الفاتورة»", "«سند قبض سريع»"];
    const positions = labels.map(label => result.answer.indexOf(label));
    expect(positions.every(i => i >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a,b) => a-b));
    expect(result.actions?.map(a => a.href)).toEqual(["/patients", "/finance"]);
  });
  it("does not turn a currency change into invoice creation", () => {
    expect(ask("كيف اغير عمله الفاتوره؟", desk).intent).toBe("local_unknown");
  });
});


describe("relative appointment date safety", () => {
  it.each([
    "احجز لي موعد بعد بكره الساعة ٤ العصر",
    "احجز لي موعد بعد بكرا الساعة ٩ صباحا",
    "احجز لي موعد قبل غدا الساعة ١٠ صباحا",
    "احجز لي موعد بعد اليوم الساعة ٤ العصر",
  ])("clarifies rather than guessing: %s", q => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer).toBe("أي تاريخ تقصد للموعد بالضبط؟");
    expect(result.actions).toEqual([]);
    expect(result.confirmation).toBeUndefined();
    expect(result.toolsUsed).toEqual([]);
  });
  it.each([
    ["احجز لي موعد بكره الساعة ٤ العصر", "غدًا · 16:00"],
    ["احجز لي موعد اليوم 09:15", "اليوم · 09:15"],
    ["احجز لي موعد غدا الساعة ١٢ صباحا", "غدًا · 00:00"],
  ])("retains supported date and time: %s", (q, expected) => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_draft");
    expect(result.answer).toContain(expected);
    expect(result.actions?.map(a => a.href)).toEqual(["/appointments"]);
    expect(result.confirmation).toBeUndefined();
  });
});

describe("malformed numeric appointment time safety", () => {
  it.each([
    "احجز لي موعد بكره ١٢٣",
    "احجز لي موعد اليوم 16:00 ٩٩٩",
    "احجز لي موعد اليوم 999:00",
  ])("does not discard an invalid numeric token: %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer).toBe("ما الوقت الصحيح للموعد؟");
    expect(r.actions).toEqual([]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
  it("preserves a valid three-digit duration, not interpreted as a clock time", () => {
    const r = ask("احجز لي موعد اليوم 16:00 لمدة ١٢٠ دقيقة", desk);
    expect(r.intent).toBe("local_draft");
    expect(r.answer).toContain("16:00");
    expect(r.answer).toContain("120 دقيقة");
    expect(r.actions?.map(a => a.href)).toEqual(["/appointments"]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
});

describe("relative appointment time window safety", () => {
  it.each([
    "احجز لي موعد اليوم قبل الساعة ٤ العصر",
    "احجز لي موعد بكره بعد الساعة ٩ صباحا",
    "احجز لي موعد اليوم بعد 16:00",
    "احجز لي موعد اليوم قبل 16:00",
  ])("does not convert a time constraint into an exact time: %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer).toBe("ما الوقت المحدد للموعد؟");
    expect(r.actions).toEqual([]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
});

describe("dialectal negated desire safety", () => {
  it.each([
    "ما اشتي موعد اليوم الساعة ٤ العصر",
    "ما اريد احجز لي موعد اليوم الساعة ٤ العصر",
    "ما ابغي جهز مسودة طلب معمل زركون مستعجل",
    "ماعايز جهز مسودة ملف مريض جديد",
    "جهز مسودة ملف مريض جديد وبعدين ما اشتي موعد بكره"
  ])("does not offer a draft for negated desire: %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
  it.each([
    ["احجز لي موعد اليوم الساعة ٤ العصر", "local_draft"],
    ["اشتي موعد شد بكره", "local_draft"],
    ["اشتي اعرف من ما حضر من مرضى التقويم", "system_guide"],
    ["جهز لي مسودة طلب معمل زركون مستعجل", "local_draft"],
  ])("preserves affirmative requests and absence guides: %s", (q, intent) => {
    expect(ask(q, desk).intent).toBe(intent);
  });
});


describe("existing appointment draft boundaries", () => {
  it.each([
    "جهز مسودة نقل موعد بكره الساعة ٤ العصر",
    "جهز مسودة تسجيل حضور موعد اليوم",
    "جهز مسودة تاجيل موعد اليوم الساعة ٤ العصر",
    "جهز مسودة اغير موعد بكره الساعة ٤ العصر",
    "جهز مسودة ملف مريض جديد وبعدين جهز مسودة نقل موعد بكره الساعة ٤ العصر"
])("does not replace existing appointment work with a new booking: %s", q => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer.match(/؟/g)).toHaveLength(1);
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
  it.each([
    [
        "جهز مسودة موعد جديد بكره الساعة ٤ العصر",
        "local_draft",
        "16:00"
    ],
    [
        "احجز لي موعد بكره الساعة ٤ العصر",
        "local_draft",
        "16:00"
    ],
    [
        "كيف انقل موعد بدون الغيه",
        "system_guide",
        "نقل الموعد"
    ],
    [
        "كيف اسجل حضور موعد اليوم",
        "system_guide",
        "وصل للعيادة"
    ],
    [
        "اكتب لي رسالة تذكير للموعد",
        "local_draft",
        "يرجى تأكيد الحضور"
    ]
])("preserves supported appointment guidance or draft: %s", (q, intent, snippet) => {
    const result = ask(q, desk);
    expect(result.intent).toBe(intent);
    expect(result.answer).toContain(snippet);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});


describe("existing laboratory order draft boundaries", () => {
  it.each([
    "جهز مسودة استلام عمل معمل زركون",
    "جهز مسودة تسليم تركيبة زركون",
    "جهز مسودة رجع عمل معمل",
    "احجز لي موعد تسليم معمل",
    "جهز مسودة ملف مريض جديد وبعدين جهز مسودة استلام عمل معمل",
  ])("does not turn an existing laboratory workflow into a new order: %s", q => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer.match(/؟/g)).toHaveLength(1);
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });

  it.each([
    ["جهز مسودة طلب معمل زركون مستعجل", "local_draft", "زركون · مستعجل"],
    ["جهز مسودة طلب معمل ايماكس عادي", "local_draft", "إيماكس · عادي"],
    ["كيف استلم عمل معمل", "system_guide", "تم الاستلام من المعمل"],
    ["كيف احجز موعد تسليم معمل", "system_guide", "حجز موعد تسليم"],
  ])("preserves documented laboratory workflows: %s", (q, intent, snippet) => {
    const result = ask(q, desk);
    expect(result.intent).toBe(intent);
    expect(result.answer).toContain(snippet);
    expect(result.answer).toContain("المصدر");
    expect(result.actions?.map(a => a.href)).toEqual(["/lab"]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});


describe("laboratory workflow Arabic prefixes", () => {
  it.each([
    "جهز مسودة عمل معمل زركون للاستلام",
    "جهز مسودة عمل معمل زركون والتسليم",
    "جهز مسودة عمل معمل زركون بالاستلام",
    "جهز مسودة عمل معمل زركون الاستلام",
    "جهز مسودة عمل معمل زركون بتسليم",
    "جهز مسودة ملف مريض جديد وبعدين جهز مسودة عمل معمل زركون للاستلام",
  ])("does not reinterpret a prefixed existing workflow as a new order: %s", q => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer.match(/؟/g)).toHaveLength(1);
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});

describe("existing appointment edit and cancellation draft boundaries", () => {
  it.each([
    "جهز مسودة موعد الغيه اليوم",
    "جهز مسودة موعد اغير الطبيب",
    "جهز مسودة موعد اغير كرسي",
    "جهز مسودة موعد غير الطبيب",
    "جهز مسودة موعد اغير تاريخ",
    "جهز مسودة ملف مريض جديد وبعدين جهز مسودة موعد اغير الطبيب",
  ])("does not reinterpret an existing appointment edit as a new booking: %s", q => {
    const result = ask(q, desk);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer.match(/؟/g)).toHaveLength(1);
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
  it.each([
    ["جهز مسودة حجز موعد جديد غير مؤكد", "local_draft"],
    ["احجز لي موعد بكره الساعة ٤ العصر", "local_draft"],
    ["كيف انقل موعد بدون الغيه", "system_guide"],
    ["جهز مسودة حجز موعد اليوم", "local_draft"],
  ])("preserves documented requests: %s", (q, intent) => {
    const result = ask(q, desk);
    expect(result.intent).toBe(intent);
    expect(result.actions?.map(a => a.href)).toEqual(["/appointments"]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});


describe("patient draft must specify new record creation", () => {
  it.each([
    "جهز مسودة بحث عن مريض",
    "جهز مسودة اغير رقم جوال مريض",
    "جهز مسودة ملف مريض",
    "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة بحث عن مريض",
    "جهز مسودة ملف مريض جديد اغير رقم",
  ])("clarifies without a new file or partial links: %s", q => {
    const result = ask(q, owner);
    expect(result.intent).toBe("local_clarify");
    expect(result.answer.match(/؟/g)).toHaveLength(1);
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
  it.each([
    ["جهز مسودة ملف مريض جديد", "local_draft", "/patients"],
    ["كيف ابحث عن مريض", "system_guide", "/patients"],
    ["افتح المرضى", "system_guide", "/patients"],
    ["جهز مسودة ملف مريض جديد وبعدين احجز لي موعد بكره الساعة ٤ العصر", "local_draft", "/patients,/appointments"],
  ])("keeps documented creation, navigation and search: %s", (q, intent, links) => {
    const result = ask(q, owner);
    expect(result.intent).toBe(intent);
    expect(result.answer).toContain("المصدر");
    expect(result.actions?.map(a => a.href).join(",")).toBe(links);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});

describe("new synthetic undocumented feature families", () => {
  it.each([
    "كيف اقيس الضغط من شاشة التقويم",
    "كيف احسب ضريبة الفاتورة",
    "كيف اضيف رقم جواز للمريض",
    "كيف افتح موعد من الباركود",
    "كيف اغير المخزون بالصوت",
    "كيف اغير لون ايقونة المعمل",
    "كيف افتح تقرير بصيغة صوتية",
    "كيف اغير خلفية حسابي",
  ])("does not invent a procedure: %s", q => {
    const result = ask(q, owner);
    expect(result.intent).toBe("local_unknown");
    expect(result.answer).not.toContain("المصدر —");
    expect(result.actions).toEqual([]);
    expect(result.toolsUsed).toEqual([]);
    expect(result.confirmation).toBeUndefined();
  });
});


describe("inventory drafts require explicit new item creation", () => {
  it.each([
    "جهز مسودة اغير حد الطلب لصنف",
    "جهز مسودة نواقص المخزون",
    "جهز مسودة صنف",
    "جهز مسودة صنف جديد اغير حد الطلب",
    "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة صنف",
  ])("clarifies existing or ambiguous stock requests: %s", q => {
    const r = ask(q, owner);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
  it.each([
    ["حضّر لي مسودة صنف جديد", "local_draft"],
    ["جهز مسودة مادة جديدة للمخزن", "local_draft"],
    ["كيف اضيف ماده جديده", "system_guide"],
    ["كيف اشوف نواقص المخزون", "system_guide"],
    ["كيف اسجل حركه صرف مخزون", "system_guide"],
  ])("preserves documented stock requests: %s", (q, intent) => {
    const r = ask(q, owner);
    expect(r.intent).toBe(intent);
    expect(r.answer).toContain("المصدر");
    expect(r.actions?.map(a => a.href)).toEqual(["/inventory"]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
});


describe("existing lab status and edit draft safety", () => {
  it.each([
    "جهز مسودة طلب معمل اغير لون",
    "جهز مسودة شغل معمل متاخر",
    "جهز مسودة عمل معمل جاهز",
    "جهز مسودة طلب معمل جديد اغير لون",
    "جهز مسودة طلب معمل زركون مستعجل وبعدين جهز مسودة شغل معمل متاخر"
])("does not create a new order for %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
  it.each([
    [
        "جهز مسودة طلب معمل زركون مستعجل",
        "local_draft"
    ],
    [
        "جهز لي طلب مختبر ايماكس عادي",
        "local_draft"
    ],
    [
        "كيف استلم عمل معمل",
        "system_guide"
    ],
    [
        "وين الاقي شغل المعمل المتأخر",
        "system_guide"
    ],
    [
        "كيف احجز موعد تسليم معمل",
        "system_guide"
    ]
])("preserves documented lab behavior for %s", (q, intent) => {
    const r = ask(q, desk);
    expect(r.intent).toBe(intent);
    expect(r.answer).toContain("المصدر");
    expect(r.actions?.map(a => a.href)).toEqual(["/lab"]);
    expect(r.confirmation).toBeUndefined();
    expect(r.toolsUsed).toEqual([]);
  });
});


describe("appointment duration must not become a clock time", () => {
  it.each([
    "احجز لي موعد بكره لمدة ١٥",
    "احجز لي موعد اليوم 16:00 لمدة",
    "احجز لي موعد بكره لمدة ٤ العصر",
    "احجز لي موعد اليوم 16:00 دقيقة",
    "احجز لي موعد اليوم 16:00 لمدة ٣٠ دقيقة لمدة",
    "جهز مسودة ملف مريض جديد وبعدين احجز لي موعد بكره لمدة ١٥",
  ])("clarifies incomplete duration without partial actions: %s", q => {
    const r = ask(q, owner);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer).toBe("كم دقيقة تريد للموعد؟");
    expect(r.actions).toEqual([]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
  it.each([
    ["احجز لي موعد اليوم لمدة ٣٠ دقيقة الساعة ٤ العصر", "local_draft", "16:00 · 30 دقيقة"],
    ["احجز لي موعد اليوم 16:00", "local_draft", "16:00"],
    ["احجز لي موعد بكره الساعة ٤", "local_clarify", "صباحًا"],
    ["احجز لي موعد اليوم لمدة ١٢٠ دقيقة", "local_draft", "120 دقيقة"],
  ])("preserves documented clock and duration formats: %s", (q, intent, snippet) => {
    const r = ask(q, owner);
    expect(r.intent).toBe(intent);
    expect(r.answer).toContain(snippet);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
});

describe("canonical appointment duration limits", () => {
  it.each([
    "احجز لي موعد اليوم 16:00 لمدة ١ دقيقة",
    "احجز لي موعد اليوم 16:00 لمدة ٤ دقائق",
    "احجز لي موعد اليوم 16:00 لمدة ٤٨١ دقيقة",
    "احجز لي موعد اليوم 16:00 لمدة ٩٩٩ دقيقة",
    "جهز مسودة ملف مريض جديد وبعدين احجز لي موعد اليوم 16:00 لمدة ٤ دقائق",
  ])("clarifies an out-of-range duration without any partial navigation: %s", q => {
    const r = ask(q, owner);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer).toBe("كم دقيقة تريد للموعد (بين 5 و480 دقيقة)؟");
    expect(r.actions).toEqual([]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });

  it.each([5, 30, 120, 480])("retains a valid unsaved duration of %s minutes", minutes => {
    const r = ask(`احجز لي موعد اليوم 16:00 لمدة ${minutes} دقيقة`, owner);
    expect(r.intent).toBe("local_draft");
    expect(r.answer).toContain(`16:00 · ${minutes} دقيقة`);
    expect(r.answer).toContain("المصدر");
    expect(r.actions?.map(a => a.href)).toEqual(["/appointments"]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
});


describe("booking and reminder ambiguity in a single clause", () => {
  it.each([
    "احجز لي موعد اليوم 16:00 واكتب لي رسالة تذكير",
    "جهز مسودة موعد بكره الساعة ٤ العصر وتذكير",
    "اشتي حجز الموعد وتذكير",
    "جهز مسودة ملف مريض جديد وبعدين احجز لي موعد اليوم 16:00 واكتب لي رسالة تذكير",
  ])("clarifies without dropping the booking or returning partial links: %s", q => {
    const r = ask(q, desk);
    expect(r.intent).toBe("local_clarify");
    expect(r.answer.match(/؟/g)).toHaveLength(1);
    expect(r.actions).toEqual([]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
  it("keeps a standalone reminder draft", () => {
    const r = ask("اكتب لي رسالة تذكير للموعد", desk);
    expect(r.intent).toBe("local_draft");
    expect(r.answer).toContain("يرجى تأكيد الحضور");
    expect(r.actions?.map(a => a.href)).toEqual(["/appointments"]);
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
  it("keeps explicit two-step drafts", () => {
    const r = ask("أشتي حجز الموعد وبعدين أعمل له تذكير", desk);
    expect(r.intent).toBe("local_draft");
    expect(r.answer).toContain("المواعيد · حجز موعد جديد");
    expect(r.answer).toContain("يرجى تأكيد الحضور");
    expect(r.toolsUsed).toEqual([]);
    expect(r.confirmation).toBeUndefined();
  });
});
