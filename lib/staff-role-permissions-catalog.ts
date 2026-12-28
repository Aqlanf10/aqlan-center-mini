/**
 * الخريطة الموحّدة لصلاحيات الطاقم القابلة للتفويض عبر جميع الأدوار الستة في AQLAN Center Mini
 * (مرجع التصميم والأسماء: AQLAN Center Classic — لوحة «المستخدمون والصلاحيات»).
 *
 * القاعدة الصارمة:
 * 1. كل مفتاح هنا مربوط بحراسة خادم حقيقية — لا مفاتيح شكلية.
 * 2. القيم الافتراضية تحفظ صلاحيات الحسابات القائمة بنسبة 100% (لا منح تلقائي ولا سحب صامت).
 * 3. صلاحيات المالك الموثّق محجوزة له وحده ولا يمكن تفويضها.
 * 4. حدود الأمان الثابتة باقية (لا صور سريرية للاستقبال، تعديل الاسم فقط للاستقبال والهاتف مؤجّل،
 *    لا إجماليات دخل أو تقارير مالية للكاشير أو الاستقبال، والمحاسب للقراءة فقط).
 */

import type { Role } from "./roles";
import {
  RECEPTION_MODULES,
  RECEPTION_PERMISSION_SPECS,
  type ReceptionEditorKey,
  type ReceptionModuleId,
} from "./reception-permissions-catalog";

export type ManagedStaffRole = Exclude<Role, "reception">;
export type PermissionActionKind = "view" | "create" | "edit" | "approve" | "cancel" | "print" | "export" | "manage";
export type PermissionOriginState = "inherited" | "explicit_grant" | "explicit_deny";

export type StaffRoleModuleId =
  | ReceptionModuleId
  | "clinical"
  | "audit";

export const ACTION_KIND_LABEL_AR: Readonly<Record<PermissionActionKind, string>> = Object.freeze({
  view: "عرض",
  create: "إنشاء",
  edit: "تعديل",
  approve: "اعتماد",
  cancel: "إلغاء / حذف",
  print: "طباعة",
  export: "تصدير",
  manage: "إدارة",
});

export const ORIGIN_STATE_LABEL_AR: Readonly<Record<PermissionOriginState, string>> = Object.freeze({
  inherited: "موروث من الدور",
  explicit_grant: "ممنوح صراحة",
  explicit_deny: "ممنوع صراحة",
});

export function permissionOriginState(effective: boolean, defaultGranted: boolean): PermissionOriginState {
  if (effective === defaultGranted) return "inherited";
  return effective ? "explicit_grant" : "explicit_deny";
}

export interface StaffRoleModuleMeta {
  readonly id: StaffRoleModuleId;
  readonly titleAr: string;
  readonly subtitleAr: string;
}

export const STAFF_ROLE_MODULES: readonly StaffRoleModuleMeta[] = Object.freeze([
  ...RECEPTION_MODULES.filter((m) => m.id !== "plans"),
  {
    id: "clinical",
    titleAr: "العيادة والخطط والوصفات",
    subtitleAr: "السجل السريري، التوثيق والتوقيع، خطط العلاج، والوصفات الطبية",
  },
  {
    id: "plans",
    titleAr: "الاتفاقات المالية للخطط",
    subtitleAr: "عرض الاتفاقات والأرصدة المالية للخطط دون البنود السريرية",
  },
  {
    id: "audit",
    titleAr: "سجل التدقيق والرقابة",
    subtitleAr: "مراجعة سجل العمليات والتعديلات الحساسة",
  },
]);

export const RECEPTION_ACTION_KINDS: Readonly<Record<ReceptionEditorKey, PermissionActionKind>> = Object.freeze({
  canViewPatients: "view",
  canAddPatient: "create",
  canEditPatient: "edit",
  canEditPatientName: "edit",
  canUploadXrays: "create",
  canViewAppointments: "view",
  canCreateAppointments: "create",
  canEditAppointments: "edit",
  canOverrideCapacity: "manage",
  canViewVisits: "view",
  canCreateVisits: "create",
  canEditVisits: "edit",
  canViewPlans: "view",
  canViewLabOrders: "view",
  canCreateLabOrders: "create",
  canEditLabOrders: "edit",
  canViewPatientPayments: "view",
  canViewInvoices: "view",
  canCreateInvoices: "create",
  canCancelMistakenInvoices: "cancel",
  canCollectPayments: "create",
  canPrintOwnReceipts: "print",
  canOperateShift: "manage",
  canViewOperationalReports: "view",
  canViewInventory: "view",
  canManageInventory: "manage",
  canRecordInventoryMovements: "create",
  canViewHrDirectory: "view",
  canManageHrAttendance: "edit",
  canViewSettings: "view",
  canUseAiChat: "manage",
  canUseMessages: "manage",
  canUseTasks: "manage",
  canMarkRecall: "edit",
  canManageLabAccounting: "manage",
  canRecordPlanConsent: "approve",
  canLinkOrthoAgreement: "edit",
});

export interface RolePermissionSpec {
  readonly key: string;
  readonly classicCapability: string;
  readonly moduleId: StaffRoleModuleId;
  readonly actionKind: PermissionActionKind;
  readonly labelAr: string;
  readonly descriptionAr: string;
  readonly scopeNoteAr?: string;
  readonly sensitive?: boolean;
  readonly prerequisites?: readonly string[];
  readonly defaultGranted: boolean;
  readonly serverRoutes: readonly string[];
}

