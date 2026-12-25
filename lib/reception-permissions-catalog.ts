/**
 * الخريطة المعتمدة لصلاحيات دور الاستقبال في AQLAN Center Mini.
 *
 * القاعدة الصارمة: كل مفتاح هنا مربوط بحراسة خادم حقيقية على مساراته.
 * القيم الافتراضية تحفظ الوصول الحالي لحسابات الاستقبال القائمة بنسبة 100%
 * (لا منح تلقائي ولا سحب صامت).
 */

export const RECEPTION_EDITOR_KEYS = [
  // 1. المرضى والملفات
  "canViewPatients",
  "canAddPatient",
  "canEditPatient",
  "canEditPatientName",
  "canUploadXrays",

  // 2. المواعيد
  "canViewAppointments",
  "canCreateAppointments",
  "canEditAppointments",
  "canOverrideCapacity",

  // 3. الزيارات والانتظار
  "canViewVisits",
  "canCreateVisits",
  "canEditVisits",

  // 4. الخطط والاتفاقات المالية للمريض
  "canViewPlans",

  // 5. المختبر (بلا تكاليف)
  "canViewLabOrders",
  "canCreateLabOrders",
  "canEditLabOrders",

  // 6. المالية والفواتير (ضمن حدود الاستقبال)
  "canViewPatientPayments",
  "canViewInvoices",
  "canCreateInvoices",
  "canCancelMistakenInvoices",
  "canCollectPayments",
  "canPrintOwnReceipts",
  "canOperateShift",

  // 7. التقارير التشغيلية (بلا دخل مالي)
  "canViewOperationalReports",

  // 8. المخزون (بلا قيم مالية)
  "canViewInventory",
  "canManageInventory",
  "canRecordInventoryMovements",

  // 9. الموارد البشرية (الدليل والحضور فقط)
  "canViewHrDirectory",
  "canManageHrAttendance",

  // 10. الإعدادات والمساعد الذكي
  "canViewSettings",
  "canUseAiChat",

  // التواصل والمهام والمتابعة
  "canUseMessages",
  "canUseTasks",
  "canMarkRecall",
  "canManageLabAccounting",
  "canRecordPlanConsent",
  "canLinkOrthoAgreement",
] as const;

export type ReceptionEditorKey = (typeof RECEPTION_EDITOR_KEYS)[number];
export type ReceptionGrants = Record<ReceptionEditorKey, boolean>;
export type ReceptionGrantPatch = Partial<Record<ReceptionEditorKey, boolean>>;

export const RECEPTION_LEGACY_MODAL_KEYS: readonly ReceptionEditorKey[] = Object.freeze([
  "canCollectPayments",
  "canPrintOwnReceipts",
  "canCancelMistakenInvoices",
  "canUseAiChat",
]);

export const RECEPTION_CENTRAL_ONLY_KEYS: readonly ReceptionEditorKey[] = Object.freeze(
  RECEPTION_EDITOR_KEYS.filter((key) => !RECEPTION_LEGACY_MODAL_KEYS.includes(key)),
);

export type ReceptionModuleId =
  | "patients"
  | "appointments"
  | "visits"
  | "plans"
  | "lab"
  | "finance"
  | "reports"
  | "inventory"
  | "hr"
  | "settings"
  | "messages";

export interface ReceptionModuleMeta {
  readonly id: ReceptionModuleId;
  readonly titleAr: string;
  readonly subtitleAr: string;
}

export interface ReceptionPermissionSpec {
  readonly key: ReceptionEditorKey;
  readonly classicCapability: string;
  readonly moduleId: ReceptionModuleId;
  readonly labelAr: string;
  readonly descriptionAr: string;
  readonly scopeNoteAr?: string;
  readonly defaultGranted: boolean;
  readonly sensitive?: boolean;
  readonly prerequisites?: readonly ReceptionEditorKey[];
  readonly serverRoutes: readonly string[];
}

