import "server-only";
import { createHash } from "node:crypto";
import { ensureSchema, getPool, payableAmountSql, payableSettledTotalSql } from "../db";
import { withTransaction } from "../transactions";
import { toBaseAmount, type Currency } from "../money";
import { decimalRatio, InventoryDomainError, invariant } from "./quantities";
import {
  payloadIdentity,
  valuationSnapshot,
  type InvoiceMatchPlan,
  type SupplierInvoiceRevision,
  type ValuationSnapshot,
} from "./procurement";
import { requireInventoryIntegration } from "./rollout";
import type { InventoryActor } from "./procurement-store";

export const SUPPLIER_FINANCE_READ_ROLES = new Set(["admin", "accountant"]);
export const SUPPLIER_FINANCE_WRITE_ROLES = new Set(["admin"]);

export function supplierInvoiceDigest(document: SupplierInvoiceRevision): string {
  return createHash("sha256").update(payloadIdentity(document)).digest("hex");
}

/** Refuse precision loss before writing into numeric(18,6) payables FX columns. */
export function canonicalInvoiceRate(invoice: SupplierInvoiceRevision): number {
  const value = invoice.valuation;
  invariant(value !== null, "missing_valuation", "A frozen invoice valuation is required");
  invariant(
    payloadIdentity(valuationSnapshot(value)) === payloadIdentity(value),
    "valuation_mismatch",
    "Invoice valuation is not canonical",
  );
  const ratio = decimalRatio(value.rateToBase);
  invariant(
    (ratio.numerator * 1000000n) % ratio.denominator === 0n &&
      (ratio.numerator * 1000000n) / ratio.denominator < 10n ** 18n,
    "rate_precision_unsupported",
    "Canonical payable FX must fit numeric(18,6) exactly",
  );
  const rate = Number(value.rateToBase);
  const encoded = decimalRatio(String(rate));
  invariant(
    encoded.numerator * ratio.denominator === ratio.numerator * encoded.denominator,
    "rate_precision_unsupported",
    "Canonical payable FX cannot represent this quote exactly",
  );
  invariant(
    toBaseAmount(value.amountMinor, value.currency, value.baseCurrency, rate) === value.baseAmountMinor,
    "valuation_mismatch",
    "Canonical payable conversion must equal the frozen valuation",
  );
  return rate;
}

export interface SupplierFinanceInvoiceView {
  readonly invoiceId: string;
  readonly version: number;
  readonly digest: string;
  readonly status: "unposted" | "posted" | "cancelled";
  readonly currency: Currency;
  readonly invoiceNumber: string | null;
  readonly invoiceDate: string;
  readonly nativeTotalMinor: number | null;
  readonly frozenValuation: ValuationSnapshot | null;
  readonly payableId: number | null;
  readonly effectiveMinor: number | null;
  readonly settledMinor: number | null;
  readonly matchStatus: InvoiceMatchPlan["status"];
  readonly issues: readonly string[];
  readonly canPost: boolean;
  readonly canCancel: boolean;
  readonly canReturn: boolean;
  readonly canRevise: boolean;
  readonly blockedReason: string | null;
}

export interface SupplierFinanceAdvanceView {
  readonly id: string;
  readonly orderId: string;
  readonly supplierPartyId: number;
  readonly currency: Currency;
  readonly amountMinor: number;
  readonly settledMinor: number;
  readonly remainingMinor: number;
  readonly reason: string;
  readonly createdAt: string;
}

export interface SupplierFinanceView {
  readonly orderId: string;
  readonly supplierPartyId: number;
  readonly supplierName: string;
  readonly currency: Currency;
  readonly role: string;
  readonly canMutate: boolean;
  readonly schemaReady: boolean;
  readonly invoices: readonly SupplierFinanceInvoiceView[];
  readonly advances: readonly SupplierFinanceAdvanceView[];
}