export const DOCTOR_EXTRA_PERMISSION_SPECS: readonly RolePermissionSpec[] = Object.freeze([
  // 1. المرضى
  {
    key: "canViewAllPatients",
    classicCapability: "patients.view (scope=all)",
    moduleId: "patients",
    actionKind: "view",
    labelAr: "عرض جميع ملفات مرضى المركز (بدل مرضاه فقط)",
    descriptionAr: "توسيع نطاق قراءة ملفات المرضى ليشمل جميع مرضى العيادة دون منح تعديل لغير مرضاه.",
    scopeNoteAr: "نطاق القراءة فقط — التعديل يبقى لمرضاه",
    sensitive: true,
    defaultGranted: false,
    serverRoutes: ["GET /api/patients", "GET /api/patients/[id]"],
  },
  {
    key: "canEditPatient",
    classicCapability: "patients.edit",
    moduleId: "patients",
    actionKind: "edit",
    labelAr: "تعديل بيانات مرضاه الإدارية",
    descriptionAr: "السماح للطبيب بتعديل البيانات الأساسية لمرضاه المرتبطين به.",
    defaultGranted: true,
    serverRoutes: ["PATCH /api/patients/[id]"],
  },
  // 2. المواعيد
  {
    key: "canCreateAppointments",
    classicCapability: "appointments.create",
    moduleId: "appointments",
    actionKind: "create",
    labelAr: "حجز موعد جديد للمريض",
    descriptionAr: "إنشاء موعد جديد أو جدولة زيارة مخططة من شاشة الطبيب أو المريض.",
    defaultGranted: true,
    serverRoutes: ["POST /api/appointments", "POST /api/planned-visits/[id]/schedule"],
  },
  {
    key: "canEditAppointments",
    classicCapability: "appointments.edit",
    moduleId: "appointments",
    actionKind: "edit",
    labelAr: "تعديل أو إعادة جدولة مواعيده",
    descriptionAr: "تحديث حالة أو توقيت المواعيد ضمن نطاق الطبيب.",
    defaultGranted: true,
    serverRoutes: ["PATCH /api/appointments/[id]", "POST /api/planned-visits/[id]/rebook"],
  },
  // 3. الزيارات
  {
    key: "canViewVisits",
    classicCapability: "visits.view",
    moduleId: "visits",
    actionKind: "view",
    labelAr: "عرض الزيارات وجاهزية الكراسي",
    descriptionAr: "استعراض زيارات اليوم وجاهزية الكراسي.",
    defaultGranted: true,
    serverRoutes: ["GET /api/visits", "GET /api/visits/readiness"],
  },
  {
    key: "canEditVisits",
    classicCapability: "visits.edit",
    moduleId: "visits",
    actionKind: "edit",
    labelAr: "تحديث حالة الزيارة وجدولة الجلسة التالية",
    descriptionAr: "تعديل حالة الزيارة أو جدولة الجلسة القادمة.",
    defaultGranted: true,
    prerequisites: ["canViewVisits"],
    serverRoutes: ["PATCH /api/visits/[id]", "POST /api/visits/[id]/next"],
  },
  // 4. العيادة والخطط والوصفات
  {
    key: "canDocumentClinicalVisit",
    classicCapability: "clinical.record.edit",
    moduleId: "clinical",
    actionKind: "edit",
    labelAr: "توثيق الزيارة السريرية والمخطط والتشخيص",
    descriptionAr: "حفظ التوثيق السريري والتشخيص والمخطط السني وعلاج الجذور وتوقيع الزيارة.",
    defaultGranted: true,
    serverRoutes: ["POST /api/visits/[id]/clinical", "POST /api/patients/[id]/chart", "POST /api/patients/[id]/diagnoses", "POST /api/patients/[id]/endo"],
  },
  {
    key: "canViewPlans",
    classicCapability: "clinical.plans.view",
    moduleId: "clinical",
    actionKind: "view",
    labelAr: "عرض وطباعة خطط العلاج",
    descriptionAr: "استعراض خطط العلاج لمرضاه وطباعة الخطة للمريض.",
    defaultGranted: true,
    serverRoutes: ["GET /api/plans", "/print/plan/[id]"],
  },
  {
    key: "canEditPlans",
    classicCapability: "clinical.plans.edit",
    moduleId: "clinical",
    actionKind: "edit",
    labelAr: "إنشاء وتعديل خطط العلاج وبنودها",
    descriptionAr: "إضافة خطة علاج وتعديل بنودها لمرضاه.",
    defaultGranted: true,
    prerequisites: ["canViewPlans"],
    serverRoutes: ["POST /api/plans", "POST/PATCH/DELETE /api/plans/[id]/items"],
  },
  {
    key: "canViewPrescriptions",
    classicCapability: "clinical.prescriptions.view",
    moduleId: "clinical",
    actionKind: "print",
    labelAr: "عرض وطباعة الوصفات الطبية",
    descriptionAr: "الاطلاع على الوصفات الطبية المحفوظة وطباعتها.",
    defaultGranted: true,
    serverRoutes: ["GET /api/patients/[id]/prescriptions", "/print/prescription/[id]"],
  },
  {
    key: "canWritePrescriptions",
    classicCapability: "clinical.prescriptions.create",
    moduleId: "clinical",
    actionKind: "create",
    labelAr: "إصدار وإلغاء الوصفات الطبية",
    descriptionAr: "كتابة وصفة طبية جديدة أو إبطال وصفة قائمة لمرضاه.",
    defaultGranted: true,
    prerequisites: ["canViewPrescriptions"],
    serverRoutes: ["POST /api/prescriptions", "POST /api/prescriptions/[id]/void"],
  },
  {
    key: "canManageRadiologyRequests",
    classicCapability: "clinical.radiology.create",
    moduleId: "clinical",
    actionKind: "create",
    labelAr: "إصدار طلبات الأشعة التشخيصية",
    descriptionAr: "إصدار طلب أشعة خارجي للمريض (يشترط ربط الحساب بجهة طبيب).",
    defaultGranted: true,
    serverRoutes: ["POST /api/patients/[id]/radiology"],
  },
  // 5. المختبر
  {
    key: "canViewLabOrders",
    classicCapability: "lab.orders.view",
    moduleId: "lab",
    actionKind: "view",
    labelAr: "عرض وطباعة أوامر المختبر",
    descriptionAr: "متابعة طلبات المختبر وطباعة أمر المختبر ضمن نطاقه.",
    defaultGranted: true,
    serverRoutes: ["GET /api/lab", "/print/lab/[id]"],
  },
  {
    key: "canCreateLabOrders",
    classicCapability: "lab.orders.create",
    moduleId: "lab",
    actionKind: "create",
    labelAr: "إنشاء أمر مختبر جديد",
    descriptionAr: "إرسال طلب عمل جديد للمختبر لمرضاه.",
    defaultGranted: true,
    prerequisites: ["canViewLabOrders"],
    serverRoutes: ["POST /api/lab"],
  },
  {
    key: "canEditLabOrders",
    classicCapability: "lab.orders.edit",
    moduleId: "lab",
    actionKind: "edit",
    labelAr: "تحديث حالة أمر المختبر",
    descriptionAr: "تعديل مراحل الإرسال والاستلام والتسليم لأمر المختبر.",
    defaultGranted: true,
    prerequisites: ["canViewLabOrders"],
    serverRoutes: ["PATCH /api/lab/[id]"],
  },
  // 6. المخزون
  {
    key: "canViewInventory",
    classicCapability: "inventory.view",
    moduleId: "inventory",
    actionKind: "view",
    labelAr: "عرض أصناف المخزون",
    descriptionAr: "الاطلاع على أرصدة المواد دون القيمة المالية.",
    defaultGranted: true,
    serverRoutes: ["GET /api/inventory", "GET /api/inventory/[id]"],
  },
  {
    key: "canRecordInventoryMovements",
    classicCapability: "inventory.movements",
    moduleId: "inventory",
    actionKind: "create",
    labelAr: "تسجيل استهلاك المواد",
    descriptionAr: "تسجيل صرف واستهلاك المواد على البنود القائمة.",
    defaultGranted: true,
    prerequisites: ["canViewInventory"],
    serverRoutes: ["POST /api/inventory/[id]/movements"],
  },
  // 7. الإعدادات والمساعد
  {
    key: "canViewSettings",
    classicCapability: "settings.view",
    moduleId: "settings",
    actionKind: "view",
    labelAr: "عرض إعدادات العيادة الأساسية",
    descriptionAr: "قراءة ساعات العمل وإعدادات المركز العامة.",
    defaultGranted: true,
    serverRoutes: ["GET /api/settings"],
  },
  {
    key: "canUseAiChat",
    classicCapability: "ai.chat.use",
    moduleId: "settings",
    actionKind: "manage",
    labelAr: "استخدام المساعد الذكي وبوت العيادة",
    descriptionAr: "الوصول إلى المساعد الذكي ضمن صلاحيات دور الطبيب.",
    defaultGranted: true,
    serverRoutes: ["POST /api/ai/chat", "POST /api/ai/confirmation"],
  },
  { key: "canViewPatients", classicCapability: "patients.view", moduleId: "patients", actionKind: "view", labelAr: "عرض ملفات المرضى المسموحين للطبيب", descriptionAr: "القراءة ضمن نطاق الطبيب، ومنح عرض جميع المرضى مستقل.", defaultGranted: true, serverRoutes: ["GET /api/patients", "GET /api/patients/[id]"] },
  { key: "canViewAppointments", classicCapability: "appointments.view", moduleId: "appointments", actionKind: "view", labelAr: "عرض مواعيد الطبيب", descriptionAr: "عرض المواعيد ضمن نطاق الطبيب دون توسيعه.", defaultGranted: true, serverRoutes: ["GET /api/appointments"] },
  { key: "canViewAllAppointments", classicCapability: "appointments.view (scope=all)", moduleId: "appointments", actionKind: "view", labelAr: "عرض مواعيد جميع الأطباء", descriptionAr: "توسيع نطاق القراءة فقط دون منح تعديل مواعيد الآخرين.", sensitive: true, defaultGranted: false, serverRoutes: ["GET /api/appointments"] },
  { key: "canCreateVisits", classicCapability: "visits.create", moduleId: "visits", actionKind: "create", labelAr: "فتح زيارة ضمن نطاق الطبيب", descriptionAr: "فتح زيارة لمريض مسموح للطبيب دون تجاوز حدود النطاق السريري.", defaultGranted: true, serverRoutes: ["POST /api/visits"] },
  { key: "canViewXrays", classicCapability: "patients.documents.view", moduleId: "clinical", actionKind: "view", labelAr: "عرض الصور والأشعة السريرية", descriptionAr: "عرض مستندات المرضى والأشعة وملفات السيفالومتري ضمن نطاق الحساب السريري.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/documents/[id]", "GET /api/ceph/[id]", "/print/ceph/[id]"] },
  { key: "canUploadXrays", classicCapability: "patients.documents.upload", moduleId: "clinical", actionKind: "edit", labelAr: "رفع وتعديل الصور والأشعة السريرية", descriptionAr: "إدارة المستندات والسيفالومتري ضمن نطاق الحساب دون تجاوز الاعتماد أو الحذف المحجوز.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/patients/[id]/documents", "POST /api/ceph", "PATCH/DELETE /api/ceph/[id]"] },
  { key: "canUseMessages", classicCapability: "messages.use", moduleId: "messages", actionKind: "manage", labelAr: "استخدام رسائل الطاقم", descriptionAr: "المحادثات والرسائل والمرفقات ضمن النطاق المسموح.", defaultGranted: true, serverRoutes: ["GET/POST/PATCH/DELETE /api/messages", "GET /api/messages/file/[id]", "GET /api/messages/voice/[id]"] },
  { key: "canUseTasks", classicCapability: "tasks.use", moduleId: "hr", actionKind: "manage", labelAr: "استخدام المهام", descriptionAr: "المهام ضمن حدود الإسناد والمشاركة القائمة.", defaultGranted: true, serverRoutes: ["GET/POST /api/tasks", "GET/PATCH /api/tasks/[id]", "POST /api/tasks/[id]/checklist", "POST /api/tasks/[id]/comments", "POST/DELETE /api/tasks/[id]/links", "GET/PATCH /api/tasks/[id]/lab-dispatch", "/print/hr/tasks"] },
  { key: "canManageOrthoCases", classicCapability: "clinical.ortho.cases.manage", moduleId: "clinical", actionKind: "manage", labelAr: "إدارة حالات التقويم", descriptionAr: "إنشاء حالات التقويم وخط الأساس وتحديث المرحلة والمثبت والإغلاق ضمن نطاق الطبيب، مع بقاء قيود الصيانة والاعتماد.", defaultGranted: true, serverRoutes: ["POST /api/ortho", "POST /api/ortho/baseline", "PATCH /api/ortho/[id]"] },
  { key: "canRecordOrthoAdjustment", classicCapability: "clinical.ortho.adjustments.record", moduleId: "clinical", actionKind: "edit", labelAr: "تسجيل جلسات شد التقويم", descriptionAr: "تسجيل الشد ومسودته ضمن النطاق السريري وقيود الطبيب اليومية.", defaultGranted: true, serverRoutes: ["POST /api/ortho/[id]", "POST /api/ortho/[id]/adjustments/draft", "POST /api/visits/[id]/clinical"] },
  { key: "canSetLabOrderCost", classicCapability: "lab.orders.cost.set", moduleId: "lab", actionKind: "edit", labelAr: "إدخال تكلفة أمر المعمل عند الإنشاء", descriptionAr: "إدخال مبلغ وعملة تكلفة أمر جديد ضمن نطاق الطبيب وإذن إنشاء الأمر فقط، دون منح ترحيل محاسبي أو تجاوز ضوابط الأسعار.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/lab (explicit cost/currency)"] },
]);

