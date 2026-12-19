import { createHash, randomUUID } from "node:crypto";
import { clinicDateString } from "../schedule";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import type { DbClient } from "../db";
import { INVENTORY_CLINIC_SCOPE, inventoryOperation, writeInventoryAudit, type InventoryActor } from "./procurement-store";
import { InventoryDomainError, invariant, quantityAtoms, quantityText } from "./quantities";

export interface HistoricalBalanceImportRowInput {
  readonly itemId: number;
  readonly quantity: string;
  readonly expiryDate?: string | null;
  readonly lotCode?: string | null;
  readonly unitCostMinor?: number | null;
}

export interface HistoricalBalanceImportInput {
  readonly id: string;
  readonly importKey: string;
  readonly locationId: string;
  readonly sourceLabel: string;
  readonly reason: string;
  readonly rows: readonly HistoricalBalanceImportRowInput[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function normalizeOpeningImportFingerprint(input: HistoricalBalanceImportInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        locationId: input.locationId,
        sourceLabel: input.sourceLabel.trim(),
        reason: input.reason.trim(),
        rows: input.rows.map((r) => ({
          itemId: r.itemId,
          quantity: r.quantity,
          expiryDate: r.expiryDate ?? null,
          lotCode: r.lotCode?.trim() ?? null,
          unitCostMinor: r.unitCostMinor ?? null,
        })),
      }),
    )
    .digest("hex");
}

/**
 * Pure row classifier for historical opening balance import.
 * Flags missing unit costs as `historical_unknown` / `missing` instead of fabricating zero.
 */
export function classifyOpeningImportRow(
  row: HistoricalBalanceImportRowInput,
  today: string,
  itemExists: boolean,
):
  | { status: "imported"; baseQty: string; costStatus: "historical_known" | "historical_unknown"; lotCostStatus: "known" | "missing" }
  | { status: "rejected"; rejectionReason: string } {
  if (!Number.isSafeInteger(row.itemId) || row.itemId <= 0 || !itemExists) {
    return { status: "rejected", rejectionReason: "item_not_found" };
  }
  let atoms: bigint;
  try {
    atoms = quantityAtoms(row.quantity, 3, false);
  } catch {
    return { status: "rejected", rejectionReason: "invalid_quantity" };
  }
  if (row.expiryDate !== undefined && row.expiryDate !== null && row.expiryDate !== "") {
    if (!isValidIsoDate(row.expiryDate)) return { status: "rejected", rejectionReason: "invalid_expiry_date" };
    if (row.expiryDate < today) return { status: "rejected", rejectionReason: "expired_stock" };
  }
  if (row.unitCostMinor !== undefined && row.unitCostMinor !== null) {
    if (!Number.isSafeInteger(row.unitCostMinor) || row.unitCostMinor < 0) {
      return { status: "rejected", rejectionReason: "invalid_unit_cost" };
    }
    return {
      status: "imported",
      baseQty: quantityText(atoms),
      costStatus: "historical_known",
      lotCostStatus: "known",
    };
  }
  return {
    status: "imported",
    baseQty: quantityText(atoms),
    costStatus: "historical_unknown",
    lotCostStatus: "missing",
  };
}

/**
 * Idempotently imports historical opening inventory balances into a clinic store location.
 * Requires `inventory_opening_import_batches` & `inventory_opening_import_rows` (staged DDL).
 */
