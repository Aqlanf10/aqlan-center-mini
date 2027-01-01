import { legacyInventoryWriteRefusal, InventoryTrackingRequired } from "../inventory-domain/legacy-write-guard";
import { withIsolation, withTransaction } from "../transactions";
import { explicitLegacyExpiryRequiredIds, getLegacyInventoryHistory, inventoryClinicDay, legacyStockProjection, planLockedLegacyStockIssue, trackedInventoryItemIds } from "../inventory-domain/legacy-expiry-store";
import { deriveBalance, expiryState, stockStatus, validateMovement, type BatchResult, type LegacyInventoryAvailability, type LegacyIssueAllocation, type MovementKind, type StockStatus } from "../inventory";
import { costNow, issuedCostMinor, type CostedMovement } from "../inventoryCost";
import { quantityAtoms, QUANTITY_SCALE } from "../inventory-domain/quantities";
import { proportionalCostMinor } from "../inventory-domain/treatment-cost";
import { CLINIC_BASE_CURRENCY } from "../money";
import { ensureSchema, getPool, recordAudit, type DbClient, insertAuditRow, getSettings } from "../db";

// ─── المخزون والمستهلكات السنية (المرحلة 9) ──────────────────────────────────
//
// الرصيد هنا ليس عمودًا بل صيغة: مجموع الحركات الموقَّع تُشتقه كل القراءات من
// الحركات نفسها، وتُحسب داخل المعاملة بعد قفل صفّ البند عند الكتابة — فلا يصرف
// آخر علبتين لموظفين ضغطا في اللحظة نفسها. والتسوية بلا سبب مرفوضة في الكود
// والفحص معًا، لأن دستور الوحدة (ZONE_D) يحظر تعديل الرصيد كحقل رقمي.

export interface InventoryItem {
  id: number;
  name: string;
  category: string;
  unit: string;
  minLevel: number;
  note: string | null;
  isActive: boolean;
  createdBy: string;
  createdAt: Date;
  balance: number;
  status: StockStatus;
  availability?: LegacyInventoryAvailability;
}

export interface InventoryMovement {
  id: number;
  itemId: number;
  kind: MovementKind;
  qty: number;
  expiryDate: string | null;
  reason: string | null;
  visitId: number | null;
  createdBy: string;
  createdAt: Date;
  /** ثمن الوحدة بالوحدة الصغرى لحظة الشراء — للإدخال المُشترى وحده. */
  unitCostMinor: number | null;
  /** إدخالٌ هو ردُّ مصروفٍ سابق — يعود بالمتوسّط القائم لا يُحرّكه. */
  isReturn: boolean;
  /** (P2-10) المورّد الذي اشتُري منه (إدخال شراء) — null لغيره. */
  partyId?: number | null;
  /** (P2-10) التزام المورّد الذي وُلد مع الشراء. */
  payableId?: number | null;
}

interface InventoryItemRow {
  id: number;
  name: string;
  category: string;
  unit: string;
  min_level: string;
  note: string | null;
  is_active: boolean;
  created_by: string;
  created_at: Date;
  balance?: string;
}

function toItem(row: InventoryItemRow, availability?: LegacyInventoryAvailability): InventoryItem {
  const balance = Number(row.balance ?? 0);
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    unit: row.unit,
    minLevel: Number(row.min_level),
    note: row.note,
    isActive: row.is_active,
    createdBy: row.created_by,
    createdAt: row.created_at,
    balance,
    status: stockStatus(availability === undefined ? balance : (availability.usable ?? 0), Number(row.min_level)),
    ...(availability ? { availability } : {}),
  };
}

interface InventoryMovementRow {
  id: number;
  item_id: number;
  kind: string;
  qty: string;
  expiry_date: Date | string | null;
  reason: string | null;
  visit_id: number | null;
  created_by: string;
  created_at: Date;
  unit_cost_minor: string | null;
  is_return: boolean | null;
  party_id?: number | null;
  payable_id?: number | null;
}