export const ASSISTANT_PERMISSION_SPECS: readonly RolePermissionSpec[] = Object.freeze([
  {
    key: "canViewPatients",
    classicCapability: "patients.view (today)",
    moduleId: "patients",
    actionKind: "view",
    labelAr: "عرض مرضى زيارات اليوم فقط",
    descriptionAr: "قراءة بطاقة مرضى زيارات اليوم ضمن النطاق الثابت للمساعد السريري.",
    scopeNoteAr: "مرضى زيارات اليوم فقط",
    defaultGranted: true,
    serverRoutes: ["GET /api/patients/[id]"],
  },
  {
    key: "canViewVisits",
    classicCapability: "visits.view",
    moduleId: "visits",
    actionKind: "view",
    labelAr: "عرض طابور وزيارات اليوم",
    descriptionAr: "استعراض زيارات اليوم وجاهزية الكراسي.",
    defaultGranted: true,
    serverRoutes: ["GET /api/visits", "GET /api/visits/readiness", "GET /api/visits/[id]"],
  },
  {
    key: "canViewClinicalRecord",
    classicCapability: "clinical.record.view (today)",
    moduleId: "clinical",
    actionKind: "view",
    labelAr: "عرض التوثيق السريري لزيارة اليوم",
    descriptionAr: "قراءة ملاحظات وتفاصيل الزيارة السريرية الجارية لإكمالها.",
    defaultGranted: true,
    serverRoutes: ["GET /api/visits/[id]/clinical"],
  },
  {
    key: "canDocumentClinicalVisit",
    classicCapability: "clinical.record.edit (today)",
    moduleId: "clinical",
    actionKind: "edit",
    labelAr: "إكمال توثيق زيارة اليوم وتوقيعها",
    descriptionAr: "تحديث ملاحظات زيارة اليوم وإنهائها باسم المساعد دون تغيير الطبيب أو الأسعار.",
    defaultGranted: true,
    prerequisites: ["canViewClinicalRecord"],
    serverRoutes: ["POST /api/visits/[id]/clinical"],
  },
  {
    key: "canViewVisitFinancialContext",
    classicCapability: "finance.patient_balance.view (visit)",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض السياق المالي للزيارة فقط",
    descriptionAr: "عرض حالة الفوترة المختصرة للزيارة الجارية دون أي كشف حساب أو تقارير.",
    scopeNoteAr: "زيارة اليوم فقط — لا مالية أو تقارير",
    defaultGranted: true,
    serverRoutes: ["GET /api/visits/[id]/financial-context"],
  },
]);

export const CASHIER_EXTRA_PERMISSION_SPECS: readonly RolePermissionSpec[] = Object.freeze([
  {
    key: "canViewInvoices",
    classicCapability: "finance.invoices.view",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض الفواتير وطباعتها",
    descriptionAr: "استعراض الفواتير للتحصيل وطباعة نسخة الفاتورة.",
    defaultGranted: true,
    serverRoutes: ["GET /api/invoices", "GET /api/invoices/[id]", "/print/invoice/[id]"],
  },
  {
    key: "canViewExpenses",
    classicCapability: "finance.expenses.view",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض سندات الصرف والمرفقات وطباعتها",
    descriptionAr: "مراجعة سندات الصرف المسجلة وطباعة السند.",
    defaultGranted: true,
    serverRoutes: ["GET /api/expenses", "GET /api/expense-attachments/[id]", "/print/voucher/[id]"],
  },
  {
    key: "canPrintOwnReceipts",
    classicCapability: "finance.receipts.print_own",
    moduleId: "finance",
    actionKind: "print",
    labelAr: "طباعة سندات القبض التي أصدرها الكاشير نفسه",
    descriptionAr: "فتح وطباعة سندات القبض الصادرة بحسابه فقط.",
    scopeNoteAr: "سنداته فقط — سندات غيره محجوبة",
    defaultGranted: true,
    serverRoutes: ["GET /print/receipt/[id] (own)"],
  },
]);

