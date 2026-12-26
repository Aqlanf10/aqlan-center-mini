import type { Currency } from "../money";
import { getAccountName } from "../accounting";
import { ensureSchema, getPool, toMinor } from "../db";
import { payableBaseAmountSql, partyAdvancesBaseSql } from "./payable-sql";

// ─── إدارة المختبرات: الجهة ببياتها الكاملة (Settings → Laboratories) ────────

export interface Laboratory {
  id: number;
  name: string;
  phone: string | null;
  whatsapp: string | null;
  address: string | null;
  contactPerson: string | null;
  currency: Currency;
  deliveryDays: number;
  note: string | null;
  isActive: boolean;
  /** الربط المحاسبي لكل مختبر (الربط المالي V2). */
  expenseAccountCode: string;
  payableAccountCode: string;
  autoPostJournal: boolean;
  customAccountName: string | null;
  createdAt: string;
  activeOrdersCount: number;
  totalOrdersCount: number;
}

interface LaboratoryRow {
  id: number; name: string; phone: string | null; whatsapp: string | null;
  address: string | null; contact_person: string | null;
  currency: string | null; delivery_days: number | null;
  note: string | null; is_active: boolean;
  expense_account_code: string | null; payable_account_code: string | null;
  auto_post_journal: boolean | null; custom_account_name: string | null;
  created_at: Date;
  active_orders: string | number;
  total_orders: string | number;
}

const LAB_LIST_SELECT = `
  SELECT p.id, p.name, p.phone, p.whatsapp, p.address, p.contact_person,
         COALESCE(p.currency, 'YER') AS currency,
         COALESCE(p.delivery_days, 7) AS delivery_days,
         p.note, p.is_active,
         COALESCE(p.expense_account_code, '5101') AS expense_account_code,
         COALESCE(p.payable_account_code, '2101') AS payable_account_code,
         COALESCE(p.auto_post_journal, TRUE) AS auto_post_journal,
         p.custom_account_name, p.created_at,
         COUNT(CASE WHEN lo.status IN ('sent', 'needed', 'in_progress') THEN 1 END)::int AS active_orders,
         COUNT(lo.id)::int AS total_orders
    FROM parties p LEFT JOIN lab_orders lo ON lo.party_id = p.id`;

const toLaboratory = (r: LaboratoryRow): Laboratory => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  whatsapp: r.whatsapp,
  address: r.address,
  contactPerson: r.contact_person,
  currency: (r.currency as Currency) || "YER",
  deliveryDays: Number(r.delivery_days) || 7,
  note: r.note,
  isActive: r.is_active,
  expenseAccountCode: r.expense_account_code || "5101",
  payableAccountCode: r.payable_account_code || "2101",
  autoPostJournal: r.auto_post_journal !== false,
  customAccountName: r.custom_account_name,
  createdAt: r.created_at.toISOString(),
  activeOrdersCount: Number(r.active_orders) || 0,
  totalOrdersCount: Number(r.total_orders) || 0,
});

export async function listLaboratories(): Promise<Laboratory[]> {
  await ensureSchema();
  const { rows } = await getPool().query<LaboratoryRow>(
    `${LAB_LIST_SELECT}
     WHERE p.kind = 'lab'
     GROUP BY p.id
     ORDER BY p.is_active DESC, p.name ASC`,
  );
  return rows.map(toLaboratory);
}

export async function getLaboratory(id: number): Promise<Laboratory | null> {
  await ensureSchema();
  const { rows } = await getPool().query<LaboratoryRow>(
    `${LAB_LIST_SELECT}
     WHERE p.id = $1 AND p.kind = 'lab'
     GROUP BY p.id`,
    [id],
  );
  return rows[0] ? toLaboratory(rows[0]) : null;
}

