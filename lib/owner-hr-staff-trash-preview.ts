import type { DbClient } from "./db";

/**
 * Read-only preflight. A lack of references is not authority to mutate: the
 * Mini writer guard and installed-schema contract are independent prerequisites.
 */
export async function previewOwnerHrStaffTrash(client: DbClient, id: number) {
  const result = await client.query<{ id: number; full_name: string; user_id: number | null }>(
    "SELECT id, full_name, user_id FROM hr_staff WHERE id=$1", [id],
  );
  const staff = result.rows[0];
  if (!staff) return null;
  const refs = await client.query<{ relation: string; column: string; history: boolean }>(`
    SELECT DISTINCT format('%I.%I', ns.nspname, rel.relname) AS relation,
      quote_ident(attr.attname) AS column,
      rel.oid = to_regclass('hr_staff_changes') AS history
    FROM pg_constraint fk
    JOIN pg_class rel ON rel.oid=fk.conrelid
    JOIN pg_namespace ns ON ns.oid=rel.relnamespace
    JOIN pg_attribute attr ON attr.attrelid=fk.conrelid AND attr.attnum=fk.conkey[1]
    JOIN pg_attribute pk ON pk.attrelid=fk.confrelid AND pk.attnum=fk.confkey[1]
    WHERE fk.contype='f' AND fk.confrelid='hr_staff'::regclass
      AND cardinality(fk.conkey)=1 AND cardinality(fk.confkey)=1 AND pk.attname='id'
  `);
  let hasHistory = false;
  for (const ref of refs.rows) {
    const linked = await client.query<{ present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${ref.relation} WHERE ${ref.column}=$1 ${ref.history ? "AND action IS DISTINCT FROM 'create'" : ""}) AS present`, [id],
    );
    if (linked.rows[0]?.present) { hasHistory = true; break; }
  }
  const message = staff.user_id !== null
    ? "هذا الملف مرتبط بحساب دخول. استخدم إجراءات إنهاء الخدمة بدل الحذف."
    : hasHistory ? "هذا الملف مرتبط بسجلات عمل أو عقود أو تاريخ وظيفي؛ لا يُنقل إلى السلة."
    : "لم تُرصد روابط في هذا الفحص. نقل ملفات الموظفين غير مفعّل بعد لحماية السجلات.";
  return { id, label: staff.full_name, eligible: false, readOnly: true, message };
}
