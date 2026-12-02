import { createHash, randomUUID } from "node:crypto";
import type { DbClient } from "../db";
import type { SessionPayload } from "../auth";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import { clinicDateString } from "../schedule";
import { requireInventoryIntegration } from "./rollout";
import {
  type InventoryActor,
  inventoryAllowed,
  requireInventoryAction,
  requireInventoryActor,
  writeInventoryAudit,
} from "./procurement-store";
import { payloadIdentity } from "./procurement";
import { quantityAtoms, quantityText, invariant } from "./quantities";
import {
  balances,
  basePrecision,
  eligible,
  locationCapacity,
  lots,
  verifyLedgerReconciliation,
} from "./stock-evidence";
import { lockStockResetFence, stockUuid } from "./stock-issue";

export type BranchCommand =
  | {
      command: "branch.register";
      branchKey: string;
      label: string;
      storeId: string;
      storeLabel: string;
      transitId: string;
      transitLabel: string;
    }
  | { command: "branch.assign"; branchKey: string; userId: number; canSend: boolean; canReceive: boolean }
  | {
      command: "branch.dispatch";
      sourceBranch: string;
      destinationBranch: string;
      lotId: string;
      quantity: string;
    }
  | { command: "branch.receive"; transferId: string; acceptedQuantity: string; returnedQuantity: string };
export type BranchInput = BranchCommand & { id: string; reason: string };
type Site = { branch_key: string; label: string; store_id: string; transit_id: string };
const branchKey = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(value);
const label = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 160;

export async function branchSchemaPresent(client: Pick<DbClient, "query">) {
  const result = await client.query<{ ready: boolean }>(
    "SELECT to_regclass('public.inventory_branch_sites') IS NOT NULL AS ready",
  );
  return result.rows[0]?.ready === true;
}
async function ready(client: DbClient) {
  requireInventoryIntegration();
  invariant(await branchSchemaPresent(client), "branch_schema_not_ready", "لم يعتمد نموذج صلاحيات فروع المخزون.");
}
async function scope(client: DbClient, key: string, userId: number, edit = false) {
  const lock = "stock-branch-scope:" + key + ":" + userId;
  if (edit) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [lock]);
  else
    invariant(
      (
        await client.query<{ available: boolean }>(
          "SELECT pg_try_advisory_xact_lock_shared(hashtextextended($1,0)) AS available",
          [lock],
        )
      ).rows[0]?.available,
      "inventory_busy",
      "تجري مراجعة تفويض الفرع. أعد المحاولة بعد اكتمالها.",
    );
  return (
    await client.query<{ can_send: boolean; can_receive: boolean }>(
      "SELECT can_send,can_receive FROM inventory_branch_access_events WHERE branch_key=$1 AND user_id=$2 ORDER BY seq DESC LIMIT 1",
      [key, userId],
    )
  ).rows[0];
}
async function site(client: DbClient, key: string) {
  const result = (
    await client.query<Site>(
      `SELECT b.* FROM inventory_branch_sites b JOIN inventory_locations s ON s.id=b.store_id
  AND s.branch_key=b.branch_key AND s.kind='store' AND s.is_active JOIN inventory_locations t ON t.id=b.transit_id
  AND t.branch_key=b.branch_key AND t.kind='transit' AND t.is_active WHERE b.branch_key=$1 FOR SHARE OF s,t`,
      [key],
    )
  ).rows[0];
  invariant(result, "branch_scope_forbidden", "تعذّر التحقق من الفرع أو مواقعه المعتمدة.");
  return result;
}

