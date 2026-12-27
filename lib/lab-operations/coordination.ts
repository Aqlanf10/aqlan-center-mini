import "server-only";
import { insertAppointmentOnClient, type DbClient } from "../db";
import type {
  LabAppointmentPurpose,
  LabContactChannel,
  LabContactOutcome,
  LabContactTargetKind,
  LabExceptionCode,
  LabOrderCustodyDetail,
  LabPieceLocation,
  LabResponsibilityRole,
} from "../lab-operations-custody-types";
import { getLabOrderCustodyDetailOn } from "./custody-detail";
import {
  cleanText,
  dateYmd,
  hasCurrentClinicReceipt,
  insertAuditTx,
  insertLabTrackingTx,
  isLegacyCustody,
  LabOperationsCustodyError,
  openOrTouchExceptionTx,
  resolveActiveUser,
  resolveExceptionsTx,
  type LabCustodyActor,
} from "./shared";

/** Assigns real system user accounts for Custody Nurse, Coordinator, and Closing Doctor. */
export async function assignLabResponsibilitiesOn(
  client: DbClient,
  input: {
    orderId: number;
    custodyNurseUserId?: number | null;
    coordinatorUserId?: number | null;
    closingDoctorUserId?: number | null;
    nextActionOwnerUserId?: number | null;
    requiresTryIn?: boolean | null;
  },
  actor: LabCustodyActor,
): Promise<LabOrderCustodyDetail> {
  const { rows: orderRows } = await client.query<{ id: number; patient_id: number; status: string }>(
    `SELECT id, patient_id, status FROM lab_orders WHERE id = $1 FOR UPDATE`,
    [input.orderId],
  );
  const order = orderRows[0];
  if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية متابعة ملف هذا المريض.");
  }

  const nurse = input.custodyNurseUserId ? await resolveActiveUser(client, input.custodyNurseUserId) : null;
  const coord = input.coordinatorUserId ? await resolveActiveUser(client, input.coordinatorUserId) : null;
  const doc = input.closingDoctorUserId ? await resolveActiveUser(client, input.closingDoctorUserId) : null;
  const nextOwner = input.nextActionOwnerUserId ? await resolveActiveUser(client, input.nextActionOwnerUserId) : null;

  await client.query(
    `UPDATE lab_orders
        SET custody_nurse_user_id = CASE WHEN $2::boolean THEN $3::int ELSE custody_nurse_user_id END,
            coordinator_user_id = CASE WHEN $4::boolean THEN $5::int ELSE coordinator_user_id END,
            closing_doctor_user_id = CASE WHEN $6::boolean THEN $7::int ELSE closing_doctor_user_id END,
            next_action_owner_user_id = CASE WHEN $8::boolean THEN $9::int ELSE next_action_owner_user_id END,
            requires_try_in = CASE WHEN $10::boolean THEN $11::boolean ELSE requires_try_in END
      WHERE id = $1`,
    [
      order.id,
      input.custodyNurseUserId !== undefined,
      nurse?.id ?? null,
      input.coordinatorUserId !== undefined,
      coord?.id ?? null,
      input.closingDoctorUserId !== undefined,
      doc?.id ?? null,
      input.nextActionOwnerUserId !== undefined,
      nextOwner?.id ?? null,
      input.requiresTryIn !== undefined,
      input.requiresTryIn ?? null,
    ],
  );

  if (nurse || coord || doc) {
    await resolveExceptionsTx(client, order.id, ["unassigned_owner"], actor, "تعيين المسؤولين من حسابات النظام.");
  }
  await insertLabTrackingTx(client, order.id, "responsibility_assigned", order.status, order.status, "تحديث مسؤولي المتابعة والحيازة", actor);
  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_order",
    order.id,
    `RX-${order.id}`,
    { subAction: "responsibility_assign", custodyNurseUserId: nurse?.id ?? null, coordinatorUserId: coord?.id ?? null, closingDoctorUserId: doc?.id ?? null },
    actor,
  );
  return (await getLabOrderCustodyDetailOn(client, order.id))!;
}