export async function createLaboratory(input: {
  name: string;
  phone?: string | null;
  whatsapp?: string | null;
  address?: string | null;
  contactPerson?: string | null;
  currency?: Currency;
  deliveryDays?: number;
  note?: string | null;
  isActive?: boolean;
  expenseAccountCode?: string | null;
  payableAccountCode?: string | null;
  autoPostJournal?: boolean;
  customAccountName?: string | null;
}): Promise<Laboratory> {
  await ensureSchema();
  const { rows } = await getPool().query<LaboratoryRow>(
    `INSERT INTO parties (name, kind, phone, whatsapp, address, contact_person, currency, delivery_days,
                          note, is_active, expense_account_code, payable_account_code, auto_post_journal, custom_account_name)
     VALUES ($1, 'lab', $2::text, $3::text, $4::text, $5::text, $6::text, $7, $8::text, $9, $10, $11, $12, $13::text)
     RETURNING id, name, phone, whatsapp, address, contact_person, currency, delivery_days, note, is_active,
               expense_account_code, payable_account_code, auto_post_journal, custom_account_name, created_at,
               0 AS active_orders, 0 AS total_orders`,
    [
      input.name.trim(),
      input.phone?.trim() || null,
      input.whatsapp?.trim() || null,
      input.address?.trim() || null,
      input.contactPerson?.trim() || null,
      input.currency || "YER",
      Math.max(1, Math.min(365, Number(input.deliveryDays) || 7)),
      input.note?.trim() || null,
      input.isActive ?? true,
      input.expenseAccountCode?.trim() || "5101",
      input.payableAccountCode?.trim() || "2101",
      input.autoPostJournal !== false,
      input.customAccountName?.trim() || null,
    ],
  );
  return toLaboratory(rows[0]);
}

export async function updateLaboratory(id: number, input: {
  name?: string;
  phone?: string | null;
  whatsapp?: string | null;
  address?: string | null;
  contactPerson?: string | null;
  currency?: Currency;
  deliveryDays?: number;
  note?: string | null;
  isActive?: boolean;
  expenseAccountCode?: string | null;
  payableAccountCode?: string | null;
  autoPostJournal?: boolean;
  customAccountName?: string | null;
}): Promise<Laboratory | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number }>(
    `UPDATE parties SET
       name                 = COALESCE($2::text, name),
       phone                = CASE WHEN $3::boolean THEN $4::text ELSE phone END,
       whatsapp             = CASE WHEN $5::boolean THEN $6::text ELSE whatsapp END,
       address              = CASE WHEN $7::boolean THEN $8::text ELSE address END,
       contact_person       = CASE WHEN $9::boolean THEN $10::text ELSE contact_person END,
       currency             = COALESCE($11::text, currency),
       delivery_days        = COALESCE($12::int, delivery_days),
       note                 = CASE WHEN $13::boolean THEN $14::text ELSE note END,
       is_active            = COALESCE($15::boolean, is_active),
       expense_account_code = COALESCE($16::text, expense_account_code),
       payable_account_code = COALESCE($17::text, payable_account_code),
       auto_post_journal    = COALESCE($18::boolean, auto_post_journal),
       custom_account_name  = CASE WHEN $19::boolean THEN $20::text ELSE custom_account_name END
     WHERE id = $1 AND kind = 'lab'
     RETURNING id`,
    [
      id,
      input.name?.trim() ?? null,
      input.phone !== undefined, input.phone?.trim() ?? null,
      input.whatsapp !== undefined, input.whatsapp?.trim() ?? null,
      input.address !== undefined, input.address?.trim() ?? null,
      input.contactPerson !== undefined, input.contactPerson?.trim() ?? null,
      input.currency ?? null,
      input.deliveryDays !== undefined ? Math.max(1, Math.min(365, Number(input.deliveryDays) || 7)) : null,
      input.note !== undefined, input.note?.trim() ?? null,
      input.isActive ?? null,
      input.expenseAccountCode?.trim() || null,
      input.payableAccountCode?.trim() || null,
      input.autoPostJournal !== undefined ? input.autoPostJournal : null,
      input.customAccountName !== undefined, input.customAccountName?.trim() ?? null,
    ],
  );
  if (!rows[0]) return null;
  return getLaboratory(id);
}