export async function runBranchCommand(
  client: DbClient,
  session: SessionPayload,
  itemId: number,
  input: BranchInput,
) {
  await ready(client);
  await lockStockResetFence(client);
  const actor = { ...session, session };
  const managing = input.command === "branch.register" || input.command === "branch.assign";
  await requireInventoryAction(
    client,
    actor,
    managing ? "inventory.stock.branches.manage" : "inventory.stock.transfer",
    managing ? session.role === "admin" : ["admin", "doctor", "reception"].includes(session.role),
  );
  invariant(
    stockUuid(input.id) &&
      typeof input.reason === "string" &&
      input.reason.trim().length > 0 &&
      input.reason.length <= 1200,
    "invalid_command",
    "يلزم معرف مستند وسبب موثّق.",
  );
  const hash = createHash("sha256").update(payloadIdentity({ itemId, input })).digest("hex");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["stock-branch-command:" + input.id]);
  const prior = (
    await client.query<{ actor_id: number; payload_hash: string; result: Record<string, unknown> }>(
      "SELECT * FROM inventory_branch_commands WHERE id=$1",
      [input.id],
    )
  ).rows[0];
  if (prior)
    invariant(
      prior.actor_id === session.userId && prior.payload_hash === hash,
      "branch_identity_conflict",
      "استُعمل معرف المستند بطلب آخر.",
    );
  let result: Record<string, unknown>;
  if (input.command === "branch.register") {
    if (prior) return prior.result;
    invariant(
      branchKey(input.branchKey) &&
        label(input.label) &&
        label(input.storeId) &&
        label(input.transitId) &&
        input.storeId !== input.transitId &&
        label(input.storeLabel) &&
        label(input.transitLabel),
      "invalid_branch",
      "أدخل الفرع والمخزن وموقع النقل المعتمدين.",
    );
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      "stock-branch-site:" + input.branchKey,
    ]);
    invariant(
      !(await client.query("SELECT 1 FROM inventory_branch_sites WHERE branch_key=$1", [input.branchKey]))
        .rowCount,
      "branch_exists",
      "سبق تسجيل الفرع.",
    );
    for (const [id, kind, name] of [
      [input.storeId, "store", input.storeLabel],
      [input.transitId, "transit", input.transitLabel],
    ]) {
      const existing = (
        await client.query<{ branch_key: string; kind: string; is_active: boolean }>(
          "SELECT branch_key,kind,is_active FROM inventory_locations WHERE id=$1 FOR SHARE",
          [id],
        )
      ).rows[0];
      if (existing)
        invariant(
          existing.branch_key === input.branchKey && existing.kind === kind && existing.is_active,
          "branch_scope_forbidden",
          "لا يمكن إعادة تصنيف موقع تاريخي أو موقع فرع آخر.",
        );
      else
        await client.query("INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES($1,$2,$3,$4)", [
          id,
          input.branchKey,
          name,
          kind,
        ]);
    }
    await client.query(
      "INSERT INTO inventory_branch_sites(branch_key,label,store_id,transit_id,created_by,reason) VALUES($1,$2,$3,$4,$5,$6)",
      [input.branchKey, input.label, input.storeId, input.transitId, session.userId, input.reason],
    );
    result = { branchKey: input.branchKey, status: "registered" };
  } else if (input.command === "branch.assign") {
    if (prior) return prior.result;
    await site(client, input.branchKey);
    invariant(
      Number.isSafeInteger(input.userId) &&
        input.userId > 0 &&
        typeof input.canSend === "boolean" &&
        typeof input.canReceive === "boolean",
      "invalid_branch",
      "حدّد الموظف وصلاحيتي الإرسال والاستلام.",
    );
    invariant(
      (await client.query("SELECT 1 FROM users WHERE id=$1 AND is_active FOR SHARE", [input.userId])).rowCount,
      "actor_forbidden",
      "الموظف غير نشط.",
    );
    await scope(client, input.branchKey, input.userId, true);
    await client.query(
      "INSERT INTO inventory_branch_access_events(branch_key,user_id,can_send,can_receive,actor_id,reason) VALUES($1,$2,$3,$4,$5,$6)",
      [input.branchKey, input.userId, input.canSend, input.canReceive, session.userId, input.reason],
    );
    result = { branchKey: input.branchKey, status: "assigned" };
  } else if (input.command === "branch.dispatch") {
    invariant(
      branchKey(input.sourceBranch) &&
        branchKey(input.destinationBranch) &&
        input.sourceBranch !== input.destinationBranch &&
        stockUuid(input.lotId),
      "invalid_branch",
      "اختر فرعين مستقلين ودفعة محددة.",
    );
    invariant(
      (await scope(client, input.sourceBranch, session.userId))?.can_send,
      "branch_scope_forbidden",
      "لست مفوضاً بالإرسال من هذا الفرع.",
    );
    if (prior) return prior.result;
    const source = await site(client, input.sourceBranch),
      destination = await site(client, input.destinationBranch);
    invariant(
      (await client.query("SELECT id FROM inventory_items WHERE id=$1 AND is_active FOR UPDATE", [itemId]))
        .rowCount,
      "item_unavailable",
      "المادة غير متاحة.",
    );
    const lot = (await lots(client, [input.lotId]))[0];
    invariant(
      lot?.item_id === itemId && eligible(lot, clinicDateString(new Date(), CLINIC_ZONE_FALLBACK)),
      "lot_unavailable",
      "الدفعة غير صالحة للنقل.",
    );
    await verifyLedgerReconciliation(client, [itemId]);
    const atoms = quantityAtoms(input.quantity, basePrecision(lot));
    invariant(
      atoms <= locationCapacity(lot, source.store_id, await balances(client)).available,
      "insufficient_location_stock",
      "لا يكفي الرصيد الفعلي في الفرع المصدر.",
    );
    const qty = quantityText(atoms);
    await client.query(
      "INSERT INTO inventory_transfers(id,from_location_id,to_location_id,transit_location_id,reason,created_by) VALUES($1,$2,$3,$4,$5,$6)",
      [input.id, source.store_id, destination.store_id, source.transit_id, input.reason, session.userId],
    );
    await client.query(
      "INSERT INTO inventory_transfer_lines(id,transfer_id,lot_id,qty,cost_snapshot) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), input.id, lot.id, qty, JSON.stringify(lot.cost_snapshot)],
    );
    await client.query(
      "INSERT INTO inventory_branch_shipments(transfer_id,source_branch,destination_branch) VALUES($1,$2,$3)",
      [input.id, source.branch_key, destination.branch_key],
    );
    result = { transferId: input.id, inTransit: qty, received: "0" };
  } else {
    invariant(
      input.command === "branch.receive" && stockUuid(input.transferId),
      "invalid_command",
      "اختر مستند التحويل.",
    );
    const row = (
      await client.query<{
        destination_branch: string;
        source_branch: string;
        id: string;
        lot_id: string;
        qty: string;
        item_id: number;
      }>(
        `SELECT s.destination_branch,s.source_branch,l.id,l.lot_id,l.qty::text,st.item_id FROM inventory_branch_shipments s
      JOIN inventory_transfer_lines l ON l.transfer_id=s.transfer_id JOIN stock_lots st ON st.id=l.lot_id
      WHERE s.transfer_id=$1 AND st.item_id=$2 FOR UPDATE OF s`,
        [input.transferId, itemId],
      )
    ).rows[0];
    invariant(
      row && (await scope(client, row.destination_branch, session.userId))?.can_receive,
      "branch_scope_forbidden",
      "لست مفوضاً باستلام هذا التحويل.",
    );
    if (prior) return prior.result;
    await site(client, row.destination_branch);
    await site(client, row.source_branch);
    await client.query("SELECT id FROM inventory_items WHERE id=$1 FOR UPDATE", [itemId]);
    const lot = (await lots(client, [row.lot_id]))[0],
      precision = basePrecision(lot);
    const accepted = quantityAtoms(input.acceptedQuantity, precision, true),
      returned = quantityAtoms(input.returnedQuantity, precision, true);
    const priorQty = (
      await client.query<{ qty: string }>(
        "SELECT COALESCE(SUM(accepted_qty+returned_qty),0)::text AS qty FROM inventory_transfer_ack_lines WHERE transfer_line_id=$1",
        [row.id],
      )
    ).rows[0].qty;
    const pending = quantityAtoms(row.qty) - quantityAtoms(priorQty, precision, true);
    invariant(
      pending > 0n && accepted + returned <= pending,
      "transfer_quantity_conflict",
      "الكمية المستلمة والمُعادة تتجاوز المتبقي في النقل.",
    );
    if (accepted + returned > 0n) {
      await client.query(
        "INSERT INTO inventory_transfer_acknowledgements(id,transfer_id,actor_id,reason) VALUES($1,$2,$3,$4)",
        [input.id, input.transferId, session.userId, input.reason],
      );
      await client.query(
        "INSERT INTO inventory_transfer_ack_lines(acknowledgement_id,transfer_line_id,accepted_qty,returned_qty) VALUES($1,$2,$3,$4)",
        [input.id, row.id, quantityText(accepted), quantityText(returned)],
      );
    }
    const remaining = quantityText(pending - accepted - returned);
    await client.query(
      "INSERT INTO inventory_branch_receipt_reports(id,transfer_id,remaining_qty,reason,actor_id) VALUES($1,$2,$3,$4,$5)",
      [input.id, input.transferId, remaining, input.reason, session.userId],
    );
    result = {
      transferId: input.transferId,
      accepted: quantityText(accepted),
      returned: quantityText(returned),
      inTransit: remaining,
    };
  }
  await client.query(
    "INSERT INTO inventory_branch_commands(id,actor_id,payload_hash,result) VALUES($1,$2,$3,$4)",
    [input.id, session.userId, hash, JSON.stringify(result)],
  );
  await writeInventoryAudit(client, actor, "inventory_branch", input.id, input.command, {
    ...result,
    reason: input.reason,
  });
  return result;
}
export async function readBranchTransfers(client: DbClient, session: SessionPayload, itemId: number) {
  await ready(client);
  const actor = { ...session, session };
  await requireInventoryActor(client, actor);
  const manager = await inventoryAllowed(
    client,
    actor,
    "inventory.stock.branches.manage",
    session.role === "admin",
  );
  const aggregate = await inventoryAllowed(client, actor, "inventory.stock.aggregate", session.role === "admin");
  const transfer = await inventoryAllowed(
    client,
    actor,
    "inventory.stock.transfer",
    ["admin", "reception", "doctor"].includes(session.role),
  );
  invariant(aggregate || manager || transfer, "operation_forbidden", "لا تملك صلاحية تحويل الفروع.");
  const grants = await client.query<{ branch_key: string; can_send: boolean; can_receive: boolean }>(
    `SELECT DISTINCT ON(branch_key) branch_key,can_send,can_receive
    FROM inventory_branch_access_events WHERE user_id=$1 ORDER BY branch_key,seq DESC`,
    [session.userId],
  );
  const keys = grants.rows
    .filter((row) => transfer && (row.can_send || row.can_receive))
    .map((row) => row.branch_key);
  const sites = await client.query<Site>(
    "SELECT branch_key,label,store_id,transit_id FROM inventory_branch_sites WHERE $1::boolean OR branch_key=ANY($2::text[]) ORDER BY branch_key",
    [aggregate, keys],
  );
  const shipments = await client.query(
    `SELECT s.*,l.lot_id,l.qty::text,COALESCE(sum(a.accepted_qty),0)::text AS accepted,
    COALESCE(sum(a.returned_qty),0)::text AS returned,(l.qty-COALESCE(sum(a.accepted_qty+a.returned_qty),0))::text AS in_transit
    FROM inventory_branch_shipments s JOIN inventory_transfer_lines l ON l.transfer_id=s.transfer_id JOIN stock_lots st ON st.id=l.lot_id
    LEFT JOIN inventory_transfer_ack_lines a ON a.transfer_line_id=l.id WHERE st.item_id=$1 AND
    ($2::boolean OR s.source_branch=ANY($3::text[]) OR s.destination_branch=ANY($3::text[]))
    GROUP BY s.transfer_id,l.id ORDER BY s.transfer_id LIMIT 250`,
    [itemId, aggregate, keys],
  );
  const destinations =
    manager || grants.rows.some((row) => row.can_send && transfer)
      ? (await client.query("SELECT branch_key,label FROM inventory_branch_sites ORDER BY label")).rows
      : [];
  const current = await balances(client),
    lotRows = await client.query<{ id: string; lot_code: string | null }>(
      "SELECT id,lot_code FROM stock_lots WHERE item_id=$1",
      [itemId],
    );
  const lotIds = new Set(lotRows.rows.map((row) => row.id));
  const scopeLocations = new Set(sites.rows.flatMap((row) => [row.store_id, row.transit_id]));
  const positions = current.filter((row) => scopeLocations.has(row.location_id) && lotIds.has(row.lot_id));
  const localLots = new Set(positions.filter((row) => Number(row.qty) > 0).map((row) => row.lot_id));
  return {
    manager,
    aggregate,
    grants: grants.rows,
    sites: sites.rows,
    destinations,
    shipments: shipments.rows,
    positions,
    lots: lotRows.rows.filter((row) => localLots.has(row.id)),
  };
}

