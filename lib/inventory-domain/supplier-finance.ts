import "server-only";
import { createHash } from "node:crypto";
import {
  createPayableInTransaction,
  ensureSchema,
  getPool,
  payableAmountSql,
  payableSettledTotalSql,
  type DbClient,
} from "../db";
import { withTransaction } from "../transactions";
import { toBaseAmount, type Currency } from "../money";
import { decimalRatio, InventoryDomainError, invariant } from "./quantities";
import {
  matchSupplierInvoice,
  payloadIdentity,
  supplierInvoiceDuplicateKey,
  valuationSnapshot,
  type InspectedReceiptLine,
  type InvoiceMatchPlan,
  type SupplierInvoiceRevision,
  type ValuationSnapshot,
} from "./procurement";
import {
  inventoryOperation,
  lockedOrder,
  readEffectiveInvoiceAllocations,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import { requireInventoryIntegration } from "./rollout";
import { recordSupplierReturn, type SupplierReturnInput } from "./supplier-return";

export const SUPPLIER_FINANCE_READ_ROLES = new Set(["admin", "accountant"]);
export const SUPPLIER_FINANCE_WRITE_ROLES = new Set(["admin"]);

const MINI_REALM_ID = "mini:clinic";

function miniSubjectId(actor: InventoryActor): string {
  return `user:${actor.userId}`;
}

function supplierFinanceCommandScope(
  actor: InventoryActor,
  name: "revise" | "post" | "cancel" | "return",
): string {
  return `supplier.invoice.${name}:${createHash("sha256")
    .update(payloadIdentity({ realmId: MINI_REALM_ID, subjectId: miniSubjectId(actor) }))
    .digest("hex")}`;
}

export function supplierInvoiceDigest(document: SupplierInvoiceRevision): string {
  return createHash("sha256").update(payloadIdentity(document)).digest("hex");
}

function assertReason(value: string) {
  invariant(
    typeof value === "string" && value.trim().length >= 3 && value.length <= 2000,
    "reason_required",
    "A bounded reason is required",
  );
}

function assertUuid(value: string) {
  invariant(
    typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
    "invalid_document_id",
    "Invoice ID must be a UUID",
  );
}

export interface InvoiceVersionExpectation {
  readonly invoiceId: string;
  readonly expectedVersion: number;
  readonly expectedDigest: string;
  readonly reason: string;
}

function assertExpected(input: InvoiceVersionExpectation) {
  assertUuid(input.invoiceId);
  assertReason(input.reason);
  invariant(
    Number.isSafeInteger(input.expectedVersion) && input.expectedVersion > 0,
    "stale_version",
    "An exact invoice version is required",
  );
  invariant(
    typeof input.expectedDigest === "string" && /^[0-9a-f]{64}$/.test(input.expectedDigest),
    "stale_version",
    "An exact invoice digest is required",
  );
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

async function assertFinanceSchemaReady(client: DbClient) {
  const ready = (
    await client.query<{ present: boolean }>(
      `SELECT to_regclass('supplier_invoice_cancellations') IS NOT NULL
          AND to_regclass('inventory_effective_invoice_allocations') IS NOT NULL
          AND to_regclass('supplier_invoice_number_claims') IS NOT NULL
          AND to_regclass('supplier_invoice_returns') IS NOT NULL AS present`,
    )
  ).rows[0];
  invariant(
    ready?.present,
    "schema_not_ready",
    "Supplier finance awaits its coordinated additive migration",
  );
}

async function currentInvoice(
  client: DbClient,
  actor: InventoryActor,
  input: InvoiceVersionExpectation,
) {
  assertExpected(input);
  const head = (
    await client.query<{ order_id: string }>(
      "SELECT order_id FROM supplier_invoices WHERE id=$1",
      [input.invoiceId],
    )
  ).rows[0];
  invariant(head, "not_found", "Supplier invoice was not found");
  const order = await lockedOrder(client, head.order_id);
  const original = (
    await client.query<{
      document: SupplierInvoiceRevision;
      match_plan: InvoiceMatchPlan;
    }>(
      "SELECT document,match_plan FROM supplier_invoices WHERE id=$1 FOR UPDATE",
      [input.invoiceId],
    )
  ).rows[0];
  await client.query(
    "INSERT INTO supplier_invoice_finance_roots(invoice_id,realm_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [input.invoiceId, MINI_REALM_ID],
  );
  const root = (
    await client.query<{ realm_id: string }>(
      "SELECT realm_id FROM supplier_invoice_finance_roots WHERE invoice_id=$1",
      [input.invoiceId],
    )
  ).rows[0];
  invariant(
    root?.realm_id === MINI_REALM_ID,
    "principal_realm_mismatch",
    "Invoice belongs to another authoritative realm",
  );
  let saved = (
    await client.query<{
      document: SupplierInvoiceRevision;
      match_plan: InvoiceMatchPlan;
    }>(
      "SELECT document,match_plan FROM supplier_invoice_revisions WHERE invoice_id=$1 ORDER BY version DESC LIMIT 1",
      [input.invoiceId],
    )
  ).rows[0];
  if (!saved) {
    invariant(
      original.document.version === 1,
      "stale_version",
      "Legacy invoice must have an explicit initial version",
    );
    await client.query(
      "INSERT INTO supplier_invoice_revisions(invoice_id,version,document,match_plan,reason,created_by) VALUES($1,1,$2::jsonb,$3::jsonb,'Adopt immutable original invoice',$4)",
      [
        input.invoiceId,
        JSON.stringify(original.document),
        JSON.stringify(original.match_plan),
        actor.userId,
      ],
    );
    saved = original;
  }
  invariant(
    saved.document.version === input.expectedVersion &&
      supplierInvoiceDigest(saved.document) === input.expectedDigest,
    "stale_version",
    "Invoice changed; review its current immutable revision",
  );
  const posting = (
    await client.query<{ payable_id: number; version: number; digest: string }>(
      "SELECT l.payable_id,s.version,s.digest FROM supplier_invoice_payable_links l LEFT JOIN supplier_invoice_postings s ON s.invoice_id=l.invoice_id WHERE l.invoice_id=$1",
      [input.invoiceId],
    )
  ).rows[0];
  const cancelled = (
    await client.query<{ adjustment_id: number }>(
      "SELECT adjustment_id FROM supplier_invoice_cancellations WHERE invoice_id=$1",
      [input.invoiceId],
    )
  ).rows[0];
  return { order, original: original.document, ...saved, posting, cancelled };
}

async function rematch(
  client: DbClient,
  order: Awaited<ReturnType<typeof lockedOrder>>,
  invoice: SupplierInvoiceRevision,
) {
  const receipts = await client.query<{
    document: InspectedReceiptLine;
    released_qty: string;
  }>(
    `SELECT r.document,
      COALESCE((SELECT SUM(q.base_qty) FROM quarantine_dispositions q WHERE q.receipt_line_id=r.id AND q.action='release'),0)::text AS released_qty
      FROM goods_receipt_lines r WHERE r.order_id=$1 ORDER BY r.id`,
    [order.id],
  );
  const effective = receipts.rows.map((row) =>
    row.document.disposition === "quarantined" && decimalRatio(row.released_qty).numerator > 0n
      ? {
          ...row.document,
          disposition: "accepted" as const,
          baseQuantity: row.released_qty,
        }
      : row.document,
  );
  return matchSupplierInvoice(
    order,
    invoice,
    effective,
    await readEffectiveInvoiceAllocations(client, [order.id], invoice.id),
  );
}

export async function reviseSupplierInvoice(
  actor: InventoryActor,
  key: string,
  input: InvoiceVersionExpectation & { document: SupplierInvoiceRevision },
) {
  const scope = supplierFinanceCommandScope(actor, "revise");
  return inventoryOperation(
    actor,
    key,
    scope,
    { realmId: MINI_REALM_ID, subjectId: miniSubjectId(actor), input },
    true,
    async (client) => {
      await assertFinanceSchemaReady(client);
      const saved = await currentInvoice(client, actor, input);
      const next = input.document;
      const prior = saved.original;
      invariant(
        next && typeof next === "object",
        "invalid_document",
        "Invoice revision document is required",
      );
      invariant(
        !saved.posting,
        "invoice_already_posted",
        "Posted invoices cannot be revised",
      );
      const previousKey = supplierInvoiceDuplicateKey(
        saved.document.supplierPartyId,
        saved.document.invoiceNumber,
        saved.document.invoiceDate,
        saved.document.missingNumberReason,
      );
      const nextKey = supplierInvoiceDuplicateKey(
        next.supplierPartyId,
        next.invoiceNumber,
        next.invoiceDate,
        next.missingNumberReason,
      );
      const completingNumber = previousKey === null && nextKey !== null;
      invariant(
        next.id === prior.id &&
          next.orderId === prior.orderId &&
          next.supplierPartyId === prior.supplierPartyId &&
          next.currency === prior.currency &&
          next.branchId === prior.branchId &&
          next.invoiceDate.slice(0, 4) === saved.document.invoiceDate.slice(0, 4) &&
          (previousKey === nextKey || (completingNumber && next.missingNumberReason === null)),
        "invoice_identity_mismatch",
        "Revision must retain established supplier invoice identity",
      );
      invariant(
        next.version === input.expectedVersion + 1,
        "stale_version",
        "Revision must advance exactly one version",
      );
      const match = await rematch(client, saved.order, next);
      await client.query(
        "INSERT INTO supplier_invoice_revisions(invoice_id,version,document,match_plan,reason,created_by) VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$6)",
        [
          next.id,
          next.version,
          JSON.stringify(next),
          JSON.stringify(match),
          input.reason,
          actor.userId,
        ],
      );
      await writeInventoryAudit(client, actor, "supplier_invoice", next.id, "revise", {
        version: next.version,
        digest: supplierInvoiceDigest(next),
        reason: input.reason,
        status: match.status,
        ...(completingNumber
          ? {
              numberCompletion: {
                previousNumber: null,
                duplicateKey: match.duplicateKey,
                sourceVersion: next.version,
              },
            }
          : {}),
      });
      return {
        invoiceId: next.id,
        version: next.version,
        digest: supplierInvoiceDigest(next),
        status: match.status,
        payableEffects: 0,
        stockEffects: 0,
        cashEffects: 0,
      };
    },
  );
}

export async function postSupplierInvoice(
  actor: InventoryActor,
  key: string,
  input: InvoiceVersionExpectation,
) {
  const scope = supplierFinanceCommandScope(actor, "post");
  return inventoryOperation(
    actor,
    key,
    scope,
    { realmId: MINI_REALM_ID, subjectId: miniSubjectId(actor), input },
    true,
    async (client) => {
      await assertFinanceSchemaReady(client);
      const saved = await currentInvoice(client, actor, input);
      invariant(
        !saved.cancelled,
        "invoice_cancelled",
        "Cancelled invoices cannot be reposted",
      );
      if (saved.posting) {
        invariant(
          saved.posting.version === input.expectedVersion &&
            saved.posting.digest === input.expectedDigest,
          "invoice_already_posted",
          "Existing payable has another approved source",
        );
        return {
          invoiceId: input.invoiceId,
          payableId: saved.posting.payable_id,
          status: "posted" as const,
          payableEffects: 0,
          stockEffects: 0,
          cashEffects: 0,
        };
      }
      invariant(
        saved.match_plan.status === "matched",
        "invoice_not_matched",
        "An unresolved invoice requires an explicit matched revision",
      );
      const match = await rematch(client, saved.order, saved.document);
      invariant(
        match.status === "matched" && match.total && match.total.amountMinor > 0,
        "invoice_not_matched",
        "Only a fully matched positive invoice may post",
      );
      const rate = canonicalInvoiceRate(saved.document);
      const valuation = saved.document.valuation!;
      const party = (
        await client.query<{ kind: string; is_active: boolean }>(
          "SELECT kind,is_active FROM parties WHERE id=$1 FOR UPDATE",
          [saved.document.supplierPartyId],
        )
      ).rows[0];
      invariant(
        party?.kind === "supplier" && party.is_active,
        "supplier_unavailable",
        "An active supplier is required",
      );
      const payable = await createPayableInTransaction(client, {
        partyId: saved.document.supplierPartyId,
        category: "supplier",
        description: `Supplier invoice ${saved.document.invoiceNumber}`,
        amountMinor: match.total.amountMinor,
        currency: saved.document.currency,
        baseCurrency: valuation.baseCurrency,
        exchangeRate: rate,
        labOrderId: null,
        dueDate: null,
        createdBy: actor.username,
      });
      invariant(
        payable && payable.baseAmountMinor === valuation.baseAmountMinor,
        "valuation_mismatch",
        "Canonical payable must preserve the approved snapshot",
      );
      await client.query(
        "INSERT INTO supplier_invoice_payable_links(invoice_id,payable_id,approved_by) VALUES($1,$2,$3)",
        [input.invoiceId, payable.id, actor.userId],
      );
      await client.query(
        "INSERT INTO supplier_invoice_postings(invoice_id,version,digest,realm_id,subject_id) VALUES($1,$2,$3,$4,$5)",
        [
          input.invoiceId,
          input.expectedVersion,
          input.expectedDigest,
          MINI_REALM_ID,
          miniSubjectId(actor),
        ],
      );
      await writeInventoryAudit(
        client,
        actor,
        "supplier_invoice",
        input.invoiceId,
        "post_payable",
        {
          payableId: payable.id,
          version: input.expectedVersion,
          digest: input.expectedDigest,
          reason: input.reason,
          currency: payable.currency,
          amountMinor: payable.amountMinor,
          valuation,
        },
      );
      return {
        invoiceId: input.invoiceId,
        payableId: payable.id,
        status: "posted" as const,
        payableEffects: 1,
        stockEffects: 0,
        cashEffects: 0,
      };
    },
  );
}

export async function cancelSupplierInvoice(
  actor: InventoryActor,
  key: string,
  input: InvoiceVersionExpectation,
) {
  const scope = supplierFinanceCommandScope(actor, "cancel");
  return inventoryOperation(
    actor,
    key,
    scope,
    { realmId: MINI_REALM_ID, subjectId: miniSubjectId(actor), input },
    true,
    async (client) => {
      await assertFinanceSchemaReady(client);
      const saved = await currentInvoice(client, actor, input);
      invariant(
        saved.posting &&
          saved.posting.version === input.expectedVersion &&
          saved.posting.digest === input.expectedDigest,
        "invoice_not_posted",
        "An exact posted source is required",
      );
      if (saved.cancelled) {
        return {
          invoiceId: input.invoiceId,
          payableId: saved.posting.payable_id,
          adjustmentId: saved.cancelled.adjustment_id,
          status: "cancelled" as const,
          adjustmentEffects: 0,
          stockEffects: 0,
          cashEffects: 0,
        };
      }
      // Match the existing payment writer's party -> payable lock order.
      await client.query("SELECT id FROM parties WHERE id=$1 FOR UPDATE", [
        saved.document.supplierPartyId,
      ]);
      const payable = (
        await client.query<{
          id: number;
          party_id: number;
          source_type: string;
          lab_order_id: number | null;
          amount_minor: string;
          currency: string;
          exchange_rate: string;
          base_amount_minor: string;
          effective: string;
          settled: string;
        }>(
          `SELECT p.*,${payableAmountSql("p")}::text AS effective,${payableSettledTotalSql("p")}::text AS settled FROM payables p WHERE p.id=$1 FOR UPDATE OF p`,
          [saved.posting.payable_id],
        )
      ).rows[0];
      invariant(
        payable &&
          payable.source_type === "operational" &&
          payable.lab_order_id === null &&
          payable.party_id === saved.document.supplierPartyId &&
          payable.currency === saved.document.currency &&
          payable.effective === payable.amount_minor,
        "invoice_source_mismatch",
        "Cancellation requires the unchanged canonical source payable",
      );
      invariant(
        BigInt(payable.settled) === 0n,
        "invoice_payment_reversal_required",
        "Reverse existing payments through the authorized payment void flow before cancelling",
      );
      const adjustment = (
        await client.query<{ id: number }>(
          "INSERT INTO payable_adjustments(payable_id,delta_minor,reason,created_by) VALUES($1,-$2::bigint,$3,$4) RETURNING id",
          [payable.id, payable.amount_minor, input.reason, actor.username],
        )
      ).rows[0];
      await client.query(
        "INSERT INTO supplier_invoice_cancellations(invoice_id,payable_id,adjustment_id,currency,amount_minor,exchange_rate,base_amount_minor,reason,created_by) VALUES($1,$2,$3,$4,$5::bigint,$6::numeric,$7::bigint,$8,$9)",
        [
          input.invoiceId,
          payable.id,
          adjustment.id,
          payable.currency,
          payable.amount_minor,
          payable.exchange_rate,
          payable.base_amount_minor,
          input.reason,
          actor.userId,
        ],
      );
      await writeInventoryAudit(
        client,
        actor,
        "supplier_invoice",
        input.invoiceId,
        "cancel_payable",
        {
          payableId: payable.id,
          adjustmentId: adjustment.id,
          reason: input.reason,
          currency: payable.currency,
          amountMinor: payable.amount_minor,
          version: input.expectedVersion,
        },
      );
      return {
        invoiceId: input.invoiceId,
        payableId: payable.id,
        adjustmentId: adjustment.id,
        status: "cancelled" as const,
        adjustmentEffects: 1,
        stockEffects: 0,
        cashEffects: 0,
      };
    },
  );
}

export async function returnSupplierInvoiceLine(
  actor: InventoryActor,
  key: string,
  input: InvoiceVersionExpectation & { returnLine?: SupplierReturnInput },
) {
  const scope = supplierFinanceCommandScope(actor, "return");
  return inventoryOperation(
    actor,
    key,
    scope,
    { realmId: MINI_REALM_ID, subjectId: miniSubjectId(actor), input },
    true,
    async (client) => {
      await assertFinanceSchemaReady(client);
      assertReason(input.reason);
      const saved = await currentInvoice(client, actor, input);
      invariant(
        saved.posting &&
          !saved.cancelled &&
          saved.posting.digest === input.expectedDigest &&
          input.returnLine,
        "invoice_source_mismatch",
        "Return requires the exact posted, uncancelled supplier invoice",
      );
      return recordSupplierReturn(
        client,
        actor,
        saved.document,
        saved.match_plan,
        saved.posting.payable_id,
        input.returnLine,
        input.reason,
      );
    },
  );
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