export const ACCOUNTANT_EXTRA_PERMISSION_SPECS: readonly RolePermissionSpec[] = Object.freeze([
  {
    key: "canViewInvoices",
    classicCapability: "finance.invoices.view",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض الفواتير وطباعتها (قراءة فقط)",
    descriptionAr: "استعراض الفواتير وطباعتها لأغراض المراجعة المحاسبية.",
    defaultGranted: true,
    serverRoutes: ["GET /api/invoices", "GET /api/invoices/[id]", "/print/invoice/[id]"],
  },
  {
    key: "canViewExpenses",
    classicCapability: "finance.expenses.view",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض المصروفات وسندات الصرف وطباعتها",
    descriptionAr: "مراجعة سندات الصرف والمرفقات وطباعة سند الصرف.",
    defaultGranted: true,
    serverRoutes: ["GET /api/expenses", "GET /api/expense-attachments/[id]", "/print/voucher/[id]"],
  },
  {
    key: "canViewClinicFinance",
    classicCapability: "finance.clinic_totals.view",
    moduleId: "finance",
    actionKind: "view",
    labelAr: "عرض اليومية والمدفوعات والورديات (قراءة فقط)",
    descriptionAr: "الاطلاع على سجل المدفوعات والورديات ودفتر اليومية المحاسبي.",
    sensitive: true,
    defaultGranted: true,
    serverRoutes: ["GET /api/payments", "GET /api/shifts", "GET /api/accounting"],
  },
  {
    key: "canPrintAllReceipts",
    classicCapability: "finance.receipts.print_all",
    moduleId: "finance",
    actionKind: "print",
    labelAr: "طباعة سندات القبض وملخصات الورديات",
    descriptionAr: "طباعة سندات القبض وملخصات الورديات للمطابقة والمراجعة.",
    defaultGranted: true,
    serverRoutes: ["GET /print/receipt/[id]", "GET /print/shift/[id]"],
  },
]);