/** Ordinary Stage locations remain in the original clinic scope until a real
 * second branch is registered. A revoked, explicitly assigned account never
 * regains the old default store through an empty grant list. */
export async function branchLocationScope(
  client: DbClient,
  session: SessionPayload | InventoryActor,
  mode: "read" | "issue",
  readMode?: "snapshot",
) {
  const { inventoryIntegrationEnabled } = await import("./rollout-flag");
  if (!inventoryIntegrationEnabled() || !(await branchSchemaPresent(client))) return null;
  if (!(await client.query("SELECT 1 FROM inventory_branch_sites WHERE branch_key<>'clinic' LIMIT 1")).rowCount)
    return null;
  const actor: InventoryActor = "expiresAt" in session ? { ...session, session } : session;
  let aggregate: boolean;
  if (readMode === "snapshot") {
    invariant(mode === "read" && actor.session, "actor_forbidden", "يلزم حساب موثّق لقراءة نطاق الفرع.");
    const { revalidateSessionInTransaction } = await import("../session");
    const current = await revalidateSessionInTransaction(actor.session, client, "snapshot");
    invariant(
      current && current.userId === actor.userId && current.role === actor.role,
      "actor_forbidden",
      "تغير حساب قارئ نطاق الفرع.",
    );
    const { readStaffActionOverride } = await import("../staff-access-store");
    aggregate =
      (await readStaffActionOverride(current, "inventory.stock.aggregate", client, "snapshot")) ??
      current.role === "admin";
  } else {
    await requireInventoryActor(client, actor);
    aggregate =
      mode === "read" &&
      (await inventoryAllowed(client, actor, "inventory.stock.aggregate", session.role === "admin"));
  }
  if (aggregate) return null;
  const grants = await client.query<{ branch_key: string; can_send: boolean; can_receive: boolean }>(
    `SELECT DISTINCT ON(branch_key) branch_key,can_send,can_receive
    FROM inventory_branch_access_events WHERE user_id=$1 ORDER BY branch_key,seq DESC`,
    [session.userId],
  );
  const permitted: string[] = [];
  if (!grants.rows.length) permitted.push("clinic");
  else
    for (const grant of grants.rows) {
      const live = mode === "issue" ? await scope(client, grant.branch_key, session.userId) : grant;
      if (live?.can_send || (mode === "read" && live?.can_receive)) permitted.push(grant.branch_key);
    }
  const visible = await client.query<{ id: string }>(
    "SELECT id FROM inventory_locations WHERE branch_key=ANY($1::text[]) AND is_active ORDER BY id",
    [permitted],
  );
  return visible.rows.map((row) => row.id);
}

/** The pre-existing procurement/custody books are explicitly scoped to "clinic".
 * Branch-only sessions cannot spend, reconcile or enumerate that warehouse by a
 * second entry point. Branch grants never convey an old procurement capability. */
export async function requireClinicInventoryScope(client: DbClient, actor: InventoryActor, readOnly = false) {
  const allowed = await branchLocationScope(client, actor.session ?? actor, readOnly ? "read" : "issue");
  if (allowed === null) return;
  const legacy = await client.query(
    "SELECT 1 FROM inventory_locations WHERE id=ANY($1::text[]) AND branch_key='clinic' LIMIT 1",
    [allowed],
  );
  invariant(legacy.rowCount, "branch_scope_forbidden", "تتطلب سجلات المخزن الرئيسي تفويضاً في هذا الفرع.");
}
