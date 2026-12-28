/**
 * أدوات الوكيل الذكي المتكامل لمركز د. عقلان (Super-Agent Real-Service Tools)
 *
 * جميع الأدوات هنا مربوطة حصراً بخدمات وواجهات البرنامج الحقيقية (`lib/db.ts`،
 * `lib/reports.ts`، `lib/hr.ts`، `lib/book-appointment.ts`، `lib/ortho*`، إلخ):
 * - لا تنفيذ SQL عشوائي ولا أوامر نظام.
 * - لا اختراع أرقام مالية ولا خلط عملات (YER / SAR / USD مفصولة دائماً).
 * - تحترم عزل الطبيب (`doctorPartyId`) وصلاحيات الأشعة والمالية.
 * - أداة `record_patient_payment` تبقى موقوفة ومحتواة، و`prepare_payment_collection`
 *   تجهز بيانات مسموحة وتوجّه إلى شاشة التحصيل المعتمدة `/finance`.
 */

export {
  getLatestPatientTool,
  getPatientStatementDetailsTool,
  getPatientDocumentsListTool,
  getLapsedPatientsTool,
} from "./super-agent/patient-tools";

export {
  getWaitingQueueTool,
  callNextWaitingPatientTool,
  prepareVisitWalkoutTool,
} from "./super-agent/queue-tools";

export {
  findAvailableSlotsTool,
  rescheduleAppointmentTool,
  getMissedAppointmentsTool,
  prepareTomorrowRemindersTool,
} from "./super-agent/appointment-tools";

export {
  getPatientOrthoStatusTool,
  getOrthoAnalysisReportTool,
} from "./super-agent/ortho-tools";

export {
  getFinanceOverviewTool,
  getCashDrawerStatusTool,
  getTopDebtorsTool,
  reviewSimilarFinancialOpsTool,
  prepareInvoiceDraftTool,
  preparePaymentCollectionTool,
} from "./super-agent/finance-tools";

export {
  getLabFollowupStatusTool,
  getInventoryAnalyticsTool,
} from "./super-agent/operations-tools";

export {
  getHrStaffSummaryTool,
  getAuditLogSummaryTool,
  getExecutiveBriefingTool,
  navigateAppScreenTool,
} from "./super-agent/admin-tools";