export const ADMIN_DELEGABLE_PERMISSION_SPECS: readonly RolePermissionSpec[] = Object.freeze([
  // المرضى والتصدير
  { key: "canViewPatients", classicCapability: "patients.view", moduleId: "patients", actionKind: "view", labelAr: "عرض ملفات المرضى", descriptionAr: "الوصول إلى قائمة المرضى والبحث وبطاقة المريض.", defaultGranted: true, serverRoutes: ["GET /api/patients", "GET /api/patients/[id]", "/print/patient-card/[id]"] },
  { key: "canAddPatient", classicCapability: "patients.create", moduleId: "patients", actionKind: "create", labelAr: "إضافة مريض جديد", descriptionAr: "فتح ملف مريض جديد.", defaultGranted: true, serverRoutes: ["POST /api/patients"] },
  { key: "canEditPatient", classicCapability: "patients.edit", moduleId: "patients", actionKind: "edit", labelAr: "تعديل بيانات المريض", descriptionAr: "تعديل البيانات الإدارية للمريض.", defaultGranted: true, prerequisites: ["canViewPatients"], serverRoutes: ["PATCH /api/patients/[id]"] },
  { key: "canDeletePatient", classicCapability: "patients.archive", moduleId: "patients", actionKind: "cancel", labelAr: "حذف أو دمج ملف مريض", descriptionAr: "عملية حساسة لأرشفة أو دمج ملفات المرضى.", sensitive: true, defaultGranted: true, prerequisites: ["canViewPatients"], serverRoutes: ["DELETE /api/patients/[id]", "POST /api/patients/[id]/merge"] },
  { key: "canExportData", classicCapability: "patients.export", moduleId: "patients", actionKind: "export", labelAr: "تصدير جداول البيانات (CSV)", descriptionAr: "تصدير بيانات المرضى والمواعيد والزيارات والمالية.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/export"] },

  // المواعيد
  { key: "canViewAppointments", classicCapability: "appointments.view", moduleId: "appointments", actionKind: "view", labelAr: "عرض جدول المواعيد", descriptionAr: "استعراض المواعيد والتوفر وطلبات الحجز.", defaultGranted: true, serverRoutes: ["GET /api/appointments", "GET /api/appointments/availability"] },
  { key: "canCreateAppointments", classicCapability: "appointments.create", moduleId: "appointments", actionKind: "create", labelAr: "حجز موعد جديد", descriptionAr: "إنشاء موعد أو جدولة زيارة مخططة.", defaultGranted: true, serverRoutes: ["POST /api/appointments", "POST /api/planned-visits/[id]/schedule"] },
  { key: "canEditAppointments", classicCapability: "appointments.edit", moduleId: "appointments", actionKind: "edit", labelAr: "تعديل وإعادة جدولة المواعيد", descriptionAr: "تعديل المواعيد وطلبات الحجز.", defaultGranted: true, prerequisites: ["canViewAppointments"], serverRoutes: ["PATCH /api/appointments/[id]", "POST /api/planned-visits/[id]/rebook"] },
  { key: "canCancelAppointments", classicCapability: "appointments.cancel", moduleId: "appointments", actionKind: "cancel", labelAr: "حذف وإلغاء الموعد نهائيًا", descriptionAr: "حذف موعد من جدول العيادة.", sensitive: true, defaultGranted: true, prerequisites: ["canViewAppointments"], serverRoutes: ["DELETE /api/appointments/[id]"] },
  { key: "canExportAppointments", classicCapability: "appointments.export", moduleId: "appointments", actionKind: "export", labelAr: "تصدير جدول المواعيد (CSV)", descriptionAr: "تنزيل ملف CSV مستقل لجدول المواعيد.", sensitive: true, defaultGranted: true, prerequisites: ["canViewAppointments"], serverRoutes: ["GET /api/export?table=appointments"] },

  // الزيارات
  { key: "canViewVisits", classicCapability: "visits.view", moduleId: "visits", actionKind: "view", labelAr: "عرض الزيارات والصالة", descriptionAr: "متابعة الزيارات وقائمة الانتظار.", defaultGranted: true, serverRoutes: ["GET /api/visits", "GET /api/visits/readiness", "GET /api/waiting-list"] },
  { key: "canCreateVisits", classicCapability: "visits.create", moduleId: "visits", actionKind: "create", labelAr: "تسجيل وصول وفتح زيارة", descriptionAr: "إضافة مريض إلى الصالة.", defaultGranted: true, serverRoutes: ["POST /api/visits", "POST /api/waiting-list"] },
  { key: "canEditVisits", classicCapability: "visits.edit", moduleId: "visits", actionKind: "edit", labelAr: "تحديث حالة الزيارة", descriptionAr: "تحديث حالة الزيارة والتسليم.", defaultGranted: true, prerequisites: ["canViewVisits"], serverRoutes: ["PATCH /api/visits/[id]", "POST /api/visits/[id]/next"] },
  { key: "canDeleteVisits", classicCapability: "visits.delete", moduleId: "visits", actionKind: "cancel", labelAr: "حذف سجل زيارة", descriptionAr: "حذف زيارة خاطئة أو ملغاة.", sensitive: true, defaultGranted: true, prerequisites: ["canViewVisits"], serverRoutes: ["DELETE /api/visits/[id]"] },
  { key: "canExportVisits", classicCapability: "visits.export", moduleId: "visits", actionKind: "export", labelAr: "تصدير سجل الزيارات (CSV)", descriptionAr: "تنزيل ملف CSV مستقل لسجل الزيارات.", sensitive: true, defaultGranted: true, prerequisites: ["canViewVisits"], serverRoutes: ["GET /api/export?table=visits"] },

  // العيادة
  { key: "canViewPlans", classicCapability: "clinical.plans.view", moduleId: "clinical", actionKind: "view", labelAr: "عرض خطط العلاج", descriptionAr: "استعراض خطط العلاج وطباعتها.", defaultGranted: true, serverRoutes: ["GET /api/plans", "/print/plan/[id]"] },
  { key: "canEditPlans", classicCapability: "clinical.plans.edit", moduleId: "clinical", actionKind: "edit", labelAr: "تعديل خطط العلاج", descriptionAr: "إنشاء وتعديل خطط العلاج وبنودها.", defaultGranted: true, prerequisites: ["canViewPlans"], serverRoutes: ["POST /api/plans", "POST/PATCH/DELETE /api/plans/[id]/items"] },
  { key: "canViewPrescriptions", classicCapability: "clinical.prescriptions.view", moduleId: "clinical", actionKind: "print", labelAr: "عرض وطباعة الوصفات", descriptionAr: "قراءة وطباعة الوصفات الطبية.", defaultGranted: true, serverRoutes: ["GET /api/patients/[id]/prescriptions", "/print/prescription/[id]"] },
  { key: "canWritePrescriptions", classicCapability: "clinical.prescriptions.create", moduleId: "clinical", actionKind: "create", labelAr: "إصدار وإلغاء الوصفات", descriptionAr: "كتابة أو إبطال وصفة طبية.", defaultGranted: true, prerequisites: ["canViewPrescriptions"], serverRoutes: ["POST /api/prescriptions", "POST /api/prescriptions/[id]/void"] },
  { key: "canManageRadiologyRequests", classicCapability: "clinical.radiology.create", moduleId: "clinical", actionKind: "create", labelAr: "إصدار طلبات الأشعة التشخيصية", descriptionAr: "إصدار طلب أشعة للمريض عند وجود هوية طبيب مرتبطة بالحساب.", defaultGranted: true, serverRoutes: ["POST /api/patients/[id]/radiology"] },

  // المختبر
  { key: "canViewLabOrders", classicCapability: "lab.orders.view", moduleId: "lab", actionKind: "view", labelAr: "عرض أوامر المختبر", descriptionAr: "متابعة أوامر المختبر وطباعتها.", defaultGranted: true, serverRoutes: ["GET /api/lab", "/print/lab/[id]"] },
  { key: "canCreateLabOrders", classicCapability: "lab.orders.create", moduleId: "lab", actionKind: "create", labelAr: "إنشاء أمر مختبر", descriptionAr: "إرسال طلب مختبر جديد.", defaultGranted: true, prerequisites: ["canViewLabOrders"], serverRoutes: ["POST /api/lab"] },
  { key: "canEditLabOrders", classicCapability: "lab.orders.edit", moduleId: "lab", actionKind: "edit", labelAr: "تعديل حالة أمر المختبر", descriptionAr: "تحديث مراحل التنفيذ والتسليم.", defaultGranted: true, prerequisites: ["canViewLabOrders"], serverRoutes: ["PATCH /api/lab/[id]"] },
  { key: "canCancelLabOrders", classicCapability: "lab.orders.cancel", moduleId: "lab", actionKind: "cancel", labelAr: "إلغاء وحذف أمر مختبر", descriptionAr: "حذف أو إلغاء أمر مختبر.", sensitive: true, defaultGranted: true, prerequisites: ["canViewLabOrders"], serverRoutes: ["DELETE /api/lab/[id]"] },
  { key: "canManageLabPricing", classicCapability: "lab.pricing.edit", moduleId: "lab", actionKind: "manage", labelAr: "إدارة قواعد أسعار المختبر", descriptionAr: "إضافة وتعديل وحذف قواعد الأسعار. لا يتحكم هذا الإذن بدليل المعامل أو الخدمات.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/lab/pricing", "PUT/DELETE /api/lab/pricing/[id]"] },
  { key: "canManageLabDirectory", classicCapability: "lab.directory.manage", moduleId: "lab", actionKind: "manage", labelAr: "إدارة دليل المعامل المتعاقدة", descriptionAr: "إنشاء وتعديل وتعطيل جهات المعامل الخارجية في دليل المختبرات والجهات.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/laboratories", "PATCH/DELETE /api/laboratories/[id]", "POST /api/parties (kind=lab)", "PATCH /api/parties/[id] (kind=lab)"] },
  { key: "canManageLabServices", classicCapability: "lab.services.manage", moduleId: "lab", actionKind: "manage", labelAr: "إدارة دليل خدمات المختبر", descriptionAr: "إضافة وتعديل وتعطيل خدمات المختبر وبذر الدليل القياسي.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/lab/services", "PATCH/DELETE /api/lab/services/[id]"] },

  // المالية
  { key: "canViewPatientPayments", classicCapability: "finance.patient_balance.view", moduleId: "finance", actionKind: "view", labelAr: "عرض أرصدة وكشوف المرضى", descriptionAr: "عرض كشف حساب المريض والعائلة.", defaultGranted: true, serverRoutes: ["GET /api/patients/[id]/ledger", "/print/statement/[id]"] },
  { key: "canViewInvoices", classicCapability: "finance.invoices.view", moduleId: "finance", actionKind: "view", labelAr: "عرض الفواتير وطباعتها", descriptionAr: "استعراض وطباعة الفواتير.", defaultGranted: true, serverRoutes: ["GET /api/invoices", "GET /api/invoices/[id]", "/print/invoice/[id]"] },
  { key: "canCreateInvoices", classicCapability: "finance.invoices.create", moduleId: "finance", actionKind: "create", labelAr: "إصدار فواتير جديدة", descriptionAr: "إنشاء فاتورة جديدة.", defaultGranted: true, prerequisites: ["canViewInvoices"], serverRoutes: ["POST /api/invoices"] },
  { key: "canCorrectInvoices", classicCapability: "finance.invoices.edit", moduleId: "finance", actionKind: "edit", labelAr: "تصحيح الفواتير الصادرة", descriptionAr: "فتح مسار تصحيح الفاتورة الصادرة وإصدار قيد التصحيح (منفصل عن إلغاء فاتورة خاطئة).", sensitive: true, defaultGranted: true, prerequisites: ["canViewInvoices"], serverRoutes: ["GET/POST /api/invoices/[id]/correct"] },
  { key: "canCollectPayments", classicCapability: "finance.payments.collect", moduleId: "finance", actionKind: "create", labelAr: "تحصيل مدفوعات المرضى", descriptionAr: "تسجيل قبض دفعات المرضى.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/payments"] },
  { key: "canRefundPayments", classicCapability: "finance.payments.refund", moduleId: "finance", actionKind: "cancel", labelAr: "رد دفعة أو تصحيح سند قبض", descriptionAr: "إصدار سند رد مبلغ أو تصحيح سند قبض.", sensitive: true, defaultGranted: true, prerequisites: ["canCollectPayments"], serverRoutes: ["POST /api/payments/[id]/correct"] },
  { key: "canViewExpenses", classicCapability: "finance.expenses.view", moduleId: "finance", actionKind: "view", labelAr: "عرض سندات الصرف والمصروفات", descriptionAr: "الاطلاع على المصروفات وطباعة سند الصرف.", defaultGranted: true, serverRoutes: ["GET /api/expenses", "/print/voucher/[id]"] },
  { key: "canCreateExpenses", classicCapability: "finance.expenses.create", moduleId: "finance", actionKind: "create", labelAr: "إصدار سند صرف", descriptionAr: "تسجيل مصروف تشغيلي جديد.", sensitive: true, defaultGranted: true, prerequisites: ["canViewExpenses"], serverRoutes: ["POST /api/expenses"] },
  { key: "canOperateShift", classicCapability: "finance.shifts.operate", moduleId: "finance", actionKind: "manage", labelAr: "تشغيل ورديات الصندوق", descriptionAr: "فتح وإقفال وردية الصندوق.", defaultGranted: true, serverRoutes: ["POST /api/shifts", "PATCH /api/shifts"] },
  { key: "canViewClinicFinance", classicCapability: "finance.clinic_totals.view", moduleId: "finance", actionKind: "view", labelAr: "عرض إجماليات العيادة واليومية والمطابقة", descriptionAr: "الوصول إلى اليومية المحاسبية والتقرير المالي والمطابقة.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/accounting", "GET /api/finance/report", "GET /api/finance/reconciliation"] },
  { key: "canViewCommissions", classicCapability: "finance.commissions.view_all", moduleId: "finance", actionKind: "view", labelAr: "عرض عمولات جميع الأطباء وكشوفها", descriptionAr: "الاطلاع على عمولات الأطباء وطباعة الكشوف.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/finance/commissions", "/print/commission-statement/[id]"] },
  { key: "canManageSupplierFinance", classicCapability: "finance.suppliers.manage", moduleId: "finance", actionKind: "manage", labelAr: "إدارة مالية الموردين والمرتجعات والمقدمات", descriptionAr: "ترحيل وإلغاء فواتير الموردين والمرتجعات الجزئية والدفعات المقدمة والأرصدة الافتتاحية.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/inventory/suppliers/finance"] },

  // التقارير
  { key: "canViewOperationalReports", classicCapability: "reports.operational.view", moduleId: "reports", actionKind: "view", labelAr: "عرض التقارير التشغيلية", descriptionAr: "تقارير المواعيد والزيارات والكراسي.", defaultGranted: true, serverRoutes: ["GET /api/report", "GET /api/reports/saved"] },
  { key: "canViewFinancialReports", classicCapability: "reports.financial.view", moduleId: "reports", actionKind: "view", labelAr: "عرض التقارير المالية وتقرير اليومية", descriptionAr: "تقارير الدخل والأرباح وتقرير العيادة اليومي.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/reports", "GET /api/reports/daily-clinic", "/print/report"] },
  { key: "canExportReports", classicCapability: "reports.export", moduleId: "reports", actionKind: "export", labelAr: "تصدير التقارير والجداول الشاملة", descriptionAr: "تنزيل ملفات التصدير المجمّعة.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/export"] },
  { key: "canManageSharedReportTemplates", classicCapability: "reports.shared_templates.manage", moduleId: "reports", actionKind: "manage", labelAr: "مشاركة وإدارة قوالب التقارير المشتركة", descriptionAr: "إنشاء وتعديل وحذف القوالب المشتركة للطاقم دون توسيع صلاحية بيانات التقرير.", defaultGranted: true, prerequisites: ["canViewOperationalReports"], serverRoutes: ["POST/PATCH/DELETE /api/reports/saved (shared)"] },

  // المخزون
  { key: "canViewInventory", classicCapability: "inventory.view", moduleId: "inventory", actionKind: "view", labelAr: "عرض أصناف المخزون", descriptionAr: "الاطلاع على بنود المخزون والتنبيهات.", defaultGranted: true, serverRoutes: ["GET /api/inventory", "GET /api/inventory/[id]"] },
  { key: "canManageInventory", classicCapability: "inventory.manage", moduleId: "inventory", actionKind: "manage", labelAr: "إدارة بنود المخزون", descriptionAr: "إضافة وتعديل أصناف المخزون.", defaultGranted: true, prerequisites: ["canViewInventory"], serverRoutes: ["POST /api/inventory", "PATCH /api/inventory/[id]"] },
  { key: "canRecordInventoryMovements", classicCapability: "inventory.movements", moduleId: "inventory", actionKind: "create", labelAr: "تسجيل حركات المخزون والمشتريات", descriptionAr: "تسجيل الإدخال والصرف وطلبات الشراء والاستلام.", defaultGranted: true, prerequisites: ["canViewInventory"], serverRoutes: ["POST /api/inventory/[id]/movements", "POST /api/inventory/procurement"] },
  { key: "canViewInventoryValue", classicCapability: "inventory.value.view", moduleId: "inventory", actionKind: "view", labelAr: "عرض القيمة المالية للمخزون", descriptionAr: "الاطلاع على تكلفة وقيمة المخزون الإجمالية.", sensitive: true, defaultGranted: true, prerequisites: ["canViewInventory"], serverRoutes: ["GET /api/inventory/value"] },
  { key: "canApproveProcurement", classicCapability: "inventory.procurement.approve", moduleId: "inventory", actionKind: "approve", labelAr: "اعتماد المشتريات وأوامر الشراء وتهيئة السقوف", descriptionAr: "اعتماد طلبات الشراء وإصدار وتعديل أوامر الشراء وتهيئة حدود الاعتماد واعتماد الهالك.", sensitive: true, defaultGranted: true, prerequisites: ["canViewInventory"], serverRoutes: ["GET/POST /api/inventory/procurement/setup", "POST /api/inventory/procurement (approve/issue/amend/waste)"] },

  // الموارد البشرية
  { key: "canViewHrDirectory", classicCapability: "hr.directory.view", moduleId: "hr", actionKind: "view", labelAr: "عرض دليل الطاقم وجداول الدوام", descriptionAr: "قراءة دليل الإسناد وجداول الدوام.", defaultGranted: true, serverRoutes: ["GET /api/hr/directory", "GET /api/hr/schedules"] },
  { key: "canManageHrAttendance", classicCapability: "hr.attendance.manage", moduleId: "hr", actionKind: "edit", labelAr: "إدارة الحضور والإجازات", descriptionAr: "تسجيل الحضور والانصراف وطلبات الإجازات.", defaultGranted: true, serverRoutes: ["GET/POST /api/hr/attendance", "GET/POST /api/hr/leaves"] },
  { key: "canManageHrStaff", classicCapability: "hr.staff.manage", moduleId: "hr", actionKind: "manage", labelAr: "إدارة ملفات الموظفين", descriptionAr: "عرض وتعديل ملفات الموارد البشرية وسجل التاريخ والدوام.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/hr/staff", "GET/PATCH /api/hr/staff/[id]", "GET/POST /api/hr/staff/[id]/history", "GET/POST /api/hr/staff/[id]/schedule-history", "/print/hr/staff"] },
  { key: "canManageHrContracts", classicCapability: "hr.contracts.manage", moduleId: "hr", actionKind: "manage", labelAr: "إدارة عقود الموظفين وملاحقها", descriptionAr: "عرض وإنشاء وتعديل واعتماد عقود الموظفين وملاحقها.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/hr/contracts", "GET/PATCH/POST /api/hr/contracts/[id]"] },
  { key: "canApproveHrLeaves", classicCapability: "hr.leaves.approve", moduleId: "hr", actionKind: "approve", labelAr: "اعتماد أو رفض طلبات الإجازات", descriptionAr: "اتخاذ القرار الإداري بقبول أو رفض أو إلغاء طلبات الإجازات.", sensitive: true, defaultGranted: true, serverRoutes: ["PATCH /api/hr/leaves/[id]"] },
  { key: "canManageHrPayroll", classicCapability: "hr.payroll.manage", moduleId: "hr", actionKind: "manage", labelAr: "إدارة واحتساب مسيرات الرواتب", descriptionAr: "فتح فترات الرواتب واحتساب واعتماد المسيرات.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/hr/payroll/periods", "GET/POST /api/hr/payroll/runs", "/print/hr/payroll/[id]"] },
  { key: "canDisburseHrPayroll", classicCapability: "hr.payroll.disburse", moduleId: "hr", actionKind: "approve", labelAr: "صرف وعكس مستحقات مسير الرواتب", descriptionAr: "تنفيذ الصرف الفعلي لمستحقات الرواتب أو عكس حركة صرف.", sensitive: true, defaultGranted: true, prerequisites: ["canManageHrPayroll"], serverRoutes: ["GET/POST /api/hr/payroll/disburse"] },

  // الإعدادات والطاقم والتدقيق
  { key: "canViewSettings", classicCapability: "settings.view", moduleId: "settings", actionKind: "view", labelAr: "عرض إعدادات العيادة", descriptionAr: "قراءة إعدادات المركز.", defaultGranted: true, serverRoutes: ["GET /api/settings"] },
  { key: "canEditOperationalSettings", classicCapability: "settings.operational.edit", moduleId: "settings", actionKind: "edit", labelAr: "تعديل الإعدادات التشغيلية", descriptionAr: "تعديل بيانات المركز وساعات العمل والجدولة وشاشة الصالة.", defaultGranted: true, prerequisites: ["canViewSettings"], serverRoutes: ["PATCH /api/settings (operational)"] },
  { key: "canEditFinanceSettings", classicCapability: "settings.finance.edit", moduleId: "settings", actionKind: "edit", labelAr: "تعديل الإعدادات المالية والأسعار", descriptionAr: "تعديل السياسات المالية وأسعار الخدمات.", sensitive: true, defaultGranted: true, prerequisites: ["canViewSettings"], serverRoutes: ["PATCH /api/settings (finance)", "POST /api/services/prices"] },
  { key: "canManageUsers", classicCapability: "staff.accounts.create", moduleId: "settings", actionKind: "manage", labelAr: "إدارة حسابات الموظفين", descriptionAr: "عرض وإنشاء وتعديل حسابات الموظفين غير المالك.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/users", "PATCH /api/users/[id]"] },
  { key: "canViewAudit", classicCapability: "audit.view", moduleId: "audit", actionKind: "view", labelAr: "عرض سجل التدقيق والرقابة", descriptionAr: "الاطلاع على سجل العمليات الحساسة.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/audit"] },
  { key: "canUseAiChat", classicCapability: "ai.chat.use", moduleId: "settings", actionKind: "manage", labelAr: "استخدام المساعد الذكي", descriptionAr: "الوصول إلى المساعد الذكي وبوت العيادة.", defaultGranted: true, serverRoutes: ["POST /api/ai/chat", "POST /api/ai/confirmation"] },
  { key: "canViewXrays", classicCapability: "patients.documents.view", moduleId: "clinical", actionKind: "view", labelAr: "عرض الصور والأشعة السريرية", descriptionAr: "عرض مستندات المرضى والأشعة وملفات السيفالومتري ضمن نطاق الحساب السريري.", sensitive: true, defaultGranted: true, serverRoutes: ["GET /api/documents/[id]", "GET /api/ceph/[id]", "/print/ceph/[id]"] },
  { key: "canUploadXrays", classicCapability: "patients.documents.upload", moduleId: "clinical", actionKind: "edit", labelAr: "رفع وتعديل الصور والأشعة السريرية", descriptionAr: "إدارة المستندات والسيفالومتري ضمن نطاق الحساب دون تجاوز الاعتماد أو الحذف المحجوز.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/patients/[id]/documents", "POST /api/ceph", "PATCH/DELETE /api/ceph/[id]"] },
  { key: "canDocumentClinicalVisit", classicCapability: "clinical.record.edit", moduleId: "clinical", actionKind: "edit", labelAr: "توثيق الزيارة السريرية والمخطط والتشخيص", descriptionAr: "التوثيق السريري وفق الهوية السريرية وصلاحيات المريض؛ لا يمنح هوية طبيب أو حق اعتماد محجوز.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/visits/[id]/clinical", "POST /api/patients/[id]/chart", "POST /api/patients/[id]/diagnoses", "POST /api/patients/[id]/endo"] },
  { key: "canMarkRecall", classicCapability: "recall.mark", moduleId: "appointments", actionKind: "edit", labelAr: "تسجيل نتيجة المتابعة والاستدعاء", descriptionAr: "تسجيل التواصل ونتيجة متابعة المريض ضمن صلاحيات العرض.", defaultGranted: true, serverRoutes: ["POST /api/recall"] },
  { key: "canViewCostPrices", classicCapability: "finance.costs.view", moduleId: "lab", actionKind: "view", labelAr: "عرض أسعار التكلفة للمعمل", descriptionAr: "عرض أسعار وتكاليف المعمل واتفاقياته، منفصل عن إجماليات المالية وإذن تعديل الأسعار وقيمة المخزون.", sensitive: true, defaultGranted: true, serverRoutes: ["GET/POST /api/lab", "PATCH /api/lab/[id]", "GET/PUT /api/laboratories/[id]/agreement", "GET/POST /api/lab/pricing", "PUT /api/lab/pricing/[id]"] },
  { key: "canUseMessages", classicCapability: "messages.use", moduleId: "messages", actionKind: "manage", labelAr: "استخدام رسائل الطاقم", descriptionAr: "المحادثات والرسائل والمرفقات ضمن النطاق المسموح.", defaultGranted: true, serverRoutes: ["GET/POST/PATCH/DELETE /api/messages", "GET /api/messages/file/[id]", "GET /api/messages/voice/[id]", "POST /api/settings/patient-portal/retained-messages"] },
  { key: "canUseTasks", classicCapability: "tasks.use", moduleId: "hr", actionKind: "manage", labelAr: "استخدام المهام", descriptionAr: "المهام ضمن حدود الإسناد والمشاركة القائمة.", defaultGranted: true, serverRoutes: ["GET/POST /api/tasks", "GET/PATCH /api/tasks/[id]", "POST /api/tasks/[id]/checklist", "POST /api/tasks/[id]/comments", "POST/DELETE /api/tasks/[id]/links", "GET/PATCH /api/tasks/[id]/lab-dispatch", "/print/hr/tasks"] },
  { key: "canManageLabAccounting", classicCapability: "lab.accounting.manage", moduleId: "lab", actionKind: "manage", labelAr: "تسجيل وترحيل وإلغاء ترحيل حساب أمر المعمل", descriptionAr: "عمليات التسوية المحاسبية ضمن صلاحيات تعديل الأمر والمالية، دون تغيير ضوابط الأرصدة أو السماح بحذف السجلات.", sensitive: true, defaultGranted: true, serverRoutes: ["PATCH /api/lab/[id] (update_accounting/post/unpost)", "GET /api/settings?projection=lab-fx"] },
  { key: "canRecordPlanConsent", classicCapability: "plans.consent.record", moduleId: "clinical", actionKind: "approve", labelAr: "تسجيل موافقة المريض على خطة العلاج", descriptionAr: "توثيق موافقة المريض على بنود خطة العلاج وقفل الاتفاق، وإضافة البنود المؤهلة إلى المخطط السني بحالة مخططة فقط وجدولة الأقساط الاختيارية؛ يتطلب إذن عرض الخطة وحساب المريض، ولا يمنح صلاحية تغيير التشخيص أو هوية الطبيب أو اعتماد إنجاز علاجي أو توقيع سريري أو اعتماد السيفالومتري.", defaultGranted: true, serverRoutes: ["POST /api/plans/[id]/consent"] },
  { key: "canManageProviderBlocks", classicCapability: "appointments.provider_blocks.manage", moduleId: "appointments", actionKind: "manage", labelAr: "إدارة فترات منع حجز الطبيب", descriptionAr: "إنشاء وإزالة فترات إغلاق جدول الطبيب بقرار إداري مستقل.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/provider-blocks", "DELETE /api/provider-blocks/[id]"] },
  { key: "canManageOrthoCases", classicCapability: "clinical.ortho.cases.manage", moduleId: "clinical", actionKind: "manage", labelAr: "إدارة حالات التقويم", descriptionAr: "إنشاء حالات التقويم وخط الأساس وتحديث المرحلة والمثبت والإغلاق ضمن نطاق الطبيب، مع بقاء قيود الصيانة والاعتماد.", defaultGranted: true, serverRoutes: ["POST /api/ortho", "POST /api/ortho/baseline", "PATCH /api/ortho/[id]"] },
  { key: "canRecordOrthoAdjustment", classicCapability: "clinical.ortho.adjustments.record", moduleId: "clinical", actionKind: "edit", labelAr: "تسجيل جلسات شد التقويم", descriptionAr: "تسجيل الشد ومسودته ضمن النطاق السريري وقيود الطبيب اليومية.", defaultGranted: true, serverRoutes: ["POST /api/ortho/[id]", "POST /api/ortho/[id]/adjustments/draft", "POST /api/visits/[id]/clinical"] },
  { key: "canAssignOrthoDoctor", classicCapability: "clinical.ortho.doctor.assign", moduleId: "clinical", actionKind: "manage", labelAr: "تعيين الطبيب المسؤول عن حالة التقويم", descriptionAr: "تغيير الطبيب المسؤول وفق نطاق الحالة وهوية طبيب نشط دون منح أي صلاحية سريرية للحساب الإداري.", sensitive: true, defaultGranted: true, serverRoutes: ["PATCH /api/ortho/[id] (responsibleDoctorId)"] },
  { key: "canManageOrthoCoverage", classicCapability: "clinical.ortho.coverage.manage", moduleId: "clinical", actionKind: "approve", labelAr: "إدارة تغطية متابعة التقويم", descriptionAr: "إدارة تغطية المتابعة ضمن صلاحية عرض الخطة وحساب المريض؛ لا تغيّر الضوابط المالية أو هوية الطبيب.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/ortho/[id]/followup-coverage"] },
  { key: "canResolveLabExceptions", classicCapability: "lab.exceptions.resolve", moduleId: "lab", actionKind: "approve", labelAr: "حل استثناءات سلسلة حيازة المعمل", descriptionAr: "حل الاستثناءات المسجلة بصلاحية إدارية صريحة وإذن تعديل أمر المعمل مع سبب وتدقيق، لا يتجاوز ضوابط الحيازة.", sensitive: true, defaultGranted: true, serverRoutes: ["POST /api/lab/operations (exception.resolve)"] },
]);

