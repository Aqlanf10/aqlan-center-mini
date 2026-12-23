import type { DbClient } from "./db";
import {
  LabOperationsCustodyError,
  assignLabResponsibilitiesOn,
  bookLabLinkedAppointmentOn,
  cancelLabOrderPreservingLiabilityOn,
  recordLabContactAttemptOn,
  recordLabCustodyHandoffOn,
  recordLabHandoverOn,
  submitDailyLabPieceAuditOn,
  syncLabExceptionsOn,
  updateLabExceptionOn,
  type LabCustodyActor,
} from "./lab-operations-custody";
import type {
  LabAppointmentPurpose,
  LabContactChannel,
  LabContactOutcome,
  LabCustodyStageCode,
  LabHandoffProofKind,
  LabResponsibilityRole,
} from "./lab-operations-custody-types";

export function parsePositiveLabId(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 && raw <= 2147483647 ? raw : null;
  if (typeof raw === "string" && /^[1-9][0-9]{0,9}$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
  }
  return null;
}

const VALID_STAGES: readonly LabCustodyStageCode[] = [
  "clinic_dispatch",
  "lab_receive",
  "try_in_dispatch",
  "try_in_receive",
  "adjustment_dispatch",
  "adjustment_receive",
  "final_dispatch",
  "final_receive",
  "doctor_close",
];

const VALID_ROLES: readonly LabResponsibilityRole[] = ["custody_nurse", "coordinator", "closing_doctor"];
const VALID_PURPOSES: readonly LabAppointmentPurpose[] = ["try_in", "final_delivery", "adjustment_check"];
const VALID_CHANNELS: readonly LabContactChannel[] = ["phone_call", "whatsapp_manual", "in_person", "sms_manual"];
const VALID_OUTCOMES: readonly LabContactOutcome[] = [
  "answered_booked",
  "answered_needs_followup",
  "no_answer",
  "busy_unreachable",
  "patient_absent_reschedule",
  "doctor_absent_reschedule",
  "lab_confirmed_eta",
  "lab_delayed",
];
const VALID_OBSERVED = ["present_matched", "present_wrong_drawer", "missing", "unexpected_piece"] as const;

