/**
 * تفويض موارد أدوات الذكاء الاصطناعي: تثبيت هوية المريض وحلّ الموارد (P0.2/P0.3)
 *
 * الطبيب لا يرى ولا يعدّل مريضًا لطبيبٍ آخر إلا بصلاحيةٍ خادمية فعلية
 * (canViewAllPatients). و«معرّف المريض» الذي يصل من العميل أو من نصٍّ طبيعيّ
 * ليس هويةً موثوقة: يُحلّ **من النتائج المسموح بها فقط** ثم يُثبَّت رقمًا
 * دقيقًا في المعاملات المُنقّاة — وبعد التثبيت لا بحثَ عامًّا بالاسم داخل
 * الأداة.
 *
 * والمعرّفات غير المباشرة (موعد، وصفة، فاتورة، زيارة، أمر معمل، تحليل
 * سيفالو، مستند، خطة علاج) تُحلّ كلها إلى مريضها ثم يُطبَّق عليها
 * canAccessPatient والصلاحية الخاصة بالموارد — لا يكفي امتلاك المعرّف.
 */

import {
  findPatientsByExactFileNumber,
  findPatientsByExactPhone,
  getAppointment,
  listAppointmentsByDate,
  getCephAnalysisForCompare,
  getClinicalVisit,
  getDocumentForDownload,
  getInvoice,
  getLabOrderById,
  getPatient,
  getPlan,
  getPrescription,
  searchPatients,
  CLINIC_TIME_ZONE,
  type PatientSummary,
} from "../db";
import { classifyStaffPatientTerm } from "../patient-visible-id";
import { clinicDateString } from "../schedule";
import { canAccessPatient } from "../patient-access";
import type { SessionPayload } from "../auth";
import type { AiResourceKind, AiToolPolicy } from "./policy";
import type { AiToolContext, ToolExecutionResult } from "./types";

/** يبني حمولة جلسة من سياق الأداة — الهوية من الخادم لا من العميل. */
export function toSessionPayload(context: AiToolContext): SessionPayload {
  return {
    userId: context.userId ?? 1,
    username: context.username || context.userName || "anonymous",
    role: (context.role || context.userRole || "doctor") as string,
    expiresAt: Date.now() + 3600_000,
    partyId: context.doctorPartyId ?? undefined,
  };
}

export type PatientResolution =
  | { kind: "pinned"; patientId: number; patientName: string }
  | { kind: "disambiguation"; message: string }
  | { kind: "notFound"; message: string }
  | { kind: "denied" };