/** Records a formal substitute handover when a primary custodian/coordinator/doctor is absent. */
export async function recordLabHandoverOn(
  client: DbClient,
  input: {
    roleKind: LabResponsibilityRole;
    orderId?: number | null;
    primaryUserId: number;
    substituteUserId: number;
    effectiveTo?: string | null;
    reason: string;
  },
  actor: LabCustodyActor,
): Promise<{ id: number }> {
  const reason = cleanText(input.reason, 400);
  if (!reason || reason.length < 3) {
    throw new LabOperationsCustodyError("handover_reason_required", 400, "سبب تحويل المسؤولية مطلوب (3 أحرف على الأقل).");
  }
  if (input.primaryUserId === input.substituteUserId) {
    throw new LabOperationsCustodyError("handover_same_user", 400, "البديل يجب أن يكون حسابًا مختلفًا عن المسؤول الأساسي.");
  }
  const primary = await resolveActiveUser(client, input.primaryUserId);
  const substitute = await resolveActiveUser(client, input.substituteUserId);

  if (input.orderId) {
    const { rows: orderRows } = await client.query<{ patient_id: number; status: string }>(
      `SELECT patient_id, status FROM lab_orders WHERE id = $1 FOR UPDATE`,
      [input.orderId],
    );
    const order = orderRows[0];
    if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
    if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
      throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية على هذا الطلب.");
    }
    await insertLabTrackingTx(
      client,
      input.orderId,
      "responsibility_handover",
      order.status,
      order.status,
      `تحويل (${input.roleKind}) من ${primary.name} إلى ${substitute.name}: ${reason}`,
      actor,
    );
  }

  const { rows: createdRows } = await client.query<{ id: string | number }>(
    `INSERT INTO lab_responsibility_handovers (
       role_kind, lab_order_id, primary_user_id, substitute_user_id, effective_to, reason, created_by_user_id
     ) VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7)
     RETURNING id`,
    [
      input.roleKind,
      input.orderId ?? null,
      primary.id,
      substitute.id,
      cleanText(input.effectiveTo, 60),
      reason,
      actor.userId,
    ],
  );
  const createdId = Number(createdRows[0].id);

  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_order",
    input.orderId ?? "clinic",
    input.orderId ? `RX-${input.orderId}` : "نطاق العيادة",
    { subAction: "responsibility_handover", handoverId: createdId, roleKind: input.roleKind, primaryUserId: primary.id, substituteUserId: substitute.id, reason },
    actor,
  );
  return { id: createdId };
}

/** Books an appointment linked to `lab_order_id` + purpose, refusing `final_delivery`
 * until the current final piece is in the clinic drawer. */