export const RECEPTION_MODULES: readonly ReceptionModuleMeta[] = Object.freeze([
  {
    id: "patients",
    titleAr: "المرضى والملفات",
    subtitleAr: "عرض بطاقة المريض، فتح ملف جديد، تعديل بيانات التواصل أو الاسم بتصريح مستقل، ورفع المستندات الخارجية",
  },
  {
    id: "appointments",
    titleAr: "المواعيد وطلبات الحجز",
    subtitleAr: "استعراض الجدول والتوفر، حجز المواعيد، إعادة الجدولة، وتجاوز السعة",
  },
  {
    id: "visits",
    titleAr: "الزيارات وقائمة الانتظار",
    subtitleAr: "متابعة الصالة، تسجيل الوصول والانتظار، تحديث حالة الزيارة، وتسليم الاستقبال",
  },
  {
    id: "plans",
    titleAr: "الاتفاقات المالية للخطط",
    subtitleAr: "عرض الاتفاقات والأرصدة المالية للخطط فقط — دون البنود أو التفاصيل السريرية",
  },
  {
    id: "lab",
    titleAr: "المختبر (بلا تكاليف)",
    subtitleAr: "متابعة وطباعة أوامر المختبر وطلب وتحديث الحالات دون كشف أسعار المعمل",
  },
  {
    id: "finance",
    titleAr: "المالية والفواتير والصندوق",
    subtitleAr: "رصيد المريض، الفواتير، تحصيل الدفعات، طباعة سندات الموظف، وتشغيل الوردية",
  },
  {
    id: "reports",
    titleAr: "التقارير التشغيلية",
    subtitleAr: "تقارير التشغيل والمواعيد والكراسي دون أي أرقام دخل أو أرباح أو عمولات",
  },
  {
    id: "inventory",
    titleAr: "المخزون والمشتريات",
    subtitleAr: "عرض الأصناف والتنبيهات، تعريف الأصناف، وحركات الصرف — بلا قيم مالية",
  },
  {
    id: "hr",
    titleAr: "الموارد البشرية (تشغيلي)",
    subtitleAr: "دليل الإسناد وجداول الدوام وتسجيل الحضور والانصراف والإجازات",
  },
  { id: "messages", titleAr: "الرسائل", subtitleAr: "المراسلات الداخلية للطاقم ضمن النطاق المسموح" },
  {
    id: "settings",
    titleAr: "الإعدادات والمساعد الذكي",
    subtitleAr: "قراءة الإعدادات العامة والتواصل مع المساعد الذكي عند التصريح",
  },
]);

