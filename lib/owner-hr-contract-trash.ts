import { randomUUID } from "node:crypto";
import { insertAuditRow, type DbClient } from "./db";
import type { SessionPayload } from "./auth";
import { OWNER_HR_TRASH_RETENTION_DAYS, OWNER_HR_TRASH_SETTING_KEY } from "./owner-hr-trash-sql";

export class OwnerHrContractTrashError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) {
    super(message);
  }
}

interface DraftContract {
  id: number; staff_id: number; contract_number: string; title: string; status: string;
  approved_at: unknown; approved_by: string | null; signed_at: unknown; signed_by_staff: boolean;
  signed_by_center: boolean; doctor_party_id: number | null; attachment_refs: unknown; updated_revision: string; has_children: boolean;
}

interface TrashItem {
  trashId: string; entityKind: "hr_contract"; entityId: number; entityLabel: string;
  trashedAt: string; expiresAt: string; restoredAt: string | null; reason: string;
}

const dayMs = 86_400_000;

async function getLedger(client: DbClient, lock: boolean, updatedBy = "system"): Promise<TrashItem[]> {
  if (lock) {
    await client.query(
      `INSERT INTO hr_settings(key, value, description, updated_by) VALUES($1, '{"version":1,"items":[]}'::jsonb, $2, $3)
       ON CONFLICT (key) DO NOTHING`, [OWNER_HR_TRASH_SETTING_KEY, "30-day reversible owner HR trash", updatedBy],
    );
  }
  const result = await client.query<{ value: { version: number; items: TrashItem[] } }>(
    `SELECT value FROM hr_settings WHERE key=$1 ${lock ? "FOR UPDATE" : ""}`, [OWNER_HR_TRASH_SETTING_KEY],
  );
  if (!result.rows.length) return [];
  const ledger = result.rows[0].value;
  if (ledger?.version !== 1 || !Array.isArray(ledger.items)) throw new Error("Invalid owner HR trash ledger");
  return ledger.items;
}

async function writeLedger(client: DbClient, items: TrashItem[], session: SessionPayload) {
  const result = await client.query(
    `UPDATE hr_settings SET value=$2::jsonb, updated_at=clock_timestamp(), updated_by=$3 WHERE key=$1 RETURNING key`,
    [OWNER_HR_TRASH_SETTING_KEY, JSON.stringify({ version: 1, items }), session.username],
  );
  if (result.rows.length !== 1) throw new Error("Owner HR trash ledger not persisted");
}

async function selectDraft(client: DbClient, id: number, lock: boolean): Promise<DraftContract> {
  if (lock) {
    // Contract edit, approval and addenda all own this same staff row before touching the contract.
    const owner = await client.query<{ staff_id: number }>("SELECT staff_id FROM hr_contracts WHERE id=$1", [id]);
    const staffId = owner.rows[0]?.staff_id;
    if (!staffId) throw new OwnerHrContractTrashError("contract_not_found", 404, "العقد غير موجود.");
    await client.query("SELECT id FROM hr_staff WHERE id=$1 FOR UPDATE", [staffId]);
  }
  const response = await client.query<DraftContract>(
    `SELECT c.id, c.staff_id, c.contract_number, c.title, c.status, c.approved_at, c.approved_by,
           c.signed_at, c.signed_by_staff, c.signed_by_center, c.doctor_party_id, c.attachment_refs,
           c.updated_at::text AS updated_revision,
           EXISTS (SELECT 1 FROM hr_contracts child WHERE child.parent_contract_id=c.id) AS has_children
     FROM hr_contracts c WHERE c.id=$1 ${lock ? "FOR UPDATE" : ""}`, [id],
  );
  const contract = response.rows[0];
  if (!contract) throw new OwnerHrContractTrashError("contract_not_found", 404, "العقد غير موجود.");
  return contract;
}

