import type { AuditAction } from "../audit";
import { insertAuditRow, type DbClient } from "../db";
import {
  computeInvoiceInsuranceSplit,
  isIsoDate,
  type InsuranceApproval,
} from "../insurance";
import {
  isCurrency,
  requireCurrency,
  settlePaymentMinor,
  type Currency,
} from "../money";
import {
  COMPANY_SELECT_COLS,
  InsuranceError,
  VALID_IDEMPOTENCY_KEY,
  hasInsuranceTables,
  isUniqueViolation,
  readApprovalById,
  runTx,
  stableHash,
  toMinor,
  type ApprovalRow,
  type CompanyRow,
} from "./shared";

// ── القراءة الداخلية المساعدة للحصص المعتمدة ───────────────────────────────────

/**
 * مجموع الموافقات الموثّقة النشطة لكل فاتورة، مقسّمًا بالعملة.
 * يُستدعى داخل معاملات القراءة (patientLedger / debtAccountDue / settlement / debts).
 */
export async function readActiveInsuranceApprovedByInvoice(
  client: Pick<DbClient, "query">,
  invoiceIds: readonly number[],
): Promise<Map<number, { approvedMinor: number; currency: Currency }>> {
  const result = new Map<number, { approvedMinor: number; currency: Currency }>();
  if (invoiceIds.length === 0) return result;
  if (!(await hasInsuranceTables(client))) return result;

  const { rows } = await client.query<{ invoice_id: number; currency: string; approved_minor: string }>(
    `SELECT invoice_id, currency, COALESCE(SUM(approved_minor), 0)::text AS approved_minor
       FROM insurance_approvals
      WHERE invoice_id = ANY($1::int[]) AND status = 'active'
      GROUP BY invoice_id, currency`,
    [invoiceIds],
  );
  for (const row of rows) {
    const currency = requireCurrency(row.currency, "موافقة تأمين", row.invoice_id);
    const approvedMinor = toMinor(row.approved_minor);
    if (approvedMinor > 0) {
      result.set(row.invoice_id, { approvedMinor, currency });
    }
  }
  return result;
}

async function computeInvoiceCreditAlert(
  client: Pick<DbClient, "query">,
  invoice: { id: number; invoiceNumber: string; patientId: number; currency: Currency; netMinor: number },
) {
  const { rows: [approvedRow] } = await client.query<{ approved_minor: string }>(
    `SELECT COALESCE(SUM(approved_minor), 0)::text AS approved_minor
       FROM insurance_approvals
      WHERE invoice_id = $1 AND status = 'active' AND currency = $2`,
    [invoice.id, invoice.currency],
  );
  const { rows: paymentRows } = await client.query<{
    id: number; kind: string; amount_minor: string; base_amount_minor: string; currency: string;
  }>(
    `SELECT id, kind, amount_minor::text, base_amount_minor::text, currency
       FROM payments
      WHERE invoice_id = $1 AND patient_id = $2`,
    [invoice.id, invoice.patientId],
  );
  let patientPaidMinor = 0;
  for (const pay of paymentRows) {
    const payCurrency = requireCurrency(pay.currency, "سند فاتورة", pay.id);
    const settled = settlePaymentMinor(
      { id: pay.id, currency: payCurrency, amountMinor: toMinor(pay.amount_minor), baseAmountMinor: toMinor(pay.base_amount_minor) },
      invoice.currency,
    );
    patientPaidMinor += pay.kind === "refund" ? -settled : settled;
  }
  const split = computeInvoiceInsuranceSplit({
    invoiceNetMinor: invoice.netMinor,
    insuranceApprovedMinor: toMinor(approvedRow?.approved_minor ?? 0),
    patientSettledMinor: patientPaidMinor,
    insurerCollectedMinor: 0,
  });
  return {
    split,
    creditBalanceAlert: split.hasCreditBalanceAlert
      ? {
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          currency: invoice.currency,
          creditMinor: split.patientCreditMinor,
          patientShareMinor: split.patientShareMinor,
          patientPaidMinor,
          insuranceApprovedMinor: split.insuranceApprovedMinor,
        }
      : null,
  };
}

// ── تسجيل موافقة تأمين موثّقة ─────────────────────────────────────────────────

export interface RecordInsuranceApprovalInput {
  insuranceCompanyId: number;
  invoiceId: number;
  planId?: number | null;
  approvalNumber: string;
  approvalDate: string;
  approvedMinor: number;
  currency: Currency;
  note?: string | null;
  idempotencyKey?: string | null;
  recordedBy: string;
  actorRole: string | null;
}