/** حذف المختبر: له طلبات؟ يُعطّل ولا يُمحى — سجل الالتزامات المالية فوق رغبة الحذف. */
export async function deleteLaboratory(id: number): Promise<{ ok: boolean; reason?: string }> {
  await ensureSchema();
  const pool = getPool();
  const { rows: orderCount } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM lab_orders WHERE party_id = $1`,
    [id],
  );
  if (Number(orderCount[0]?.count || 0) > 0) {
    await pool.query(`UPDATE parties SET is_active = FALSE WHERE id = $1 AND kind = 'lab'`, [id]);
    return { ok: true, reason: "deactivated" };
  }
  const { rowCount } = await pool.query(`DELETE FROM parties WHERE id = $1 AND kind = 'lab'`, [id]);
  return { ok: (rowCount ?? 0) > 0 };
}

// ─── الربط المالي: كل مختبر بحساب مصروفٍ والتزام (Lab Accounting) ───────────

export interface LabAccountingMappingDTO {
  id: number;
  name: string;
  currency: Currency;
  isActive: boolean;
  deliveryDays: number;
  expenseAccountCode: string;
  expenseAccountName: string;
  payableAccountCode: string;
  payableAccountName: string;
  autoPostJournal: boolean;
  customAccountName: string | null;
  activeOrdersCount: number;
  totalOrdersCount: number;
  totalOwedMinor: number;
  totalPaidMinor: number;
  dueMinor: number;
  lastOrderDate: string | null;
}

export async function listLabAccountingMappings(): Promise<LabAccountingMappingDTO[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; name: string; currency: string | null; is_active: boolean;
    delivery_days: number | null; expense_account_code: string | null;
    payable_account_code: string | null; auto_post_journal: boolean | null;
    custom_account_name: string | null;
    active_orders: string; total_orders: string;
    total_owed: string; total_paid: string; last_order_date: Date | null;
  }>(
    `SELECT p.id, p.name,
            COALESCE(p.currency, 'YER') AS currency,
            p.is_active,
            COALESCE(p.delivery_days, 7) AS delivery_days,
            COALESCE(p.expense_account_code, '5101') AS expense_account_code,
            COALESCE(p.payable_account_code, '2101') AS payable_account_code,
            COALESCE(p.auto_post_journal, TRUE) AS auto_post_journal,
            p.custom_account_name,
            COUNT(CASE WHEN lo.status IN ('sent', 'needed', 'in_progress') THEN 1 END)::text AS active_orders,
            COUNT(lo.id)::text AS total_orders,
            (COALESCE((SELECT SUM(${payableBaseAmountSql("b")}) FROM payables b WHERE b.party_id = p.id), 0)
              - ${partyAdvancesBaseSql("p.id")})::text AS total_owed,
            COALESCE((SELECT SUM(base_amount_minor) FROM expenses WHERE party_id = p.id), 0)::text AS total_paid,
            MAX(lo.created_at) AS last_order_date
       FROM parties p
       LEFT JOIN lab_orders lo ON lo.party_id = p.id
      WHERE p.kind = 'lab'
      GROUP BY p.id
      ORDER BY p.is_active DESC, p.name ASC`,
  );

  return rows.map((r) => {
    const expenseCode = r.expense_account_code || "5101";
    const payableCode = r.payable_account_code || "2101";
    const owed = toMinor(r.total_owed);
    const paid = toMinor(r.total_paid);

    return {
      id: r.id,
      name: r.name,
      currency: (r.currency as Currency) || "YER",
      isActive: r.is_active,
      deliveryDays: Number(r.delivery_days) || 7,
      expenseAccountCode: expenseCode,
      expenseAccountName: getAccountName(expenseCode, r.custom_account_name),
      payableAccountCode: payableCode,
      payableAccountName: getAccountName(payableCode),
      autoPostJournal: r.auto_post_journal !== false,
      customAccountName: r.custom_account_name,
      activeOrdersCount: Number(r.active_orders) || 0,
      totalOrdersCount: Number(r.total_orders) || 0,
      totalOwedMinor: owed,
      totalPaidMinor: paid,
      dueMinor: owed - paid,
      lastOrderDate: r.last_order_date ? r.last_order_date.toISOString() : null,
    };
  });
}

export async function updateLabAccountingMapping(
  id: number,
  input: {
    expenseAccountCode?: string;
    payableAccountCode?: string;
    autoPostJournal?: boolean;
    customAccountName?: string | null;
  },
): Promise<boolean> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE parties SET
       expense_account_code = COALESCE($2::text, expense_account_code),
       payable_account_code = COALESCE($3::text, payable_account_code),
       auto_post_journal    = COALESCE($4::boolean, auto_post_journal),
       custom_account_name  = CASE WHEN $5::boolean THEN $6::text ELSE custom_account_name END
     WHERE id = $1 AND kind = 'lab'`,
    [
      id,
      input.expenseAccountCode?.trim() ?? null,
      input.payableAccountCode?.trim() ?? null,
      input.autoPostJournal !== undefined ? input.autoPostJournal : null,
      input.customAccountName !== undefined, input.customAccountName?.trim() ?? null,
    ],
  );
  return (rowCount ?? 0) > 0;
}

export async function batchUpdateLabAccountingMappings(
  updates: {
    id: number;
    expenseAccountCode?: string;
    payableAccountCode?: string;
    autoPostJournal?: boolean;
    customAccountName?: string | null;
  }[],
): Promise<{ updatedCount: number }> {
  await ensureSchema();
  let updatedCount = 0;
  for (const item of updates) {
    const ok = await updateLabAccountingMapping(item.id, item);
    if (ok) updatedCount++;
  }
  return { updatedCount };
}

