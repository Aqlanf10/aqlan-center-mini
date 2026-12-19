import "server-only";
import { ensureSchema, getPool, type DbClient } from "../db";
import { withTransaction } from "../transactions";
import { PURCHASE_RESET_FENCE } from "../clinic-reset";
import type {
  ReferenceAction,
  ReferenceInput,
  ReferenceRead,
  ReferenceResult,
} from "../inventory-reference-protocol";
import {
  INVENTORY_CLINIC_SCOPE,
  inventoryOperation,
  requireInventoryActor,
  writeInventoryAudit,
  type InventoryActor,
} from "./procurement-store";
import {
  referenceInteger,
  referenceText,
  validateReferenceInput,
} from "./reference-validation";
import {
  readFirstUseReadinessFacts,
  type InventoryFirstUseReadiness,
} from "./first-use-readiness";
import {
  InventoryDomainError,
  invariant,
  quantityAtoms,
  quantityText,
  unitConversionSnapshot,
} from "./quantities";
import { requireInventoryIntegration } from "./rollout";

const ADMIN_ACTIONS: readonly ReferenceAction[] = [
  "item.create",
  "unit.revise",
  "location.create",
  "policy.revise",
];

async function ensureReferenceTables(client: DbClient): Promise<void> {
  const ready = await client.query<{ ready: boolean }>(
    `SELECT to_regclass('inventory_items') IS NOT NULL
        AND to_regclass('inventory_item_unit_versions') IS NOT NULL
        AND to_regclass('inventory_locations') IS NOT NULL
        AND to_regclass('inventory_approval_policies') IS NOT NULL
        AND to_regclass('parties') IS NOT NULL AS ready`,
  );
  if (!ready.rows[0]?.ready) {
    throw new InventoryDomainError(
      "schema_not_ready",
      "Reference setup schema awaits coordinated migration",
    );
  }
}

export async function readInventoryReferenceSetup(
  actor: InventoryActor,
  query = "",
  page = 0,
): Promise<ReferenceRead> {
  requireInventoryIntegration();
  referenceText(query, 120, "search", true);
  referenceInteger(page, 0, 5000);
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))", [
      PURCHASE_RESET_FENCE,
    ]);
    // Strictly administrator-only: hides approval policy ceilings from non-admin staff.
    await requireInventoryActor(client, actor, true);
    await ensureReferenceTables(client);

    const items = await client.query<{
      id: number;
      name: string;
      category: string;
      unit: string;
      is_active: boolean;
      version: number | null;
      entered_unit: string | null;
      factor: string | null;
      entered_precision: number | null;
      base_precision: number | null;
    }>(
      `SELECT i.id, i.name, i.category, i.unit, i.is_active,
              u.version, u.entered_unit, u.factor::text, u.entered_precision, u.base_precision
         FROM inventory_items i
         LEFT JOIN LATERAL (
           SELECT * FROM inventory_item_unit_versions
            WHERE item_id = i.id
            ORDER BY version DESC
            LIMIT 1
         ) u ON TRUE
        WHERE strpos(lower(i.name), lower($1)) > 0
        ORDER BY i.name, i.id
        LIMIT 21 OFFSET $2`,
      [query, page * 20],
    );

    const locations = await client.query<{
      id: string;
      label: string;
      kind: string;
      doctor_party_id: number | null;
      is_active: boolean;
    }>(
      `SELECT id, label, kind, doctor_party_id, is_active
         FROM inventory_locations
        WHERE branch_key = $1
        ORDER BY label, id
        LIMIT 501`,
      [INVENTORY_CLINIC_SCOPE],
    );

    const doctors = await client.query<{ id: number; name: string }>(
      `SELECT id, name FROM parties WHERE kind = 'doctor' AND is_active ORDER BY name, id LIMIT 501`,
    );

    invariant(
      locations.rows.length <= 500 && doctors.rows.length <= 500,
      "reference_read_limit",
      "Reference list exceeds the supported bound; no incomplete setup list is shown",
    );

    const policies = await client.query<{
      version: number;
      limit_minor: string;
      allow_self_approval: boolean;
    }>(
      `SELECT version, limit_minor::text, allow_self_approval
         FROM inventory_approval_policies
        WHERE branch_key = $1
        ORDER BY version DESC
        LIMIT 1`,
      [INVENTORY_CLINIC_SCOPE],
    );
    const p = policies.rows[0];

    return {
      scope: INVENTORY_CLINIC_SCOPE,
      allowedActions: [...ADMIN_ACTIONS],
      items: items.rows.slice(0, 20).map((i) => ({
        id: i.id,
        name: i.name,
        category: i.category,
        unit: i.unit,
        isActive: i.is_active,
        version: i.version ?? 0,
        enteredUnit: i.entered_unit,
        factor: i.factor,
        enteredPrecision: i.entered_precision,
        basePrecision: i.base_precision,
      })),
      locations: locations.rows.map((l) => ({
        id: l.id,
        label: l.label,
        kind: l.kind,
        doctorPartyId: l.doctor_party_id,
        isActive: l.is_active,
      })),
      doctors: doctors.rows,
      policy: p
        ? {
            version: p.version,
            limitMinor: Number(p.limit_minor),
            allowSelfApproval: p.allow_self_approval,
          }
        : null,
      page,
      hasMore: items.rows.length > 20,
      query,
    };
  });
}

