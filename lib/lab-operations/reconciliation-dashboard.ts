import "server-only";
import type { DbClient } from "../db";
import {
  LAB_EXCEPTION_LABEL,
  LAB_NEXT_ACTION_LABEL,
  LAB_PIECE_LOCATION_LABEL,
  type LabExceptionCode,
  type LabOperationsDashboardSnapshot,
  type LabOperationsQueueRow,
  type LabPieceLocation,
  type LabResponsibilityRole,
} from "../lab-operations-custody-types";
import {
  cleanText,
  clinicTodayYmd,
  dateYmd,
  insertAuditTx,
  insertLabTrackingTx,
  labCurrentReceiptSql,
  LabOperationsCustodyError,
  openOrTouchExceptionTx,
  resolveExceptionsTx,
  type LabCustodyActor,
} from "./shared";

/** Records end-of-day physical drawer reconciliation, opening owner-escalated exceptions on discrepancies. */
export async function submitDailyLabPieceAuditOn(
  client: DbClient,
  input: {
    auditDate?: string;
    items: Array<{
      orderId: number;
      observedStatus: "present_matched" | "present_wrong_drawer" | "missing" | "unexpected_piece";
      observedDrawer?: string | null;
      observedSlot?: string | null;
      notes?: string | null;
    }>;
    notes?: string | null;
    idempotencyKey?: string | null;
  },
  actor: LabCustodyActor,
): Promise<{ replayed: boolean; auditId: number; expectedCount: number; matchedCount: number; discrepancyCount: number }> {
  const auditDate = input.auditDate && /^\d{4}-\d{2}-\d{2}$/.test(input.auditDate) ? input.auditDate : clinicTodayYmd();
  const idemKey = cleanText(input.idempotencyKey, 120);
  if (idemKey) {
    const { rows: existingRows } = await client.query<{ id: string | number; expected_count: number; matched_count: number; discrepancy_count: number }>(
      `SELECT id, expected_count, matched_count, discrepancy_count FROM lab_daily_piece_audits WHERE idempotency_key = $1`,
      [idemKey],
    );
    if (existingRows[0]) {
      return {
        replayed: true,
        auditId: Number(existingRows[0].id),
        expectedCount: existingRows[0].expected_count,
        matchedCount: existingRows[0].matched_count,
        discrepancyCount: existingRows[0].discrepancy_count,
      };
    }
  }

  const { rows: expectedRows } = await client.query<{ id: number; storage_drawer: string | null; storage_slot: string | null }>(
    `SELECT id, storage_drawer, storage_slot
       FROM lab_orders
      WHERE piece_location = 'clinic_drawer' AND status <> 'cancelled' AND doctor_closed_at IS NULL
      ORDER BY id ASC`,
  );
  const expectedMap = new Map(expectedRows.map((r) => [r.id, r]));
  const submittedMap = new Map(input.items.map((item) => [item.orderId, item]));
  const combinedItems = [
    ...expectedRows.map((exp) => {
      const sub = submittedMap.get(exp.id);
      return {
        orderId: exp.id,
        expectedDrawer: exp.storage_drawer,
        expectedSlot: exp.storage_slot,
        observedStatus: sub?.observedStatus ?? ("missing" as const),
        observedDrawer: cleanText(sub?.observedDrawer, 40),
        observedSlot: cleanText(sub?.observedSlot, 40),
        notes: cleanText(sub?.notes, 300),
      };
    }),
    ...input.items
      .filter((item) => !expectedMap.has(item.orderId))
      .map((item) => ({
        orderId: item.orderId,
        expectedDrawer: null,
        expectedSlot: null,
        observedStatus: item.observedStatus,
        observedDrawer: cleanText(item.observedDrawer, 40),
        observedSlot: cleanText(item.observedSlot, 40),
        notes: cleanText(item.notes, 300),
      })),
  ];

  const expectedCount = expectedRows.length;
  const matchedCount = combinedItems.filter((i) => i.observedStatus === "present_matched").length;
  const discrepancies = combinedItems.filter((i) => i.observedStatus !== "present_matched");
  const actorName = cleanText(actor.displayName, 120) ?? actor.username;

  const { rows: auditRows } = await client.query<{ id: string | number }>(
    `INSERT INTO lab_daily_piece_audits (
       audit_date, conducted_by_user_id, conducted_by_name, expected_count, matched_count, discrepancy_count, notes, idempotency_key
     ) VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id`,
    [auditDate, actor.userId, actorName, expectedCount, matchedCount, discrepancies.length, cleanText(input.notes, 400), idemKey],
  );
  const auditId = Number(auditRows[0].id);

  for (const item of combinedItems) {
    const { rows: existsRows } = await client.query<{ id: number }>(
      `SELECT id FROM lab_orders WHERE id = $1`,
      [item.orderId],
    );
    if (!existsRows[0]) continue;
    await client.query(
      `INSERT INTO lab_daily_piece_audit_items (
         audit_id, lab_order_id, expected_drawer, expected_slot, observed_status, observed_drawer, observed_slot, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [auditId, item.orderId, item.expectedDrawer, item.expectedSlot, item.observedStatus, item.observedDrawer, item.observedSlot, item.notes],
    );
    if (item.observedStatus === "missing" || item.observedStatus === "present_wrong_drawer" || item.observedStatus === "unexpected_piece") {
      const code: LabExceptionCode = item.observedStatus === "missing" ? "piece_missing" : "drawer_mismatch";
      await openOrTouchExceptionTx(client, {
        orderId: item.orderId,
        code,
        severity: item.observedStatus === "missing" ? "critical" : "warning",
        escalatedToOwner: true,
        summary:
          item.observedStatus === "missing"
            ? `فقدان قطعة RX-${item.orderId} أثناء جرد نهاية الدوام (${item.expectedDrawer ?? "?"}/${item.expectedSlot ?? "?"}).`
            : `اختلاف درج/خانة للقطعة RX-${item.orderId}: المسجل (${item.expectedDrawer ?? "?"}/${item.expectedSlot ?? "?"}) والموجود (${item.observedDrawer ?? "?"}/${item.observedSlot ?? "?"}).`,
        details: { auditId, auditDate, observedStatus: item.observedStatus, observedDrawer: item.observedDrawer, observedSlot: item.observedSlot },
      });
    } else if (item.observedStatus === "present_matched") {
      await resolveExceptionsTx(client, item.orderId, ["drawer_mismatch", "piece_missing"], actor, `طابقت القطعة في جرد ${auditDate}.`);
    }
  }

  await insertAuditTx(
    client,
    "lab_order.clinical",
    "lab_daily_piece_audit",
    auditId,
    `جرد ${auditDate}`,
    { subAction: "daily_piece_audit", auditDate, expectedCount, matchedCount, discrepancyCount: discrepancies.length },
    actor,
  );
  return { replayed: false, auditId, expectedCount, matchedCount, discrepancyCount: discrepancies.length };
}

/** Acknowledges or resolves a persistent lab exception; escalated/critical require admin/owner. */
export async function updateLabExceptionOn(
  client: DbClient,
  input: { exceptionId: number; action: "acknowledge" | "resolve"; resolutionNote?: string | null },
  actor: LabCustodyActor,
): Promise<{ id: number; status: string }> {
  const { rows: exRows } = await client.query<{
    id: string | number;
    lab_order_id: number;
    exception_code: LabExceptionCode;
    severity: string;
    escalated_to_owner: boolean;
    status: string;
    patient_id: number;
  }>(
    `SELECT e.id, e.lab_order_id, e.exception_code, e.severity, e.escalated_to_owner, e.status, o.patient_id
       FROM lab_exceptions e
       JOIN lab_orders o ON o.id = e.lab_order_id
      WHERE e.id = $1 FOR UPDATE OF e`,
    [input.exceptionId],
  );
  const ex = exRows[0];
  if (!ex) throw new LabOperationsCustodyError("lab_exception_not_found", 404, "الاستثناء غير موجود.");
  if (actor.canAccessPatient && !(await actor.canAccessPatient(ex.patient_id))) {
    throw new LabOperationsCustodyError("lab_patient_forbidden", 403, "لا تملك صلاحية على هذا المريض.");
  }
  if (input.action === "resolve") {
    const note = cleanText(input.resolutionNote, 400);
    if (!note || note.length < 3) {
      throw new LabOperationsCustodyError("resolution_note_required", 400, "سبب أو نتيجة المعالجة مطلوب لإغلاق الاستثناء.");
    }
    const mayResolveEscalated = actor.mayResolveOwnerExceptions ?? (actor.isOwner === true || actor.role === "admin");
    if ((ex.escalated_to_owner || ex.severity === "critical") && !mayResolveEscalated) {
      throw new LabOperationsCustodyError("owner_resolution_required", 403, "إغلاق فروقات الجرد والقطع المفقودة المصعّدة مقتصر على المالك أو المخوّل الصريح.");
    }
    await client.query(
      `UPDATE lab_exceptions SET status = 'resolved', resolved_at = NOW(), resolved_by_user_id = $2, resolution_note = $3 WHERE id = $1`,
      [ex.id, actor.userId, note],
    );
    await insertLabTrackingTx(client, ex.lab_order_id, "exception_resolved", null, null, `إغلاق استثناء ${LAB_EXCEPTION_LABEL[ex.exception_code]}: ${note}`, actor);
    await insertAuditTx(
      client,
      "lab_order.clinical",
      "lab_order",
      ex.lab_order_id,
      `RX-${ex.lab_order_id}`,
      { subAction: "exception_resolve", exceptionId: Number(ex.id), exceptionCode: ex.exception_code, resolutionNote: note },
      actor,
    );
    return { id: Number(ex.id), status: "resolved" };
  }
  await client.query(`UPDATE lab_exceptions SET status = 'acknowledged' WHERE id = $1 AND status = 'open'`, [ex.id]);
  return { id: Number(ex.id), status: "acknowledged" };
}

/** Persists overdue lab exceptions inside a writable transaction. */
export async function syncLabExceptionsOn(client: DbClient): Promise<{ touched: number }> {
  const today = clinicTodayYmd();
  const { rows: overdue } = await client.query<{ id: number; coordinator_user_id: number | null; due_date: Date | string }>(
    `SELECT id, coordinator_user_id, due_date
       FROM lab_orders
      WHERE status IN ('sent','in_progress','remake') AND due_date < $1::date`,
    [today],
  );
  for (const row of overdue) {
    await openOrTouchExceptionTx(client, {
      orderId: row.id,
      code: "overdue_at_lab",
      severity: "warning",
      assignedUserId: row.coordinator_user_id,
      summary: `الطلب RX-${row.id} متأخر عن موعد استحقاق المعمل (${dateYmd(row.due_date)}).`,
      details: { dueDate: dateYmd(row.due_date) },
    });
  }
  return { touched: overdue.length };
}

/** Pure READ-ONLY operations dashboard (never returns costs). */
export async function readLabOperationsDashboardOn(
  client: Pick<DbClient, "query">,
  clinicianPartyId: number | null = null,
): Promise<LabOperationsDashboardSnapshot> {
  const today = clinicTodayYmd();
  const scopeClause = clinicianPartyId ? ` AND o.doctor_id = $1` : "";
  const params: unknown[] = clinicianPartyId ? [clinicianPartyId] : [];

  const [ordersRes, exceptionsRes, auditRes, handoversRes, staffRes] = await Promise.all([
    client.query<{
      id: number;
      patient_id: number;
      patient_name: string;
      patient_number: string | null;
      work_type: string;
      lab_name: string;
      status: string;
      priority: string;
      due_date: Date | string;
      piece_location: LabPieceLocation | null;
      storage_drawer: string | null;
      storage_slot: string | null;
      next_action_code: string | null;
      next_action_owner_user_id: number | null;
      next_action_owner_name: string | null;
      try_in_ready_at: Date | string | null;
      final_ready_at: Date | string | null;
      doctor_id: number | null;
      closing_doctor_user_id: number | null;
      has_active_appt: boolean;
      can_book_try_in: boolean;
      can_book_final: boolean;
      open_exception_count: string;
    }>(
      `SELECT o.id, o.patient_id, p.full_name AS patient_name, p.patient_number,
              o.work_type, o.lab_name, o.status, o.priority, o.due_date,
              o.piece_location, o.storage_drawer, o.storage_slot,
              o.next_action_code, o.next_action_owner_user_id,
              COALESCE(NULLIF(TRIM(ou.display_name), ''), ou.username) AS next_action_owner_name,
              o.try_in_ready_at, o.final_ready_at, o.doctor_id,
              ${labCurrentReceiptSql("o", "try_in_receive")} AS can_book_try_in,
              ${labCurrentReceiptSql("o", "final_receive")} AS can_book_final,
              o.closing_doctor_user_id,
              EXISTS (
                SELECT 1 FROM appointments a
                 WHERE a.lab_order_id = o.id AND a.status IN ('booked','arrived','in_visit')
              ) AS has_active_appt,
              (SELECT COUNT(*)::text FROM lab_exceptions e WHERE e.lab_order_id = o.id AND e.status IN ('open','acknowledged')) AS open_exception_count
         FROM lab_orders o
         JOIN patients p ON p.id = o.patient_id
         LEFT JOIN users ou ON ou.id = o.next_action_owner_user_id
        WHERE o.status NOT IN ('cancelled','delivered')
          AND o.doctor_closed_at IS NULL${scopeClause}
        ORDER BY o.due_date ASC, o.id DESC
        LIMIT 250`,
      params,
    ),
    client.query<{
      id: string | number;
      lab_order_id: number;
      patient_name: string;
      exception_code: LabExceptionCode;
      severity: "info" | "warning" | "critical";
      status: "open" | "acknowledged";
      escalated_to_owner: boolean;
      assigned_user_id: number | null;
      assigned_user_name: string | null;
      summary: string;
      detected_at: Date | string;
    }>(
      `SELECT e.id, e.lab_order_id, p.full_name AS patient_name,
              e.exception_code, e.severity, e.status, e.escalated_to_owner,
              e.assigned_user_id, COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS assigned_user_name,
              e.summary, e.detected_at
         FROM lab_exceptions e
         JOIN lab_orders o ON o.id = e.lab_order_id
         JOIN patients p ON p.id = o.patient_id
         LEFT JOIN users u ON u.id = e.assigned_user_id
        WHERE e.status IN ('open','acknowledged')${clinicianPartyId ? ` AND o.doctor_id = $1` : ""}
        ORDER BY e.escalated_to_owner DESC, (e.severity = 'critical') DESC, e.detected_at DESC
        LIMIT 120`,
      params,
    ),
    client.query<{
      id: string | number;
      audit_date: Date | string;
      conducted_by_name: string;
      expected_count: number;
      matched_count: number;
      discrepancy_count: number;
      created_at: Date | string;
    }>(
      `SELECT id, audit_date, conducted_by_name, expected_count, matched_count, discrepancy_count, created_at
         FROM lab_daily_piece_audits
        ORDER BY audit_date DESC, id DESC
        LIMIT 1`,
    ),
    client.query<{
      id: string | number;
      role_kind: LabResponsibilityRole;
      lab_order_id: number | null;
      primary_user_id: number;
      primary_user_name: string;
      substitute_user_id: number;
      substitute_user_name: string;
      effective_from: Date | string;
      effective_to: Date | string | null;
      reason: string;
    }>(
      `SELECT h.id, h.role_kind, h.lab_order_id, h.primary_user_id,
              COALESCE(NULLIF(TRIM(pu.display_name), ''), pu.username) AS primary_user_name,
              h.substitute_user_id,
              COALESCE(NULLIF(TRIM(su.display_name), ''), su.username) AS substitute_user_name,
              h.effective_from, h.effective_to, h.reason
         FROM lab_responsibility_handovers h
         JOIN users pu ON pu.id = h.primary_user_id
         JOIN users su ON su.id = h.substitute_user_id
        WHERE h.closed_at IS NULL
        ORDER BY h.created_at DESC
        LIMIT 50`,
    ),
    client.query<{
      id: number;
      display_name: string;
      role: string;
      party_id: number | null;
    }>(
      `SELECT id, COALESCE(NULLIF(TRIM(display_name), ''), username) AS display_name, role, party_id
         FROM users
        WHERE is_active = TRUE
        ORDER BY display_name ASC, id ASC
        LIMIT 150`,
    ),
  ]);

  const toQueueRow = (r: (typeof ordersRes.rows)[number]): LabOperationsQueueRow => ({
    orderId: r.id,
    reference: `RX-${r.id}`,
    patientId: r.patient_id,
    patientName: r.patient_name,
    patientNumber: r.patient_number,
    workType: r.work_type,
    labName: r.lab_name,
    status: r.status,
    priority: r.priority,
    dueDate: dateYmd(r.due_date),
    pieceLocation: r.piece_location,
    pieceLocationLabel: r.piece_location ? (LAB_PIECE_LOCATION_LABEL[r.piece_location] ?? r.piece_location) : "غير محدد (قديم)",
    storageDrawer: r.storage_drawer,
    storageSlot: r.storage_slot,
    nextActionCode: r.next_action_code,
    nextActionLabel: r.next_action_code ? (LAB_NEXT_ACTION_LABEL[r.next_action_code] ?? r.next_action_code) : null,
    nextActionOwnerUserId: r.next_action_owner_user_id,
    nextActionOwnerName: r.next_action_owner_name,
    tryInReadyAt: r.try_in_ready_at ? new Date(r.try_in_ready_at).toISOString() : null,
    finalReadyAt: r.final_ready_at ? new Date(r.final_ready_at).toISOString() : null,
    canBookTryIn: Boolean(r.can_book_try_in),
    canBookFinal: Boolean(r.can_book_final),
    doctorId: r.doctor_id,
    openExceptionCount: Number(r.open_exception_count ?? 0),
  });

  const rows = ordersRes.rows;
  const overdueAtLab = rows
    .filter((r) => ["sent", "in_progress", "remake"].includes(r.status) && dateYmd(r.due_date) < today && r.piece_location !== "clinic_drawer")
    .map(toQueueRow);
  const arrivedWithoutAppointment = rows
    .filter((r) => (r.can_book_try_in || r.can_book_final) && !r.has_active_appt)
    .map(toQueueRow);
  const urgentToday = rows
    .filter((r) => r.priority === "urgent" || r.priority === "rush" || dateYmd(r.due_date) === today)
    .map(toQueueRow);

  const exceptions = exceptionsRes.rows.map((e) => ({
    id: Number(e.id),
    labOrderId: e.lab_order_id,
    reference: `RX-${e.lab_order_id}`,
    patientName: e.patient_name,
    exceptionCode: e.exception_code,
    labelAr: LAB_EXCEPTION_LABEL[e.exception_code] ?? e.exception_code,
    severity: e.severity,
    status: e.status,
    escalatedToOwner: e.escalated_to_owner,
    assignedUserId: e.assigned_user_id,
    assignedUserName: e.assigned_user_name,
    summary: e.summary,
    detectedAt: new Date(e.detected_at).toISOString(),
  }));

  const drawerPieces = rows
    .filter((r) => r.piece_location === "clinic_drawer")
    .map((r) => ({
      orderId: r.id,
      reference: `RX-${r.id}`,
      patientName: r.patient_name,
      workType: r.work_type,
      storageDrawer: r.storage_drawer,
      storageSlot: r.storage_slot,
      stageLabel: r.can_book_final ? "نهائي جاهز للتركيب" : r.can_book_try_in ? "تجربة جاهزة" : "في الدرج",
    }));

  const latestAudit = auditRes.rows[0];
  return {
    today,
    queues: { overdueAtLab, arrivedWithoutAppointment, urgentToday },
    exceptions,
    shiftSummary: {
      openOrdersTotal: rows.length,
      atLabCount: rows.filter((r) => r.piece_location === "at_lab" || (!r.piece_location && ["sent", "in_progress", "remake"].includes(r.status))).length,
      inTransitCount: rows.filter((r) => r.piece_location === "in_transit_to_lab" || r.piece_location === "in_transit_to_clinic").length,
      inDrawerCount: drawerPieces.length,
      unbookedArrivedCount: arrivedWithoutAppointment.length,
      openExceptionCount: exceptions.length,
      ownerEscalatedCount: exceptions.filter((e) => e.escalatedToOwner).length,
      doctorFollowUps: rows.filter((r) => r.closing_doctor_user_id !== null || r.final_ready_at !== null || r.try_in_ready_at !== null).slice(0, 15).map(toQueueRow),
      coordinatorFollowUps: rows.filter((r) => !r.has_active_appt || dateYmd(r.due_date) <= today).slice(0, 15).map(toQueueRow),
      latestDailyAudit: latestAudit
        ? {
            id: Number(latestAudit.id),
            auditDate: dateYmd(latestAudit.audit_date),
            conductedByName: latestAudit.conducted_by_name,
            expectedCount: latestAudit.expected_count,
            matchedCount: latestAudit.matched_count,
            discrepancyCount: latestAudit.discrepancy_count,
            createdAt: new Date(latestAudit.created_at).toISOString(),
          }
        : null,
    },
    drawerPieces,
    handovers: handoversRes.rows.map((h) => ({
      id: Number(h.id),
      roleKind: h.role_kind,
      labOrderId: h.lab_order_id,
      primaryUserId: h.primary_user_id,
      primaryUserName: h.primary_user_name,
      substituteUserId: h.substitute_user_id,
      substituteUserName: h.substitute_user_name,
      effectiveFrom: new Date(h.effective_from).toISOString(),
      effectiveTo: h.effective_to ? new Date(h.effective_to).toISOString() : null,
      reason: h.reason,
    })),
    staffDirectory: staffRes.rows.map((s) => ({
      id: s.id,
      displayName: s.display_name,
      role: s.role,
      partyId: s.party_id,
    })),
  };
}