export const ROLE_PERMISSION_SPECS: Readonly<Record<ManagedStaffRole, readonly RolePermissionSpec[]>> = Object.freeze({
  doctor: DOCTOR_EXTRA_PERMISSION_SPECS,
  assistant: ASSISTANT_PERMISSION_SPECS,
  cashier: CASHIER_EXTRA_PERMISSION_SPECS,
  accountant: ACCOUNTANT_EXTRA_PERMISSION_SPECS,
  admin: ADMIN_DELEGABLE_PERMISSION_SPECS,
});

export function rolePermissionSpecMap(role: ManagedStaffRole): Readonly<Record<string, RolePermissionSpec>> {
  return Object.fromEntries(ROLE_PERMISSION_SPECS[role].map((spec) => [spec.key, spec]));
}

export function rolePermissionDefaults(role: ManagedStaffRole): Record<string, boolean> {
  return Object.fromEntries(ROLE_PERMISSION_SPECS[role].map((spec) => [spec.key, spec.defaultGranted]));
}

export interface RoleMissingPrerequisiteIssue {
  readonly key: string;
  readonly labelAr: string;
  readonly missing: readonly { readonly key: string; readonly labelAr: string }[];
}

export function findMissingRolePrerequisites(
  role: ManagedStaffRole,
  effective: Readonly<Record<string, boolean>>,
): RoleMissingPrerequisiteIssue[] {
  const specs = ROLE_PERMISSION_SPECS[role];
  const map = rolePermissionSpecMap(role);
  const issues: RoleMissingPrerequisiteIssue[] = [];
  for (const spec of specs) {
    if (!effective[spec.key] || !spec.prerequisites?.length) continue;
    const missing = spec.prerequisites
      .filter((req) => !effective[req])
      .map((req) => ({ key: req, labelAr: map[req]?.labelAr ?? req }));
    if (missing.length > 0) {
      issues.push({ key: spec.key, labelAr: spec.labelAr, missing });
    }
  }
  return issues;
}

