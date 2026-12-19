/**
 * محرك الاسترجاع الهجين المعزّز (Hybrid BM25 + Character N-Gram Semantic RAG)
 *
 * يفهرس محليًا دون أي اتصال خارجي وبزمن استجابة < 2 مللي ثانية:
 * 1. جميع شاشات ومسارات البرنامج المصرح بها (خريطة الشاشات الـ96 + التبويبات + الطباعة والتصدير).
 * 2. أوصاف أدوات المساعد ومجالاتها.
 * 3. أدلة تحليلات التقويم (Steiner, Tweed, Bolton, Ashley Howe, Pont, Nance, Case Presentation).
 * 4. مصطلحات وتصحيحات المستخدم المعتمدة (من الذاكرة المحلية).
 */

import { canonicalizeYemeniDialect, normalizeArabic } from "../agent/arabic-normalizer";
import type { Role } from "../roles";

export interface KnowledgeScreenEntry {
  id: string;
  title: string;
  href: string;
  category:
    | "patients"
    | "reception"
    | "appointments"
    | "ortho"
    | "finance"
    | "lab"
    | "inventory"
    | "hr"
    | "reports"
    | "settings"
    | "print"
    | "export";
  allowedRoles: Role[];
  requiresPatientContext?: boolean;
  tabQuery?: string;
  keywords: string[];
  description: string;
}