export async function dispatchLabOperationOn(
  client: DbClient,
  source: Record<string, unknown>,
  actor: LabCustodyActor,
) {
  const action = typeof source.action === "string" ? source.action.trim() : "";
  if (!action) {
    throw new LabOperationsCustodyError("invalid_lab_operation", 400, "حدّد نوع العملية المطلوبة في إدارة المعمل.");
  }

  if (action === "record_handoff") {
    const orderId = parsePositiveLabId(source.orderId);
    const stageCode = typeof source.stageCode === "string" ? source.stageCode.trim() : "";
    if (!orderId || !VALID_STAGES.includes(stageCode as LabCustodyStageCode)) {
      throw new LabOperationsCustodyError("invalid_handoff_payload", 400, "رقم الطلب أو مرحلة التسليم غير صالحة.");
    }
    return await recordLabCustodyHandoffOn(
      client,
      {
        orderId,
        stageCode: stageCode as LabCustodyStageCode,
        applicability: source.applicability === "not_applicable" ? "not_applicable" : "recorded",
        proofKind: typeof source.proofKind === "string" ? (source.proofKind as LabHandoffProofKind) : undefined,
        storageDrawer: typeof source.storageDrawer === "string" ? source.storageDrawer : null,
        storageSlot: typeof source.storageSlot === "string" ? source.storageSlot : null,
        handedByUserId: parsePositiveLabId(source.handedByUserId),
        handedByLabel: typeof source.handedByLabel === "string" ? source.handedByLabel : null,
        receivedByUserId: parsePositiveLabId(source.receivedByUserId),
        receivedByLabel: typeof source.receivedByLabel === "string" ? source.receivedByLabel : null,
        paperReceiptRef: typeof source.paperReceiptRef === "string" ? source.paperReceiptRef : null,
        courierName: typeof source.courierName === "string" ? source.courierName : null,
        notes: typeof source.notes === "string" ? source.notes : null,
        idempotencyKey: typeof source.idempotencyKey === "string" ? source.idempotencyKey : null,
      },
      actor,
    );
  }

  if (action === "assign_owners") {
    const orderId = parsePositiveLabId(source.orderId);
    if (!orderId) throw new LabOperationsCustodyError("invalid_order_id", 400, "رقم أمر المعمل غير صالح.");
    const detail = await assignLabResponsibilitiesOn(
      client,
      {
        orderId,
        custodyNurseUserId: source.custodyNurseUserId === null ? null : source.custodyNurseUserId !== undefined ? parsePositiveLabId(source.custodyNurseUserId) : undefined,
        coordinatorUserId: source.coordinatorUserId === null ? null : source.coordinatorUserId !== undefined ? parsePositiveLabId(source.coordinatorUserId) : undefined,
        closingDoctorUserId: source.closingDoctorUserId === null ? null : source.closingDoctorUserId !== undefined ? parsePositiveLabId(source.closingDoctorUserId) : undefined,
        nextActionOwnerUserId: source.nextActionOwnerUserId === null ? null : source.nextActionOwnerUserId !== undefined ? parsePositiveLabId(source.nextActionOwnerUserId) : undefined,
        requiresTryIn: typeof source.requiresTryIn === "boolean" ? source.requiresTryIn : undefined,
      },
      actor,
    );
    return { detail };
  }

  if (action === "record_handover") {
    const roleKind = typeof source.roleKind === "string" ? source.roleKind : "";
    const primaryUserId = parsePositiveLabId(source.primaryUserId);
    const substituteUserId = parsePositiveLabId(source.substituteUserId);
    if (!VALID_ROLES.includes(roleKind as LabResponsibilityRole) || !primaryUserId || !substituteUserId) {
      throw new LabOperationsCustodyError("invalid_handover_payload", 400, "بيانات تحويل المسؤولية للبديل غير مكتملة.");
    }
    return await recordLabHandoverOn(
      client,
      {
        roleKind: roleKind as LabResponsibilityRole,
        orderId: parsePositiveLabId(source.orderId),
        primaryUserId,
        substituteUserId,
        effectiveTo: typeof source.effectiveTo === "string" ? source.effectiveTo : null,
        reason: typeof source.reason === "string" ? source.reason : "",
      },
      actor,
    );
  }

  if (action === "book_lab_appointment") {
    const orderId = parsePositiveLabId(source.orderId);
    const purpose = typeof source.purpose === "string" ? source.purpose : "";
    if (!orderId || !VALID_PURPOSES.includes(purpose as LabAppointmentPurpose)) {
      throw new LabOperationsCustodyError("invalid_appointment_payload", 400, "بيانات حجز الموعد المرتبط بأمر المعمل غير صالحة.");
    }
    return await bookLabLinkedAppointmentOn(
      client,
      {
        orderId,
        purpose: purpose as LabAppointmentPurpose,
        date: typeof source.date === "string" ? source.date : "",
        time: typeof source.time === "string" ? source.time : "",
        durationMinutes: typeof source.durationMinutes === "number" ? source.durationMinutes : undefined,
        doctorId: parsePositiveLabId(source.doctorId),
        note: typeof source.note === "string" ? source.note : null,
        idempotencyKey: typeof source.idempotencyKey === "string" ? source.idempotencyKey : null,
      },
      actor,
    );
  }

  if (action === "record_contact_attempt") {
    const orderId = parsePositiveLabId(source.orderId);
    const targetKind = source.targetKind === "lab" ? "lab" : source.targetKind === "patient" ? "patient" : null;
    const channel = typeof source.channel === "string" && VALID_CHANNELS.includes(source.channel as LabContactChannel)
      ? (source.channel as LabContactChannel)
      : null;
    const outcome = typeof source.outcome === "string" && VALID_OUTCOMES.includes(source.outcome as LabContactOutcome)
      ? (source.outcome as LabContactOutcome)
      : null;
    if (!orderId || !targetKind || !channel || !outcome) {
      throw new LabOperationsCustodyError("invalid_contact_attempt", 400, "بيانات محاولة التواصل غير مكتملة.");
    }
    return await recordLabContactAttemptOn(
      client,
      {
        orderId,
        appointmentId: parsePositiveLabId(source.appointmentId),
        targetKind,
        channel,
        outcome,
        nextAttemptAt: typeof source.nextAttemptAt === "string" ? source.nextAttemptAt : null,
        notes: typeof source.notes === "string" ? source.notes : null,
        idempotencyKey: typeof source.idempotencyKey === "string" ? source.idempotencyKey : null,
      },
      actor,
    );
  }

  if (action === "submit_daily_piece_audit") {
    const itemsRaw = Array.isArray(source.items) ? source.items : null;
    if (!itemsRaw) throw new LabOperationsCustodyError("invalid_audit_items", 400, "قائمة القطع للمطابقة مطلوبة.");
    const items = itemsRaw.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      const oid = parsePositiveLabId(row.orderId);
      const observedStatus = typeof row.observedStatus === "string" && (VALID_OBSERVED as readonly string[]).includes(row.observedStatus)
        ? (row.observedStatus as (typeof VALID_OBSERVED)[number])
        : null;
      if (!oid || !observedStatus) return [];
      return [{
        orderId: oid,
        observedStatus,
        observedDrawer: typeof row.observedDrawer === "string" ? row.observedDrawer : null,
        observedSlot: typeof row.observedSlot === "string" ? row.observedSlot : null,
        notes: typeof row.notes === "string" ? row.notes : null,
      }];
    });
    return await submitDailyLabPieceAuditOn(
      client,
      {
        auditDate: typeof source.auditDate === "string" ? source.auditDate : undefined,
        items,
        notes: typeof source.notes === "string" ? source.notes : null,
        idempotencyKey: typeof source.idempotencyKey === "string" ? source.idempotencyKey : null,
      },
      actor,
    );
  }

  if (action === "acknowledge_exception" || action === "resolve_exception") {
    const exceptionId = parsePositiveLabId(source.exceptionId);
    if (!exceptionId) throw new LabOperationsCustodyError("invalid_exception_id", 400, "معرّف الاستثناء غير صالح.");
    return await updateLabExceptionOn(
      client,
      {
        exceptionId,
        action: action === "resolve_exception" ? "resolve" : "acknowledge",
        resolutionNote: typeof source.resolutionNote === "string" ? source.resolutionNote : null,
      },
      actor,
    );
  }

  if (action === "cancel_order") {
    const orderId = parsePositiveLabId(source.orderId);
    if (!orderId) throw new LabOperationsCustodyError("invalid_order_id", 400, "رقم أمر المعمل غير صالح.");
    return await cancelLabOrderPreservingLiabilityOn(
      client,
      {
        orderId,
        reason: typeof source.reason === "string" ? source.reason : "",
      },
      actor,
    );
  }

  if (action === "sync_exceptions") {
    return await syncLabExceptionsOn(client);
  }

  throw new LabOperationsCustodyError("unknown_lab_operation", 400, "عملية المعمل المطلوبة غير معروفة.");
}