/**
 * عمليات محجوزة للمالك الموثّق حصرًا — لا يمكن تفويضها أو منحها عبر اللوحة لأي موظف أو مدير.
 */
export const OWNER_RESERVED_OPERATIONS: readonly {
  readonly key: string;
  readonly titleAr: string;
  readonly descriptionAr: string;
  readonly serverEndpoints: readonly string[];
}[] = Object.freeze([
  {
    key: "owner.account.protect",
    titleAr: "حماية هوية وحساب المالك الموثّق",
    descriptionAr: "لا يمكن لأي مدير تعطيل حساب المالك أو تغيير دوره أو كلمة مروره أو تعديل صلاحياته.",
    serverEndpoints: ["PATCH /api/users/[id]", "PATCH /api/staff-access/[id]/*"],
  },
  {
    key: "owner.permissions.delegation",
    titleAr: "منح وتعديل صلاحيات الطاقم عبر اللوحة المركزية",
    descriptionAr: "إدارة الأذونات التفصيلية عبر `/api/staff-access/*` حصرية للمالك الموثّق وحده.",
    serverEndpoints: ["PATCH /api/staff-access/[id]", "PATCH /api/staff-access/[id]/finance", "PATCH /api/staff-access/[id]/role-grants"],
  },
  {
    key: "owner.admin.promotion_and_cancel",
    titleAr: "ترقية حساب لمدير وإلغاء الفواتير الصادرة بالخطأ (للمدير)",
    descriptionAr: "منح أو سحب `canCancelMistakenInvoices` وربط حساب الطبيب بجهته حصري للمالك المرتبط.",
    serverEndpoints: ["PATCH /api/users/[id] (link_doctor / canCancelMistakenInvoices)"],
  },
  {
    key: "owner.security_and_reset",
    titleAr: "إعادة الضبط والنسخ الاحتياطي الكامل وإعدادات الأمان",
    descriptionAr: "مسح البيانات التجريبية والنسخ الكامل ومفاتيح الربط وإثبات المالك محمية للمالك فقط.",
    serverEndpoints: ["POST /api/settings/reset", "GET /api/backup/full", "POST /api/settings/owner-identity"],
  },
  {
    key: "owner.trash.media_permanent_purge",
    titleAr: "الحذف النهائي الآمن للصور والمستندات من سلة المالك",
    descriptionAr:
      "الحذف النهائي للملفات غير الضرورية الموجودة في السلة لتحرير المساحة محجوز للمالك الموثّق حصرًا، ومنفصل تمامًا عن صلاحية تنزيل النسخ الاحتياطية (`canDownloadFullBackup`)، مع حظر حذف أي ملف مرتبط بسجل سريري أو تقويم أو محتوى مشترك.",
    serverEndpoints: ["GET /api/owner/trash/media-purge", "POST /api/owner/trash/media-purge"],
  },
]);