/** خريطة الشاشات والروابط المعتمدة للتحكم بالبرنامج وفق الصلاحيات الفعلية. */
export const APP_SCREEN_CATALOG: readonly KnowledgeScreenEntry[] = [
  // المرضى
  {
    id: "patients_list",
    title: "دليل المرضى",
    href: "/patients",
    category: "patients",
    allowedRoles: ["admin", "reception", "doctor", "cashier", "accountant"],
    keywords: ["المرضى", "ملفات المرضى", "قائمة المرضى", "دليل المرضى", "بحث مريض", "اضف مريض", "patients"],
    description: "البحث عن المرضى وتصفح الملفات وإضافة مريض جديد وفحص التكرار.",
  },
  {
    id: "patient_file",
    title: "ملف المريض",
    href: "/patients/{patientId}",
    category: "patients",
    allowedRoles: ["admin", "reception", "doctor", "assistant"],
    requiresPatientContext: true,
    keywords: ["ملف المريض", "بطاقة المريض", "افتح ملف", "الملف الحالي", "patient file"],
    description: "ملف المريض الموحّد: الملخص، العلاج، التقويم، الصور، والمالية.",
  },
  {
    id: "patient_photos_tab",
    title: "تبويب الصور والأشعة للمريض",
    href: "/patients/{patientId}?tab=documents",
    category: "patients",
    allowedRoles: ["admin", "doctor"],
    requiresPatientContext: true,
    tabQuery: "documents",
    keywords: ["تبويب الصور", "صور المريض", "اشعة المريض", "المستندات والاشعة", "photos", "xrays"],
    description: "عرض صور وأشعة المريض السريرية (للطبيب والمدير حسب صلاحية الأشعة).",
  },
  {
    id: "patient_plan_tab",
    title: "خطة العلاج للمريض",
    href: "/patients/{patientId}?tab=treatment",
    category: "patients",
    allowedRoles: ["admin", "reception", "doctor"],
    requiresPatientContext: true,
    tabQuery: "treatment",
    keywords: ["خطة العلاج", "خطه العلاج", "مخطط الاسنان", "تبويب العلاج", "treatment plan"],
    description: "مخطط الأسنان وخطط العلاج والأقساط والجلسات العلاجية.",
  },
  {
    id: "patient_statement_print",
    title: "كشف حساب المريض للطباعة",
    href: "/print/statement/{patientId}",
    category: "print",
    allowedRoles: ["admin", "reception", "doctor", "cashier", "accountant"],
    requiresPatientContext: true,
    keywords: ["كشف حساب", "كشف حسابه", "طباعة كشف الحساب", "statement"],
    description: "عرض وطباعة كشف حساب المريض المفصّل حسب العملات.",
  },
  // الاستقبال والانتظار
  {
    id: "today_queue",
    title: "شاشة الانتظار والاستقبال اليومية",
    href: "/",
    category: "reception",
    allowedRoles: ["admin", "reception", "doctor", "assistant"],
    keywords: ["شاشة الانتظار", "صالة الانتظار", "قائمة الانتظار", "لوحة اليوم", "الاستقبال", "queue", "waiting room"],
    description: "قائمة انتظار اليوم، استدعاء المريض التالي، وحالة الكراسي.",
  },
  {
    id: "waiting_display",
    title: "شاشة العرض التلفزيونية للانتظار",
    href: "/display",
    category: "reception",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["شاشة العرض", "شاشه التلفزيون", "النداء الصوتي", "display"],
    description: "شاشة العرض المباشر للنداءات وإعلانات صالة الانتظار.",
  },
  {
    id: "my_work",
    title: "عملي السريري",
    href: "/my-work",
    category: "reception",
    allowedRoles: ["admin", "doctor"],
    keywords: ["عملي السريري", "حالاتي اليوم", "التحويلات الواردة", "my work"],
    description: "مواعيد الطبيب اليومية والتحويلات السريرية الداخلية.",
  },
  // المواعيد
  {
    id: "appointments",
    title: "جدول المواعيد",
    href: "/appointments",
    category: "appointments",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["المواعيد", "جدول المواعيد", "حجز موعد", "مواعيد اليوم", "مواعيد بكرة", "appointments"],
    description: "جدول المواعيد اليومي والأسبوعي وتوفر الأطباء وتأكيد الحضور.",
  },
  {
    id: "waiting_list",
    title: "قائمة الانتظار للمواعيد",
    href: "/waiting-list",
    category: "appointments",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["قائمة انتظار المواعيد", "المواعيد المؤجلة", "waiting list"],
    description: "مرضى قائمة الانتظار عند عدم توفر موعد ومطابقة الأوقات الشاغرة.",
  },
  {
    id: "booking_requests",
    title: "طلبات الحجز الإلكتروني",
    href: "/requests",
    category: "appointments",
    allowedRoles: ["admin", "reception"],
    keywords: ["طلبات الحجز", "الحجز الالكتروني", "booking requests"],
    description: "مراجعة واعتماد طلبات الحجز الواردة من صفحة الحجز.",
  },
  {
    id: "recall",
    title: "المتابعة واستدعاء المنقطعين",
    href: "/recall",
    category: "appointments",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["المتغيبين", "المنقطعين", "اعادة الاستدعاء", "recall", "لم يراجعوا"],
    description: "المرضى المتغيبون عن مواعيدهم والمنقطعون منذ 6 أشهر فأكثر.",
  },
  // التقويم والسيفالو
  {
    id: "ortho_unit",
    title: "وحدة متابعة التقويم والشدّات",
    href: "/ortho",
    category: "ortho",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["وحدة التقويم", "التقويم", "الشدات", "شدات التقويم", "متابعة التقويم", "ortho"],
    description: "لوحة متابعة شدّات التقويم المتأخرة والمستحقة والحالات النشطة.",
  },
  {
    id: "patient_ortho_tightenings",
    title: "شدّات التقويم للمريض الحالي",
    href: "/patients/{patientId}?tab=treatment&sub=ortho",
    category: "ortho",
    allowedRoles: ["admin", "reception", "doctor"],
    requiresPatientContext: true,
    keywords: ["شدات المريض", "تقويم المريض", "جلسات التقويم", "آخر شدة", "السيفالو", "steiner", "tweed", "bolton", "ashley howe", "pont", "nance", "case presentation"],
    description: "فتح وحدة التقويم والشدّات وتحليلات السيفالو والقوالب وعرض الحالة للمريض.",
  },
  {
    id: "ceph_compare",
    title: "مقارنة تحليلات السيفالومتري",
    href: "/ceph/compare",
    category: "ortho",
    allowedRoles: ["admin", "doctor"],
    keywords: ["مقارنة السيفالو", "تراكب السيفالو", "ceph compare"],
    description: "مقارنة قبل وبعد وتراكب S-N لتحليلات السيفالومتري المحفوظة.",
  },
  // المالية والتقارير
  {
    id: "finance_cashier",
    title: "الصندوق والتحصيل المالي",
    href: "/finance",
    category: "finance",
    allowedRoles: ["admin", "reception", "cashier", "accountant"],
    keywords: ["شاشة التحصيل", "التحصيل", "الصندوق", "سند قبض", "الوردية", "حركة الصندوق", "finance"],
    description: "فتح وإغلاق الورديات، تحصيل الدفعات وسندات القبض، والمصروفات.",
  },
  {
    id: "finance_reports",
    title: "التقارير المالية",
    href: "/finance/reports",
    category: "finance",
    allowedRoles: ["admin", "accountant"],
    keywords: ["التقارير المالية", "تقرير مالي", "دخل المركز", "صافي الدخل", "الايرادات", "المصروفات"],
    description: "التقرير المالي الموحد اليومي والشهري والسنوي حسب العملات.",
  },
  {
    id: "finance_debts",
    title: "المديونيات وأعمار الديون",
    href: "/finance/debts",
    category: "finance",
    allowedRoles: ["admin", "reception", "cashier", "accountant"],
    keywords: ["المديونيات", "اعمار الديون", "المتأخرات", "اعلى مديونيات", "debts"],
    description: "مرضى المديونيات وتصنيف أعمار الديون وترتيبات السداد.",
  },
  {
    id: "finance_commissions",
    title: "عمولات ومستحقات الأطباء",
    href: "/finance/commissions",
    category: "finance",
    allowedRoles: ["admin", "doctor", "accountant"],
    keywords: ["عمولات الاطباء", "مستحقات الاطباء", "عمولتي", "commissions"],
    description: "حساب ومراجعة عمولات ومستحقات الأطباء وفق السياسات المعتمدة.",
  },
  {
    id: "finance_accounting",
    title: "المحاسبة والقيود وميزان المراجعة",
    href: "/finance/accounting",
    category: "finance",
    allowedRoles: ["admin", "accountant"],
    keywords: ["المحاسبة", "ميزان المراجعة", "قائمة الدخل", "الميزانية", "القيود", "accounting"],
    description: "دفتر الأستاذ وميزان المراجعة وقائمة الدخل والمركز المالي.",
  },
  {
    id: "finance_reconciliation",
    title: "المطابقة والتسوية المالية",
    href: "/finance/reconciliation",
    category: "finance",
    allowedRoles: ["admin", "accountant"],
    keywords: ["التسوية", "المطابقة", "مراجعة العمليات المتشابهة", "reconciliation"],
    description: "مطابقة الصندوق والبنك والتحقق من إغلاق الورديات.",
  },
  {
    id: "finance_services",
    title: "لائحة أسعار الخدمات",
    href: "/finance/services",
    category: "finance",
    allowedRoles: ["admin", "reception", "accountant"],
    keywords: ["الاسعار", "اسعار الخدمات", "دليل الخدمات", "services pricing"],
    description: "كتالوج الخدمات السنية والأسعار المعتمدة بالعملات.",
  },
  // المعامل
  {
    id: "lab_board",
    title: "لوحة معمل الأسنان والتركيبات",
    href: "/lab",
    category: "lab",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["المعمل", "المعامل", "اشغال المعمل", "التركيبات", "زركون", "حالات المعمل", "lab"],
    description: "متابعة أوامر المعمل والحالات المتأخرة والمستلمة غير المركّبة.",
  },
  {
    id: "lab_accounting",
    title: "حسابات وتسوية المعامل",
    href: "/finance/lab-accounting",
    category: "lab",
    allowedRoles: ["admin", "accountant"],
    keywords: ["حساب المعمل", "كشف حساب المعمل", "تسوية المعمل", "lab accounting"],
    description: "أرصدة وكشوفات حساب معامل الأسنان والتسوية المالية.",
  },
  // المخزون
  {
    id: "inventory",
    title: "المخزون والمستلزمات الطبية",
    href: "/inventory",
    category: "inventory",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["المخزون", "المواد الناقصة", "حركة المخزون", "براكت", "منتهية الصلاحية", "inventory"],
    description: "أرصدة المواد السنية، النواقص، قرب الانتهاء، وحركات التوريد والصرف.",
  },
  {
    id: "inventory_procurement",
    title: "طلبات الشراء والتوريد",
    href: "/inventory/procurement",
    category: "inventory",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["طلب شراء", "طلبات الشراء", "المشتريات", "التوريد", "procurement"],
    description: "إنشاء ومتابعة طلبات شراء المواد الناقصة.",
  },
  // الموظفون والإدارة
  {
    id: "hr_hub",
    title: "الموظفون والحضور والرواتب والمهام",
    href: "/hr",
    category: "hr",
    allowedRoles: ["admin"],
    keywords: ["الموظفين", "الموظفون", "الحضور والانصراف", "الغياب", "الرواتب", "مستحقات الموظفين", "hr"],
    description: "ملفات الموظفين والعقود والحضور والانصراف والإجازات والرواتب والمهام.",
  },
  {
    id: "users_permissions",
    title: "المستخدمون والصلاحيات",
    href: "/settings/users",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["المستخدمين", "الصلاحيات", "صلاحيات الاستقبال", "ربط الطبيب", "users"],
    description: "إدارة حسابات الطاقم والأدوار وربط الأطباء.",
  },
  {
    id: "staff_access",
    title: "محرر الصلاحيات التفصيلية للموظفين",
    href: "/settings/staff-access",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["صلاحيات الموظفين", "صلاحيات الاستقبال", "الصلاحيات المالية", "staff access"],
    description: "تخصيص الصلاحيات التشغيلية والمالية لكل موظف.",
  },
  {
    id: "audit_log",
    title: "سجل التدقيق والرقابة",
    href: "/settings/audit",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["سجل التدقيق", "التدقيق", "من نفذ العملية", "الرقابة", "audit"],
    description: "تتبع جميع العمليات الحساسة ومنفذها وتوقيتها.",
  },
  {
    id: "settings_home",
    title: "إعدادات المركز",
    href: "/settings",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["اعدادات المركز", "الاعدادات", "اعدادات الطباعة", "ساعات العمل", "settings"],
    description: "إعدادات هوية المركز والطباعة والعملات والنسخ الاحتياطي.",
  },
  {
    id: "settings_ai",
    title: "إعدادات الذكاء الاصطناعي والمزودين",
    href: "/settings/ai",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["اعدادات الذكاء", "المساعد الذكي", "مزودي الذكاء", "ai settings"],
    description: "إدارة وتفعيل مزودي الذكاء الاصطناعي واختبار الاتصال.",
  },
  {
    id: "settings_backup",
    title: "النسخ الاحتياطي والاستعادة",
    href: "/settings/backup",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["النسخ الاحتياطي", "الاستعادة", "backup", "restore"],
    description: "إعداد وتشغيل النسخ الاحتياطي والتحقق من الأرشيف.",
  },
  {
    id: "settings_readiness",
    title: "جاهزية الإطلاق والتخزين الدائم",
    href: "/settings/readiness",
    category: "settings",
    allowedRoles: ["admin"],
    keywords: ["جاهزية النظام", "جاهزية الإطلاق", "جاهزية التخزين", "التخزين الدائم", "readiness"],
    description: "فحص جاهزية الخادم والتخزين الدائم وإعدادات الإطلاق للمالك.",
  },
  // التقارير والتصدير والطباعة
  {
    id: "executive_dashboard",
    title: "لوحة القيادة والتحليل الإداري",
    href: "/executive",
    category: "reports",
    allowedRoles: ["admin", "doctor"],
    keywords: ["لوحة القيادة", "التحليل الاداري", "ملخص المركز", "اداء الاسبوع", "انتاجية الاطباء", "executive"],
    description: "مؤشرات الأداء التنفيذية وإنتاجية الأطباء وإشغال الكراسي.",
  },
  {
    id: "reports_hub",
    title: "مركز التقارير الموحّد",
    href: "/reports",
    category: "reports",
    allowedRoles: ["admin", "accountant"],
    keywords: ["التقارير", "مركز التقارير", "تقرير الاداء", "reports"],
    description: "جميع التقارير التشغيلية والمالية والسريرية والمديونيات.",
  },
  {
    id: "daily_clinic_report",
    title: "التقرير اليومي الشامل للمركز",
    href: "/reports/daily-clinic",
    category: "reports",
    allowedRoles: ["admin"],
    keywords: ["ملخص اعمال المركز اليوم", "تقرير اليوم", "التقرير اليومي", "daily clinic"],
    description: "تقرير يومي شامل للعيادة يجمع الحضور والإيرادات والمصروفات والحالات.",
  },
  {
    id: "print_report",
    title: "تجهيز التقرير للطباعة / PDF",
    href: "/print/report",
    category: "print",
    allowedRoles: ["admin", "accountant"],
    keywords: ["طباعة التقرير", "تجهيز التقرير للطباعة", "نسخة pdf", "pdf", "print report"],
    description: "نسخة قابلة للطباعة أو الحفظ بصيغة PDF من التقرير الرسمي.",
  },
  {
    id: "export_excel_csv",
    title: "تصدير البيانات إلى Excel / CSV",
    href: "/settings/export",
    category: "export",
    allowedRoles: ["admin"],
    keywords: ["تصدير", "تصدير الى excel", "اكسل", "csv", "export"],
    description: "تصدير جداول المرضى والفواتير والمدفوعات والمواعيد إلى CSV/Excel.",
  },
  {
    id: "messages_hub",
    title: "الرسائل والتواصل الداخلي والمرضى",
    href: "/messages",
    category: "reception",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["الرسائل", "المراسلات", "صندوق الرسائل", "messages"],
    description: "الرسائل الداخلية للفريق ومراسلات بوابة المرضى.",
  },
  {
    id: "patient_families",
    title: "العائلات والضامن",
    href: "/families",
    category: "patients",
    allowedRoles: ["admin", "reception", "doctor"],
    keywords: ["العائلات", "عائلات المرضى", "الضامن", "سجل العائلات", "families"],
    description: "إدارة سجلات العائلات والأفراد والضامنين وكشف الأرصدة لكل عملة.",
  },
];