export async function recordInsuranceApproval(
  input: RecordInsuranceApprovalInput,
  outerClient?: DbClient,
): Promise<{
  approval: InsuranceApproval;
  replayed: boolean;
  creditBalanceAlert: {
    invoiceId: number;
    invoiceNumber: string;
    currency: Currency;
    creditMinor: number;
    patientShareMinor: number;
    patientPaidMinor: number;
    insuranceApprovedMinor: number;
  } | null;
}> {
  if (!Number.isSafeInteger(input.insuranceCompanyId) || input.insuranceCompanyId <= 0) {
    throw new InsuranceError("invalid", "اختر شركة تأمين صالحة.");
  }
  if (!Number.isSafeInteger(input.invoiceId) || input.invoiceId <= 0) {
    throw new InsuranceError("invalid", "اختر الفاتورة المرتبطة بالموافقة.");
  }
  const approvalNumber = typeof input.approvalNumber === "string" ? input.approvalNumber.trim() : "";
  if (approvalNumber.length < 2 || approvalNumber.length > 80) {
    throw new InsuranceError("invalid", "رقم موافقة شركة التأمين مطلوب (بين حرفين و٨٠ حرفًا) ولا تُنقل ذمة بتقدير.");
  }
  if (!isIsoDate(input.approvalDate)) {
    throw new InsuranceError("invalid", "تاريخ موافقة التأمين غير صالح (YYYY-MM-DD).");
  }
  if (!Number.isSafeInteger(input.approvedMinor) || input.approvedMinor <= 0) {
    throw new InsuranceError("invalid", "مبلغ موافقة التأمين يجب أن يكون موجبًا.");
  }
  if (!isCurrency(input.currency)) {
    throw new InsuranceError("invalid", "عملة موافقة التأمين غير صالحة.");
  }
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey !== null && !VALID_IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new InsuranceError("invalid", "مفتاح منع التكرار غير صالح.");
  }
  const note = input.note?.trim() ? input.note.trim().slice(0, 500) : null;

  const requestHash = stableHash({
    purpose: "insurance-approval-v1",
    insuranceCompanyId: input.insuranceCompanyId,
    invoiceId: input.invoiceId,
    planId: input.planId ?? null,
    approvalNumber: approvalNumber.toLowerCase(),
    approvalDate: input.approvalDate,
    approvedMinor: input.approvedMinor,
    currency: input.currency,
    note,
  });

  return runTx(async (client) => {
    const checkReplay = async () => {
      if (!idempotencyKey) return null;
      const { rows: [prior] } = await client.query<{
        id: number;
        request_hash: string | null;
        invoice_id: number;
        patient_id: number;
        currency: string;
      }>(
        `SELECT id, request_hash, invoice_id, patient_id, currency
           FROM insurance_approvals WHERE idempotency_key = $1`,
        [idempotencyKey],
      );
      if (!prior) return null;
      if (prior.request_hash !== requestHash) {
        throw new InsuranceError("conflict", "مفتاح الطلب مستعمل سابقًا ببيانات موافقة مختلفة؛ راجع السجل.");
      }
      const approval = await readApprovalById(client, prior.id);
      if (!approval) throw new InsuranceError("missing", "الموافقة المسجّلة غير متاحة.");
      const { rows: [inv] } = await client.query<{ invoice_number: string; total_minor: string; discount_minor: string }>(
        `SELECT invoice_number, total_minor::text, discount_minor::text FROM invoices WHERE id = $1`,
        [prior.invoice_id],
      );
      const { creditBalanceAlert } = await computeInvoiceCreditAlert(client, {
        id: prior.invoice_id,
        invoiceNumber: inv.invoice_number,
        patientId: prior.patient_id,
        currency: approval.currency,
        netMinor: Math.max(0, toMinor(inv.total_minor) - toMinor(inv.discount_minor)),
      });
      return { approval, replayed: true as const, creditBalanceAlert };
    };

    const earlyReplay = await checkReplay();
    if (earlyReplay) return earlyReplay;

    const { rows: [invMeta] } = await client.query<{ patient_id: number }>(
      `SELECT patient_id FROM invoices WHERE id = $1`,
      [input.invoiceId],
    );
    if (!invMeta) throw new InsuranceError("missing", "الفاتورة غير موجودة.");

    // Canonical lock ordering: patient -> invoice -> company
    await client.query(`SELECT id FROM patients WHERE id = $1 FOR KEY SHARE`, [invMeta.patient_id]);
    const { rows: [invoice] } = await client.query<{
      id: number;
      invoice_number: string;
      patient_id: number;
      base_currency: string;
      total_minor: string;
      discount_minor: string;
      status: string;
      plan_id: number | null;
    }>(
      `SELECT id, invoice_number, patient_id, base_currency, total_minor::text, discount_minor::text, status, plan_id
         FROM invoices WHERE id = $1 FOR UPDATE`,
      [input.invoiceId],
    );
    if (!invoice) throw new InsuranceError("missing", "الفاتورة غير موجودة.");
    if (invoice.status === "cancelled") {
      throw new InsuranceError("conflict", "لا يمكن تسجيل موافقة تأمين على فاتورة ملغاة.");
    }

    const afterLockReplay = await checkReplay();
    if (afterLockReplay) return afterLockReplay;

    const invoiceCurrency = requireCurrency(invoice.base_currency, "فاتورة", invoice.id);
    if (invoiceCurrency !== input.currency) {
      throw new InsuranceError(
        "invalid",
        `عملة موافقة التأمين (${input.currency}) يجب أن تطابق عملة الفاتورة (${invoiceCurrency}) مع إبقاء العملات منفصلة.`,
      );
    }

    const { rows: [company] } = await client.query<CompanyRow>(
      `SELECT ${COMPANY_SELECT_COLS}
         FROM insurance_companies WHERE id = $1 FOR KEY SHARE`,
      [input.insuranceCompanyId],
    );
    if (!company) throw new InsuranceError("missing", "شركة التأمين غير موجودة.");
    if (!company.is_active) {
      throw new InsuranceError("conflict", "شركة التأمين موقوفة؛ فعّلها أولًا لتسجيل موافقة جديدة.");
    }

    const resolvedPlanId = input.planId ?? invoice.plan_id ?? null;
    if (resolvedPlanId !== null) {
      const { rows: [plan] } = await client.query<{ id: number; patient_id: number }>(
        `SELECT id, patient_id FROM treatment_plans WHERE id = $1`,
        [resolvedPlanId],
      );
      if (!plan || plan.patient_id !== invoice.patient_id) {
        throw new InsuranceError("invalid", "خطة العلاج المرتبطة لا تطابق مريض الفاتورة.");
      }
    }

    // Lock existing approvals on this invoice and verify approved total <= invoice net
    const { rows: existingApprovals } = await client.query<{
      id: number; approved_minor: string; insurance_company_id: number; approval_number: string; status: string;
    }>(
      `SELECT id, approved_minor::text, insurance_company_id, approval_number, status
         FROM insurance_approvals WHERE invoice_id = $1 FOR UPDATE`,
      [invoice.id],
    );
    const activeExisting = existingApprovals.filter((row) => row.status === "active");
    if (
      activeExisting.some(
        (row) =>
          row.insurance_company_id === company.id &&
          row.approval_number.trim().toLowerCase() === approvalNumber.toLowerCase(),
      )
    ) {
      throw new InsuranceError("conflict", "رقم الموافقة مسجّل مسبقًا لنفس شركة التأمين على هذه الفاتورة.");
    }

    const invoiceNetMinor = Math.max(0, toMinor(invoice.total_minor) - toMinor(invoice.discount_minor));
    const currentApprovedTotal = activeExisting.reduce((sum, row) => sum + toMinor(row.approved_minor), 0);
    if (currentApprovedTotal + input.approvedMinor > invoiceNetMinor) {
      throw new InsuranceError(
        "invalid",
        "إجمالي موافقات التأمين لا يمكن أن يتجاوز صافي قيمة الفاتورة.",
      );
    }

    let insertedId: number;
    try {
      const { rows: [inserted] } = await client.query<{ id: number }>(
        `INSERT INTO insurance_approvals (
           insurance_company_id, insurer_name_snapshot, patient_id, invoice_id, plan_id,
           approval_number, approval_date, approved_minor, currency, status,
           note, idempotency_key, request_hash, recorded_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, 'active', $10, $11, $12, $13)
         RETURNING id`,
        [
          company.id,
          company.name,
          invoice.patient_id,
          invoice.id,
          resolvedPlanId,
          approvalNumber,
          input.approvalDate,
          input.approvedMinor,
          invoiceCurrency,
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
        throw new InsuranceError("conflict", "موافقة التأمين مسجّلة بالفعل؛ لم تُنشأ نسخة مكررة.");
      }
      throw error;
    }

    const approval = await readApprovalById(client, insertedId);
    if (!approval) throw new InsuranceError("missing", "تعذّر قراءة الموافقة بعد حفظها.");

    const { creditBalanceAlert } = await computeInvoiceCreditAlert(client, {
      id: invoice.id,
      invoiceNumber: invoice.invoice_number,
      patientId: invoice.patient_id,
      currency: invoiceCurrency,
      netMinor: invoiceNetMinor,
    });

    await insertAuditRow(client, {
      action: "insurance.approval.create" as AuditAction,
      entity: "insurance_approvals",
      entityId: approval.id,
      entityLabel: `${company.name} — ${approvalNumber}`,
      details: {
        الشركة: company.name,
        معرف_الشركة: company.id,
        رقم_الموافقة: approvalNumber,
        تاريخ_الموافقة: input.approvalDate,
        المبلغ: input.approvedMinor,
        العملة: invoiceCurrency,
        الفاتورة: invoice.invoice_number,
        معرف_الفاتورة: invoice.id,
        الخطة: resolvedPlanId,
        تنبيه_رصيد_دائن: creditBalanceAlert ? creditBalanceAlert.creditMinor : 0,
      },
      actor: input.recordedBy,
      actorRole: input.actorRole,
    });

    return { approval, replayed: false, creditBalanceAlert };
  }, outerClient);
}

