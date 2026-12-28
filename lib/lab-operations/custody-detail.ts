import "server-only";
import type { DbClient } from "../db";
import {
  LAB_EXCEPTION_LABEL,
  LAB_NEXT_ACTION_LABEL,
  LAB_PIECE_LOCATION_LABEL,
  type LabAppointmentPurpose,
  type LabContactChannel,
  type LabContactOutcome,
  type LabContactTargetKind,
  type LabCustodyStageCode,
  type LabExceptionCode,
  type LabHandoffProofKind,
  type LabOrderCustodyDetail,
  type LabPieceLocation,
} from "../lab-operations-custody-types";
import { dateYmd, hasPhysicalDrawer, resolveSubstituteFor, stageLabel } from "./shared";

/** Reads full custody state, 8-handoff + 9th doctor-close trail, linked appointments,
 * contact attempts, and open exceptions for a single order (NEVER returns costs). */
export async function getLabOrderCustodyDetailOn(
  client: Pick<DbClient, "query">,
  orderId: number,
): Promise<LabOrderCustodyDetail | null> {
  const { rows: orderRows } = await client.query<{
    id: number;
    patient_id: number;
    patient_name: string;
    patient_number: string | null;
    work_type: string;
    lab_name: string;
    party_id: number | null;
    status: string;
    financial_status: string | null;
    payable_id: number | null;
    priority: string;
    sent_date: Date | string;
    due_date: Date | string;
    requires_try_in: boolean | null;
    piece_location: LabPieceLocation | null;
    storage_drawer: string | null;
    storage_slot: string | null;
    custody_nurse_user_id: number | null;
    custody_nurse_name: string | null;
    coordinator_user_id: number | null;
    coordinator_name: string | null;
    closing_doctor_user_id: number | null;
    closing_doctor_name: string | null;
    next_action_code: string | null;
    next_action_due_at: Date | string | null;
    next_action_owner_user_id: number | null;
    next_action_owner_name: string | null;
    current_cycle_no: number;
    try_in_ready_at: Date | string | null;
    final_ready_at: Date | string | null;
    doctor_closed_at: Date | string | null;
    doctor_closed_by_name: string | null;
    doctor_closing_notes: string | null;
    agreement_snapshot: Record<string, unknown> | null;
  }>(
    `SELECT o.id, o.patient_id, p.full_name AS patient_name, p.patient_number,
            o.work_type, o.lab_name, o.party_id, o.status, o.financial_status, o.payable_id,
            o.priority, o.sent_date, o.due_date,
            o.requires_try_in, o.piece_location, o.storage_drawer, o.storage_slot,
            o.custody_nurse_user_id,
            COALESCE(NULLIF(TRIM(nu.display_name), ''), nu.username) AS custody_nurse_name,
            o.coordinator_user_id,
            COALESCE(NULLIF(TRIM(cu.display_name), ''), cu.username) AS coordinator_name,
            o.closing_doctor_user_id,
            COALESCE(NULLIF(TRIM(du.display_name), ''), du.username) AS closing_doctor_name,
            o.next_action_code, o.next_action_due_at, o.next_action_owner_user_id,
            COALESCE(NULLIF(TRIM(ou.display_name), ''), ou.username) AS next_action_owner_name,
            o.current_cycle_no, o.try_in_ready_at, o.final_ready_at,
            o.doctor_closed_at,
            COALESCE(NULLIF(TRIM(dcu.display_name), ''), dcu.username) AS doctor_closed_by_name,
            o.doctor_closing_notes, o.agreement_snapshot
       FROM lab_orders o
       JOIN patients p ON p.id = o.patient_id
       LEFT JOIN users nu ON nu.id = o.custody_nurse_user_id
       LEFT JOIN users cu ON cu.id = o.coordinator_user_id
       LEFT JOIN users du ON du.id = o.closing_doctor_user_id
       LEFT JOIN users ou ON ou.id = o.next_action_owner_user_id
       LEFT JOIN users dcu ON dcu.id = o.doctor_closed_by_user_id
      WHERE o.id = $1`,
    [orderId],
  );
  const order = orderRows[0];
  if (!order) return null;

  const [handoffsRes, apptsRes, contactsRes, exceptionsRes, nurseEff, coordEff, docEff] = await Promise.all([
    client.query<{
      id: string | number;
      cycle_no: number;
      stage_code: LabCustodyStageCode;
      applicability: "recorded" | "not_applicable";
      location_after: LabPieceLocation;
      storage_drawer: string | null;
      storage_slot: string | null;
      handed_by_user_id: number | null;
      handed_by_label: string | null;
      received_by_user_id: number | null;
      received_by_label: string | null;
      recorded_by_user_id: number;
      recorded_by_name: string;
      proof_kind: LabHandoffProofKind;
      paper_receipt_ref: string | null;
      courier_name: string | null;
      notes: string | null;
      occurred_at: Date | string;
    }>(
      `SELECT id, cycle_no, stage_code, applicability, location_after, storage_drawer, storage_slot,
              handed_by_user_id, handed_by_label, received_by_user_id, received_by_label,
              recorded_by_user_id, recorded_by_name, proof_kind, paper_receipt_ref, courier_name, notes, occurred_at
         FROM lab_custody_handoffs
        WHERE lab_order_id = $1
        ORDER BY cycle_no ASC, occurred_at ASC, id ASC`,
      [orderId],
    ),
    client.query<{
      id: number;
      scheduled_date: Date | string;
      scheduled_time: string;
      duration_minutes: number;
      lab_appointment_purpose: LabAppointmentPurpose;
      status: string;
      doctor_id: number | null;
      doctor_name: string | null;
    }>(
      `SELECT a.id, a.scheduled_date, a.scheduled_time::text, a.duration_minutes,
              a.lab_appointment_purpose, a.status, a.doctor_id, pt.name AS doctor_name
         FROM appointments a
         LEFT JOIN parties pt ON pt.id = a.doctor_id
        WHERE a.lab_order_id = $1
        ORDER BY a.scheduled_date DESC, a.scheduled_time DESC, a.id DESC`,
      [orderId],
    ),
    client.query<{
      id: string | number;
      target_kind: LabContactTargetKind;
      channel: LabContactChannel;
      outcome: LabContactOutcome;
      next_attempt_at: Date | string | null;
      notes: string | null;
      recorded_by_name: string;
      created_at: Date | string;
    }>(
      `SELECT id, target_kind, channel, outcome, next_attempt_at, notes, recorded_by_name, created_at
         FROM lab_contact_attempts
        WHERE lab_order_id = $1
        ORDER BY created_at DESC, id DESC`,
      [orderId],
    ),
    client.query<{
      id: string | number;
      exception_code: LabExceptionCode;
      severity: "info" | "warning" | "critical";
      status: "open" | "acknowledged" | "resolved";
      escalated_to_owner: boolean;
      assigned_user_id: number | null;
      assigned_user_name: string | null;
      summary: string;
      detected_at: Date | string;
      resolved_at: Date | string | null;
      resolution_note: string | null;
    }>(
      `SELECT e.id, e.exception_code, e.severity, e.status, e.escalated_to_owner,
              e.assigned_user_id, COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS assigned_user_name,
              e.summary, e.detected_at, e.resolved_at, e.resolution_note
         FROM lab_exceptions e
         LEFT JOIN users u ON u.id = e.assigned_user_id
        WHERE e.lab_order_id = $1
        ORDER BY (e.status = 'resolved') ASC, e.escalated_to_owner DESC, e.detected_at DESC`,
      [orderId],
    ),
    resolveSubstituteFor(client, orderId, "custody_nurse", order.custody_nurse_user_id),
    resolveSubstituteFor(client, orderId, "coordinator", order.coordinator_user_id),
    resolveSubstituteFor(client, orderId, "closing_doctor", order.closing_doctor_user_id),
  ]);

  const toIso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);
  const currentTryInReceived = hasPhysicalDrawer(order) && handoffsRes.rows.some(
    (h) => h.cycle_no === order.current_cycle_no && h.stage_code === "try_in_receive" && h.applicability === "recorded" && h.location_after === "clinic_drawer",
  );
  const currentFinalReceived = hasPhysicalDrawer(order) && handoffsRes.rows.some(
    (h) => h.cycle_no === order.current_cycle_no && h.stage_code === "final_receive" && h.applicability === "recorded" && h.location_after === "clinic_drawer",
  );
  const lastHandoff = handoffsRes.rows[handoffsRes.rows.length - 1];

  return {
    orderId: order.id,
    reference: `RX-${order.id}`,
    patientId: order.patient_id,
    patientName: order.patient_name,
    patientNumber: order.patient_number,
    workType: order.work_type,
    labName: order.lab_name,
    partyId: order.party_id,
    status: order.status,
    financialStatus: order.financial_status,
    hasPayableLink: Boolean(order.payable_id),
    priority: order.priority,
    sentDate: dateYmd(order.sent_date),
    dueDate: dateYmd(order.due_date),
    requiresTryIn: order.requires_try_in,
    pieceLocation: order.piece_location,
    pieceLocationLabel: order.piece_location ? (LAB_PIECE_LOCATION_LABEL[order.piece_location] ?? order.piece_location) : "غير محدد (قديم)",
    storageDrawer: order.storage_drawer,
    storageSlot: order.storage_slot,
    currentCycleNo: order.current_cycle_no,
    tryInReadyAt: toIso(order.try_in_ready_at),
    finalReadyAt: toIso(order.final_ready_at),
    currentTryInReceived,
    currentFinalReceived,
    doctorClosedAt: toIso(order.doctor_closed_at),
    doctorClosedByName: order.doctor_closed_by_name,
    doctorClosingNotes: order.doctor_closing_notes,
    nextActionCode: order.next_action_code,
    nextActionLabel: order.next_action_code ? (LAB_NEXT_ACTION_LABEL[order.next_action_code] ?? order.next_action_code) : null,
    nextActionDueAt: toIso(order.next_action_due_at),
    nextActionOwnerUserId: order.next_action_owner_user_id,
    nextActionOwnerName: order.next_action_owner_name,
    lastHandedBy: lastHandoff?.handed_by_label ?? null,
    lastReceivedBy: lastHandoff?.received_by_label ?? null,
    responsibilities: {
      custodyNurse: { userId: order.custody_nurse_user_id, name: order.custody_nurse_name, effectiveUserId: nurseEff.effectiveUserId, effectiveName: nurseEff.effectiveName, substituteReason: nurseEff.reason },
      coordinator: { userId: order.coordinator_user_id, name: order.coordinator_name, effectiveUserId: coordEff.effectiveUserId, effectiveName: coordEff.effectiveName, substituteReason: coordEff.reason },
      closingDoctor: { userId: order.closing_doctor_user_id, name: order.closing_doctor_name, effectiveUserId: docEff.effectiveUserId, effectiveName: docEff.effectiveName, substituteReason: docEff.reason },
    },
    handoffs: handoffsRes.rows.map((h) => ({
      id: Number(h.id),
      cycleNo: h.cycle_no,
      stageCode: h.stage_code,
      stageLabelAr: stageLabel(h.stage_code),
      applicability: h.applicability,
      locationAfter: h.location_after,
      storageDrawer: h.storage_drawer,
      storageSlot: h.storage_slot,
      handedByUserId: h.handed_by_user_id,
      handedByLabel: h.handed_by_label,
      receivedByUserId: h.received_by_user_id,
      receivedByLabel: h.received_by_label,
      recordedByUserId: h.recorded_by_user_id,
      recordedByName: h.recorded_by_name,
      proofKind: h.proof_kind,
      paperReceiptRef: h.paper_receipt_ref,
      courierName: h.courier_name,
      notes: h.notes,
      occurredAt: new Date(h.occurred_at).toISOString(),
    })),
    linkedAppointments: apptsRes.rows.map((a) => ({
      id: a.id,
      scheduledDate: dateYmd(a.scheduled_date),
      scheduledTime: String(a.scheduled_time).slice(0, 5),
      durationMinutes: a.duration_minutes,
      purpose: a.lab_appointment_purpose,
      needsCustodyReview: a.lab_appointment_purpose === "final_delivery" && ["booked", "arrived", "in_visit"].includes(a.status) && !currentFinalReceived,
      status: a.status,
      doctorId: a.doctor_id,
      doctorName: a.doctor_name,
    })),
    contactAttempts: contactsRes.rows.map((c) => ({
      id: Number(c.id),
      targetKind: c.target_kind,
      channel: c.channel,
      outcome: c.outcome,
      nextAttemptAt: toIso(c.next_attempt_at),
      notes: c.notes,
      recordedByName: c.recorded_by_name,
      createdAt: new Date(c.created_at).toISOString(),
    })),
    exceptions: exceptionsRes.rows.map((e) => ({
      id: Number(e.id),
      code: e.exception_code,
      labelAr: LAB_EXCEPTION_LABEL[e.exception_code] ?? e.exception_code,
      severity: e.severity,
      status: e.status,
      escalatedToOwner: e.escalated_to_owner,
      assignedUserId: e.assigned_user_id,
      assignedUserName: e.assigned_user_name,
      summary: e.summary,
      detectedAt: new Date(e.detected_at).toISOString(),
      resolvedAt: toIso(e.resolved_at),
      resolutionNote: e.resolution_note,
    })),
    agreementSnapshot: order.agreement_snapshot ?? null,
  };
}