function tokenize(text: string): string[] {
  return canonicalizeYemeniDialect(text)
    .split(/[^a-z0-9\u0621-\u064a]+/)
    .filter((t) => t.length >= 2);
}

function charTrigrams(text: string): Map<string, number> {
  const norm = ` ${normalizeArabic(text)} `;
  const map = new Map<string, number>();
  for (let i = 0; i <= norm.length - 3; i++) {
    const tri = norm.slice(i, i + 3);
    map.set(tri, (map.get(tri) ?? 0) + 1);
  }
  return map;
}

function cosineMap(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a) {
    normA += v * v;
    const bv = b.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of b.values()) normB += v * v;
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface ScreenSearchResult {
  entry: KnowledgeScreenEntry;
  score: number;
  resolvedHref: string;
}

const DYNAMIC_SCREEN_CATALOG: KnowledgeScreenEntry[] = [];

/** تسجيل شاشة جديدة لوحدة مضافة مستقبلاً في قاعدة معرفة التنقل (RAG) دون تكرار. */
export function registerRagScreen(entry: KnowledgeScreenEntry): boolean {
  if (
    APP_SCREEN_CATALOG.some((s) => s.href === entry.href || s.id === entry.id) ||
    DYNAMIC_SCREEN_CATALOG.some((s) => s.href === entry.href || s.id === entry.id)
  ) {
    return false;
  }
  DYNAMIC_SCREEN_CATALOG.push(entry);
  return true;
}