export const RECEPTION_PERMISSION_SPECS: readonly ReceptionPermissionSpec[] = Object.freeze([
  // 1. المرضى والملفات
  {
    key: "canViewPatients",
    classicCapability: "patients.view",
    moduleId: "patients",
    labelAr: "عرض ملفات المرضى والبحث الإداري",
    descriptionAr: "البحث في المرضى وعرض البطاقة الإدارية وطباعة بطاقة المريض والموعد (بلا سجل سريري).",
    scopeNoteAr: "بيانات إدارية فقط",
    defaultGranted: true,
    serverRoutes: ["GET /api/patients", "GET /api/patients/[id]?projection=reception", "/print/patient-card/[id]", "/print/card/[id]"],
  },
  {
    key: "canAddPatient",
    classicCapability: "patients.create",
    moduleId: "patients",
    labelAr: "إضافة مريض جديد",
    descriptionAr: "فتح ملف مريض جديد بالبيانات الإدارية المعتمدة (لا يمنح تعديل ملف مريض قائم).",
    defaultGranted: true,
    serverRoutes: ["POST /api/patients"],
  },
  {
    key: "canEditPatient",
    classicCapability: "patients.edit",
    moduleId: "patients",
    labelAr: "تعديل بيانات التواصل والبيانات الإدارية للمريض",
    descriptionAr: "تعديل الهاتف والعنوان وبيانات التواصل والبيانات الإدارية لملف مريض قائم بتصريح صريح من المالك.",
    scopeNoteAr: "الهاتف والعنوان والبيانات الإدارية فقط — الاسم له صلاحية مستقلة، والسجل الطبي والتنبيه السريري محجوبان دائمًا",
    defaultGranted: false,
    prerequisites: ["canViewPatients"],
    serverRoutes: ["PATCH /api/patients/[id]"],
  },
  {
    key: "canEditPatientName",
    classicCapability: "patients.edit",
    moduleId: "patients",
    labelAr: "تعديل اسم المريض فقط (دون السجل الطبي)",
    descriptionAr: "تعديل الاسم الكامل للمريض فقط دون تعديل الهاتف أو البيانات الإدارية أو السجل الطبي.",
    scopeNoteAr: "الاسم فقط — الهاتف والبيانات الإدارية لهما صلاحية مستقلة، والسجل الطبي محجوب دائمًا",
    defaultGranted: false,
    prerequisites: ["canViewPatients"],
    serverRoutes: ["GET/PATCH /api/patients/[id]/administrative-name", "PATCH /api/patients/[id] (fullName only)"],
  },
  {
    key: "canUploadXrays",
    classicCapability: "patients.documents.upload",
    moduleId: "patients",
    labelAr: "رفع مستندات وأشعة خارجية للملف",
    descriptionAr: "رفع ملفات وأشعة خارجية لملف المريض دون منح صلاحية معاينتها أو تنزيل الصور السريرية.",
    scopeNoteAr: "رفع فقط — المعاينة السريرية محجوبة دائمًا",
    defaultGranted: true,
    serverRoutes: ["POST /api/patients/[id]/documents"],
  },

  // 2. المواعيد
  {
    key: "canViewAppointments",
    classicCapability: "appointments.view",
    moduleId: "appointments",
    labelAr: "عرض جدول المواعيد والتوفر وطلبات الحجز",
    descriptionAr: "استعراض المواعيد اليومية، توفر الأطباء، طلبات الحجز الواردة، وبطاقة الحجز المخطط.",
    defaultGranted: true,
    serverRoutes: ["GET /api/appointments", "GET /api/appointments/availability", "GET /api/booking-requests", "GET /api/patients/[id]?projection=reception-booking"],
  },
  {
    key: "canCreateAppointments",
    classicCapability: "appointments.create",
    moduleId: "appointments",
    labelAr: "حجز موعد جديد وجدولة الزيارات المخططة",
    descriptionAr: "إنشاء موعد جديد أو جدولة زيارة مخططة في جدول العيادة.",
    defaultGranted: true,
    serverRoutes: ["POST /api/appointments", "POST /api/planned-visits/[id]/schedule"],
  },
  {
    key: "canEditAppointments",
    classicCapability: "appointments.edit",
    moduleId: "appointments",
    labelAr: "تعديل المواعيد ومعالجة طلبات الحجز والانتظار",
    descriptionAr: "تأكيد أو إعادة جدولة أو إغلاق الموعد، ومعالجة طلبات الحجز وصف الانتظار.",
    defaultGranted: true,
    prerequisites: ["canViewAppointments"],
    serverRoutes: ["PATCH /api/appointments/[id]", "POST /api/planned-visits/[id]/rebook", "PATCH /api/booking-requests/[id]", "PATCH /api/waiting-list/[id]"],
  },
  {
    key: "canOverrideCapacity",
    classicCapability: "appointments.override_capacity",
    moduleId: "appointments",
    labelAr: "تجاوز سعة المواعيد عند الامتلاء",
    descriptionAr: "السماح بالحجز فوق السعة القصوى لليوم مع توثيق سبب التجاوز في التدقيق.",
    sensitive: true,
    defaultGranted: false,
    prerequisites: ["canCreateAppointments"],
    serverRoutes: ["POST /api/appointments", "PATCH /api/appointments/[id]", "PATCH /api/booking-requests/[id]", "POST /api/planned-visits/[id]/schedule", "POST /api/visits/[id]/next", "PATCH /api/waiting-list/[id]"],
  },

  // 3. الزيارات والانتظار
  {
    key: "canViewVisits",
    classicCapability: "visits.view",
    moduleId: "visits",
    labelAr: "عرض طابور الانتظار والزيارات والجاهزية",
    descriptionAr: "متابعة قائمة اليوم وطابور الصالة، جاهزية الزيارات، وقائمة الانتظار.",
    defaultGranted: true,
    serverRoutes: ["GET /api/visits", "GET /api/visits/readiness", "GET /api/waiting-list"],
  },
  {
    key: "canCreateVisits",
    classicCapability: "visits.create",
    moduleId: "visits",
    labelAr: "تسجيل وصول مريض وفتح زيارة أو انتظار",
    descriptionAr: "إدخال مريض إلى طابور الصالة أو إضافة منتظر لقائمة الانتظار.",
    defaultGranted: true,
    serverRoutes: ["POST /api/visits", "POST /api/waiting-list"],
  },
  {
    key: "canEditVisits",
    classicCapability: "visits.edit",
    moduleId: "visits",
    labelAr: "تحديث حالة الزيارة والنداء وتسليم الاستقبال",
    descriptionAr: "النداء على المريض، نقله للكرسي، إنهاء الزيارة، وحجز الجلسة التالية أو تسليم الاستقبال.",
    defaultGranted: true,
    prerequisites: ["canViewVisits"],
    serverRoutes: ["PATCH /api/visits/[id]", "POST /api/visits/[id]/next", "POST /api/visits/[id]/reception-handoff"],
  },

  // 4. الخطط (الإسقاط المالي المبسط فقط)
  {
    key: "canViewPlans",
    classicCapability: "clinical.plans.view",
    moduleId: "plans",
    labelAr: "عرض الاتفاقات المالية للخطط العلاجية",
    descriptionAr: "عرض الأرصدة والأقساط وحالة الاتفاق المالي للخطة فقط دون البنود أو التفاصيل السريرية.",
    scopeNoteAr: "اتفاقات مالية مبسطة فقط — بلا تفاصيل سريرية",
    defaultGranted: true,
    serverRoutes: ["GET /api/plans"],
  },

  // 5. المختبر
  {
    key: "canViewLabOrders",
    classicCapability: "lab.orders.view",
    moduleId: "lab",
    labelAr: "عرض أوامر المختبر وحالاتها",
    descriptionAr: "متابعة طلبات المختبر وحالاتها دون كشف أسعار أو تكاليف المعامل.",
    scopeNoteAr: "دون أسعار أو تكاليف المختبر",
    defaultGranted: true,
    serverRoutes: ["GET /api/lab"],
  },
  {
    key: "canCreateLabOrders",
    classicCapability: "lab.orders.create",
    moduleId: "lab",
    labelAr: "إنشاء أمر مختبر جديد",
    descriptionAr: "إرسال طلب عمل جديد للمختبر مع تفاصيل اللون والأسنان.",
    defaultGranted: true,
    prerequisites: ["canViewLabOrders"],
    serverRoutes: ["POST /api/lab"],
  },
  {
    key: "canEditLabOrders",
    classicCapability: "lab.orders.edit",
    moduleId: "lab",
    labelAr: "تحديث حالة أمر المختبر",
    descriptionAr: "تحديث مراحل الإرسال والاستلام والتسليم لأمر المختبر.",
    defaultGranted: true,
    prerequisites: ["canViewLabOrders"],
    serverRoutes: ["PATCH /api/lab/[id]"],
  },

  // 6. المالية والفواتير والصندوق
  {
    key: "canViewPatientPayments",
    classicCapability: "finance.patient-ledger.view",
    moduleId: "finance",
    labelAr: "عرض رصيد المريض وكشف حسابه الفردي",
    descriptionAr: "الاطلاع على رصيد مريض محدد، المديونيات، كشف الحساب، وكشف العائلة دون إجماليات العيادة.",
    scopeNoteAr: "رصيد مريض فردي فقط — منفصل عن إجماليات العيادة",
    defaultGranted: true,
    serverRoutes: [
      "GET /api/patients/[id]/ledger",
      "GET /api/patients/[id]?projection=reception-money",
      "GET /api/patients/[id]/treatment-financial-context",
      "GET /api/finance/debts",
      "/print/statement/[id]",
      "/print/family-statement/[id]",
    ],
  },
  {
    key: "canViewInvoices",
    classicCapability: "finance.invoices.view",
    moduleId: "finance",
    labelAr: "عرض الفواتير وطباعتها",
    descriptionAr: "استعراض فواتير المريض المختصرة وطباعة الفاتورة.",
    defaultGranted: true,
    serverRoutes: ["GET /api/invoices", "GET /api/invoices/[id]", "/print/invoice/[id]"],
  },
  {
    key: "canCreateInvoices",
    classicCapability: "finance.invoices.create",
    moduleId: "finance",
    labelAr: "إصدار فاتورة جديدة",
    descriptionAr: "إصدار فاتورة خدمات للمريض ومعاينة الفاتورة السريرية.",
    scopeNoteAr: "فوترة فقط — لا يمنح تحصيلًا أو إلغاءً",
    defaultGranted: true,
    prerequisites: ["canViewInvoices"],
    serverRoutes: ["POST /api/invoices", "POST /api/invoices/clinical-preview"],
  },
  {
    key: "canCancelMistakenInvoices",
    classicCapability: "finance.invoices.edit",
    moduleId: "finance",
    labelAr: "إلغاء فاتورة صادرة بالخطأ",
    descriptionAr: "إلغاء فاتورة مفتوحة صادرة بالخطأ في فترة غير مقفلة دون مدفوعات أو قيود مرتبطة.",
    sensitive: true,
    defaultGranted: false,
    prerequisites: ["canViewInvoices"],
    serverRoutes: ["PATCH /api/invoices/[id] (status=cancelled)"],
  },
  {
    key: "canCollectPayments",
    classicCapability: "finance.payments.collect",
    moduleId: "finance",
    labelAr: "تحصيل مدفوعات المرضى",
    descriptionAr: "قبض دفعة من المريض وإصدار سند قبض وتسوية أقساط الديون.",
    sensitive: true,
    defaultGranted: false,
    serverRoutes: ["POST /api/payments", "POST /api/payments/attempts/retire", "POST /api/patients/[id]/debt-repayments/[arrangementId]/collect"],
  },
  {
    key: "canPrintOwnReceipts",
    classicCapability: "finance.receipts.print-own",
    moduleId: "finance",
    labelAr: "طباعة سندات القبض التي أصدرها الموظف",
    descriptionAr: "فتح وطباعة سندات القبض التي أصدرها الموظف بنفسه فقط وتسجيل طباعتها.",
    scopeNoteAr: "سنداته فقط — سندات بقية الموظفين محجوبة دائمًا",
    defaultGranted: false,
    serverRoutes: ["GET /print/receipt/[id] (own)", "POST /api/print-log (receipt own)"],
  },
  {
    key: "canOperateShift",
    classicCapability: "finance.shifts.operate",
    moduleId: "finance",
    labelAr: "فتح وإقفال وردية الصندوق",
    descriptionAr: "فتح وردية الصندوق وإغلاقها دون عرض كشف إجماليات الدرج أو تقرير الوردية الإداري.",
    scopeNoteAr: "تشغيل الوردية فقط — تقرير Z الإداري محجوب",
    defaultGranted: true,
    serverRoutes: ["POST /api/shifts", "PATCH /api/shifts"],
  },

  // 7. التقارير التشغيلية
  {
    key: "canViewOperationalReports",
    classicCapability: "reports.operational.view",
    moduleId: "reports",
    labelAr: "عرض وطباعة التقارير التشغيلية",
    descriptionAr: "تقارير الزيارات، المواعيد، الكراسي، المتابعة، والإحالات دون أرقام الدخل.",
    scopeNoteAr: "تشغيلية بدون إجماليات دخل أو أرباح",
    defaultGranted: true,
    serverRoutes: ["GET /api/report", "GET /api/reports/saved", "/print/report (operational)"],
  },

  // 8. المخزون والمشتريات
  {
    key: "canViewInventory",
    classicCapability: "inventory.view",
    moduleId: "inventory",
    labelAr: "عرض أصناف المخزون والتنبيهات",
    descriptionAr: "الاطلاع على رصيد المواد السنية وتنبيهات الحد الأدنى (بلا قيمة مالية للمخزون).",
    defaultGranted: false,
    serverRoutes: ["GET /api/inventory", "GET /api/inventory/[id]"],
  },
  {
    key: "canManageInventory",
    classicCapability: "inventory.manage",
    moduleId: "inventory",
    labelAr: "إضافة وتعديل أصناف المخزون",
    descriptionAr: "تعريف بنود مخزون جديدة وتعديل الاسم والوحدة وحد الطلب.",
    defaultGranted: false,
    prerequisites: ["canViewInventory"],
    serverRoutes: ["POST /api/inventory", "PATCH /api/inventory/[id]"],
  },
  {
    key: "canRecordInventoryMovements",
    classicCapability: "inventory.movements",
    moduleId: "inventory",
    labelAr: "تسجيل حركات المخزون واستهلاك المواد",
    descriptionAr: "تسجيل إدخال وصرف المواد وطلبات الشراء المسموحة للاستقبال.",
    defaultGranted: false,
    prerequisites: ["canViewInventory"],
    serverRoutes: ["POST /api/inventory/[id]/movements", "GET/POST /api/inventory/procurement"],
  },

  // 9. الموارد البشرية
  {
    key: "canViewHrDirectory",
    classicCapability: "hr.directory.view",
    moduleId: "hr",
    labelAr: "عرض دليل الطاقم وجداول الدوام",
    descriptionAr: "عرض قائمة الموظفين للإسناد وجداول الدوام دون رواتب أو عقود.",
    defaultGranted: false,
    serverRoutes: ["GET /api/hr/directory", "GET /api/hr/schedules", "GET /api/hr/schedules/[id]"],
  },
  {
    key: "canManageHrAttendance",
    classicCapability: "hr.attendance.manage",
    moduleId: "hr",
    labelAr: "تسجيل الحضور والانصراف والإجازات",
    descriptionAr: "تسجيل بصمة الحضور والانصراف وإدخال طلبات الإجازات وعرضها.",
    defaultGranted: false,
    serverRoutes: ["GET/POST /api/hr/attendance", "GET/POST /api/hr/leaves", "GET /api/hr/leaves/[id]", "GET /api/hr/leaves/balances"],
  },

  // 10. الإعدادات والمساعد الذكي
  {
    key: "canViewSettings",
    classicCapability: "settings.view",
    moduleId: "settings",
    labelAr: "عرض إعدادات العيادة الأساسية",
    descriptionAr: "قراءة إعدادات المركز وساعات العمل (دون صلاحية تعديل الإعدادات).",
    defaultGranted: false,
    serverRoutes: ["GET /api/settings"],
  },
  {
    key: "canUseAiChat",
    classicCapability: "ai.chat.use",
    moduleId: "settings",
    labelAr: "استخدام المساعد الذكي وبوت العيادة",
    descriptionAr: "السماح لموظف الاستقبال باستخدام المساعد الذكي وتأكيد الإجراءات المسموحة لدوره.",
    defaultGranted: false,
    serverRoutes: ["POST /api/ai/chat", "POST /api/ai/confirmation"],
  },
  {
    key: "canUseMessages",
    classicCapability: "messages.use",
    moduleId: "messages",
    labelAr: "استخدام رسائل الطاقم",
    descriptionAr: "المحادثات والرسائل والمرفقات ضمن الوصول المسموح للمريض؛ لا يوسّع نطاق المرضى.",
    defaultGranted: true,
    serverRoutes: ["GET/POST/PATCH/DELETE /api/messages", "GET /api/messages/file/[id]", "GET /api/messages/voice/[id]"],
  },
  {
    key: "canUseTasks",
    classicCapability: "tasks.use",
    moduleId: "hr",
    labelAr: "استخدام المهام",
    descriptionAr: "المهام المسموحة للدور مع حفظ حدود الإسناد والمشاركة القائمة.",
    defaultGranted: true,
    serverRoutes: ["GET/POST /api/tasks", "GET/PATCH /api/tasks/[id]", "POST /api/tasks/[id]/checklist", "POST /api/tasks/[id]/comments", "POST/DELETE /api/tasks/[id]/links", "GET/PATCH /api/tasks/[id]/lab-dispatch", "/print/hr/tasks"],
  },
  {
    key: "canMarkRecall",
    classicCapability: "recall.mark",
    moduleId: "appointments",
    labelAr: "تسجيل نتيجة المتابعة والاستدعاء",
    descriptionAr: "تسجيل التواصل ونتيجة متابعة المريض ضمن صلاحيات العرض المسموحة.",
    defaultGranted: true,
    serverRoutes: ["POST /api/recall"],
  },
  {
    key: "canManageLabAccounting",
    classicCapability: "lab.accounting.manage",
    moduleId: "lab",
    labelAr: "عمليات تسوية أمر المعمل المسموحة للاستقبال",
    descriptionAr: "تسوية أمر المعمل فقط ضمن حدود الدور وإذن تعديل أمر المعمل، دون كشف التكلفة أو صلاحيات مالية إضافية.",
    defaultGranted: true,
    serverRoutes: ["PATCH /api/lab/[id] (update_accounting/post/unpost)", "GET /api/settings?projection=lab-fx"],
  },
  {
    key: "canRecordPlanConsent",
    classicCapability: "plans.consent.record",
    moduleId: "plans",
    labelAr: "تسجيل موافقة المريض على خطة العلاج",
    descriptionAr: "توثيق موافقة المريض على بنود خطة العلاج وقفل الاتفاق، وإضافة البنود المؤهلة إلى المخطط السني بحالة مخططة فقط وجدولة الأقساط الاختيارية؛ يتطلب إذن عرض الخطة وحساب المريض، ولا يمنح صلاحية تغيير التشخيص أو هوية الطبيب أو اعتماد إنجاز علاجي أو توقيع سريري أو اعتماد السيفالومتري.",
    defaultGranted: true,
    serverRoutes: ["POST /api/plans/[id]/consent"],
  },
  {
    key: "canLinkOrthoAgreement",
    classicCapability: "clinical.ortho.agreement.link",
    moduleId: "plans",
    labelAr: "ربط الاتفاق المالي بحالة التقويم",
    descriptionAr: "ربط خطة مالية للمريض نفسه بحالة التقويم فقط، بإذن عرض الخطة وحساب المريض، دون أي تعديل سريري أو مالي آخر.",
    defaultGranted: true,
    serverRoutes: ["PATCH /api/ortho/[id] (planId only)"],
  },
]);