export async function bookLabLinkedAppointmentOn(
  client: DbClient,
  input: {
    orderId: number;
    purpose: LabAppointmentPurpose;
    date: string;
    time: string;
    durationMinutes?: number;
    doctorId?: number | null;
    note?: string | null;
    idempotencyKey?: string | null;
  },
  actor: LabCustodyActor,
): Promise<{ replayed: boolean; appointmentId: number; detail: LabOrderCustodyDetail }> {
  if (actor.mayBookAppointment === false) {
    throw new LabOperationsCustodyError("appointment_forbidden", 403, "لا تملك صلاحية حجز المواعيد.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}(?::\d{2})?$/.test(input.time)) {
    throw new LabOperationsCustodyError("invalid_appointment_datetime", 400, "تاريخ أو وقت الموعد غير صالح.");
  }
  const duration = input.durationMinutes && input.durationMinutes >= 5 && input.durationMinutes <= 240 ? input.durationMinutes : 30;
  const { rows: orderRows } = await client.query<{
    id: number;
    patient_id: number;
    doctor_id: number | null;
    status: string;
    work_type: string;
    requires_try_in: boolean | null;
    piece_location: LabPieceLocation | null;
    current_cycle_no: number;
    storage_drawer: string | null;
    storage_slot: string | null;
  }>(
    `SELECT id, patient_id, doctor_id, status, work_type, requires_try_in, piece_location,
            current_cycle_no, storage_drawer, storage_slot
       FROM lab_orders WHERE id = $1 FOR UPDATE`,
    [input.orderId],
  );
  const order = orderRows[0];
  if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية على ملف هذا المريض.");
  }
  if (order.status === "cancelled" || order.status === "delivered") {
    throw new LabOperationsCustodyError("lab_order_closed", 409, "لا يمكن حجز موعد لأمر معمل منتهٍ أو ملغى.");
  }

  const isLegacyUnmigrated = isLegacyCustody(order);
  if (input.purpose === "final_delivery") {
    const finalReady = isLegacyUnmigrated ? order.status === "received" : await hasCurrentClinicReceipt(client, order, "final_receive");
    if (!finalReady) {
      throw new LabOperationsCustodyError(
        "lab_piece_not_final_ready",
        409,
        "القطعة النهائية لم تصل للعيادة بعد؛ وصول التجربة لا يكفي لحجز موعد التركيب النهائي.",
      );
    }
  } else if (input.purpose === "try_in") {
    const tryInReady = isLegacyUnmigrated ? order.status === "received" : await hasCurrentClinicReceipt(client, order, "try_in_receive");
    if (!tryInReady) {
      throw new LabOperationsCustodyError("lab_piece_not_try_in_ready", 409, "قطعة التجربة لم تصل إلى درج العيادة بعد.");
    }
  }

  const idemKey = cleanText(input.idempotencyKey, 120);
  const { rows: existingActiveRows } = await client.query<{
    id: number;
    scheduled_date: Date | string;
    scheduled_time: string;
  }>(
    `SELECT id, scheduled_date, scheduled_time::text
       FROM appointments
      WHERE lab_order_id = $1 AND lab_appointment_purpose = $2 AND status IN ('booked','arrived','in_visit')
      LIMIT 1`,
    [order.id, input.purpose],
  );
  const existingActive = existingActiveRows[0];
  if (existingActive) {
    if (idemKey) {
      const { rows: idemRows } = await client.query<{ id: number }>(
        `SELECT id FROM lab_contact_attempts WHERE lab_order_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [order.id, `appt:${idemKey}`],
      );
      if (idemRows[0] && dateYmd(existingActive.scheduled_date) === input.date && String(existingActive.scheduled_time).startsWith(input.time.slice(0, 5))) {
        return { replayed: true, appointmentId: existingActive.id, detail: (await getLabOrderCustodyDetailOn(client, order.id))! };
      }
    }
    throw new LabOperationsCustodyError("lab_appointment_already_booked", 409, "يوجد موعد نشط بالفعل لهذا الأمر بنفس الغرض (تجربة/تركيب نهائي).");
  }

  const doctorId = input.doctorId ?? order.doctor_id ?? null;
  if (doctorId) {
    const startMins = Number(input.time.slice(0, 2)) * 60 + Number(input.time.slice(3, 5));
    const endMins = startMins + duration;
    const { rows: conflicts } = await client.query<{ id: number }>(
      `SELECT id
         FROM appointments
        WHERE doctor_id = $1
          AND scheduled_date = $2::date
          AND status IN ('booked','arrived','in_visit')
          AND (EXTRACT(HOUR FROM scheduled_time)::int * 60 + EXTRACT(MINUTE FROM scheduled_time)::int) < $4
          AND (EXTRACT(HOUR FROM scheduled_time)::int * 60 + EXTRACT(MINUTE FROM scheduled_time)::int + duration_minutes) > $3
        LIMIT 1`,
      [doctorId, input.date, startMins, endMins],
    );
    if (conflicts[0]) {
      throw new LabOperationsCustodyError("doctor_slot_unavailable", 409, "الطبيب المسؤول مشغول بموعد آخر في هذا التوقيت.");
    }
  }

  const apptType = input.purpose === "final_delivery" ? "prosthetics" : "follow_up";
  const purposeLabel = input.purpose === "final_delivery" ? "تركيب نهائي" : input.purpose === "try_in" ? "تجربة معمل" : "فحص وتعديل";
  const fullNote = cleanText(input.note, 400) ?? `${purposeLabel}: ${order.work_type} — RX-${order.id}`;

  const createdAppt = await insertAppointmentOnClient(client, {
    patientId: order.patient_id,
    date: input.date,
    time: input.time.slice(0, 5),
    durationMinutes: duration,
    appointmentType: apptType,
    note: fullNote,
    doctorId,
  });
  if (!createdAppt) {
    throw new LabOperationsCustodyError("appointment_create_failed", 500, "تعذّر إنشاء الموعد.");
  }

  // Link atomically in the same transaction without modifying lib/db.ts's insertAppointmentOnClient.
  await client.query(
    `UPDATE appointments SET lab_order_id = $2, lab_appointment_purpose = $3 WHERE id = $1`,
    [createdAppt.id, order.id, input.purpose],
  );

  if (idemKey) {
    await client.query(
      `INSERT INTO lab_contact_attempts (
         lab_order_id, appointment_id, target_kind, channel, outcome, notes, recorded_by_user_id, recorded_by_name, idempotency_key
       ) VALUES ($1,$2,'patient','phone_call','answered_booked',$3,$4,$5,$6)
       ON CONFLICT DO NOTHING`,
      [order.id, createdAppt.id, `تأكيد حجز موعد (${purposeLabel}) ليوم ${input.date} ${input.time.slice(0, 5)}`, actor.userId, cleanText(actor.displayName, 120) ?? actor.username, `appt:${idemKey}`],
    );
  }

  await client.query(
    `UPDATE lab_orders
        SET next_action_code = CASE WHEN $2 = 'final_delivery' THEN 'doctor_signoff_close' ELSE 'await_try_in_visit' END,
            next_action_due_at = ($3::date + $4::time)::timestamptz,
            next_action_owner_user_id = COALESCE(closing_doctor_user_id, next_action_owner_user_id)
      WHERE id = $1`,
    [order.id, input.purpose, input.date, input.time.slice(0, 5)],
  );

  await resolveExceptionsTx(
    client,
    order.id,
    ["arrived_without_appointment", "patient_absent_needs_reschedule", "doctor_absent_needs_reschedule"],
    actor,
    `حُجز موعد ${purposeLabel} (#${createdAppt.id}) ليوم ${input.date}.`,
  );
  await insertLabTrackingTx(client, order.id, "appointment_linked", order.status, order.status, `ربط موعد #${createdAppt.id} (${purposeLabel}) في ${input.date} ${input.time.slice(0, 5)}`, actor);
  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_order",
    order.id,
    `RX-${order.id}`,
    { subAction: "appointment_link", appointmentId: createdAppt.id, purpose: input.purpose, date: input.date, time: input.time.slice(0, 5), doctorId },
    actor,
  );
  return { replayed: false, appointmentId: createdAppt.id, detail: (await getLabOrderCustodyDetailOn(client, order.id))! };
}

/** Logs manual communication attempt or patient/doctor absence requiring reschedule. */
export async function recordLabContactAttemptOn(
  client: DbClient,
  input: {
    orderId: number;
    appointmentId?: number | null;
    targetKind: LabContactTargetKind;
    channel: LabContactChannel;
    outcome: LabContactOutcome;
    nextAttemptAt?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
  },
  actor: LabCustodyActor,
): Promise<{ replayed: boolean; detail: LabOrderCustodyDetail }> {
  const { rows: orderRows } = await client.query<{
    id: number;
    patient_id: number;
    status: string;
    coordinator_user_id: number | null;
  }>(
    `SELECT id, patient_id, status, coordinator_user_id FROM lab_orders WHERE id = $1 FOR UPDATE`,
    [input.orderId],
  );
  const order = orderRows[0];
  if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية على ملف هذا المريض.");
  }

  const idemKey = cleanText(input.idempotencyKey, 120);
  if (idemKey) {
    const { rows: existingRows } = await client.query<{ outcome: string }>(
      `SELECT outcome FROM lab_contact_attempts WHERE lab_order_id = $1 AND idempotency_key = $2`,
      [order.id, idemKey],
    );
    if (existingRows[0]) {
      if (existingRows[0].outcome !== input.outcome) {
        throw new LabOperationsCustodyError("lab_idempotency_conflict", 409, "استُخدم مفتاح محاولة التواصل لنتيجة مختلفة سابقًا.");
      }
      return { replayed: true, detail: (await getLabOrderCustodyDetailOn(client, order.id))! };
    }
  }

  const notes = cleanText(input.notes, 500);
  const nextAt = cleanText(input.nextAttemptAt, 60);
  const actorName = cleanText(actor.displayName, 120) ?? actor.username;
  await client.query(
    `INSERT INTO lab_contact_attempts (
       lab_order_id, appointment_id, target_kind, channel, outcome, next_attempt_at, notes, recorded_by_user_id, recorded_by_name, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10)`,
    [order.id, input.appointmentId ?? null, input.targetKind, input.channel, input.outcome, nextAt, notes, actor.userId, actorName, idemKey],
  );

  if (input.outcome === "patient_absent_reschedule" || input.outcome === "doctor_absent_reschedule") {
    if (input.appointmentId) {
      const nextApptStatus = input.outcome === "patient_absent_reschedule" ? "no_show" : "cancelled";
      await client.query(
        `UPDATE appointments SET status = $2 WHERE id = $1 AND lab_order_id = $3 AND status IN ('booked','arrived')`,
        [input.appointmentId, nextApptStatus, order.id],
      );
    }
    const exCode: LabExceptionCode =
      input.outcome === "patient_absent_reschedule"
        ? "patient_absent_needs_reschedule"
        : "doctor_absent_needs_reschedule";
    await openOrTouchExceptionTx(client, {
      orderId: order.id,
      code: exCode,
      severity: "warning",
      assignedUserId: order.coordinator_user_id ?? actor.userId,
      summary: `${input.outcome === "patient_absent_reschedule" ? "تغيّب المريض" : "اعتذر/غاب الطبيب"} — الطلب RX-${order.id} بقي مفتوحًا وبانتظار إعادة الجدولة.`,
      details: { appointmentId: input.appointmentId ?? null, nextAttemptAt: nextAt },
    });
    await client.query(
      `UPDATE lab_orders
          SET next_action_code = 'reschedule_appointment',
              next_action_due_at = COALESCE($2::timestamptz, next_action_due_at),
              next_action_owner_user_id = COALESCE(coordinator_user_id, next_action_owner_user_id)
        WHERE id = $1`,
      [order.id, nextAt],
    );
  } else if (nextAt) {
    await client.query(`UPDATE lab_orders SET next_action_due_at = $2::timestamptz WHERE id = $1`, [order.id, nextAt]);
  }

  await insertLabTrackingTx(client, order.id, "contact_attempt", order.status, order.status, `تواصل (${input.targetKind}/${input.channel}): ${input.outcome}${notes ? ` — ${notes}` : ""}`, actor);
  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_order",
    order.id,
    `RX-${order.id}`,
    { subAction: "contact_attempt", targetKind: input.targetKind, channel: input.channel, outcome: input.outcome, appointmentId: input.appointmentId ?? null },
    actor,
  );
  return { replayed: false, detail: (await getLabOrderCustodyDetailOn(client, order.id))! };
}