// Internal IDs are not staff-entered file numbers. Reject coercion of booleans,
// arrays, hex and exponent notation rather than silently retargeting a request.
function parsePositiveId(value: unknown): number | null {
  if (typeof value !== "number" &&
      (typeof value !== "string" || !/^[0-9]+$/.test(value.trim()))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function scopeIdFor(context: AiToolContext): number | null {
  if (context.role !== "doctor" && context.userRole !== "doctor") return null;
  if (context.canViewAllPatients || context.permissions?.canViewAllPatients) return null;
  return context.doctorPartyId ?? null;
}

/**
 * تثبيت هوية المريض من معاملات غير موثوقة.
 *
 * - `patientId` معطى: يُتحقق من الوصول (canAccessPatient) — الرفض لا يكشف
 *   شيئًا عما إذا كان المريض موجودًا أصلًا.
 * - `patientName` معطى: البحث **بمجال الطبيب** — فالنتائج نفسها مسموحة،
 *   والتشابه المتعدد يطلب توضيحًا لا يعرض إلا مسموحًا به.
 * - بعد التثبيت يُعاد `patientId` دقيقًا ليحلّ محلّ الاسم في المعاملات.
 */
export async function resolvePatientForTool(
  params: Record<string, any>,
  context: AiToolContext,
): Promise<PatientResolution> {
  const session = toSessionPayload(context);

  const name = typeof params.patientName === "string" ? params.patientName.trim() : "";
  const classified = classifyStaffPatientTerm(name);
  const rawId = parsePositiveId(params.patientId);
  if (params.patientId != null && rawId === null) return { kind: "denied" };
  if (rawId !== null) {
    const allowed = await canAccessPatient(session, rawId).catch(() => false);
    if (!allowed) return { kind: "denied" };
    const patient = await getPatient(rawId).catch(() => null);
    if (!patient || patient.id !== rawId) return { kind: "denied" };
    if ((classified.kind === "prefixed_file_number" || classified.kind === "short_paper_file_number") &&
        patient.patientNumber.trim().toUpperCase() !== classified.fileNumber.trim().toUpperCase()) {
      return { kind: "denied" };
    }
    // A typed phone / long visible number must agree with the pinned internal
    // ID as well. A shared phone is acceptable only if the pinned patient is
    // among the exact matches; a failed lookup must never retarget the action.
    if (classified.kind === "phone_or_file_number") {
      const matches = await findPatientsByExactPhone(
        classified.rawTerm, classified.normalizedPhone, scopeIdFor(context),
      ).catch(() => []);
      if (!matches.some(m => m.id === rawId &&
          m.patientNumber.trim().toUpperCase() === patient.patientNumber.trim().toUpperCase())) {
        return { kind: "denied" };
      }
    }
    return { kind: "pinned", patientId: rawId, patientName: patient.fullName };
  }

  if (!name) return { kind: "notFound", message: "يرجى تحديد المريض بالاسم أو رقم الملف." };

  const scopeId = scopeIdFor(context);
  let matches: PatientSummary[] = [];

  // فصل رقم الملف الظاهر الذي يكتبه الموظف عن المعرّف الداخلي للتطبيق:
  // الأرقام الورقية القصيرة وذات البادئة والهواتف المشتركة تُطابق بدقة من قاعدة البيانات.
  if (
    classified.kind === "prefixed_file_number" ||
    classified.kind === "short_paper_file_number"
  ) {
    matches = await findPatientsByExactFileNumber(classified.fileNumber).catch(() => []);
    matches = matches.filter(m => m.patientNumber.trim().toUpperCase() === classified.fileNumber.trim().toUpperCase());
    if (new Set(matches.map(m => m.id)).size > 1) return { kind: "denied" };
  } else if (classified.kind === "phone_or_file_number") {
    matches = await findPatientsByExactPhone(
      classified.rawTerm,
      classified.normalizedPhone,
      scopeId,
    ).catch(() => []);
  } else {
    matches = await searchPatients(classified.term, 10, scopeId).catch(() => []);
  }

  // Search scope is only a query optimization: verify every returned identity
  // against the current patient access guard before pinning or listing names.
  const access = await Promise.all(matches.map(m => canAccessPatient(session, m.id).catch(() => false)));
  const authorized = matches.filter((_m, i) => access[i]);
  if (matches.length > 0 && authorized.length === 0) return { kind: "denied" };
  matches = authorized;
  if (matches.length === 0) {
    return {
      kind: "notFound",
      message: `لم أجد مريضًا يطابق «${name}»${scopeId ? " ضمن الحالات المسندة إليك" : ""}.`,
    };
  }
  if (matches.length > 1) {
    const list = matches
      .map((m) => `• **${m.fullName}** (ملف: \`${m.patientNumber}\`)`)
      .join("\n");
    return {
      kind: "disambiguation",
      message: `يوجد أكثر من مريض يطابق «${name}» — لم يتم اختيار ملف بالتخمين:\n${list}\n\nيرجى تحديد رقم الملف المطلوب بدقة.`,
    };
  }
  const selected = matches[0];
  const patient = await getPatient(selected.id).catch(() => null);
  if (!patient || patient.id !== selected.id ||
      patient.patientNumber.trim().toUpperCase() !== selected.patientNumber.trim().toUpperCase()) {
    return { kind: "denied" };
  }
  return { kind: "pinned", patientId: patient.id, patientName: patient.fullName };
}

/** يحلّ معرف موردٍ غير مباشر إلى مريضه — أو null إن لم يوجد. */
export async function resolveResourcePatientId(
  kind: AiResourceKind,
  id: number,
): Promise<number | null> {
  try {
    switch (kind) {
      case "appointment": {
        const record = await getAppointment(id);
        // Never authorize a different appointment returned by an inconsistent lookup.
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "prescription": {
        const record = await getPrescription(id);
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "invoice": {
        const record = await getInvoice(id);
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "visit": {
        const record = await getClinicalVisit(id);
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "labOrder": {
        const record = await getLabOrderById(id);
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "cephAnalysis": {
        const record = await getCephAnalysisForCompare(id);
        return record?.id === id ? record.patientId ?? null : null;
      }
      case "document": {
        const record = await getDocumentForDownload(id);
        return record?.document?.id === id ? record.document.patientId ?? null : null;
      }
      case "treatmentPlan": {
        const record = await getPlan(id, clinicDateString(new Date(), CLINIC_TIME_ZONE));
        return record?.id === id ? record.patientId ?? null : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** المعرفات المباشرة التي تقبلها الأداة حسب نوع مواردها. */
const RESOURCE_PARAM_OF: Partial<Record<AiResourceKind, string>> = {
  appointment: "appointmentId",
  prescription: "prescriptionId",
  invoice: "invoiceId",
  visit: "visitId",
  labOrder: "labOrderId",
  cephAnalysis: "cephAnalysisId",
  document: "documentId",
  treatmentPlan: "treatmentPlanId",
};

export interface ScopingOutcome {
  /** المعاملات بعد التثبيت والتنقية — هذه وحدها تصل إلى الأداة. */
  sanitizedParams: Record<string, any>;
  /** رقم المريض المثبَّت إن حُلّ. */
  patientId?: number;
  patientName?: string;
  /** نتيجة تُعرض فورًا بدل التنفيذ (رفض عزل / توضيح / عدم وجود). */
  refusal?: ToolExecutionResult;
}

/**
 * بوابة العزل والتثبيت الموحدة قبل تنفيذ أي أداة — تُطبَّق في التنفيذ الأول
 * وفي التنفيذ بعد التأكيد معًا، فالإعادة تُعيد فحص الملكية من جديد.
 */
export async function applyPatientScoping(
  policy: AiToolPolicy,
  params: Record<string, any>,
  context: AiToolContext,
): Promise<ScopingOutcome> {
  const sanitized: Record<string, any> = { ...params };
  if (!policy.patientScoped && !policy.resourceKinds?.length) {
    return { sanitizedParams: sanitized };
  }

  /* ١) الموارد غير المباشرة: معرّف المورد يُحلّ إلى مريضه ثم يُفحص الوصول. */
  if (policy.resourceKinds?.length) {
    const session = toSessionPayload(context);
    for (const kind of policy.resourceKinds) {
      const paramName = RESOURCE_PARAM_OF[kind];
      if (!paramName) continue;
      if (sanitized[paramName] == null) continue;
      const rawResourceId = parsePositiveId(sanitized[paramName]);
      if (rawResourceId === null) {
        return { sanitizedParams: sanitized, refusal: { success: false, textSummary: DENIED_TEXT } };
      }
      sanitized[paramName] = rawResourceId;
      const patientId = await resolveResourcePatientId(kind, rawResourceId);
      const allowed = patientId != null && await canAccessPatient(session, patientId).catch(() => false);
      if (patientId == null || !allowed ||
          (sanitized.patientId != null && parsePositiveId(sanitized.patientId) !== patientId)) {
        return { sanitizedParams: sanitized, refusal: { success: false, textSummary: DENIED_TEXT } };
      }
      sanitized.patientId = patientId;
      if (!sanitized.patientName) {
        const patient = await getPatient(patientId).catch(() => null);
        if (patient) sanitized.patientName = patient.fullName;
      }
    }
  }

  /* ٢) هوية المريض: تثبيتها من المسموح به فقط. */
  if (policy.patientScoped) {
    const resolution = await resolvePatientForTool(sanitized, context);
    if (resolution.kind === "denied") {
      return {
        sanitizedParams: sanitized,
        refusal: { success: false, textSummary: DENIED_TEXT, warnings: ["عزل الأطباء: مريض غير مسند"] },
      };
    }
    if (resolution.kind === "notFound") {
      return {
        sanitizedParams: sanitized,
        refusal: { success: false, textSummary: resolution.message },
      };
    }
    if (resolution.kind === "disambiguation") {
      return {
        sanitizedParams: sanitized,
        refusal: { success: false, textSummary: resolution.message },
      };
    }
    /* المريض مثبَّت: المعاملات تحمل رقمه الدقيق، وبعد التثبيت لا بحث بالاسم. */
    sanitized.patientId = resolution.patientId;
    sanitized.patientName = resolution.patientName;
    // Bind an exact appointment before the confirmation is signed. A patient
    // name is never a fallback after identity resolution.
    if (policy.canonicalName === "update_appointment_status" && sanitized.appointmentId == null) {
      const today = context.todayISO || clinicDateString(new Date(), CLINIC_TIME_ZONE);
      const appointments = await listAppointmentsByDate(today).catch(() => null);
      const matches = appointments?.filter(a => a.patientId === resolution.patientId);
      if (!matches || matches.length !== 1 || parsePositiveId(matches[0].id) !== matches[0].id) {
        return {
          sanitizedParams: sanitized,
          refusal: { success: false, textSummary: "تعذر تحديد موعد واحد للمريض. يرجى تحديد رقم الموعد من الجدول." },
        };
      }
      const match = matches[0];
      const current = await getAppointment(match.id).catch(() => null);
      if (!current || current.id !== match.id || current.patientId !== resolution.patientId) {
        return { sanitizedParams: sanitized, refusal: { success: false, textSummary: DENIED_TEXT } };
      }
      sanitized.appointmentId = match.id;
    }
    return {
      sanitizedParams: sanitized,
      patientId: resolution.patientId,
      patientName: resolution.patientName,
    };
  }

  return { sanitizedParams: sanitized };
}

const DENIED_TEXT =
  "🔒 **تنبيه أمني:** ليس لديك صلاحية للوصول إلى هذا المريض (عزل الكادر السريري).";

