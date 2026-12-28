import "server-only";
import type { DbClient } from "../db";
import { LabFinancialBoundaryError, savedLabPayableSnapshot } from "../lab-financial-boundary";
import {
  LAB_PIECE_LOCATION_LABEL,
  type LabAppointmentPurpose,
  type LabCustodyStageCode,
  type LabHandoffProofKind,
  type LabOrderCustodyDetail,
  type LabPieceLocation,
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
  stageLabel,
  type LabCustodyActor,
} from "./shared";

/** Records one custody step across the 8 handoffs + 9th doctor clinical sign-off.
 * Recognizes payable at most once on final clinic receipt using immutable saved money snapshot. */
export async function recordLabCustodyHandoffOn(
  client: DbClient,
  input: {
    orderId: number;
    stageCode: LabCustodyStageCode;
    applicability?: "recorded" | "not_applicable";
    proofKind?: LabHandoffProofKind;
    storageDrawer?: string | null;
    storageSlot?: string | null;
    handedByUserId?: number | null;
    handedByLabel?: string | null;
    receivedByUserId?: number | null;
    receivedByLabel?: string | null;
    paperReceiptRef?: string | null;
    courierName?: string | null;
    notes?: string | null;
    idempotencyKey?: string | null;
  },
  actor: LabCustodyActor,
): Promise<{ replayed: boolean; detail: LabOrderCustodyDetail }> {
  const { rows: orderRows } = await client.query<{
    id: number;
    patient_id: number;
    status: string;
    party_id: number | null;
    cost_minor: string | number | null;
    cost_currency: string | null;
    base_amount_minor: string | number | null;
    exchange_rate: string | number | null;
    payable_id: number | null;
    financial_status: string | null;
    remake_original_id: number | null;
    work_type: string;
    details: string | null;
    due_date: Date | string;
    expense_category_id: number | null;
    expense_account_code: string | null;
    payable_account_code: string | null;
    is_posted: boolean | null;
    requires_try_in: boolean | null;
    piece_location: LabPieceLocation | null;
    current_cycle_no: number;
    custody_nurse_user_id: number | null;
    coordinator_user_id: number | null;
    closing_doctor_user_id: number | null;
    storage_drawer: string | null;
    storage_slot: string | null;
  }>(
    `SELECT id, patient_id, status, party_id, cost_minor, cost_currency, base_amount_minor, exchange_rate,
            payable_id, financial_status, remake_original_id, work_type, details, due_date,
            expense_category_id, expense_account_code, payable_account_code, is_posted,
            requires_try_in, piece_location, current_cycle_no,
            custody_nurse_user_id, coordinator_user_id, closing_doctor_user_id, storage_drawer, storage_slot
       FROM lab_orders
      WHERE id = $1
      FOR UPDATE`,
    [input.orderId],
  );
  const order = orderRows[0];
  if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية متابعة ملف هذا المريض.");
  }
  if (order.status === "cancelled") {
    throw new LabOperationsCustodyError("lab_order_cancelled", 409, "الأمر ملغى ولا يقبل حركات حيازة.");
  }

  const idemKey = cleanText(input.idempotencyKey, 120);
  const applicability = input.applicability === "not_applicable" ? "not_applicable" : "recorded";
  if (idemKey) {
    const { rows: idemRows } = await client.query<{ stage_code: string; applicability: string }>(
      `SELECT stage_code, applicability FROM lab_custody_handoffs WHERE lab_order_id = $1 AND idempotency_key = $2`,
      [order.id, idemKey],
    );
    const existingIdem = idemRows[0];
    if (existingIdem) {
      if (existingIdem.stage_code !== input.stageCode || existingIdem.applicability !== applicability) {
        throw new LabOperationsCustodyError("lab_idempotency_conflict", 409, "استُخدم مفتاح عدم التكرار لعملية مختلفة سابقًا.");
      }
      const detail = await getLabOrderCustodyDetailOn(client, order.id);
      return { replayed: true, detail: detail! };
    }
  }

  if (applicability === "not_applicable") {
    if (input.stageCode !== "try_in_dispatch" && input.stageCode !== "try_in_receive") {
      throw new LabOperationsCustodyError("lab_stage_always_applicable", 400, "توصيف «لا ينطبق» متاح فقط لمراحل التجربة عندما يكون الطلب بلا تجربة.");
    }
    if (order.requires_try_in === true) {
      throw new LabOperationsCustodyError("lab_try_in_required", 409, "هذا الطلب محدد بأنه يتطلب تجربة؛ لا يمكن إسقاط مرحلة التجربة.");
    }
  }

  if (input.stageCode === "doctor_close") {
    const canClose = actor.mayCloseClinical ?? (actor.role === "doctor" || actor.role === "admin" || actor.isOwner === true);
    if (!canClose) {
      throw new LabOperationsCustodyError("lab_doctor_close_required", 403, "توقيع الإغلاق النهائي التاسع مقتصر على الطبيب أو المالك المخوّل.");
    }
    const finalReady = isLegacyCustody(order)
      ? order.status === "received" || order.status === "delivered"
      : await hasCurrentClinicReceipt(client, order, "final_receive");
    if (!finalReady) {
      throw new LabOperationsCustodyError("lab_final_not_received", 409, "لا يُغلق العمل قبل استلام القطعة النهائية في العيادة.");
    }
  }

  const drawer = cleanText(input.storageDrawer, 40);
  const slot = cleanText(input.storageSlot, 40);
  const notes = cleanText(input.notes, 600);
  const paperRef = cleanText(input.paperReceiptRef, 120);
  const courierName = cleanText(input.courierName, 120);
  const actorLabel = cleanText(actor.displayName, 120) ?? actor.username;

  if (applicability === "recorded" && (input.stageCode === "try_in_receive" || input.stageCode === "final_receive")) {
    if (!drawer || !slot) {
      throw new LabOperationsCustodyError("lab_drawer_slot_required", 400, "حدّد الدرج والخانة عند استلام القطعة داخل العيادة.");
    }
  }
  if (
    applicability === "recorded" &&
    (input.stageCode === "lab_receive" || input.stageCode === "adjustment_receive") &&
    input.proofKind === "courier_paper_signed" &&
    !paperRef &&
    !courierName
  ) {
    throw new LabOperationsCustodyError("lab_paper_proof_required", 400, "وثّق رقم الإيصال الورقي أو اسم المندوب عند تأكيد استلام المعمل ورقيًا.");
  }

  const proofKind: LabHandoffProofKind =
    applicability === "not_applicable"
      ? "not_applicable_mark"
      : input.proofKind ??
        (input.stageCode === "doctor_close"
          ? "doctor_clinical_signoff"
          : input.stageCode === "lab_receive" || input.stageCode === "adjustment_receive"
            ? "courier_paper_signed"
            : "clinic_user_ack");

  let targetCycle = order.current_cycle_no;
  if (input.stageCode === "adjustment_dispatch") {
    targetCycle = order.current_cycle_no + 1;
  } else {
    const { rows: existingStage } = await client.query<{ id: number }>(
      `SELECT id FROM lab_custody_handoffs WHERE lab_order_id = $1 AND cycle_no = $2 AND stage_code = $3`,
      [order.id, targetCycle, input.stageCode],
    );
    if (existingStage[0]) {
      throw new LabOperationsCustodyError("lab_stage_already_recorded", 409, "تم توثيق هذه المرحلة مسبقًا في الدورة الحالية؛ ابدأ دورة تعديل جديدة عند الحاجة.");
    }
  }

  const handedUser = input.handedByUserId ? await resolveActiveUser(client, input.handedByUserId) : null;
  const receivedUser = input.receivedByUserId ? await resolveActiveUser(client, input.receivedByUserId) : null;
  const handedLabel = cleanText(input.handedByLabel, 120) ?? handedUser?.name ?? actorLabel;
  const receivedLabel = cleanText(input.receivedByLabel, 120) ?? receivedUser?.name ?? null;

  let locationAfter: LabPieceLocation = order.piece_location ?? "clinic_prep";
  let nextStatus: string = order.status;
  let nextActionCode = "await_try_in_or_final";
  let nextOwnerId: number | null = order.coordinator_user_id ?? order.custody_nurse_user_id ?? null;
  let setTryInReady = false;
  let setFinalReady = false;
  let clearDrawer = false;

  if (applicability === "not_applicable") {
    locationAfter = order.piece_location ?? "at_lab";
    nextActionCode = "await_final_dispatch";
  } else if (input.stageCode === "clinic_dispatch") {
    locationAfter = "in_transit_to_lab";
    clearDrawer = true;
    if (order.status === "needed") nextStatus = "sent";
    nextActionCode = "confirm_lab_receipt";
    nextOwnerId = order.coordinator_user_id ?? order.custody_nurse_user_id;
  } else if (input.stageCode === "lab_receive" || input.stageCode === "adjustment_receive") {
    locationAfter = "at_lab";
    clearDrawer = true;
    if (order.status === "sent" || order.status === "received") nextStatus = "in_progress";
    nextActionCode = order.requires_try_in === false ? "await_final_dispatch" : "await_try_in_or_final";
    nextOwnerId = order.coordinator_user_id ?? order.closing_doctor_user_id;
  } else if (input.stageCode === "try_in_dispatch" || input.stageCode === "final_dispatch") {
    locationAfter = "in_transit_to_clinic";
    clearDrawer = true;
    nextActionCode = input.stageCode === "try_in_dispatch" ? "receive_try_in" : "receive_final_piece";
    nextOwnerId = order.custody_nurse_user_id ?? order.coordinator_user_id;
  } else if (input.stageCode === "try_in_receive") {
    locationAfter = "clinic_drawer";
    setTryInReady = true;
    nextActionCode = "book_try_in_appointment";
    nextOwnerId = order.coordinator_user_id ?? order.closing_doctor_user_id;
  } else if (input.stageCode === "adjustment_dispatch") {
    locationAfter = "in_transit_to_lab";
    clearDrawer = true;
    if (order.status !== "cancelled") nextStatus = "sent";
    nextActionCode = "confirm_adjustment_receipt";
    nextOwnerId = order.coordinator_user_id ?? order.custody_nurse_user_id;
  } else if (input.stageCode === "final_receive") {
    locationAfter = "clinic_drawer";
    setFinalReady = true;
    if (order.status !== "delivered") nextStatus = "received";
    nextActionCode = "book_final_delivery_appointment";
    nextOwnerId = order.coordinator_user_id ?? order.closing_doctor_user_id;
  } else if (input.stageCode === "doctor_close") {
    locationAfter = "delivered_to_patient";
    clearDrawer = true;
    nextStatus = "delivered";
    nextActionCode = "closed";
    nextOwnerId = null;
  }

  await client.query(
    `INSERT INTO lab_custody_handoffs (
       lab_order_id, cycle_no, stage_code, applicability, location_after,
       storage_drawer, storage_slot, handed_by_user_id, handed_by_label,
       received_by_user_id, received_by_label, recorded_by_user_id, recorded_by_name,
       proof_kind, paper_receipt_ref, courier_name, notes, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      order.id,
      targetCycle,
      input.stageCode,
      applicability,
      locationAfter,
      clearDrawer ? null : drawer,
      clearDrawer ? null : slot,
      handedUser?.id ?? null,
      handedLabel,
      receivedUser?.id ?? null,
      receivedLabel,
      actor.userId,
      actorLabel,
      proofKind,
      paperRef,
      courierName,
      notes,
      idemKey,
    ],
  );

  await client.query(
    `UPDATE lab_orders
        SET status = $2,
            piece_location = $3,
            storage_drawer = CASE WHEN $4::boolean THEN NULL ELSE COALESCE($5::text, storage_drawer) END,
            storage_slot   = CASE WHEN $4::boolean THEN NULL ELSE COALESCE($6::text, storage_slot) END,
            current_cycle_no = $7,
            requires_try_in = CASE WHEN $8::boolean THEN FALSE ELSE requires_try_in END,
            try_in_ready_at = CASE WHEN $9::boolean THEN NOW() ELSE try_in_ready_at END,
            final_ready_at = CASE WHEN $10::boolean THEN NOW() ELSE final_ready_at END,
            received_at = CASE WHEN $10::boolean THEN COALESCE(received_at, NOW()) ELSE received_at END,
            delivered_at = CASE WHEN $11::boolean THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END,
            doctor_closed_at = CASE WHEN $11::boolean THEN NOW() ELSE doctor_closed_at END,
            doctor_closed_by_user_id = CASE WHEN $11::boolean THEN $12::int ELSE doctor_closed_by_user_id END,
            doctor_closing_notes = CASE WHEN $11::boolean THEN COALESCE($13::text, doctor_closing_notes) ELSE doctor_closing_notes END,
            next_action_code = $14,
            next_action_owner_user_id = $15
      WHERE id = $1`,
    [
      order.id,
      nextStatus,
      locationAfter,
      clearDrawer,
      drawer,
      slot,
      targetCycle,
      applicability === "not_applicable",
      setTryInReady,
      setFinalReady,
      input.stageCode === "doctor_close",
      actor.userId,
      notes,
      nextActionCode,
      nextOwnerId,
    ],
  );

  if (applicability === "recorded" && (input.stageCode === "clinic_dispatch" || input.stageCode === "adjustment_dispatch")) {
    await openOrTouchExceptionTx(client, {
      orderId: order.id,
      code: "dispatched_unconfirmed_by_lab",
      severity: "warning",
      assignedUserId: nextOwnerId,
      summary: `القطعة RX-${order.id} خرجت إلى المعمل (الدورة ${targetCycle}) ولم يؤكد المعمل أو المندوب استلامها بعد.`,
      details: { cycleNo: targetCycle, stageCode: input.stageCode },
    });
    await resolveExceptionsTx(client, order.id, ["arrived_without_appointment", "drawer_mismatch", "piece_missing"], actor, "أُعيدت القطعة إلى المعمل للتصنيع/التعديل.");
  } else if (applicability === "recorded" && (input.stageCode === "lab_receive" || input.stageCode === "adjustment_receive")) {
    await resolveExceptionsTx(client, order.id, ["dispatched_unconfirmed_by_lab"], actor, `توثيق استلام المعمل (${proofKind}).`);
  } else if (applicability === "recorded" && (input.stageCode === "try_in_receive" || input.stageCode === "final_receive")) {
    const neededPurpose: LabAppointmentPurpose = input.stageCode === "final_receive" ? "final_delivery" : "try_in";
    const { rows: apptRows } = await client.query<{ id: number }>(
      `SELECT id FROM appointments WHERE lab_order_id = $1 AND lab_appointment_purpose = $2 AND status IN ('booked','arrived','in_visit') LIMIT 1`,
      [order.id, neededPurpose],
    );
    await resolveExceptionsTx(client, order.id, ["dispatched_unconfirmed_by_lab", "overdue_at_lab"], actor, "وصلت القطعة إلى العيادة وسُجّل الدرج.");
    if (!apptRows[0]) {
      await openOrTouchExceptionTx(client, {
        orderId: order.id,
        code: "arrived_without_appointment",
        severity: "warning",
        assignedUserId: order.coordinator_user_id ?? nextOwnerId,
        summary: `القطعة RX-${order.id} وصلت إلى الدرج (${drawer}/${slot}) وتحتاج حجز موعد (${neededPurpose === "final_delivery" ? "تركيب نهائي" : "تجربة"}).`,
        details: { neededPurpose, drawer, slot, cycleNo: targetCycle },
      });
    }
  } else if (input.stageCode === "doctor_close") {
    await resolveExceptionsTx(
      client,
      order.id,
      [
        "dispatched_unconfirmed_by_lab",
        "overdue_at_lab",
        "arrived_without_appointment",
        "drawer_mismatch",
        "piece_missing",
        "patient_absent_needs_reschedule",
        "doctor_absent_needs_reschedule",
      ],
      actor,
      "أُغلق العمل سريريًا بتوقيع الطبيب التاسع.",
    );
  }

  // Only recognize payable once on final clinic receipt, never on try-in, adjustment cycles, or remakes.
  if (
    applicability === "recorded" &&
    (input.stageCode === "final_receive" || input.stageCode === "doctor_close") &&
    !order.payable_id &&
    order.party_id &&
    order.cost_minor != null &&
    Number(order.cost_minor) > 0 &&
    order.remake_original_id === null &&
    order.financial_status !== "exempt"
  ) {
    const savedMoney = savedLabPayableSnapshot(order);
    const { rows: payRows } = await client.query<{ id: number }>(
      `INSERT INTO payables (
         party_id, category, description, amount_minor, currency, exchange_rate,
         base_amount_minor, base_currency, lab_order_id, due_date, created_by,
         expense_category_id, expense_account_code, payable_account_code, is_posted
       ) VALUES ($1,'lab',$2,$3,$4,$5,$6,'YER',$7,$8::date,$9,$10,COALESCE($11,'5101'),COALESCE($12,'2101'),COALESCE($13,TRUE))
       ON CONFLICT (lab_order_id) WHERE lab_order_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        order.party_id,
        `${order.work_type}${order.details ? ` — ${order.details}` : ""}`,
        savedMoney.costMinor,
        savedMoney.currency,
        savedMoney.exchangeRate,
        savedMoney.baseAmountMinor,
        order.id,
        dateYmd(order.due_date),
        actor.username,
        order.expense_category_id,
        order.expense_account_code,
        order.payable_account_code,
        order.is_posted,
      ],
    );
    if (!payRows[0]) {
      throw new LabFinancialBoundaryError("lab_payable_link_review", "يوجد التزام لهذا العمل دون ربط مطابق؛ راجع الربط المالي قبل الاستلام.");
    }
    await client.query(
      `UPDATE lab_orders SET payable_id = $1, financial_status = CASE WHEN COALESCE(is_posted, TRUE) THEN 'payable_created' ELSE 'pending_post' END WHERE id = $2`,
      [payRows[0].id, order.id],
    );
  }

  await insertLabTrackingTx(
    client,
    order.id,
    "custody_handoff",
    order.status,
    nextStatus,
    `${stageLabel(input.stageCode)} (دورة ${targetCycle}) — ${applicability === "not_applicable" ? "لا ينطبق" : LAB_PIECE_LOCATION_LABEL[locationAfter]}${drawer && slot ? ` [${drawer}/${slot}]` : ""}${notes ? ` | ${notes}` : ""}`,
    actor,
  );
  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_order",
    order.id,
    `RX-${order.id}`,
    { subAction: "custody_handoff", cycleNo: targetCycle, stageCode: input.stageCode, applicability, locationAfter, proofKind },
    actor,
  );

  const detail = await getLabOrderCustodyDetailOn(client, order.id);
  return { replayed: false, detail: detail! };
}