function toMovement(row: InventoryMovementRow): InventoryMovement {
  return {
    id: row.id,
    itemId: row.item_id,
    kind: row.kind as MovementKind,
    qty: Number(row.qty),
    expiryDate: row.expiry_date
      ? new Date(row.expiry_date).toISOString().slice(0, 10)
      : null,
    reason: row.reason,
    visitId: row.visit_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    unitCostMinor: row.unit_cost_minor != null ? Number(row.unit_cost_minor) : null,
    isReturn: Boolean(row.is_return),
    partyId: row.party_id ?? null,
    payableId: row.payable_id ?? null,
  };
}

/** الرصيد المشتق في SQL نفسها — الاشتقاق الرياضي نصًّا لا نسخةُ حالة. */
export const INVENTORY_BALANCE_SELECT = `
  COALESCE(SUM(CASE m.kind WHEN 'in' THEN m.qty WHEN 'out' THEN -m.qty ELSE m.qty END), 0)`;

/** One read snapshot and a batched movement-history read for the overview:
 * do not recompute usable stock independently from accounting totals. */
async function readInventoryProjection(today: string) {
  await ensureSchema();
  return withIsolation(getPool(), "REPEATABLE READ", async client => {
    await client.query("SET TRANSACTION READ ONLY");
    const { rows } = await client.query<InventoryItemRow>(
      `SELECT i.id, i.name, i.category, i.unit, i.min_level, i.note, i.is_active,
              i.created_by, i.created_at, ${INVENTORY_BALANCE_SELECT} AS balance
         FROM inventory_items i
         LEFT JOIN inventory_movements m ON m.item_id = i.id
        GROUP BY i.id
        ORDER BY i.is_active DESC, i.name`,
    );
    const itemIds = rows.map(row => row.id);
    const history = await getLegacyInventoryHistory(client, itemIds);
    const trackedItems = await trackedInventoryItemIds(client, itemIds);
    const expiryRequired = await explicitLegacyExpiryRequiredIds(client, itemIds.filter(id => !trackedItems.has(id)));
    return rows.map(row => {
      const projection = legacyStockProjection(history.get(row.id) ?? [], Number(row.balance ?? 0), today, trackedItems.has(row.id), expiryRequired.has(row.id));
      return { item: toItem(row, projection.availability), batches: projection.batches };
    });
  });
}

export async function listInventoryItems(today: string = inventoryClinicDay()): Promise<InventoryItem[]> {
  return (await readInventoryProjection(today)).map(entry => entry.item);
}

/** بند جديد — بلا رصيد ابتدائي عمدًا: البداية بحركة إدخال موثَّقة لا برقمٍ مفتعل. */
export async function createInventoryItem(input: {
  name: string;
  category: string;
  unit: string;
  minLevel: number;
  note: string | null;
  createdBy: string;
}): Promise<InventoryItem> {
  await ensureSchema();
  const { rows } = await getPool().query<InventoryItemRow>(
    `INSERT INTO inventory_items (name, category, unit, min_level, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING
       id, name, category, unit, min_level, note, is_active, created_by, created_at`,
    [input.name, input.category, input.unit, input.minLevel, input.note, input.createdBy],
  );
  const day = inventoryClinicDay();
  const item = toItem({ ...rows[0], balance: "0" }, legacyStockProjection([], 0, day, false).availability);
  void recordAudit({
    action: "inventory.item", entity: "inventory_item", entityId: item.id,
    entityLabel: item.name,
    details: { العملية: "إنشاء", التصنيف: item.category, الوحدة: item.unit, حد_الطلب: item.minLevel },
    actor: input.createdBy,
  });
  return item;
}

/**
 * تعديل بيانات بند — الاسم والوحدة والحدّ والتصنيف والتفعيل فقط.
 * لا مسارًا هنا ولا في أي مكان يكتب «رصيدًا»: الرصيد حصيلة حركات أو مرفوض الدستور.
 */
