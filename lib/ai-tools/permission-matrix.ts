/**
 * مصفوفة تدقيق صلاحيات أدوات الذكاء الاصطناعي مقابل المسارات الرسمية
 * (AI Tool ↔ Normal API Permission Matrix) — مراجعة P0 المستقلة.
 *
 * الثابت المُثبَت: **AI permissions ⊆ normal API permissions.**
 * كل أداة AI تقابلها هنا المسارات/الدومينات الرسمية التي تقيس عليها، ونموذج
 * صلاحية المسار الرسمي موثّق نصًّا. الاختبار الآلي
 * (`__tests__/ai-api-permission-matrix.test.ts`) يثبت:
 *   ١) الاكتمال: لا أداة بلا مدخل مصفوفة، ولا مدخل بلا أداة — «لا تعيين أو
 *      غموض ⇒ DENY» مطبقة على مستوى المصفوفة نفسها.
 *   ٢) الأسماء البديلة كلها مشمولة بمدخل أصلها.
 *   ٣) لكل صلاحية مطلوبة: طبيب=false ⇒ رفض، طبيب=true ⇒ سماح (ضمن دوره)،
 *      مدير ⇒ سماح، استقبال ⇒ وفق افتراضاته الرسمية.
 *
 * المرجع الذي تقيس عليه المصفوفة (قراءة كود المسارات الرسمية وقت المراجعة):
 * - /api/services (GET): الطبيب canViewServicePrices فقط؛ الاستقبال
 *   والمدير بالسماح العام (canHandleMoney للمسار).
 * - /api/finance/commissions: الطبيب canViewOwnCommissions (شخصية فقط ما لم
 *   canViewOtherDoctorsAccounts/إيراد)؛ المدير كامل؛ الاستقبال 403.
 * - /api/finance/report: الطبيب canViewClinicRevenue||canViewClinicFinance؛
 *   المدير كامل؛ الاستقبال 403.
 * - /api/patients (POST): الطبيب بلا canAddPatient=false يُمنع.
 * - /api/patients/[id] (PATCH): الطبيب بلا canEditPatient يُمنع.
 * - /api/appointments (GET): الطبيب بلا canViewAllAppointments يرى جدوله فقط.
 * - /api/prescriptions (POST): طبيب مربوط بجهة، أو مدين مربوط صراحةً —
 *   والاستقبال مرفوض.
 * - /api/inventory (GET): القراءة لكل من دخل البرنامج؛ (POST) للمدير والاستقبال.
 * - /api/lab (POST): كل الأدوار المسجلة (أمر معمل تشغيلي).
 * - /api/plans (POST) — مراجعة الجولة الثانية: الإدارة والاستقبال
 *   (canHandleMoney)؛ الطبيب الذي فُتح له canEditPlans لمرضاه فقط —
 *   وصياغة الخطة/الاتفاقية عبر المساعد تقيس على نفس المسار.
 * - مسارات الرؤية السريرية (سيفالو/أشعة): canViewXrays للطبيب.
 */

import type { Role } from "../roles";
import type { DoctorPermissions } from "../doctor-permissions";
import { AI_TOOL_ALIAS_TO_CANONICAL, AI_TOOL_POLICIES } from "./policy";

export interface AiToolApiMatrixEntry {
  /** الاسم الكانوني للأداة. */
  canonicalName: string;
  /** المسارات/الدومينات الرسمية المكافئة التي يقيس عليها الـAI. */
  apiEquivalents: string[];
  /** نموذج صلاحية المسار الرسمي — توثيق نصي قابل للمراجعة والتدقيق. */
  apiPermissionModel: string;
  /** الصلاحيات التي تشترطها سياسة AI لهذه الأداة (يجب ⊆ نموذج المسار). */
  aiRequiredPermissions: (keyof DoctorPermissions)[];
  /** أدوار سياسة AI (يجب ⊆ أدوار المسار الرسمي المكافئ). */
  aiAllowedRoles: Role[];
  /** هل تتطلب هوية سريرية (أدوات دعم قرار سريري حساسة). */
  requiresClinicalIdentity: boolean;
  /** نطاق الخطط (مراجعة الجولة الثانية): "create" = صياغة/إنشاء خطة — الطبيب
   *  يشترط canEditPlans كما في POST /api/plans. يجب أن يطابق سياسة الأداة. */
  aiPlanScope?: "none" | "create";
}