/**
 * Operational cancellation that STRICTLY separates order cancellation from financial liability waiver.
 * NEVER deletes from `payables`, NEVER nulls `payable_id`, and NEVER sets `financial_status = 'exempt'`.
 */
export async function cancelLabOrderPreservingLiabilityOn(
  client: DbClient,
  input: { orderId: number; reason?: string | null },
  actor: LabCustodyActor,
): Promise<{
  orderId: number;
  status: "cancelled";
  waivedFinancialLiability: false;
  payableId: number | null;
  financialStatus: string | null;
  detail: LabOrderCustodyDetail;
}> {
  const { rows: orderRows } = await client.query<{
    id: number;
    patient_id: number;
    status: string;
    payable_id: number | null;
    financial_status: string | null;
  }>(
    `SELECT id, patient_id, status, payable_id, financial_status
       FROM lab_orders
      WHERE id = $1
      FOR UPDATE`,
    [input.orderId],
  );
  const order = orderRows[0];
  if (!order) throw new LabOperationsCustodyError("lab_order_not_found", 404, "أمر المعمل غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(order.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية متابعة ملف هذا المريض.");
  }
  if (order.status === "delivered") {
    throw new LabOperationsCustodyError("lab_order_already_delivered", 409, "لا يمكن إلغاء طلب تم تسليمه للمريض.");
  }
  if (order.status === "cancelled") {
    throw new LabOperationsCustodyError("lab_order_already_cancelled", 409, "أمر المعمل ملغى مسبقًا.");
  }
  // Orders already sent/in progress/received require explicit cancel authority.
  if (order.status !== "needed") {
    const canCancel = actor.mayCancelOrder ?? (actor.role === "admin" || actor.isOwner === true);
    if (!canCancel) {
      throw new LabOperationsCustodyError("lab_cancel_forbidden", 403, "إلغاء إرسالية أُرسلت للمختبر يتطلب صلاحية إلغاء أوامر المختبر.");
    }
  }
  const reason = cleanText(input.reason, 400);
  if (!reason || reason.length < 3) {
    throw new LabOperationsCustodyError("cancel_reason_required", 400, "اكتب سبب الإلغاء التشغيلي (3 أحرف على الأقل).");
  }

  // Strictly operational update: payable_id and financial_status remain untouched.
  await client.query(
    `UPDATE lab_orders
        SET status = 'cancelled',
            piece_location = 'cancelled',
            storage_drawer = NULL,
            storage_slot = NULL,
            next_action_code = 'cancelled',
            next_action_owner_user_id = NULL
      WHERE id = $1`,
    [order.id],
  );

  await resolveExceptionsTx(
    client,
    order.id,
    [
      "dispatched_unconfirmed_by_lab",
      "overdue_at_lab",
      "arrived_without_appointment",
      "drawer_mismatch",
      "piece_missing",
      "patient_absent_needs_reschedule",
      "doctor_absent_needs_reschedule",
      "unassigned_owner",
    ],
    actor,
    `إلغاء تشغيلي للطلب (دون إسقاط الالتزام المالي): ${reason}`,
  );

  await insertLabTrackingTx(
    client,
    order.id,
    "order_cancelled_liability_preserved",
    order.status,
    "cancelled",
    `إلغاء تشغيلي — لم يُسقط الالتزام المالي (مرتبط بالتزام: ${order.payable_id ? "نعم" : "لا"}). السبب: ${reason}`,
    actor,
  );

  await insertAuditTx(
    client,
    "lab_order.cancel",
    "lab_order",
    order.id,
    `RX-${order.id}`,
    {
      subAction: "operational_cancel_only",
      previousStatus: order.status,
      reason,
      waivedFinancialLiability: false,
      payableIdPreserved: order.payable_id,
      financialStatusPreserved: order.financial_status,
    },
    actor,
  );

  const detail = await getLabOrderCustodyDetailOn(client, order.id);
  return {
    orderId: order.id,
    status: "cancelled",
    waivedFinancialLiability: false,
    payableId: order.payable_id,
    financialStatus: order.financial_status,
    detail: detail!,
  };
}