export async function updateInventoryItem(
  id: number,
  patch: { name?: string; category?: string; unit?: string; minLevel?: number; note?: string | null; isActive?: boolean },
  actor: string,
): Promise<InventoryItem | null> {
  await ensureSchema();
  const { rows } = await getPool().query<InventoryItemRow>(
    `UPDATE inventory_items SET
       name       = COALESCE($2, name),
       category   = COALESCE($3, category),
       unit       = COALESCE($4, unit),
       min_level  = COALESCE($5, min_level),
       note       = CASE WHEN $6::text IS NULL THEN note ELSE $6 END,
       is_active  = COALESCE($7, is_active)
     WHERE id = $1 RETURNING
       id, name, category, unit, min_level, note, is_active, created_by, created_at`,
    [
      id, patch.name ?? null, patch.category ?? null, patch.unit ?? null,
      patch.minLevel ?? null, patch.note === undefined ? null : patch.note,
      patch.isActive ?? null,
    ],
  );
  if (!rows[0]) return null;
  const item = await inventoryBalanceFor(id, rows[0]);
  void recordAudit({
    action: "inventory.item", entity: "inventory_item", entityId: id,
    entityLabel: item.name,
    details: {
      العملية: "تعديل",
      التغييرات: Object.entries(patch)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}: ${String(v)}`).join("، "),
    },
    actor,
  });
  return item;
}

async function inventoryBalanceFor(id: number, row: InventoryItemRow): Promise<InventoryItem> {
  return withIsolation(getPool(), "REPEATABLE READ", async client => {
    await client.query("SET TRANSACTION READ ONLY");
    const { rows } = await client.query<{ balance: string }>(
      `SELECT ${INVENTORY_BALANCE_SELECT} AS balance
         FROM inventory_items i LEFT JOIN inventory_movements m ON m.item_id = i.id
        WHERE i.id = $1 GROUP BY i.id`, [id],
    );
    const total = Number(rows[0]?.balance ?? "0");
    const history = await getLegacyInventoryHistory(client, [id]);
    const tracked = await trackedInventoryItemIds(client, [id]);
    const policy = await explicitLegacyExpiryRequiredIds(client, tracked.has(id) ? [] : [id]);
    const projection = legacyStockProjection(history.get(id) ?? [], total, inventoryClinicDay(), tracked.has(id), policy.has(id));
    return toItem({ ...row, balance: rows[0]?.balance ?? "0" }, projection.availability);
  });
}

/**
 * حركة مخزون — القلب الدستوري للوحدة.
 *
 * قفلُ صفّ البند ثم اشتقاق الرصيد داخل المعاملة ثم الفحص ثم الكتابة: تسلسل
 * واحد ذرّي. الصرف الذي يجاوز الرصيد يُرفض، والتسوية بلا سبب مكتوب تُرفض،
 * وتاريخ الصلاحية لا يُقبل إلا على الإدخال — فالدفعة واقعةُ شراء لا رأي.
 */
export interface InventoryMovementInput {
  itemId: number;
  kind: MovementKind;
  qty: number;
  expiryDate?: string | null;
  reason?: string | null;
  visitId?: number | null;
  patientId?: number | null;
  createdBy: string;
  /** ثمن الوحدة للشراء (kind='in' غير الرد) — اختياري، ويُهمل لغير الشراء. */
  unitCostMinor?: number | null;
  /** للردود (kind='in'): إدخالٌ يعيد مستهلكًا فلا يُحرّك المتوسّط. */
  isReturn?: boolean;
  /**
   * (P2-10) مورّدٌ مسجَّل اشتُري منه — يولد التزامه (فاتورة المورّد) في المعاملة نفسها
   * بثمن الوحدة × الكمية بالعملة الأساسية. للشراء وحده، وثمن الوحدة شرطٌ معه.
   */
  supplierPartyId?: number | null;
  /** (P2-10) تاريخ استحقاق فاتورة المورّد — اختياري. */
  supplierDueDate?: string | null;
}
export type InventoryMovementResult = { ok: true; movement: InventoryMovement; balance: number } | { ok: false; message: string };

export async function createInventoryMovement(input: InventoryMovementInput): Promise<InventoryMovementResult> {
  await ensureSchema();
  return withTransaction(getPool(), client => createInventoryMovementInTransaction(client, input));
}

/** Caller owns BEGIN/COMMIT. Business refusals happen before inserts; any write
 * or mandatory audit failure throws and rolls back the caller's transaction. */
export async function createInventoryMovementInTransaction(client: DbClient, input: InventoryMovementInput): Promise<InventoryMovementResult> {
  const { rows: items } = await client.query<{ id: number; is_active: boolean; name: string }>(
    `SELECT id, is_active, name FROM inventory_items WHERE id = $1 FOR UPDATE`, [input.itemId],
  );
  if (!items[0]) {
    return { ok: false, message: "بند المخزون غير موجود." };
  }
  if (!items[0].is_active) {
    return { ok: false, message: "البند موقوف — أعد تفعيله قبل أي حركة عليه." };
  }
  // Expected refusal remains a business result so keyed purchases can persist
  // their existing durable rejection receipt. Readiness/SQL failures still throw.
  const trackingRefusal = await legacyInventoryWriteRefusal(client, [input.itemId]);
  if (trackingRefusal) return { ok: false, message: trackingRefusal.message };
  const { rows: bal } = await client.query<{ balance: string }>(
    `SELECT ${INVENTORY_BALANCE_SELECT} AS balance
       FROM inventory_items i LEFT JOIN inventory_movements m ON m.item_id = i.id
      WHERE i.id = $1 GROUP BY i.id`, [input.itemId],
  );
  const balance = Number(bal[0]?.balance ?? 0);
  const check = validateMovement(input.kind, input.qty, input.reason ?? null, balance);
  if (!check.ok) {
    return { ok: false, message: check.message ?? "حركة غير مقبولة." };
  }
  let issueAllocation: LegacyIssueAllocation | null = null;
  let issueInstant: Date | null = null;
  if (input.kind === "out") {
    const planned = await planLockedLegacyStockIssue(client, input.itemId, balance, String(input.qty));
    if (!planned.ok) {
      return { ok: false, message: planned.tracked
        ? new InventoryTrackingRequired().message
        : planned.available === null
          ? "تعذّر التحقق من الدفعات الصالحة للصرف. راجع جرد المادة قبل الصرف."
          : `الرصيد الصالح للصرف (${planned.available}) لا يكفي ${input.qty} — لا تُصرف المواد المنتهية الصلاحية أو غير الموثّقة عند لزوم الصلاحية.` };
    }
    issueAllocation = planned.allocation;
    issueInstant = planned.issuedAt;
  }
  const expiry = input.kind === "in" && input.expiryDate ? input.expiryDate : null;
  /* التكلفة تكتب للشراء وحده: الردّ والصرف والتسوية تُقيَّم بالمشتقّ لا بثمنٍ
     يُدخل معها — والسعر السالب أو غير الرقمي يُهمل لا يُفسد الحركة. */
  const isPurchase = input.kind === "in" && !input.isReturn;
  const unitCost = isPurchase
    && typeof input.unitCostMinor === "number"
    && Number.isFinite(input.unitCostMinor) && input.unitCostMinor >= 0
    ? input.unitCostMinor : null;
  const isReturn = input.kind === "in" ? Boolean(input.isReturn) : false;
  let purchaseAmountMinor: number | null = null;
  if (unitCost !== null) {
    // Minor-unit prices must already be exact integers. The HTTP boundary
    // retains its existing YER amount parsing; internal callers cannot bypass
    // the safe range or leave an unvaluatable purchase without a supplier.
    if (!Number.isSafeInteger(unitCost)) {
      return { ok: false, message: "ثمن الوحدة يجب أن يكون عددًا صحيحًا ضمن المدى المالي الآمن." };
    }
    try {
      purchaseAmountMinor = proportionalCostMinor(
        unitCost, Number(quantityAtoms(String(input.qty))), Number(QUANTITY_SCALE),
      );
    } catch {
      return { ok: false, message: "قيمة الشراء تتجاوز المدى المالي الآمن." };
    }
  }

  /* (P2-10) شراءٌ من مورّدٍ مسجَّل: فاتورته تولد هنا في المعاملة نفسها — فلا يُسجَّل
     الشراء مرتين يدويًّا ولا تُنسى المستحقات. رفضُ أي شرطٍ يتراجع بالحركة كلها. */
  let supplier: { id: number; name: string } | null = null;
  let payableId: number | null = null;
  if (input.supplierPartyId != null) {
    if (!isPurchase) {
      return { ok: false, message: "المورّد يُربط بإدخال الشراء وحده — لا بالصرف أو التسوية أو الرد." };
    }
    if (unitCost == null || unitCost <= 0 || purchaseAmountMinor === null) {
      return { ok: false, message: "اكتب ثمن الوحدة لتُسجَّل فاتورة المورّد." };
    }
    const { rows: parties } = await client.query<{ id: number; name: string; kind: string; is_active: boolean }>(
      `SELECT id, name, kind, is_active FROM parties WHERE id = $1 FOR SHARE`, [input.supplierPartyId],
    );
    const party = parties[0];
    if (!party || party.kind === "doctor" || !party.is_active) {
      return { ok: false, message: "المورّد غير موجود أو موقوف." };
    }
    supplier = { id: party.id, name: party.name };
    const qty = Math.abs(input.qty);
    const amountMinor = purchaseAmountMinor;
    const { rows: payableRows } = await client.query<{ id: number }>(
      `INSERT INTO payables (party_id, category, description, amount_minor, currency,
                             exchange_rate, base_amount_minor, base_currency, due_date, created_by)
       VALUES ($1, 'supplier', $2, $3, $4, 1, $3, $4, $5::date, $6)
       RETURNING id`,
      [
        party.id, `توريد مخزون: ${items[0].name} × ${qty}`.slice(0, 200), amountMinor,
        CLINIC_BASE_CURRENCY, input.supplierDueDate ?? null, input.createdBy,
      ],
    );
    payableId = payableRows[0].id;
  }

  const { rows: inserted } = await client.query<InventoryMovementRow>(
    `INSERT INTO inventory_movements
       (item_id, kind, qty, expiry_date, reason, visit_id, patient_id, created_by,
        unit_cost_minor, is_return, party_id, payable_id, legacy_issue_allocation, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::bigint, $10, $11::int, $12::int, $13::jsonb, COALESCE($14::timestamptz, NOW()))
     RETURNING id, item_id, kind, qty, expiry_date::text AS expiry_date, reason, visit_id, created_by,
               created_at, unit_cost_minor, is_return, party_id, payable_id`,
    [
      input.itemId, input.kind,
      input.kind === "adjust" ? input.qty : Math.abs(input.qty),
      expiry, input.reason ?? null, input.visitId ?? null, input.patientId ?? null,
      input.createdBy, unitCost, isReturn, supplier?.id ?? null, payableId,
      issueAllocation === null ? null : JSON.stringify(issueAllocation), issueInstant,
    ],
  );
  const movement = toMovement(inserted[0]);
  const balanceAfter = deriveBalance([{ kind: movement.kind, qty: movement.qty }]) + balance;
  await insertAuditRow(client, {
    action: "inventory.move", entity: "inventory_movement", entityId: movement.id,
    entityLabel: items[0].name,
    details: {
      النوع: movement.kind, الكمية: movement.qty,
      الرصيد_قبل: balance, الرصيد_بعد: balanceAfter,
      ...(movement.kind === "adjust" ? { السبب: movement.reason } : {}),
      ...(expiry ? { الصلاحية: expiry } : {}),
      ...(issueAllocation ? { تاريخ_فحص_الصلاحية: issueAllocation.issuedOn, عدد_مصادر_الصرف: issueAllocation.sources.length } : {}),
      ...(unitCost != null ? { تكلفة_الوحدة: unitCost } : {}),
      ...(isReturn ? { نوع_الحركة: "ردُّ مصروف" } : {}),
      ...(supplier ? { المورّد: supplier.name, التزام_المورّد: payableId } : {}),
    },
    actor: input.createdBy,
  });
  return { ok: true, movement, balance: balanceAfter };
}

/**
 * (P4) وسم الخصم التلقائي من ربط الخدمة بالمادة — يكتبه التوقيع وحده (deductServiceMaterials).
 * به تُفرَّق «مواد الخدمة» عن «المواد الإضافية» التي يسجّلها الطبيب يدويًا للزيارة نفسها،
 * والمسار اليدوي يرفض سببًا يبدأ به كي لا يُنتحل.
 */
export const AUTO_MATERIAL_REASON_PREFIX = "خصم تلقائي — ";

/** (P4) مريض الزيارة — لربط حركة مادة بزيارةٍ تخص المريض نفسه لا غيره. */
export async function visitPatientOf(visitId: number): Promise<{ patientId: number | null } | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{ patient_id: number | null }>(
    `SELECT patient_id FROM visits WHERE id = $1`, [visitId],
  );
  return rows[0] ? { patientId: rows[0].patient_id } : null;
}

export interface VisitMaterialLine {
  id: number;
  itemId: number;
  itemName: string;
  unit: string;
  qty: number;
  /** «auto»: خُصمت من ربط الخدمة عند التوقيع؛ «manual»: أضافها الطاقم للزيارة. */
  source: "auto" | "manual";
  reason: string | null;
  createdBy: string;
  createdAt: string;
}

/** (P4) المواد المصروفة على زيارةٍ بعينها — التلقائية واليدوية من سجل الحركات نفسه. */
export async function visitMaterialMovements(visitId: number): Promise<VisitMaterialLine[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; item_id: number; item_name: string; unit: string; qty: string;
    reason: string | null; created_by: string; created_at: Date;
  }>(
    `SELECT m.id, m.item_id, i.name AS item_name, i.unit, m.qty, m.reason, m.created_by, m.created_at
       FROM inventory_movements m JOIN inventory_items i ON i.id = m.item_id
      WHERE m.visit_id = $1 AND m.kind = 'out'
      ORDER BY m.id`,
    [visitId],
  );
  return rows.map((row) => ({
    id: row.id,
    itemId: row.item_id,
    itemName: row.item_name,
    unit: row.unit,
    qty: Number(row.qty),
    source: row.reason?.startsWith(AUTO_MATERIAL_REASON_PREFIX) ? "auto" : "manual",
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  }));
}

/** سجل حركات بند — الأحدث أولًا، بلا حدٍّ يخفي. */
export async function listInventoryMovements(itemId: number, limit: number | null = 200): Promise<InventoryMovement[]> {
  await ensureSchema();
  const { rows } = await getPool().query<InventoryMovementRow>(
    `SELECT id, item_id, kind, qty, expiry_date, reason, visit_id, created_by, created_at,
            unit_cost_minor, is_return
       FROM inventory_movements WHERE item_id = $1 ORDER BY id DESC LIMIT $2`,
    [itemId, limit],
  );
  return rows.map(toMovement);
}

/** بند بأرشيفه: one read snapshot for accounting balance, movement display
 * and the durable forward allocation/expiry projection. */
export async function getInventoryItemDetail(id: number): Promise<{
  item: InventoryItem;
  movements: InventoryMovement[];
  batches: BatchResult;
} | null> {
  await ensureSchema();
  const today = inventoryClinicDay();
  return withIsolation(getPool(), "REPEATABLE READ", async client => {
    await client.query("SET TRANSACTION READ ONLY");
    const { rows } = await client.query<InventoryItemRow>(
      `SELECT i.id, i.name, i.category, i.unit, i.min_level, i.note, i.is_active,
              i.created_by, i.created_at, ${INVENTORY_BALANCE_SELECT} AS balance
         FROM inventory_items i LEFT JOIN inventory_movements m ON m.item_id = i.id
        WHERE i.id = $1 GROUP BY i.id`, [id],
    );
    if (!rows[0]) return null;
    const movementRows = await client.query<InventoryMovementRow>(
      `SELECT id, item_id, kind, qty, expiry_date, reason, visit_id, created_by, created_at,
              unit_cost_minor, is_return
         FROM inventory_movements WHERE item_id = $1 ORDER BY id DESC LIMIT 200`, [id],
    );
    const history = await getLegacyInventoryHistory(client, [id]);
    const tracked = await trackedInventoryItemIds(client, [id]);
    const policy = await explicitLegacyExpiryRequiredIds(client, tracked.has(id) ? [] : [id]);
    const projection = legacyStockProjection(history.get(id) ?? [], Number(rows[0].balance ?? 0), today, tracked.has(id), policy.has(id));
    return {
      item: toItem(rows[0], projection.availability),
      movements: movementRows.rows.map(toMovement),
      batches: { batches: projection.batches, adjustTotal: projection.adjustTotal },
    };
  });
}

export interface InventoryBatchAlert {
  itemId: number;
  itemName: string;
  batchId: number;
  expiryDate: string;
  remaining: number;
}

export interface InventoryAlerts {
  lowItems: { id: number; name: string; balance: number; minLevel: number; status: StockStatus }[];
  expired: InventoryBatchAlert[];
  soon: InventoryBatchAlert[];
}

/**
 * ما يستحق انتباهًا اليوم: بنود تحت حد الطلب أو منتهية، ودفعات انتهت وما زال
 * فيها بقيّة، ودفعات تقارب انتهاءها ضمن نافذة المركز. البقايا القديمة تُشتق FEFO؛
 * الصرف الجديد يُقرأ من شاهد التخصيص المحفوظ ولا ينقل الاستهلاك بأثر رجعي.
 */
export async function inventoryStockOverview(today: string): Promise<{ items: InventoryItem[]; alerts: InventoryAlerts }> {
  await ensureSchema();
  const settings = await getSettings();
  const expirySoonDays = Number(settings["inventory.expiry_soon_days"]);
  const entries = await readInventoryProjection(today);
  const items = entries.map(entry => entry.item);
  const lowItems = items
    .filter(item => item.isActive && item.availability?.usable != null && item.status !== "ok")
    .map(item => ({ id: item.id, name: item.name, balance: item.availability!.usable!, minLevel: item.minLevel, status: item.status }));
  const expired: InventoryBatchAlert[] = [];
  const soon: InventoryBatchAlert[] = [];
  for (const { item, batches } of entries) {
    // The legacy FEFO reconstruction is not a valid canonical location/lot read.
    if (!item.isActive || item.availability?.state !== "legacy") continue;
    for (const batch of batches) {
      if (!batch.expiryDate || batch.remaining <= 0) continue;
      const state = expiryState(batch.expiryDate, today, expirySoonDays);
      const alert = { itemId: item.id, itemName: item.name, batchId: batch.id, expiryDate: batch.expiryDate, remaining: batch.remaining };
      if (state === "expired") expired.push(alert);
      else if (state === "soon") soon.push(alert);
    }
  }
  return { items, alerts: { lowItems, expired, soon } };
}

export async function inventoryAlerts(today: string): Promise<InventoryAlerts> {
  return (await inventoryStockOverview(today)).alerts;
}

// ─── قيمة المخزون وتكلفته (WAC — من مستودع الوكيل الآخر) ─────────────────────

export interface InventoryValueItem {
  id: number;
  name: string;
  category: string;
  unit: string;
  qty: number;
  /** قيمة ما في الرفّ بالوحدة الصغرى للعملة الأساسية — مشتقّة بالمتوسّط المرجّح. */
  valueMinor: number;
  /** متوسّط ثمن الوحدة — أو `null` إن لا ثمنٍ يُعرف (رفٌّ بلا شراءٍ موثّق الثمن). */
  unitCostMinor: number | null;
}

/**
 * قيمةُ ما في المخزن — قيمةٌ مشتقّة من الحركات كالرصيد تمامًا.
 *
 * المخزون كان يعرف الكمّيّات ولا يعرف أثمانها: فلا يُعرف كم في الرفّ من مال،
 * ولا كم كلّفت موادّ عملٍ بعينه. الثمن يدخل مع الشراء (`unit_cost_minor`)،
 * والقيمة تُشتقّ منه بالمتوسّط المرجّح (lib/inventoryCost.ts) — فلا عمود رصيد
 * ولا عمود قيمة يفترقان عن حقيقتهما يومًا.
 */
export async function inventoryValue(): Promise<InventoryValueItem[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; name: string; category: string; unit: string;
    kind: string; qty: string; unit_cost_minor: string | null; is_return: boolean | null;
  }>(
    `SELECT i.id, i.name, i.category, i.unit, m.kind, m.qty, m.unit_cost_minor, m.is_return
       FROM inventory_items i
       JOIN inventory_movements m ON m.item_id = i.id
      WHERE i.is_active
      ORDER BY i.id, m.id`,
  );
  const byItem = new Map<number, { meta: { id: number; name: string; category: string; unit: string }; movements: CostedMovement[] }>();
  for (const row of rows) {
    const entry = byItem.get(row.id) ?? {
      meta: { id: row.id, name: row.name, category: row.category, unit: row.unit },
      movements: [],
    };
    entry.movements.push({
      kind: row.kind as MovementKind,
      qty: Number(row.qty),
      unitCostMinor: row.unit_cost_minor != null ? Number(row.unit_cost_minor) : null,
      isReturn: Boolean(row.is_return),
    });
    byItem.set(row.id, entry);
  }
  const items: InventoryValueItem[] = [];
  for (const entry of byItem.values()) {
    const state = costNow(entry.movements);
    items.push({
      id: entry.meta.id, name: entry.meta.name, category: entry.meta.category,
      unit: entry.meta.unit, qty: state.qty,
      valueMinor: Math.round(state.valueMinor), unitCostMinor: state.unitCostMinor,
    });
  }
  return items.sort((one, two) => two.valueMinor - one.valueMinor || one.name.localeCompare(two.name, "ar"));
}

export interface PatientIssuedCost {
  /** تكلفة المواد المشتقة على صرف مرتبط بالمريض — من أثر المتوسط لحظة الخروج. */
  materialCostMinor: number;
  /** عدد حركات الصرف المرتبطة بالمريض (للعرض والتحقّق). */
  issuedCount: number;
  /** أقدم زيارة صُرف عليها مواد — لعرض نطاق الحساب. */
  firstIssuedAt: string | null;
}

/**
 * تكلفةُ ما صُرف على مريضٍ بعينه — لربحية الحالة.
 *
 * تُحسب من حال ما **قبل** كل صرف: الصرف يُقوَّم بمتوسّط الرفّ لحظة خروجه —
 * وحسابُه بالمتوسّط اللاحق يجعل شراءً وقع بعد الصرف يغيّر تكلفة الماضي.
 * والمطابقة **بمعرّف الحركة** لا بتشابه القيم: حركتان متطابقتان رقميًّا
 * لمريضين مختلفين لا تُخلطان أبدًا.
 */
export async function issuedCostForPatient(patientId: number): Promise<PatientIssuedCost> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; item_id: number; kind: string; created_at: Date;
  }>(
    `SELECT id, item_id, kind, created_at
       FROM inventory_movements WHERE patient_id = $1 ORDER BY id`,
    [patientId],
  );
  const issued = rows.filter((row) => row.kind === "out");
  if (issued.length === 0) {
    return { materialCostMinor: 0, issuedCount: 0, firstIssuedAt: null };
  }

  const itemIds = [...new Set(rows.map((row) => row.item_id))];
  const { rows: fullRows } = await getPool().query<{
    id: number; item_id: number; kind: string; qty: string; unit_cost_minor: string | null; is_return: boolean | null;
  }>(
    `SELECT id, item_id, kind, qty, unit_cost_minor, is_return FROM inventory_movements
      WHERE item_id = ANY($1::int[]) ORDER BY item_id, id`,
    [itemIds],
  );
  const issuedIds = new Set(issued.map((row) => row.id));
  // خطّ زمني لكل بند على حدة: المتوسّط المرجّح يُبنى داخل البند الواحد، فخلطُ
  // بندين في سلسلةٍ واحدة يعطي متوسّطًا لا يقوله أيٌّ من الرفّين.
  const timelineByItem = new Map<number, { id: number; movement: CostedMovement }[]>();
  for (const row of fullRows) {
    const list = timelineByItem.get(row.item_id) ?? [];
    list.push({
      id: row.id,
      movement: {
        kind: row.kind as MovementKind,
        qty: Number(row.qty),
        unitCostMinor: row.unit_cost_minor != null ? Number(row.unit_cost_minor) : null,
        isReturn: Boolean(row.is_return),
      },
    });
    timelineByItem.set(row.item_id, list);
  }

  let total = 0;
  for (const [itemId, timeline] of timelineByItem) {
    const patientMovements = timeline.filter((entry) => issuedIds.has(entry.id));
    if (patientMovements.length === 0) { void itemId; continue; }
    // كلّ صرفٍ للمريض يُقوَّم بحال الرفّ **قبل** حركته — من بداية خطّ البند إليها.
    for (const target of patientMovements) {
      const upto = timeline.filter((entry) => entry.id <= target.id).map((entry) => entry.movement);
      total += issuedCostMinor(upto, (index) => index === upto.length - 1);
    }
  }
  const first = issued[0]?.created_at;
  return {
    materialCostMinor: Math.round(total),
    issuedCount: issued.length,
    firstIssuedAt: first ? new Date(first).toISOString() : null,
  };
}