export async function readSupplierFinanceView(
  actor: InventoryActor,
  orderId: string,
): Promise<SupplierFinanceView> {
  requireInventoryIntegration();
  invariant(SUPPLIER_FINANCE_READ_ROLES.has(actor.role), "operation_forbidden", "Supplier finance requires admin or accountant authority");
  invariant(
    typeof orderId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId),
    "invalid_document_id",
    "Order ID must be a UUID",
  );
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const userRes = await client.query<{ username: string; role: string; is_active: boolean }>(
      "SELECT username, role, is_active FROM users WHERE id = $1 FOR SHARE",
      [actor.userId],
    );
    const user = userRes.rows[0];
    invariant(
      user?.is_active && user.username === actor.username && user.role === actor.role && SUPPLIER_FINANCE_READ_ROLES.has(user.role),
      "actor_forbidden",
      "Authenticated actor is not authorized for supplier finance",
    );

    const tables = await client.query<{ orders: boolean; postings: boolean; advances: boolean; settlements: boolean }>(
      `SELECT to_regclass('purchase_orders') IS NOT NULL AS orders,
              to_regclass('supplier_invoice_postings') IS NOT NULL AS postings,
              to_regclass('supplier_po_advances') IS NOT NULL AS advances,
              to_regclass('supplier_po_advance_settlements') IS NOT NULL AS settlements`,
    );
    if (!tables.rows[0]?.orders) {
      throw new InventoryDomainError("schema_not_ready", "Procurement schema awaits coordinated migration");
    }

    const orderRes = await client.query<{ id: string; supplier_party_id: number; document: { currency: Currency } }>(
      "SELECT id, supplier_party_id, document FROM purchase_orders WHERE id = $1",
      [orderId],
    );
    const orderRow = orderRes.rows[0];
    invariant(orderRow, "not_found", "Purchase order was not found");

    const partyRes = await client.query<{ name: string }>(
      "SELECT name FROM parties WHERE id = $1",
      [orderRow.supplier_party_id],
    );
    const supplierName = partyRes.rows[0]?.name ?? `#${orderRow.supplier_party_id}`;
    const canMutate = SUPPLIER_FINANCE_WRITE_ROLES.has(user.role);
    const schemaReady = Boolean(tables.rows[0]?.postings);

    const invoiceRes = await client.query<{
      id: string;
      document: SupplierInvoiceRevision;
      match_plan: InvoiceMatchPlan;
      payable_id: number | null;
      posted_version: number | null;
      cancelled: boolean;
      effective_minor: string | null;
      settled_minor: string | null;
    }>(
      schemaReady
        ? `SELECT i.id,
                  COALESCE(rev.document, i.document) AS document,
                  COALESCE(rev.match_plan, i.match_plan) AS match_plan,
                  l.payable_id,
                  post.version AS posted_version,
                  (c.invoice_id IS NOT NULL) AS cancelled,
                  CASE WHEN p.id IS NOT NULL THEN (${payableAmountSql("p")})::text ELSE NULL END AS effective_minor,
                  CASE WHEN p.id IS NOT NULL THEN (${payableSettledTotalSql("p")})::text ELSE NULL END AS settled_minor
             FROM supplier_invoices i
             LEFT JOIN LATERAL (
               SELECT document, match_plan FROM supplier_invoice_revisions
                WHERE invoice_id = i.id ORDER BY version DESC LIMIT 1
             ) rev ON TRUE
             LEFT JOIN supplier_invoice_payable_links l ON l.invoice_id = i.id
             LEFT JOIN supplier_invoice_postings post ON post.invoice_id = i.id
             LEFT JOIN supplier_invoice_cancellations c ON c.invoice_id = i.id
             LEFT JOIN payables p ON p.id = l.payable_id
            WHERE i.order_id = $1
            ORDER BY i.created_at, i.id`
        : `SELECT i.id, i.document, i.match_plan, l.payable_id,
                  NULL::int AS posted_version, FALSE AS cancelled,
                  CASE WHEN p.id IS NOT NULL THEN (${payableAmountSql("p")})::text ELSE NULL END AS effective_minor,
                  CASE WHEN p.id IS NOT NULL THEN (${payableSettledTotalSql("p")})::text ELSE NULL END AS settled_minor
             FROM supplier_invoices i
             LEFT JOIN supplier_invoice_payable_links l ON l.invoice_id = i.id
             LEFT JOIN payables p ON p.id = l.payable_id
            WHERE i.order_id = $1
            ORDER BY i.created_at, i.id`,
      [orderId],
    );

    const invoices: SupplierFinanceInvoiceView[] = invoiceRes.rows.map((row) => {
      const status: SupplierFinanceInvoiceView["status"] = row.cancelled
        ? "cancelled"
        : row.payable_id !== null
          ? "posted"
          : "unposted";
      const settledMinor = row.settled_minor === null ? null : Number(row.settled_minor);
      const effectiveMinor = row.effective_minor === null ? null : Number(row.effective_minor);
      const matched = row.match_plan.status === "matched";
      const hasValuation = row.document.valuation !== null;
      return {
        invoiceId: row.id,
        version: row.document.version,
        digest: supplierInvoiceDigest(row.document),
        status,
        currency: row.document.currency,
        invoiceNumber: row.document.invoiceNumber,
        invoiceDate: row.document.invoiceDate,
        nativeTotalMinor: row.match_plan.total?.amountMinor ?? null,
        frozenValuation: row.document.valuation,
        payableId: row.payable_id,
        effectiveMinor,
        settledMinor,
        matchStatus: row.match_plan.status,
        issues: row.match_plan.issues,
        canPost: canMutate && schemaReady && status === "unposted" && matched && hasValuation,
        canCancel: canMutate && schemaReady && status === "posted" && (settledMinor ?? 0) === 0,
        canReturn: canMutate && schemaReady && status === "posted" && matched,
        canRevise: canMutate && schemaReady && status === "unposted",
        blockedReason: !schemaReady
          ? "schema_not_ready"
          : status === "unposted" && !matched
            ? "invoice_not_matched"
            : null,
      };
    });

    const advances: SupplierFinanceAdvanceView[] =
      tables.rows[0]?.advances && tables.rows[0]?.settlements
        ? (
            await client.query<{
              id: string;
              order_id: string;
              supplier_party_id: number;
              currency: Currency;
              amount_minor: string;
              settled_minor: string;
              reason: string;
              created_at: string;
            }>(
              `SELECT a.id::text, a.order_id::text, a.supplier_party_id, a.currency,
                      a.amount_minor::text,
                      COALESCE((SELECT SUM(s.settled_minor) FROM supplier_po_advance_settlements s WHERE s.advance_id = a.id), 0)::text AS settled_minor,
                      a.reason, a.created_at::text
                 FROM supplier_po_advances a
                WHERE a.order_id = $1
                ORDER BY a.created_at DESC, a.id`,
              [orderId],
            )
          ).rows.map((a) => {
            const amountMinor = Number(a.amount_minor);
            const settledMinor = Number(a.settled_minor);
            return {
              id: a.id,
              orderId: a.order_id,
              supplierPartyId: a.supplier_party_id,
              currency: a.currency,
              amountMinor,
              settledMinor,
              remainingMinor: Math.max(0, amountMinor - settledMinor),
              reason: a.reason,
              createdAt: a.created_at,
            };
          })
        : [];

    return {
      orderId,
      supplierPartyId: orderRow.supplier_party_id,
      supplierName,
      currency: orderRow.document.currency,
      role: user.role,
      canMutate,
      schemaReady,
      invoices,
      advances,
    };
  });
}