export async function readInventoryFirstUseReadiness(
  actor: InventoryActor,
): Promise<InventoryFirstUseReadiness> {
  requireInventoryIntegration();
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await requireInventoryActor(client, actor, true);
    return readFirstUseReadinessFacts(client);
  });
}

export async function executeInventoryReferenceSetup(
  actor: InventoryActor,
  operationKey: string,
  input: ReferenceInput,
): Promise<ReferenceResult & { replayed: boolean }> {
  validateReferenceInput(input);
  return inventoryOperation(
    actor,
    operationKey,
    `reference.${input.action}`,
    input,
    true,
    async (client) => {
      await ensureReferenceTables(client);
      let result: ReferenceResult;

      if (input.action === "item.create") {
        const item = await client.query<{ id: number }>(
          `INSERT INTO inventory_items(name, category, unit, min_level, note, created_by)
           VALUES ($1, $2, $3, $4::numeric, $5, $6)
           RETURNING id`,
          [
            input.name,
            input.category,
            input.baseUnit,
            quantityText(quantityAtoms(input.minLevel, 3, true)),
            input.note || null,
            actor.username,
          ],
        );
        const id = item.rows[0].id;
        await client.query(
          `INSERT INTO inventory_item_unit_versions(item_id, version, entered_unit, base_unit, factor, entered_precision, base_precision)
           VALUES ($1, 1, $2, $2, 1, $3, $3)`,
          [id, input.baseUnit, input.basePrecision],
        );
        result = { action: input.action, id: String(id), version: 1 };
      } else if (input.action === "unit.revise") {
        const item = await client.query<{ unit: string; is_active: boolean }>(
          "SELECT unit, is_active FROM inventory_items WHERE id = $1 FOR UPDATE",
          [input.itemId],
        );
        invariant(
          item.rows[0]?.is_active,
          "item_unit_mismatch",
          "Select an active inventory item",
        );
        const latest = await client.query<{ version: number; base_precision: number }>(
          `SELECT version, base_precision
             FROM inventory_item_unit_versions
            WHERE item_id = $1
            ORDER BY version DESC
            LIMIT 1`,
          [input.itemId],
        );
        invariant(
          (latest.rows[0]?.version ?? 0) === input.expectedVersion,
          "stale_version",
          "Refresh the registered conversion version",
        );
        invariant(
          !latest.rows[0] || latest.rows[0].base_precision === input.basePrecision,
          "conversion_version_mismatch",
          "Existing base precision remains fixed",
        );
        const unit = unitConversionSnapshot({
          itemId: input.itemId,
          version: input.expectedVersion + 1,
          enteredUnit: input.enteredUnit,
          baseUnit: item.rows[0].unit,
          baseUnitsPerEnteredUnit: input.factor,
          enteredPrecision: input.enteredPrecision,
          basePrecision: input.basePrecision,
        });
        await client.query(
          `INSERT INTO inventory_item_unit_versions(item_id, version, entered_unit, base_unit, factor, entered_precision, base_precision)
           VALUES ($1, $2, $3, $4, $5::numeric, $6, $7)`,
          [
            unit.itemId,
            unit.version,
            unit.enteredUnit,
            unit.baseUnit,
            unit.baseUnitsPerEnteredUnit,
            unit.enteredPrecision,
            unit.basePrecision,
          ],
        );
        result = { action: input.action, id: String(input.itemId), version: unit.version };
      } else if (input.action === "location.create") {
        if (input.kind === "custody") {
          const doctor = await client.query(
            "SELECT id FROM parties WHERE id = $1 AND kind = 'doctor' AND is_active FOR SHARE",
            [input.doctorPartyId],
          );
          invariant(
            doctor.rows.length === 1,
            "location_forbidden",
            "Custody requires an active canonical doctor party",
          );
        }
        await client.query(
          `INSERT INTO inventory_locations(id, branch_key, label, kind, doctor_party_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            input.id,
            INVENTORY_CLINIC_SCOPE,
            input.label,
            input.kind,
            input.doctorPartyId,
          ],
        );
        result = { action: input.action, id: input.id, version: 1 };
      } else {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          `inventory.reference.policy:${INVENTORY_CLINIC_SCOPE}`,
        ]);
        const current = await client.query<{ version: number }>(
          `SELECT version FROM inventory_approval_policies
            WHERE branch_key = $1
            ORDER BY version DESC
            LIMIT 1`,
          [INVENTORY_CLINIC_SCOPE],
        );
        invariant(
          (current.rows[0]?.version ?? 0) === input.expectedVersion,
          "stale_version",
          "Refresh the approval policy version",
        );
        const version = input.expectedVersion + 1;
        const row = await client.query<{ id: string }>(
          `INSERT INTO inventory_approval_policies(id, branch_key, version, currency, limit_minor, allow_self_approval, created_by)
           VALUES (gen_random_uuid(), $1, $2, 'YER', $3, FALSE, $4)
           RETURNING id`,
          [INVENTORY_CLINIC_SCOPE, version, input.limitMinor, actor.userId],
        );
        result = { action: input.action, id: row.rows[0].id, version };
      }

      await writeInventoryAudit(client, actor, "inventory_reference", result.id, input.action, {
        ...input,
        version: result.version,
      });
      return result;
    },
  );
}