export const RECEPTION_SPEC_MAP: Readonly<Record<ReceptionEditorKey, ReceptionPermissionSpec>> = Object.freeze(
  Object.fromEntries(RECEPTION_PERMISSION_SPECS.map((spec) => [spec.key, spec])) as Record<ReceptionEditorKey, ReceptionPermissionSpec>,
);

export const RECEPTION_PERMISSION_DEFAULTS: Readonly<ReceptionGrants> = Object.freeze(
  Object.fromEntries(RECEPTION_PERMISSION_SPECS.map((spec) => [spec.key, spec.defaultGranted])) as ReceptionGrants,
);

export interface ReceptionMissingPrerequisiteIssue {
  readonly key: ReceptionEditorKey;
  readonly labelAr: string;
  readonly missing: readonly {
    readonly key: ReceptionEditorKey;
    readonly labelAr: string;
  }[];
}

/**
 * يتحقق صراحةً من الاعتماديات — لا يمنح أي صلاحية تلقائيًا في الخفاء،
 * ويرفض التفعيل دون المتطلب المسبق أو سحب متطلب ما زالت صلاحية تابعة له مفعّلة.
 */
export function findMissingReceptionPrerequisites(
  effective: Readonly<ReceptionGrants>,
): ReceptionMissingPrerequisiteIssue[] {
  const issues: ReceptionMissingPrerequisiteIssue[] = [];
  for (const spec of RECEPTION_PERMISSION_SPECS) {
    if (!effective[spec.key] || !spec.prerequisites?.length) continue;
    const missing = spec.prerequisites
      .filter((req) => !effective[req])
      .map((req) => ({
        key: req,
        labelAr: RECEPTION_SPEC_MAP[req].labelAr,
      }));
    if (missing.length > 0) {
      issues.push({
        key: spec.key,
        labelAr: spec.labelAr,
        missing,
      });
    }
  }
  return issues;
}

