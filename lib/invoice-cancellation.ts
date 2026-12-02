import type { SessionPayload } from "./auth";
import {
  cancellationHasAllocatedCash,
  CLINIC_TIME_ZONE,
  getPool,
  insertAuditRow,
  lockPlanItemsBilledBy,
  usesSharedLocalDatabaseConnection,
  type DbClient,
} from "./db";
import { cancellationTouchesApprovedPay } from "./invoice-cancellation-payroll";
import { isCurrency, type Currency } from "./money";
import { readStaffActionOverride } from "./staff-access-store";
import { staffFinancialPatientInScope } from "./staff-financial-patient";
import { revalidateSessionInTransaction } from "./session";
import { withIsolation } from "./transactions";

export class InvoiceCancellationError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly review?: CancellationReview,
  ) {
    super(message);
  }
}

export interface CancellationLinks {
  payment: boolean;
  agreement: boolean;
  installments: boolean;
  lab: boolean;
  clinical: boolean;
  accounting: boolean;
}

export interface CancellationReview {
  id: number;
  invoiceNumber: string;
  status: string;
  netMinor: number;
  currency: Currency;
  links: CancellationLinks;
  periodLocked: boolean;
  canCancel: boolean;
  guidance: string | null;
}

const unauthorized = () =>
  new InvoiceCancellationError(401, "انتهت الجلسة أو تغيّرت بيانات الدخول. سجّل الدخول من جديد.");
const forbidden = () =>
  new InvoiceCancellationError(403, "لا تملك إذن إلغاء الفواتير الصادرة بالخطأ.");
const missing = () => new InvoiceCancellationError(404, "الفاتورة غير متاحة.");

function correctionAdvice(status: string, periodLocked: boolean, links: CancellationLinks): string | null {
  if (status === "cancelled") {
    return "هذه الفاتورة ملغاة بالفعل. بقي رقمها وأصلها في سجل الفواتير.";
  }
  if (periodLocked) {
    return "الفترة مقفلة. راجع الإدارة لإجراء تصحيح موثّق في فترة مفتوحة.";
  }
  if (status !== "open" || links.payment || links.accounting) {
    return "راجع الإدارة لتصحيح الفاتورة والتحقق من التسويات والسندات المرتبطة بها.";
  }
  if (links.agreement || links.installments || links.lab || links.clinical) {
    return "راجع الروابط مع الإدارة من حساب المريض قبل إجراء تصحيح موثّق للفاتورة.";
  }
  return null;
}

async function assertLiveMistakenCancelPermission(
  client: DbClient,
  session: SessionPayload,
): Promise<void> {
  const revalidated = await revalidateSessionInTransaction(session, client);
  if (!revalidated) throw unauthorized();
  if (revalidated.staffAccessOverrides?.["finance.invoices.cancel"] !== true) {
    throw forbidden();
  }
}

export async function hasLiveCancelMistakenInvoiceGrant(session: SessionPayload): Promise<boolean> {
  try {
    return (await readStaffActionOverride(session, "finance.invoices.cancel")) === true;
  } catch {
    return false;
  }
}