// ── إلغاء موافقة تأمين (عكس قيد محفوظ في التاريخ) ────────────────────────────

export async function voidInsuranceApproval(input: {
  approvalId: number;
  reason: string;
  voidedBy: string;
  actorRole: string | null;
}, outerClient?: DbClient): Promise<InsuranceApproval> {
  if (!Number.isSafeInteger(input.approvalId) || input.approvalId <= 0) {
    throw new InsuranceError("invalid", "معرّف موافقة التأمين غير صالح.");
  }
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 300) {
    throw new InsuranceError("invalid", "سبب إلغاء موافقة التأمين مطلوب (بين ٣ و٣٠٠ حرف).");
  }

  return runTx(async (client) => {
    const { rows: [approvalRow] } = await client.query<ApprovalRow>(
      `SELECT id, insurance_company_id, insurer_name_snapshot, patient_id, invoice_id, plan_id,
              approval_number, approval_date, approved_minor::text, currency, status,
              void_reason, voided_by, voided_at, note, recorded_by, created_at
         FROM insurance_approvals WHERE id = $1 FOR UPDATE`,
      [input.approvalId],
    );
    if (!approvalRow) throw new InsuranceError("missing", "موافقة التأمين غير موجودة.");
    if (approvalRow.status === "voided") {
      throw new InsuranceError("conflict", "موافقة التأمين ملغاة مسبقًا.");
    }

    const { rows: [netRow] } = await client.query<{ net_collected: string }>(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount_minor ELSE amount_minor END), 0)::text AS net_collected
         FROM insurance_payments
        WHERE approval_id = $1 AND currency = $2`,
      [approvalRow.id, approvalRow.currency],
    );
    if (toMinor(netRow?.net_collected ?? 0) > 0) {
      throw new InsuranceError(
        "conflict",
        "لا يمكن إلغاء موافقة تأمين عليها دفعات محصّلة قائمة؛ سجّل مرتجع شركة التأمين أولًا.",
      );
    }

    await client.query(
      `UPDATE insurance_approvals
          SET status = 'voided', void_reason = $2, voided_by = $3, voided_at = NOW()
        WHERE id = $1`,
      [approvalRow.id, reason, input.voidedBy],
    );

    const updated = await readApprovalById(client, approvalRow.id);
    if (!updated) throw new InsuranceError("missing", "تعذّر قراءة الموافقة بعد الإلغاء.");

    await insertAuditRow(client, {
      action: "insurance.approval.void" as AuditAction,
      entity: "insurance_approvals",
      entityId: updated.id,
      entityLabel: `${updated.insurerName} — ${updated.approvalNumber}`,
      details: {
        السبب: reason,
        المبلغ: updated.approvedMinor,
        العملة: updated.currency,
        الفاتورة: updated.invoiceNumber ?? updated.invoiceId,
      },
      actor: input.voidedBy,
      actorRole: input.actorRole,
    });

    return updated;
  }, outerClient);
}