export async function importHistoricalInventoryBalances(
  actor: InventoryActor,
  key: string,
  input: HistoricalBalanceImportInput,
) {
  invariant(typeof input?.id === "string" && UUID_RE.test(input.id), "invalid_document_id", "A batch UUID is required");
  invariant(typeof input?.importKey === "string" && input.importKey.trim().length > 0 && input.importKey.trim().length <= 200, "invalid_import_key", "A bounded importKey is required");
  invariant(typeof input?.locationId === "string" && input.locationId.trim().length > 0, "invalid_location", "An active clinic store location is required");
  invariant(typeof input?.sourceLabel === "string" && input.sourceLabel.trim().length > 0 && input.sourceLabel.trim().length <= 200, "invalid_source_label", "A bounded sourceLabel is required");
  invariant(typeof input?.reason === "string" && input.reason.trim().length > 0 && input.reason.length <= 2000, "reason_required", "A bounded import reason is required");
  invariant(Array.isArray(input?.rows) && input.rows.length > 0 && input.rows.length <= 500, "invalid_lines", "One to 500 opening balance rows are required");

  const importKey = input.importKey.trim();
  const sourceLabel = input.sourceLabel.trim();
  const reason = input.reason.trim();
  const payloadDigest = normalizeOpeningImportFingerprint(input);

  return inventoryOperation(actor, key, "opening.import", input, true, async (client: DbClient) => {
    const ready = await client.query<{ present: boolean }>(
      "SELECT to_regclass('inventory_opening_import_batches') IS NOT NULL AND to_regclass('inventory_opening_import_rows') IS NOT NULL AS present",
    );
    if (!ready.rows[0]?.present) {
      throw new InventoryDomainError("schema_not_ready", "Historical opening import schema awaits coordinated migration");
    }

    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`opening.import:${importKey}`]);
    const existingRes = await client.query<{
      id: string;
      import_key: string;
      location_id: string;
      source_label: string;
      imported_rows: number;
      rejected_rows: number;
      unknown_price_rows: number;
      reconciliation: Record<string, unknown>;
    }>(
      `SELECT id, import_key, location_id, source_label, imported_rows, rejected_rows, unknown_price_rows, reconciliation
         FROM inventory_opening_import_batches
        WHERE import_key = $1
        FOR UPDATE`,
      [importKey],
    );
    if (existingRes.rows[0]) {
      const existing = existingRes.rows[0];
      invariant(
        existing.reconciliation?.payloadDigest === payloadDigest,
        "duplicate_import_key",
        "This importKey was already committed with different opening balance data",
      );
      return {
        id: existing.id,
        importKey: existing.import_key,
        locationId: existing.location_id,
        sourceLabel: existing.source_label,
        status: "imported" as const,
        replayedImportKey: true,
        importedRows: existing.imported_rows,
        rejectedRows: existing.rejected_rows,
        unknownPriceRows: existing.unknown_price_rows,
        stockEffects: 0,
        cashEffects: 0,
        payableEffects: 0,
      };
    }

    const locRes = await client.query<{ id: string; kind: string; branch_key: string; is_active: boolean }>(
      "SELECT id, kind, branch_key, is_active FROM inventory_locations WHERE id = $1 FOR SHARE",
      [input.locationId],
    );
    const location = locRes.rows[0];
    invariant(
      location?.is_active && location.kind === "store" && location.branch_key === INVENTORY_CLINIC_SCOPE,
      "invalid_location",
      "An active clinic store location is required",
    );

    const itemIds = [...new Set(input.rows.map((r) => r.itemId).filter((id) => Number.isSafeInteger(id) && id > 0))];
    const itemRes = itemIds.length
      ? await client.query<{ id: number; is_active: boolean }>(
          "SELECT id, is_active FROM inventory_items WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE",
          [itemIds],
        )
      : { rows: [] };
    const activeItems = new Set(itemRes.rows.filter((r) => r.is_active).map((r) => r.id));

    const today = clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);
    let importedRows = 0;
    let rejectedRows = 0;
    let unknownPriceRows = 0;

    const plannedRows = input.rows.map((row, idx) => {
      const decision = classifyOpeningImportRow(row, today, activeItems.has(row.itemId));
      if (decision.status === "imported") {
        importedRows += 1;
        if (decision.costStatus === "historical_unknown") unknownPriceRows += 1;
      } else {
        rejectedRows += 1;
      }
      return { rowNumber: idx + 1, row, decision };
    });

    await client.query(
      `INSERT INTO inventory_opening_import_batches (
         id, import_key, location_id, source_label, reason, imported_rows, rejected_rows, unknown_price_rows, reconciliation, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        input.id,
        importKey,
        input.locationId,
        sourceLabel,
        reason,
        importedRows,
        rejectedRows,
        unknownPriceRows,
        JSON.stringify({ payloadDigest, totalRows: input.rows.length, importedRows, rejectedRows, unknownPriceRows }),
        actor.userId,
      ],
    );

    for (const entry of plannedRows) {
      let movementId: number | null = null;
      let lotId: string | null = null;
      if (entry.decision.status === "imported") {
        const expiry = entry.row.expiryDate && entry.row.expiryDate.length > 0 ? entry.row.expiryDate : null;
        const unitCost = entry.row.unitCostMinor ?? null;
        const mRes = await client.query<{ id: number }>(
          `INSERT INTO inventory_movements (item_id, kind, qty, expiry_date, reason, created_by, unit_cost_minor, is_return)
           VALUES ($1, 'in', $2::numeric, $3::date, $4, $5, $6, FALSE)
           RETURNING id`,
          [entry.row.itemId, entry.decision.baseQty, expiry, `Opening import ${importKey}: ${sourceLabel}`, actor.username, unitCost],
        );
        movementId = mRes.rows[0].id;
        lotId = randomUUID();
        await client.query(
          `INSERT INTO stock_lots (id, receipt_line_id, item_id, location_id, movement_id, lot_code, expiry_date, status, cost_status, cost_snapshot)
           VALUES ($1, NULL, $2, $3, $4, $5, $6::date, 'accepted', $7, $8::jsonb)`,
          [
            lotId,
            entry.row.itemId,
            input.locationId,
            movementId,
            entry.row.lotCode?.trim() || null,
            expiry,
            entry.decision.lotCostStatus,
            JSON.stringify({ source: "legacy_reconciliation", importKey, unitCostMinor: unitCost }),
          ],
        );
        await client.query(
          "INSERT INTO inventory_movement_allocations (id, movement_id, lot_id, location_id, qty) VALUES ($1, $2, $3, $4, $5::numeric)",
          [randomUUID(), movementId, lotId, input.locationId, entry.decision.baseQty],
        );
      }

      await client.query(
        `INSERT INTO inventory_opening_import_rows (
           id, batch_id, row_number, item_id, status, rejection_reason, entered_qty, base_qty,
           expiry_date, lot_code, unit_cost_minor, cost_status, movement_id, lot_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::date, $10, $11, $12, $13, $14)`,
        [
          randomUUID(),
          input.id,
          entry.rowNumber,
          entry.row.itemId > 0 && Number.isSafeInteger(entry.row.itemId) ? entry.row.itemId : null,
          entry.decision.status,
          entry.decision.status === "rejected" ? entry.decision.rejectionReason : null,
          entry.row.quantity,
          entry.decision.status === "imported" ? entry.decision.baseQty : null,
          entry.row.expiryDate && isValidIsoDate(entry.row.expiryDate) ? entry.row.expiryDate : null,
          entry.row.lotCode?.trim() || null,
          entry.decision.status === "imported" ? (entry.row.unitCostMinor ?? null) : null,
          entry.decision.status === "imported" ? entry.decision.costStatus : null,
          movementId,
          lotId,
        ],
      );
    }

    await writeInventoryAudit(client, actor, "inventory_opening_import", input.id, "opening.import", {
      importKey,
      locationId: input.locationId,
      importedRows,
      rejectedRows,
      unknownPriceRows,
    });

    return {
      id: input.id,
      importKey,
      locationId: input.locationId,
      sourceLabel,
      status: "imported" as const,
      replayedImportKey: false,
      importedRows,
      rejectedRows,
      unknownPriceRows,
      stockEffects: importedRows,
      cashEffects: 0,
      payableEffects: 0,
    };
  });
}