/**
 * صلاحيات من مرجع Classic تبقى محجوبة عن دور الاستقبال أو بانتظار قرار سياسة المالك.
 */
export const RECEPTION_DEFERRED_OR_BLOCKED_NOTES: readonly {
  readonly classicKey: string;
  readonly titleAr: string;
  readonly statusAr: string;
  readonly reasonAr: string;
}[] = Object.freeze([
  {
    classicKey: "patients.edit (phone)",
    titleAr: "تعديل رقم هاتف المريض والبيانات الإدارية من الاستقبال",
    statusAr: "موقوف افتراضيًا — يتطلب منحًا صريحًا",
    reasonAr: "لا يُمنح تلقائيًا مع إنشاء المريض (`canAddPatient`) ولا مع تعديل الاسم (`canEditPatientName`)؛ يتطلب منح صلاحية `canEditPatient` صراحةً من المالك، بينما يبقى السجل الطبي والتنبيه السريري محجوبين دائمًا.",
  },
  {
    classicKey: "clinical.xrays.view",
    titleAr: "معاينة الصور والأشعة السريرية",
    statusAr: "محجوب عن الاستقبال",
    reasonAr: "الاستقبال يرفع المستندات الخارجية فقط؛ معاينة الصور السريرية وتنزيلها محجوبان على الخادم.",
  },
  {
    classicKey: "finance.receipts.print-all",
    titleAr: "طباعة سندات بقية الموظفين",
    statusAr: "محجوب عن الاستقبال",
    reasonAr: "تبقى سندات الاستقبال محصورة بما أصدره الموظف بنفسه فقط.",
  },
  {
    classicKey: "finance.expenses.* / finance.payments.refund",
    titleAr: "المصروفات والاسترداد وإجمالي الدرج",
    statusAr: "خارج نطاق الاستقبال",
    reasonAr: "الصرف، الرد، تقرير Z للوردية، وتقارير الدخل تبقى محجوبة عن الاستقبال في Mini.",
  },
]);