async function readReview(client: DbClient, id: number, session: SessionPayload, forWrite: boolean) {
  await assertLiveMistakenCancelPermission(client, session);
  if (forWrite) {
    // Match the settings editor, including its first insert of the cutoff.
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('clinic-setting:finance.locked_before'))");
  }
  const {
    rows: [target],
  } = await client.query<{ patient_id: number }>("SELECT patient_id FROM invoices WHERE id=$1", [id]);
  const scopeMode = forWrite ? "nowait" : "snapshot";
  if (!target || !(await staffFinancialPatientInScope(session, target.patient_id, client, scopeMode))) {
    throw missing();
  }
  if (forWrite) {
    // General account receipts take KEY SHARE here without locking a specific
    // invoice. Serialize them as well as receipts explicitly linked below.
    await client.query("SELECT id FROM patients WHERE id=$1 FOR UPDATE", [target.patient_id]);
    await lockPlanItemsBilledBy(client, id);
  }
  const {
    rows: [row],
  } = await client.query<{
    id: number;
    patient_id: number;
    invoice_number: string;
    status: string;
    net: string;
    base_currency: string;
    issue_day: string;
  }>(
    `SELECT id, patient_id, invoice_number, status, (total_minor-discount_minor)::text AS net, base_currency,
            (created_at AT TIME ZONE $2)::date::text AS issue_day
       FROM invoices WHERE id=$1 AND patient_id=$3 ${forWrite ? "FOR UPDATE" : ""}`,
    [id, CLINIC_TIME_ZONE, target.patient_id],
  );
  if (!row) throw missing();
  const amount = Number(row.net);
  if (!Number.isSafeInteger(amount) || amount < 0 || !isCurrency(row.base_currency)) {
    throw new InvoiceCancellationError(409, "تعذّر التحقق من مبلغ الفاتورة وعملتها. راجع الإدارة.");
  }
  // This statement obtains a fresh READ COMMITTED snapshot after the invoice
  // lock. Receipt writers take FOR SHARE on the same invoice before inserting.
  const {
    rows: [links],
  } = await client.query<CancellationLinks>(
    `
    SELECT EXISTS (SELECT 1 FROM payments WHERE invoice_id=i.id) AS payment,
      (i.plan_id IS NOT NULL OR EXISTS (SELECT 1 FROM approved_agreement_principals WHERE invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM agreement_reconciliation_sources WHERE invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM agreement_reconciliations WHERE delta_invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM agreement_delta_amendments WHERE i.id IN(original_invoice_id,delta_invoice_id))) AS agreement,
      (EXISTS (SELECT 1 FROM debt_repayment_arrangements WHERE invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM plan_installments WHERE plan_id=i.plan_id)) AS installments,
      (EXISTS (SELECT 1 FROM lab_orders l JOIN visits v ON v.id=l.visit_id WHERE v.invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM invoice_items t WHERE t.invoice_id=i.id AND t.source_type='lab_order')) AS lab,
      (EXISTS (SELECT 1 FROM visits WHERE invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM invoice_items t WHERE t.invoice_id=i.id AND (t.plan_item_id IS NOT NULL OR t.source_id IS NOT NULL))
        OR EXISTS (SELECT 1 FROM plan_items WHERE i.id IN(origin_invoice_id,billed_invoice_id))
        OR EXISTS (SELECT 1 FROM clinical_cases WHERE origin_invoice_id=i.id)
        OR EXISTS (SELECT 1 FROM ortho_adjustments WHERE billing_invoice_id=i.id)) AS clinical,
      (EXISTS (SELECT 1 FROM invoice_corrections WHERE i.id IN(original_invoice_id,corrected_invoice_id))
        OR EXISTS (SELECT 1 FROM invoice_settlement_reclassifications WHERE i.id=ANY(source_invoice_ids))
        OR EXISTS (SELECT 1 FROM journal_manual jm WHERE i.invoice_number <> '' AND position(i.invoice_number in jm.description) > 0)
        OR EXISTS (SELECT 1 FROM audit_log a WHERE a.action='invoice.status' AND a.entity='invoice'
              AND a.entity_id=i.id::text AND a.details->>'إلى'='paid')) AS accounting
      FROM invoices i WHERE i.id=$1`,
    [id],
  );
  const cutoff = (
    await client.query<{ value: string }>("SELECT value FROM settings WHERE key='finance.locked_before'")
  ).rows[0]?.value?.trim();
  const periodLocked = !!cutoff && row.issue_day < cutoff;
  if (!correctionAdvice(row.status, periodLocked, links)) {
    links.accounting =
      (await cancellationTouchesApprovedPay(client, id)) ||
      (await cancellationHasAllocatedCash(client, target.patient_id, id));
  }
  if (forWrite && row.invoice_number && !usesSharedLocalDatabaseConnection() &&
      !correctionAdvice(row.status, periodLocked, links)) {
    // Manual journals can refer to an invoice anywhere in free text. They have no
    // invoice FK to lock. An otherwise eligible cancellation waits out journal
    // inserts and checks a fresh READ COMMITTED snapshot before changing status.
    await client.query("LOCK TABLE journal_manual IN SHARE MODE");
    const { rows: [journal] } = await client.query<{ linked: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM journal_manual WHERE position($1 in description) > 0) AS linked",
      [row.invoice_number],
    );
    links.accounting = journal.linked;
  }
  const guidance =
    correctionAdvice(row.status, periodLocked, links) ??
    (usesSharedLocalDatabaseConnection()
      ? "يتطلب إلغاء الفاتورة اتصال PostgreSQL مستقلًا لحفظ الإلغاء وأثره المالي معًا."
      : null);
  const review: CancellationReview = {
    id,
    invoiceNumber: row.invoice_number,
    status: row.status,
    netMinor: amount,
    currency: row.base_currency,
    links,
    periodLocked,
    canCancel: guidance === null,
    guidance,
  };
  return { review, patientId: row.patient_id };
}

export async function reviewInvoiceCancellation(id: number, session: SessionPayload) {
  return withIsolation(getPool(), "REPEATABLE READ", async (client) => (await readReview(client, id, session, false)).review);
}

export async function cancelMistakenInvoice(id: number, reason: string, session: SessionPayload) {
  if (typeof reason !== "string" || reason.trim().length < 3 || reason.trim().length > 300) {
    throw new InvoiceCancellationError(400, "اكتب سبب إلغاء الفاتورة من ٣ إلى ٣٠٠ حرف.");
  }
  return withIsolation(getPool(), "READ COMMITTED", async (client) => {
    const { review, patientId } = await readReview(client, id, session, true);
    // Financial locks can wait through a change of owner proof or the clinic day.
    await assertLiveMistakenCancelPermission(client, session);
    if (!(await staffFinancialPatientInScope(session, patientId, client, "nowait"))) throw missing();
    if (review.guidance) throw new InvoiceCancellationError(409, review.guidance, review);
    const { rows } = await client.query(
      "UPDATE invoices SET status='cancelled' WHERE id=$1 AND status='open' RETURNING id",
      [id],
    );
    if (rows.length !== 1) {
      throw new InvoiceCancellationError(409, "تغيّرت حالة الفاتورة. حدّثها وراجعها.");
    }
    await insertAuditRow(client, {
      action: "invoice.cancel",
      entity: "invoice",
      entityId: id,
      entityLabel: review.invoiceNumber,
      actor: session.username,
      actorRole: session.role,
      details: {
        السبب: reason.trim(),
        المريض: patientId,
        المنفذ: session.userId,
        رقم_الفاتورة: review.invoiceNumber,
        من: "open",
        إلى: "cancelled",
        الصافي: review.netMinor,
        العملة: review.currency,
        التغير_في_المستحق: -review.netMinor,
      },
    });
    return {
      id,
      invoiceNumber: review.invoiceNumber,
      status: "cancelled",
      cancellation: {
        reason: reason.trim(),
        impactMinor: -review.netMinor,
        currency: review.currency,
      },
    };
  });
}