export const AI_TOOL_API_MATRIX: Record<string, AiToolApiMatrixEntry> = {
  /* ─── المالية ─── */
  generate_internal_report: {
    canonicalName: "generate_internal_report",
    apiEquivalents: ["/api/finance/report", "/api/reports"],
    apiPermissionModel: "المدير كامل؛ الطبيب canViewClinicRevenue||canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_today_collections: {
    canonicalName: "get_today_collections",
    apiEquivalents: ["/api/finance/report (صندوق اليوم)", "/api/shifts"],
    apiPermissionModel: "المدير كامل؛ الطبيب canViewClinicRevenue||canViewClinicFinance؛ الاستقبال 403 (لا يرى الربح).",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_patient_receivables: {
    canonicalName: "get_patient_receivables",
    apiEquivalents: ["/api/finance/debts", "/api/finance/report (مديونيات)"],
    apiPermissionModel: "المدير والاستقبال (canHandleMoney) للمسار المصرفي؛ الطبيب بالمالية المخفية فقط.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_debt_aging: {
    canonicalName: "get_debt_aging",
    apiEquivalents: ["/api/finance/report (أعمار الديون)"],
    apiPermissionModel: "المدير كامل؛ الطبيب canViewClinicRevenue||canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_doctor_commission: {
    canonicalName: "get_doctor_commission",
    apiEquivalents: ["/api/finance/commissions"],
    apiPermissionModel: "الطبيب canViewOwnCommissions=true (شخصية فقط ما لم canViewOtherDoctorsAccounts/إيراد)؛ المدير كامل؛ الاستقبال 403.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── المرضى ─── */
  search_patient: {
    canonicalName: "search_patient",
    apiEquivalents: ["/api/patients (GET)"],
    apiPermissionModel: "كل الأدوار؛ الطبيب بلا canViewAllPatients يبحث في مرضاه فقط (scoping خادمي).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_patient_summary: {
    canonicalName: "get_patient_summary",
    apiEquivalents: ["/api/patients/[id]", "/api/patients/[id]/card"],
    apiPermissionModel: "canAccessPatient (عزل الطبيب عبر doctorOwnsPatient/canViewAllPatients).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── المواعيد ─── */
  get_today_appointments: {
    canonicalName: "get_today_appointments",
    apiEquivalents: ["/api/appointments (GET)"],
    apiPermissionModel: "كل الأدوار؛ الطبيب بلا canViewAllAppointments يرى جدوله فقط.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── الأورثو والسيفالو ─── */
  get_ortho_followups: {
    canonicalName: "get_ortho_followups",
    apiEquivalents: ["/api/ortho", "شاشة متابعات التقويم"],
    apiPermissionModel: "كل الأدوار مع عزل الطبيب في مجاله داخل الأداة.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_cephalometric_summary: {
    canonicalName: "get_cephalometric_summary",
    apiEquivalents: ["/api/ceph", "print/ceph/[id]"],
    apiPermissionModel: "canViewXrays للطبيب + canAccessPatient.",
    aiRequiredPermissions: ["canViewXrays"], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── المخزون والمعمل ─── */
  get_inventory_summary: {
    canonicalName: "get_inventory_summary",
    apiEquivalents: ["/api/inventory (GET)"],
    apiPermissionModel: "القراءة لكل من دخل البرنامج؛ أسعار التكلفة تُخفى بلا canViewCostPrices (الأداة تعرض الأرصدة لا التكاليف).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_lab_cases: {
    canonicalName: "get_lab_cases",
    apiEquivalents: ["/api/lab (GET)"],
    apiPermissionModel: "كل الأدوار؛ تكاليف المعمل تُخفى للطبيب بلا canViewCostPrices (الأداة تعرض الحالات لا التكاليف).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── الإدارة والدليل ─── */
  get_doctors: {
    canonicalName: "get_doctors",
    apiEquivalents: ["دليل الأطباء العام", "/api/users (قائمة الكادر للمدير)"],
    apiPermissionModel: "أسماء وتخصصات الكادر معلنة للطاقم؛ إدارة الحسابات للمدير.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_service_prices: {
    canonicalName: "get_service_prices",
    apiEquivalents: ["/api/services (GET)"],
    apiPermissionModel: "الطبيب canViewServicePrices فقط؛ الاستقبال والمدير بالسماح العام.",
    aiRequiredPermissions: ["canViewServicePrices"], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_clinic_statistics: {
    canonicalName: "get_clinic_statistics",
    apiEquivalents: ["لوحة المعلومات", "إحصاءات مجمعة بعد عزل مجال الطبيب"],
    apiPermissionModel: "كل الأدوار؛ التجميعات تُحسب بعد تطبيق عزل الطبيب (P0.14).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_system_guide: {
    canonicalName: "get_system_guide",
    apiEquivalents: ["دليل استخدام النظام (شاشة)"],
    apiPermissionModel: "دليل تشغيلي لكل الطاقم (أدلة تشغيلية لا بيانات مرضى).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_service_pricing: {
    canonicalName: "get_service_pricing",
    apiEquivalents: ["/api/services (GET)", "dليل أسعار الخدمات"],
    apiPermissionModel: "نفس /api/services: الطبيب canViewServicePrices فقط؛ الاستقبال والمدير بالسماح العام.",
    aiRequiredPermissions: ["canViewServicePrices"], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── تغيير الحالة ─── */
  create_patient: {
    canonicalName: "create_patient",
    apiEquivalents: ["/api/patients (POST)"],
    apiPermissionModel: "الاستقبال والمدير؛ الطبيب إلا إذا canAddPatient=false.",
    aiRequiredPermissions: ["canAddPatient"], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  book_appointment: {
    canonicalName: "book_appointment",
    apiEquivalents: ["/api/appointments (POST)"],
    apiPermissionModel: "كل الأدوار على مرضاها (canAccessPatient) — حجز تشغيلي.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  update_appointment_status: {
    canonicalName: "update_appointment_status",
    apiEquivalents: ["/api/appointments/[id] (PATCH الحالة)"],
    apiPermissionModel: "كل الأدوار على مرضاها (canAccessPatient).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  record_patient_payment: {
    canonicalName: "record_patient_payment",
    apiEquivalents: ["/api/payments (POST)", "سند القبض"],
    apiPermissionModel: "canHandleMoney: المدير والاستقبال فقط — الطبيب لا يمسك المال.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception"],
    requiresClinicalIdentity: false,
  },
  add_patient_medical_alert: {
    canonicalName: "add_patient_medical_alert",
    apiEquivalents: ["/api/patients/[id] (PATCH التنبيه الطبي)"],
    apiPermissionModel: "الطبيب canEditPatient على مرضاه؛ الاستقبال يسجّل حساسية المريض المصرّح بها عند الفتح.",
    aiRequiredPermissions: ["canEditPatient"], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  create_lab_order: {
    canonicalName: "create_lab_order",
    apiEquivalents: ["/api/lab (POST)"],
    apiPermissionModel: "كل الأدوار المسجلة (أمر عمل تشغيلي) — التكاليف المالية تُدار من مساراتها.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  record_inventory_movement: {
    canonicalName: "record_inventory_movement",
    apiEquivalents: ["/api/inventory/[id]/movements (POST)"],
    apiPermissionModel: "الطبيب يصرف (issue out) على بنود قائمة؛ التوريد والتسوية للمدير والاستقبال (canManageInventory).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── التواصل ─── */
  generate_whatsapp_reminder: {
    canonicalName: "generate_whatsapp_reminder",
    apiEquivalents: ["/api/reminders", "رسائل واتساب المريض"],
    apiPermissionModel: "بيئة PII تخص مريضًا: canAccessPatient.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },

  /* ─── دعم القرار السريري الحساس ─── */
  recommend_prescription: {
    canonicalName: "recommend_prescription",
    apiEquivalents: ["/api/prescriptions (POST — الوصفة الرسمية)"],
    apiPermissionModel: "طبيب مربوط بجهة طبيب، أو مدين مربط صراحةً بجهة؛ الاستقبال 403 — الأداة CDS أدنى صلاحيةً من الإصدار الرسمي لا أعلى.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: true,
  },
  generate_post_op_care: {
    canonicalName: "generate_post_op_care",
    apiEquivalents: ["print/post-op/[id]", "إرشادات ما بعد الإجراء"],
    apiPermissionModel: "إرشادات علاجية سريرية: هوية سريرية (كإصدار الوصفة) — الاستقبال لا يولّد توصية علاجية.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: true,
  },

  /* ─── صياغة النماذج ─── */
  draft_consent_form: {
    canonicalName: "draft_consent_form",
    apiEquivalents: ["/api/plans/[id]/consent", "print/consent/[id]"],
    apiPermissionModel: "canHandleMoney/الطاقم الإداري يعدّ الموافقة كما في V2 + canAccessPatient.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  draft_treatment_plan_form: {
    canonicalName: "draft_treatment_plan_form",
    apiEquivalents: ["/api/plans (POST)", "/api/plans/[id]/items (POST)"],
    apiPermissionModel: "الإدارة والاستقبال (canHandleMoney) كما في V2؛ الطبيب الذي فُتح له تحرير الخطط (canEditPlans=true) لمرضاه فقط — وكذلك صياغة الاتفاقية عبر المساعد.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
    /* مراجعة الجولة الثانية — Blocker C: صياغة الخطة ≈ إنشاؤها؛ الطبيب
     * يشترط canEditPlans (والنظر في خطط موجودة يقابله canViewPlans في GET). */
    aiPlanScope: "create",
  },
  draft_lab_order_form: {
    canonicalName: "draft_lab_order_form",
    apiEquivalents: ["/api/lab (POST)"],
    apiPermissionModel: "كل الأدوار المسجلة (أمر عمل تشغيلي).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  draft_patient_intake_form: {
    canonicalName: "draft_patient_intake_form",
    apiEquivalents: ["/api/patients (POST — السيرة المرضية عند الفتح)"],
    apiPermissionModel: "كل الأدوار (بيانات يصرّح بها المريض عند التسجيل) + canAccessPatient.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  draft_medical_report_form: {
    canonicalName: "draft_medical_report_form",
    apiEquivalents: ["/api/prescriptions (الهوية السريرية للمُصدر)", "التقارير الطبية الرسمية"],
    apiPermissionModel: "تقرير طبي يعتمد قرارًا طبيًا: طبيب مربوط بجهة، أو مدين مربط صراحةً — كإصدار الوصفة.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: true,
  },

  /* ─── مصفوفة أدوات الوكيل الشامل الجديدة (25 أداة) ─── */
  get_latest_patient: {
    canonicalName: "get_latest_patient",
    apiEquivalents: ["/api/patients (GET)"],
    apiPermissionModel: "كل الأدوار مع عزل الطبيب عبر scopeDoctorPartyId.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_patient_statement_details: {
    canonicalName: "get_patient_statement_details",
    apiEquivalents: ["/api/patients/[id]/ledger (GET)", "/print/statement/[id]"],
    apiPermissionModel: "canAccessPatient + فحص canViewPatientPayments قبل كشف المبالغ.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_patient_documents_list: {
    canonicalName: "get_patient_documents_list",
    apiEquivalents: ["/api/patients/[id]/documents (GET)"],
    apiPermissionModel: "للطبيب والمدير فقط مع صلاحية canViewXrays وعزل المريض.",
    aiRequiredPermissions: ["canViewXrays"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_lapsed_patients: {
    canonicalName: "get_lapsed_patients",
    apiEquivalents: ["/api/recall (GET)"],
    apiPermissionModel: "كل الأدوار السريرية والتشغيلية مع عزل الطبيب.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_waiting_queue: {
    canonicalName: "get_waiting_queue",
    apiEquivalents: ["/api/visits (GET)"],
    apiPermissionModel: "كل الأدوار السريرية والتشغيلية مع عزل الطبيب.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  call_next_waiting_patient: {
    canonicalName: "call_next_waiting_patient",
    apiEquivalents: ["/api/visits/[id] (PATCH)"],
    apiPermissionModel: "عملية تغيير حالة تتطلب تأكيدًا بشريًا موقّعًا HMAC.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  prepare_visit_walkout: {
    canonicalName: "prepare_visit_walkout",
    apiEquivalents: ["/api/visits/[id]/walkout (GET)", "/print/walkout/[id]"],
    apiPermissionModel: "قراءة وتجهيز مسودة خروج بدون كتابة.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  find_available_slots: {
    canonicalName: "find_available_slots",
    apiEquivalents: ["/api/appointments/availability (GET)", "/api/appointments (GET)"],
    apiPermissionModel: "قراءة الأوقات الشاغرة والتعارضات لكل الطاقم.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  reschedule_appointment: {
    canonicalName: "reschedule_appointment",
    apiEquivalents: ["/api/appointments (GET)", "/api/appointments/[id] (PATCH عبر الواجهة المعتمدة)"],
    apiPermissionModel: "تجهيز مسودة تعديل موعد وفحص التوافر دون كتابة مباشرة؛ الحفظ الفعلي محصور بمسار PATCH /api/appointments/[id] تحت حارس السعة الرسمي.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_missed_appointments: {
    canonicalName: "get_missed_appointments",
    apiEquivalents: ["/api/recall (GET)"],
    apiPermissionModel: "قراءة الغياب عن المواعيد مع عزل الطبيب.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  prepare_tomorrow_reminders: {
    canonicalName: "prepare_tomorrow_reminders",
    apiEquivalents: ["/api/appointments (GET)", "روابط واتساب المواعيد"],
    apiPermissionModel: "تجهيز مسودات رسائل تذكير فقط دون إرسال تلقائي.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_patient_ortho_status: {
    canonicalName: "get_patient_ortho_status",
    apiEquivalents: ["/api/ortho (GET)", "/api/ortho/[id] (GET)"],
    apiPermissionModel: "canAccessPatient + إخفاء الرصيد لمن لا يملك canViewPatientPayments.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_ortho_analysis_report: {
    canonicalName: "get_ortho_analysis_report",
    apiEquivalents: ["/api/ortho/workspace/[patientId] (GET)", "/api/patients/[id]/ceph (GET)"],
    apiPermissionModel: "قراءة فقط للطبيب والمدير بصلاحية canViewXrays دون تعديل السيفالو.",
    aiRequiredPermissions: ["canViewXrays"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_finance_overview: {
    canonicalName: "get_finance_overview",
    apiEquivalents: ["/api/finance/report (GET)", "/api/reports (GET)"],
    apiPermissionModel: "المدير كامل؛ الطبيب بصلاحية canViewClinicFinance فقط؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_cash_drawer_status: {
    canonicalName: "get_cash_drawer_status",
    apiEquivalents: ["/api/shifts (GET)"],
    apiPermissionModel: "المدير والطبيب ذو صلاحية مالية المركز؛ الاستقبال لا يرى ملخص دخل المركز.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_top_debtors: {
    canonicalName: "get_top_debtors",
    apiEquivalents: ["/api/finance/debts (GET)"],
    apiPermissionModel: "المدير والطبيب بصلاحية canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  review_similar_financial_ops: {
    canonicalName: "review_similar_financial_ops",
    apiEquivalents: ["/api/payments (GET)", "/api/finance/reconciliation (GET)"],
    apiPermissionModel: "المدير والطبيب بصلاحية canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  prepare_invoice_draft: {
    canonicalName: "prepare_invoice_draft",
    apiEquivalents: ["/api/invoices/clinical-preview (POST)"],
    apiPermissionModel: "الإدارة والاستقبال فقط لتجهيز مسودة فاتورة دون حفظ.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception"],
    requiresClinicalIdentity: false,
  },
  prepare_payment_collection: {
    canonicalName: "prepare_payment_collection",
    apiEquivalents: ["/finance (شاشة التحصيل المعتمدة)"],
    apiPermissionModel: "الإدارة والاستقبال (handle_patient_payment) للتوجيه إلى /finance دون كتابة.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception"],
    requiresClinicalIdentity: false,
  },
  get_lab_followup_status: {
    canonicalName: "get_lab_followup_status",
    apiEquivalents: ["/api/lab (GET)", "/api/finance/lab-accounting (GET للمدير)"],
    apiPermissionModel: "قراءة حالات المعمل للطاقم مع قصر أرصدة المعامل على أصحاب صلاحية المالية.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_inventory_analytics: {
    canonicalName: "get_inventory_analytics",
    apiEquivalents: ["/api/inventory (GET)", "/api/inventory/procurement (GET)"],
    apiPermissionModel: "قراءة المخزون والنواقص وتجهيز مسودة طلب شراء دون كتابة.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_hr_staff_summary: {
    canonicalName: "get_hr_staff_summary",
    apiEquivalents: ["/api/hr/staff (GET)", "/api/hr/attendance (GET)", "/api/hr/reports (GET)"],
    apiPermissionModel: "للمدير فقط (ADMIN).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin"],
    requiresClinicalIdentity: false,
  },
  get_audit_log_summary: {
    canonicalName: "get_audit_log_summary",
    apiEquivalents: ["/api/audit (GET)", "/api/users (GET)"],
    apiPermissionModel: "للمدير فقط (ADMIN).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin"],
    requiresClinicalIdentity: false,
  },
  get_executive_briefing: {
    canonicalName: "get_executive_briefing",
    apiEquivalents: ["/api/executive (GET)", "/api/reports/daily-clinic (GET)"],
    apiPermissionModel: "المدير والطبيب بصلاحية canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  navigate_app_screen: {
    canonicalName: "navigate_app_screen",
    apiEquivalents: ["مسارات التنقل المصرّح بها حسب lib/role-routes.ts"],
    apiPermissionModel: "تصفية الشاشات المصرّح بها فقط وفق دور المستخدم الفعلي.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_internal_messages_summary: {
    canonicalName: "get_internal_messages_summary",
    apiEquivalents: ["/api/messages/conversations (GET)", "/api/messages/unread (GET)"],
    apiPermissionModel: "قراءة صندوق الرسائل الشخصي للطاقم مع عزل الطبيب لخيوط مرضاه فقط.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_staff_tasks_summary: {
    canonicalName: "get_staff_tasks_summary",
    apiEquivalents: ["/api/hr/tasks (GET)"],
    apiPermissionModel: "قراءة المهام وفق شرط رؤية SQL في lib/hr.ts (الخاصة لصاحبها وحده).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  create_staff_task: {
    canonicalName: "create_staff_task",
    apiEquivalents: ["/api/hr/tasks (POST)"],
    apiPermissionModel: "إنشاء مهمة للطاقم بتأكيد HMAC صريح؛ الإسناد للغير محصور بالمدير والاستقبال (canAssignTasks).",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_booking_requests_summary: {
    canonicalName: "get_booking_requests_summary",
    apiEquivalents: ["/api/booking-requests (GET)"],
    apiPermissionModel: "المدير والاستقبال فقط؛ الطبيب 403.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception"],
    requiresClinicalIdentity: false,
  },
  get_appointment_waiting_list: {
    canonicalName: "get_appointment_waiting_list",
    apiEquivalents: ["/api/waiting-list (GET)"],
    apiPermissionModel: "المدير والاستقبال كاملاً، والطبيب معزول بـ scopeWaitingEntries.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_family_account_summary: {
    canonicalName: "get_family_account_summary",
    apiEquivalents: ["/api/families (GET)", "/api/families/[id] (GET)"],
    apiPermissionModel: "قراءة سجل العائلة والضامن مع عزل الطبيب لأفراد مرضاه وحجب المال بلا صلاحية.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "reception", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_clinical_referrals_summary: {
    canonicalName: "get_clinical_referrals_summary",
    apiEquivalents: ["/api/my-work (GET)", "/api/referrals (GET)"],
    apiPermissionModel: "الطبيب (عملي السريري) والمدير؛ الاستقبال 403.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_expenses_breakdown: {
    canonicalName: "get_expenses_breakdown",
    apiEquivalents: ["/api/expenses (GET)", "/api/finance/summary (GET)"],
    apiPermissionModel: "المدير والطبيب بصلاحية canViewClinicFinance؛ الاستقبال 403.",
    aiRequiredPermissions: ["canViewClinicFinance"], aiAllowedRoles: ["admin", "doctor"],
    requiresClinicalIdentity: false,
  },
  get_system_backup_readiness: {
    canonicalName: "get_system_backup_readiness",
    apiEquivalents: ["/api/backup (GET)", "/api/readiness (GET)"],
    apiPermissionModel: "للمدير فقط (ADMIN)؛ الطبيب والاستقبال 403.",
    aiRequiredPermissions: [], aiAllowedRoles: ["admin"],
    requiresClinicalIdentity: false,
  },
};

/** مدخل المصفوفة لأداة (كانوني أو بديل) — المرادف يعود لمدخل أصله دائمًا. */
export function matrixEntryFor(toolName: string): AiToolApiMatrixEntry | null {
  const canonical = AI_TOOL_ALIAS_TO_CANONICAL[toolName];
  if (!canonical) return null;
  return AI_TOOL_API_MATRIX[canonical] ?? null;
}

/** كل الأسماء (الكانونية والبديلة) التي تغطيها المصفوفة عبر أصولها. */
export function matrixCoveredNames(): string[] {
  return Object.keys(AI_TOOL_ALIAS_TO_CANONICAL);
}