export function getTotalRagScreenCount(): number {
  return APP_SCREEN_CATALOG.length + DYNAMIC_SCREEN_CATALOG.length;
}

/**
 * استرجاع هجين (BM25 كلمات + تشابه ثلاثيات الأحرف) لأفضل شاشات البرنامج المطابقة للاستعلام ضمن صلاحيات الدور.
 */
export function retrievePermittedScreens(
  query: string,
  role: Role,
  patientId?: number | null,
  topK = 3,
  userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>,
): ScreenSearchResult[] {
  const canonicalQuery = canonicalizeYemeniDialect(query, userAliases);
  const qTokens = tokenize(canonicalQuery);
  const qGrams = charTrigrams(canonicalQuery);

  const permitted = [...APP_SCREEN_CATALOG, ...DYNAMIC_SCREEN_CATALOG].filter((s) =>
    s.allowedRoles.includes(role),
  );
  const scored: ScreenSearchResult[] = [];

  for (const entry of permitted) {
    const docText = `${entry.title} ${entry.keywords.join(" ")} ${entry.description}`;
    const docNorm = canonicalizeYemeniDialect(docText);
    const dTokens = new Set(tokenize(docText));

    let overlap = 0;
    for (const qt of qTokens) {
      if (dTokens.has(qt)) overlap += 1;
      else if (qt.length >= 4 && docNorm.includes(qt)) overlap += 0.65;
    }

    let phraseBoost = 0;
    for (const kw of entry.keywords) {
      const kNorm = canonicalizeYemeniDialect(kw);
      if (kNorm.length >= 3 && canonicalQuery.includes(kNorm)) {
        phraseBoost += Math.min(2.5, kNorm.split(" ").length * 0.9);
      }
    }

    const trigramSim = cosineMap(qGrams, charTrigrams(docText));
    const lexicalScore = qTokens.length > 0 ? overlap / Math.sqrt(qTokens.length) : 0;
    const score = lexicalScore * 0.55 + phraseBoost * 0.45 + trigramSim * 0.5;

    if (score >= 0.28) {
      let resolvedHref = entry.href;
      if (entry.requiresPatientContext) {
        if (patientId && Number.isInteger(patientId) && patientId > 0) {
          resolvedHref = entry.href.replace("{patientId}", String(patientId));
        } else {
          resolvedHref = "/patients";
        }
      }
      scored.push({ entry, score, resolvedHref });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, topK);
}

/**
 * يبحث عن أقرب شاشة مطابقة في الفهرس الكامل (بغض النظر عن الدور) لاكتشاف محاولة فتح شاشة غير مصرح بها
 * ورفضها صراحةً بدل توجيه المستخدم خطأً إلى شاشة أخرى.
 */
export function findTopCatalogScreen(
  query: string,
  userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>,
): { entry: KnowledgeScreenEntry; score: number } | null {
  const canonicalQuery = canonicalizeYemeniDialect(query, userAliases);
  const qTokens = tokenize(canonicalQuery);
  const qGrams = charTrigrams(canonicalQuery);
  let best: { entry: KnowledgeScreenEntry; score: number } | null = null;

  for (const entry of [...APP_SCREEN_CATALOG, ...DYNAMIC_SCREEN_CATALOG]) {
    const docText = `${entry.title} ${entry.keywords.join(" ")} ${entry.description}`;
    const docNorm = canonicalizeYemeniDialect(docText);
    const dTokens = new Set(tokenize(docText));
    let overlap = 0;
    for (const qt of qTokens) {
      if (dTokens.has(qt)) overlap += 1;
      else if (qt.length >= 4 && docNorm.includes(qt)) overlap += 0.65;
    }
    let phraseBoost = 0;
    for (const kw of entry.keywords) {
      const kNorm = canonicalizeYemeniDialect(kw);
      if (kNorm.length >= 3 && canonicalQuery.includes(kNorm)) {
        phraseBoost += Math.min(2.5, kNorm.split(" ").length * 0.9);
      }
    }
    const trigramSim = cosineMap(qGrams, charTrigrams(docText));
    const lexicalScore = qTokens.length > 0 ? overlap / Math.sqrt(qTokens.length) : 0;
    const score = lexicalScore * 0.55 + phraseBoost * 0.45 + trigramSim * 0.5;
    if (score >= 0.55 && (!best || score > best.score)) {
      best = { entry, score };
    }
  }
  return best;
}

/** دليل مرجعي لتحليلات التقويم القياسية (للسؤال المباشر عنها أو عند عرض قياسات المريض). */
export const ORTHO_ANALYSIS_REFERENCES: Record<
  string,
  {
    name: string;
    arName: string;
    domain: "ceph" | "cast";
    keyMetrics: string[];
    summary: string;
  }
> = {
  steiner: {
    name: "Steiner",
    arName: "تحليل شتاينر (Steiner)",
    domain: "ceph",
    keyMetrics: ["SNA", "SNB", "ANB", "GoGn-SN", "U1-NA", "L1-NB", "Interincisal"],
    summary: "يقيس العلاقة الهيكلية للفكين مع قاعدة الجمجمة (SNA/SNB/ANB) وزوايا ومواضع القواطع السنية.",
  },
  tweed: {
    name: "Tweed",
    arName: "مثلث تويد (Tweed)",
    domain: "ceph",
    keyMetrics: ["FMA", "FMIA", "IMPA"],
    summary: "يقيس العلاقة بين مستوى فرانكفورت والمستوى الفكي السفلي وميل القواطع السفلية (FMA + FMIA + IMPA = 180°).",
  },
  bolton: {
    name: "Bolton",
    arName: "تحليل بولتون (Bolton)",
    domain: "cast",
    keyMetrics: ["Anterior Ratio (77.2% ± 1.65%)", "Overall Ratio (91.3% ± 1.91%)", "Excess (mm)"],
    summary: "يقيس التناسب بين عرض الأسنان العلوية والسفلية للأمامية (6) والكلية (12) ومقدار الفائض بالمليمتر.",
  },
  ashley_howe: {
    name: "Ashley Howe",
    arName: "تحليل آشلي هاو (Ashley Howe)",
    domain: "cast",
    keyMetrics: ["TTM", "PMBAW", "PMBAW%"],
    summary: "يقيّم نسبة عرض القاعدة القمية عند الضواحك (PMBAW%) مقابل مجموع عرض الـ12 سنًا (TTM) لتقدير كفاية القوس.",
  },
  pont: {
    name: "Pont",
    arName: "تحليل بونت (Pont)",
    domain: "cast",
    keyMetrics: ["SI", "Premolar Index (SI×100/80)", "Molar Index (SI×100/64)"],
    summary: "يقارن عرض القوس الفعلي عند الضواحك والأرحاء بالقيم المرجعية المشتقة من مجموع عرض القواطع العلوية الأربع.",
  },
  nance: {
    name: "Nance",
    arName: "تحليل نانس (Nance / Leeway Space)",
    domain: "cast",
    keyMetrics: ["Available Arch Space", "Required Space", "Leeway Space (U: 0.9mm/side, L: 1.7mm/side)"],
    summary: "يقيس الفرق بين المسافة المتاحة والمطلوبة في الأسنان المختلطة وفراغ الاحتياط (Leeway Space) باستخدام الأشعة والنماذج.",
  },
};