function blocker(contract: DraftContract, items: TrashItem[]) {
  if (items.some(row => row.entityKind === "hr_contract" && row.entityId === contract.id && row.restoredAt === null)) {
    return "العقد موجود في السلة بالفعل.";
  }
  if (!["draft","under_review"].includes(contract.status) || contract.approved_at !== null || contract.approved_by !== null
    || contract.signed_at !== null || contract.signed_by_staff || contract.signed_by_center) {
    return "العقود المعتمدة أو الموقّعة لا تدخل السلة.";
  }
  if (contract.doctor_party_id !== null || contract.has_children || !Array.isArray(contract.attachment_refs) || contract.attachment_refs.length) {
    return "لا يُنقل عقد مرتبط بطبيب أو له ملاحق أو مرفقات قبل مراجعة روابطه.";
  }
  return null;
}

export async function listOwnerContractTrash(client: DbClient) {
  const items = (await getLedger(client, false)).filter(item => item.entityKind === "hr_contract");
  return { retentionDays: OWNER_HR_TRASH_RETENTION_DAYS, items: items.slice().reverse() };
}

export async function previewOwnerContractTrash(client: DbClient, id: number) {
  const contract = await selectDraft(client, id, false);
  const message = blocker(contract, await getLedger(client, false));
  return { id, label: `${contract.contract_number} — ${contract.title}`, version: contract.updated_revision,
    eligible: !message, message, retentionDays: OWNER_HR_TRASH_RETENTION_DAYS };
}

export async function moveOwnerContractTrash(client: DbClient, session: SessionPayload,
  input: { id: number; version: string; reason: string }, now = new Date()) {
  const items = await getLedger(client, true, session.username);
  const contract = await selectDraft(client, input.id, true);
  const refused = blocker(contract, items);
  if (refused) throw new OwnerHrContractTrashError("not_eligible", 409, refused);
  if (input.version !== contract.updated_revision) throw new OwnerHrContractTrashError("stale_preview", 409, "تغيّرت المسودة. أعد معاينة الأثر.");
  const item: TrashItem = {
    trashId: randomUUID(), entityKind: "hr_contract", entityId: input.id,
    entityLabel: `${contract.contract_number} — ${contract.title}`, reason: input.reason,
    trashedAt: now.toISOString(), expiresAt: new Date(now.getTime() + OWNER_HR_TRASH_RETENTION_DAYS * dayMs).toISOString(),
    restoredAt: null,
  };
  await writeLedger(client, [...items, item], session);
  await insertAuditRow(client, { action: "hr.contract.trash", entity: "hr_contract", entityId: contract.id,
    actor: session.username, actorRole: session.role, details: { trashId: item.trashId, reason: input.reason } });
  return item;
}

export async function restoreOwnerContractTrash(client: DbClient, session: SessionPayload,
  input: { trashId: string; reason: string }, now = new Date()) {
  const items = await getLedger(client, true, session.username);
  const item = items.find(row => row.entityKind === "hr_contract" && row.trashId === input.trashId);
  if (!item || item.restoredAt !== null) throw new OwnerHrContractTrashError("trash_not_found", 404, "هذا السجل غير متاح للاستعادة.");
  if (!Number.isFinite(Date.parse(item.expiresAt)) || Date.parse(item.expiresAt) <= now.getTime()) {
    throw new OwnerHrContractTrashError("restore_window_expired", 409, "انتهت مدة الاستعادة. لم يُحذف العقد نهائيًا.");
  }
  const contract = await selectDraft(client, item.entityId, true);
  const refused = blocker(contract, items.filter(row => row.trashId !== item.trashId));
  if (refused) throw new OwnerHrContractTrashError("not_eligible", 409, refused);
  const restored = { ...item, restoredAt: now.toISOString() };
  await writeLedger(client, items.map(row => row.trashId === item.trashId ? restored : row), session);
  await insertAuditRow(client, { action: "hr.contract.restore", entity: "hr_contract", entityId: item.entityId,
    actor: session.username, actorRole: session.role, details: { trashId: item.trashId, reason: input.reason } });
  return restored;
}