export const CLASSIC_TO_MINI_GAP_NOTES: readonly {
  readonly classicKey: string;
  readonly roleScopeAr: string;
  readonly titleAr: string;
  readonly statusAr: string;
  readonly reasonAr: string;
}[] = Object.freeze([
  {
    classicKey: "patients.edit (phone)",
    roleScopeAr: "الاستقبال",
    titleAr: "تعديل رقم هاتف المريض والبيانات الإدارية من الاستقبال",
    statusAr: "موقوف افتراضيًا — يتطلب منحًا صريحًا",
    reasonAr: "مفصول تمامًا عن إنشاء مريض (`canAddPatient`) وتعديل الاسم (`canEditPatientName`)؛ يُمنح فقط بصلاحية `canEditPatient` الموقوفة افتراضيًا، بينما يبقى السجل الطبي محجوبًا دائمًا.",
  },
  {
    classicKey: "clinical.xrays.view",
    roleScopeAr: "الاستقبال / الكاشير / المحاسب",
    titleAr: "معاينة الصور والأشعة السريرية",
    statusAr: "محجوب على الخادم",
    reasonAr: "الاستقبال يرفع المستندات الخارجية فقط؛ الصور السريرية محجوبة تمامًا عن الأدوار غير السريرية.",
  },
  {
    classicKey: "finance.receipts.print_all",
    roleScopeAr: "الاستقبال / الكاشير",
    titleAr: "طباعة سندات بقية الموظفين",
    statusAr: "محجوب على الخادم",
    reasonAr: "تبقى سندات الاستقبال والكاشير محصورة بما أصدره الموظف بنفسه فقط.",
  },
  {
    classicKey: "finance.insurance.*",
    roleScopeAr: "الإدارة والمالية",
    titleAr: "ذمم وإعدادات شركات التأمين",
    statusAr: "محكوم بدور الإدارة والمالية",
    reasonAr: "مسارات التأمين المنقولة محكومة بصلاحيات الإدارة والمالية القائمة ولم تُمنح تلقائيًا لغير الإدارة.",
  },
  {
    classicKey: "inventory.custody.* / quarantine",
    roleScopeAr: "المخزون",
    titleAr: "صلاحيات الفحص والحجر التفصيلية للمخزن",
    statusAr: "مفصولة بين الحركة والاعتماد",
    reasonAr: "تُدار في Mini عبر `canViewInventory` و`canManageInventory` و`canRecordInventoryMovements` و`canApproveProcurement` و`canViewInventoryValue`.",
  },
  {
    classicKey: "staff.permissions.edit (delegation)",
    roleScopeAr: "المدير",
    titleAr: "تفويض تعديل الصلاحيات لمدير غير مالك",
    statusAr: "محجوز للمالك",
    reasonAr: "وفق حوكمة Mini المعتمدة، تعديل الأذونات التفصيلية عبر `/api/staff-access/*` للمالك الموثّق وحده.",
  },
]);

export function receptionKeysWithActionKinds() {
  return RECEPTION_PERMISSION_SPECS.map((spec) => ({
    ...spec,
    actionKind: RECEPTION_ACTION_KINDS[spec.key],
  }));
}
