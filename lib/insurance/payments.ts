import type { AuditAction } from "../audit";
import { insertAuditRow, type DbClient } from "../db";
import { paddedSequenceSql } from "../document-numbers";
import {
  isIsoDate,
  type InsuranceApproval,
  type InsurancePayment,
  type InsurancePaymentKind,
  type InsurancePaymentMethod,
} from "../insurance";
import { isCurrency, requireCurrency, type Currency } from "../money";
import {
  InsuranceError,
  VALID_IDEMPOTENCY_KEY,
  isUniqueViolation,
  mapPayment,
  readApprovalById,
  runTx,
  stableHash,
  toMinor,
  type InsurerPaymentRow,
} from "./shared";

// ── تحصيل دفعة أو مرتجع من/إلى شركة التأمين ───────────────────────────────────

export interface RecordInsurancePaymentInput {
  approvalId: number;
  kind: InsurancePaymentKind;
  reversalOfId?: number | null;
  amountMinor: number;
  currency: Currency;
  method: InsurancePaymentMethod;
  paymentDate: string;
  referenceNumber?: string | null;
  note?: string | null;
  idempotencyKey?: string | null;
  recordedBy: string;
  actorRole: string | null;
}

export async function recordInsurancePayment(input: RecordInsurancePaymentInput, outerClient?: DbClient): Promise<{
  payment: InsurancePayment;
  approval: InsuranceApproval;
  replayed: boolean;
}> {
  if (!Number.isSafeInteger(input.approvalId) || input.approvalId <= 0) {
    throw new InsuranceError("invalid", "اختر موافقة التأمين المرتبطة بالتحصيل.");
  }
  if (input.kind !== "payment" && input.kind !== "refund") {
    throw new InsuranceError("invalid", "نوع الحركة يجب أن يكون تحصيلًا أو مرتجعًا.");
  }
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new InsuranceError("invalid", "المبلغ يجب أن يكون موجبًا.");
  }
  if (!isCurrency(input.currency)) {
    throw new InsuranceError("invalid", "العملة غير صالحة.");
  }
  if (input.method !== "cash" && input.method !== "transfer") {
    throw new InsuranceError("invalid", "طريقة الدفع يجب أن تكون نقدًا أو تحويلًا.");
  }
  if (!isIsoDate(input.paymentDate)) {
    throw new InsuranceError("invalid", "تاريخ الدفعة غير صالح (YYYY-MM-DD).");
  }
  if (input.kind === "refund" && (!input.reversalOfId || !Number.isSafeInteger(input.reversalOfId) || input.reversalOfId <= 0)) {
    throw new InsuranceError("invalid", "المرتجع يجب أن يرتبط بسند تحصيل تأمين أصلي.");
  }
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey !== null && !VALID_IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new InsuranceError("invalid", "مفتاح منع التكرار غير صالح.");
  }
  const referenceNumber = input.referenceNumber?.trim() ? input.referenceNumber.trim().slice(0, 80) : null;
  const note = input.note?.trim() ? input.note.trim().slice(0, 500) : null;

  const requestHash = stableHash({
    purpose: "insurance-payment-v1",
    approvalId: input.approvalId,
    kind: input.kind,
    reversalOfId: input.reversalOfId ?? null,
    amountMinor: input.amountMinor,
    currency: input.currency,
    method: input.method,
    paymentDate: input.paymentDate,
    referenceNumber,
    note,
  });

  return runTx(async (client) => {
    const checkReplay = async () => {
      if (!idempotencyKey) return null;
      const { rows: [prior] } = await client.query<{ id: number; approval_id: number; request_hash: string | null }>(
        `SELECT id, approval_id, request_hash FROM insurance_payments WHERE idempotency_key = $1`,
        [idempotencyKey],
      );
      if (!prior) return null;
      if (prior.request_hash !== requestHash) {
        throw new InsuranceError("conflict", "مفتاح الطلب مستعمل بسند تأمين مختلف؛ لم يُكرَّر السند.");
      }
      const { rows: [paymentRow] } = await client.query<InsurerPaymentRow>(
        `SELECT ip.id, ip.receipt_number, ip.insurance_company_id, a.insurer_name_snapshot AS insurer_name,
                ip.approval_id, a.approval_number, ip.invoice_id, i.invoice_number,
                ip.patient_id, p.full_name AS patient_name, ip.kind, ip.reversal_of_id,
                ip.amount_minor::text, ip.currency, ip.method, ip.payment_date,
                ip.reference_number, ip.shift_id, ip.note, ip.recorded_by, ip.created_at
           FROM insurance_payments ip
           JOIN insurance_approvals a ON a.id = ip.approval_id
           JOIN invoices i ON i.id = ip.invoice_id
           JOIN patients p ON p.id = ip.patient_id
          WHERE ip.id = $1`,
        [prior.id],
      );
      const approval = await readApprovalById(client, prior.approval_id);
      if (!paymentRow || !approval) throw new InsuranceError("missing", "السند غير متاح.");
      return { payment: mapPayment(paymentRow), approval, replayed: true as const };
    };

    const earlyReplay = await checkReplay();
    if (earlyReplay) return earlyReplay;

    // Lock approval FOR UPDATE to serialize concurrent insurer settlements
    const { rows: [approvalRow] } = await client.query<{
      id: number;
      insurance_company_id: number;
      insurer_name_snapshot: string;
      patient_id: number;
      invoice_id: number;
      approval_number: string;
      approved_minor: string;
      currency: string;
      status: string;
    }>(
      `SELECT id, insurance_company_id, insurer_name_snapshot, patient_id, invoice_id,
              approval_number, approved_minor::text, currency, status
         FROM insurance_approvals WHERE id = $1 FOR UPDATE`,
      [input.approvalId],
    );
    if (!approvalRow) throw new InsuranceError("missing", "موافقة التأمين غير موجودة.");

    const afterLockReplay = await checkReplay();
    if (afterLockReplay) return afterLockReplay;

    const approvalCurrency = requireCurrency(approvalRow.currency, "موافقة تأمين", approvalRow.id);
    if (approvalCurrency !== input.currency) {
      throw new InsuranceError(
        "invalid",
        `عملة السند (${input.currency}) يجب أن تطابق عملة موافقة التأمين (${approvalCurrency}).`,
      );
    }

    const { rows: existingPayments } = await client.query<{
      id: number; kind: InsurancePaymentKind; reversal_of_id: number | null; amount_minor: string; currency: string;
    }>(
      `SELECT id, kind, reversal_of_id, amount_minor::text, currency
         FROM insurance_payments WHERE approval_id = $1 AND currency = $2 FOR UPDATE`,
      [approvalRow.id, approvalCurrency],
    );

    const netCollected = existingPayments.reduce(
      (sum, row) => sum + (row.kind === "refund" ? -toMinor(row.amount_minor) : toMinor(row.amount_minor)),
      0,
    );
    const approvedMinor = toMinor(approvalRow.approved_minor);

    if (input.kind === "payment") {
      if (approvalRow.status !== "active") {
        throw new InsuranceError("conflict", "لا يمكن تحصيل دفعة على موافقة تأمين ملغاة.");
      }
      const remaining = Math.max(0, approvedMinor - netCollected);
      if (input.amountMinor > remaining) {
        throw new InsuranceError(
          "invalid",
          "المبلغ المدخل أكبر من المتبقي في ذمة شركة التأمين لهذه الموافقة.",
        );
      }
    } else {
      const origin = existingPayments.find((row) => row.id === input.reversalOfId && row.kind === "payment");
      if (!origin) {
        throw new InsuranceError("missing", "سند تحصيل التأمين الأصلي غير موجود على هذه الموافقة.");
      }
      const alreadyRefunded = existingPayments
        .filter((row) => row.kind === "refund" && row.reversal_of_id === origin.id)
        .reduce((sum, row) => sum + toMinor(row.amount_minor), 0);
      const refundable = Math.max(0, toMinor(origin.amount_minor) - alreadyRefunded);
      if (input.amountMinor > refundable) {
        throw new InsuranceError("invalid", "مبلغ المرتجع يتجاوز المتبقي القابل للرد من السند الأصلي.");
      }
    }

    // Link open cashier shift if paying by cash (and if an open shift exists)
    let shiftId: number | null = null;
    if (input.method === "cash") {
      const { rows: [openShift] } = await client.query<{ id: number }>(
        `SELECT id FROM cashier_shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1`,
      );
      shiftId = openShift?.id ?? null;
    }

    const receiptExpr = `'INS-' || ${paddedSequenceSql("insurance_receipt_number_seq")}`;
    let insertedId: number;
    try {
      const { rows: [inserted] } = await client.query<{ id: number }>(
        `INSERT INTO insurance_payments (
           receipt_number, insurance_company_id, approval_id, invoice_id, patient_id,
           kind, reversal_of_id, amount_minor, currency, method, payment_date,
           reference_number, shift_id, note, idempotency_key, request_hash, recorded_by
         )
         VALUES (
           ${receiptExpr}, $1, $2, $3, $4,
           $5, $6, $7, $8, $9, $10::date,
           $11, $12, $13, $14, $15, $16
         )
         RETURNING id`,
        [
          approvalRow.insurance_company_id,
          approvalRow.id,
          approvalRow.invoice_id,
          approvalRow.patient_id,
          input.kind,
          input.kind === "refund" ? input.reversalOfId : null,
          input.amountMinor,
          approvalCurrency,
          input.method,
          input.paymentDate,
          referenceNumber,
          shiftId,
          note,
          idempotencyKey,
          requestHash,
          input.recordedBy,
        ],
      );
      insertedId = inserted.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raceReplay = await checkReplay();
        if (raceReplay) return raceReplay;
        throw new InsuranceError("conflict", "سند التأمين مسجّل مسبقًا؛ لم يُكرَّر السند.");
      }
      throw error;
    }

    const { rows: [paymentRow] } = await client.query<InsurerPaymentRow>(
      `SELECT ip.id, ip.receipt_number, ip.insurance_company_id, a.insurer_name_snapshot AS insurer_name,
              ip.approval_id, a.approval_number, ip.invoice_id, i.invoice_number,
              ip.patient_id, p.full_name AS patient_name, ip.kind, ip.reversal_of_id,
              ip.amount_minor::text, ip.currency, ip.method, ip.payment_date,
              ip.reference_number, ip.shift_id, ip.note, ip.recorded_by, ip.created_at
         FROM insurance_payments ip
         JOIN insurance_approvals a ON a.id = ip.approval_id
         JOIN invoices i ON i.id = ip.invoice_id
         JOIN patients p ON p.id = ip.patient_id
        WHERE ip.id = $1`,
      [insertedId],
    );
    const payment = mapPayment(paymentRow);
    const approval = await readApprovalById(client, approvalRow.id);
    if (!approval) throw new InsuranceError("missing", "تعذّر تحديث رصيد الموافقة.");

    await insertAuditRow(client, {
      action: (input.kind === "refund" ? "insurance.payment.refund" : "insurance.payment.create") as AuditAction,
      entity: "insurance_payments",
      entityId: payment.id,
      entityLabel: payment.receiptNumber,
      details: {
        الشركة: payment.insurerName,
        رقم_الموافقة: approval.approvalNumber,
        الفاتورة: payment.invoiceNumber ?? payment.invoiceId,
        المبلغ: payment.amountMinor,
        العملة: payment.currency,
        الطريقة: payment.method,
        المرجع: payment.referenceNumber,
        عكس_سند: payment.reversalOfId,
      },
      actor: input.recordedBy,
      actorRole: input.actorRole,
    });

    return { payment, approval, replayed: false };
  }, outerClient);
}
