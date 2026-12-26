import { createHash, randomUUID } from "node:crypto";
import type { SessionPayload } from "./auth";
import { insertAuditRow, type DbClient } from "./db";
import {
  moveOwnerContractTrash,
  OwnerHrContractTrashError,
  previewOwnerContractTrash,
  restoreOwnerContractTrash,
} from "./owner-hr-contract-trash";
import {
  OWNER_HR_TRASH_RETENTION_DAYS,
  OWNER_HR_TRASH_SETTING_KEY,
} from "./owner-hr-trash-sql";
import {
  isLiveSoftTrashEnabledInMini,
  isSoftTrashableKind,
  OWNER_RECORD_POLICY_CATALOG,
  OWNER_TRASH_LIVE_MUTATION_KINDS,
  OWNER_TRASH_MODULES,
  ownerTrashModuleLabel,
  recommendedAlternativeForProtectedKind,
  type OwnerPolicyActionType,
  type OwnerRecordEntityKind,
  type OwnerSoftTrashableKind,
  type OwnerTrashModuleKey,
} from "./owner-trash-policy";

export { OwnerHrContractTrashError as OwnerTrashError };

export interface OwnerTrashBlocker {
  readonly code: string;
  readonly message: string;
}

export interface OwnerTrashImpactPreview {
  readonly moduleKey: OwnerTrashModuleKey;
  readonly moduleLabelAr: string;
  readonly entityKind: OwnerRecordEntityKind;
  readonly entityLabelAr: string;
  readonly entityId: number;
  readonly entityLabel: string;
  readonly eligible: boolean;
  readonly liveMutationEnabled: boolean;
  readonly readOnly: boolean;
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly version: string | null;
  readonly recommendedAlternative: OwnerPolicyActionType | "none";
  readonly actionLabelAr: string;
  readonly willDisappearSummaryAr: string;
  readonly willRemainSummaryAr: string;
  readonly previewDigest: string;
  readonly status: string;
  readonly blockers: readonly OwnerTrashBlocker[];
}

export interface OwnerTrashItemView {
  readonly trashId: string;
  readonly moduleKey: OwnerTrashModuleKey;
  readonly moduleLabelAr: string;
  readonly entityKind: OwnerSoftTrashableKind;
  readonly entityLabelAr: string;
  readonly entityId: number;
  readonly entityLabel: string;
  readonly trashedAt: string;
  readonly expiresAt: string;
  readonly restoredAt: string | null;
  readonly reason: string;
  readonly windowStatus: "active" | "expired" | "restored";
  readonly daysRemaining: number;
}

export interface OwnerTrashCandidatesView {
  readonly draftContracts: ReadonlyArray<{
    readonly id: number;
    readonly contractNumber: string;
    readonly title: string;
    readonly status: string;
    readonly staffName: string | null;
  }>;
  readonly staffProfiles: ReadonlyArray<{
    readonly id: number;
    readonly fullName: string;
    readonly jobTitle: string | null;
    readonly status: string;
    readonly hasLinkedAccount: boolean;
  }>;
  readonly patients: ReadonlyArray<{
    readonly id: number;
    readonly patientNumber: string | null;
    readonly fullName: string;
    readonly phone: string | null;
  }>;
  readonly appointments: ReadonlyArray<{
    readonly id: number;
    readonly patientId: number;
    readonly patientName: string;
    readonly scheduledDate: string;
    readonly scheduledTime: string;
    readonly status: string;
  }>;
  readonly visits: ReadonlyArray<{
    readonly id: number;
    readonly patientName: string;
    readonly visitDate: string;
    readonly status: string;
  }>;
  readonly users: ReadonlyArray<{ readonly id: number; readonly username: string; readonly displayName: string }>;
  readonly labOrders: ReadonlyArray<{
    readonly id: number;
    readonly workType: string;
    readonly labName: string | null;
    readonly patientName: string;
    readonly status: string;
  }>;
}

export interface OwnerTrashBinView {
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly liveMutationKinds: readonly string[];
  readonly modules: typeof OWNER_TRASH_MODULES;
  readonly policyCatalog: typeof OWNER_RECORD_POLICY_CATALOG;
  readonly activeItems: readonly OwnerTrashItemView[];
  readonly restoredHistory: readonly OwnerTrashItemView[];
  readonly draftContracts: OwnerTrashCandidatesView["draftContracts"];
  readonly candidates: OwnerTrashCandidatesView;
}

export interface StoredTrashItem {
  trashId: string;
  entityKind: OwnerSoftTrashableKind;
  entityId: number;
  entityLabel: string;
  trashedAt: string;
  expiresAt: string;
  restoredAt: string | null;
  reason: string;
}

const MS_PER_DAY = 86_400_000;
const APPOINTMENT_TRASHABLE_STATUSES = new Set(["booked", "confirmed", "scheduled"]);
const VISIT_TRASHABLE_STATUSES = new Set(["waiting", "arrived"]);

function digestOf(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function versionOf(payload: unknown): string {
  return digestOf(payload).slice(0, 32);
}

async function tableExists(client: DbClient, tableName: string): Promise<boolean> {
  const { rows: [reg] } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS ok",
    [`public.${tableName}`],
  );
  return Boolean(reg?.ok);
}

async function getTableColumns(client: DbClient, tableName: string): Promise<Set<string>> {
  const { rows } = await client.query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [tableName],
  );
  return new Set(rows.map((r) => r.column_name));
}

async function countIfTableAndColumnExist(
  client: DbClient,
  tableName: string,
  columnName: string,
  idValue: number,
): Promise<number> {
  if (!(await tableExists(client, tableName))) return 0;
  const cols = await getTableColumns(client, tableName);
  if (!cols.has(columnName)) return 0;
  const { rows: [row] } = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM ${tableName} WHERE ${columnName} = $1`,
    [idValue],
  );
  return Number(row?.cnt ?? 0);
}

async function readTrashLedger(
  client: DbClient,
  lock: boolean,
  updatedBy = "system",
): Promise<StoredTrashItem[]> {
  if (!(await tableExists(client, "hr_settings"))) return [];
  if (lock) {
    await client.query(
      `INSERT INTO hr_settings(key, value, description, updated_by)
       VALUES ($1, '{"version":1,"items":[]}'::jsonb, $2, $3)
       ON CONFLICT (key) DO NOTHING`,
      [OWNER_HR_TRASH_SETTING_KEY, "30-day reversible owner trash bin", updatedBy],
    );
  }
  const result = await client.query<{ value: { version: number; items: StoredTrashItem[] } }>(
    `SELECT value FROM hr_settings WHERE key = $1 ${lock ? "FOR UPDATE" : ""}`,
    [OWNER_HR_TRASH_SETTING_KEY],
  );
  if (!result.rows.length) return [];
  const ledger = result.rows[0].value;
  if (ledger?.version !== 1 || !Array.isArray(ledger.items)) {
    throw new Error("Invalid owner trash ledger");
  }
  return ledger.items;
}

async function writeTrashLedger(
  client: DbClient,
  items: StoredTrashItem[],
  session: SessionPayload,
): Promise<void> {
  const result = await client.query(
    `UPDATE hr_settings
        SET value = $2::jsonb, updated_at = clock_timestamp(), updated_by = $3
      WHERE key = $1
      RETURNING key`,
    [OWNER_HR_TRASH_SETTING_KEY, JSON.stringify({ version: 1, items }), session.username],
  );
  if (result.rows.length !== 1) {
    throw new Error("Owner trash ledger not persisted");
  }
}

function activeSetFor(items: readonly StoredTrashItem[], kind: OwnerSoftTrashableKind): Set<number> {
  return new Set(
    items
      .filter((i) => i.restoredAt === null && i.entityKind === kind)
      .map((i) => Number(i.entityId)),
  );
}

function enrichTrashItem(item: StoredTrashItem, nowMs: number): OwnerTrashItemView | null {
  if (!isSoftTrashableKind(item.entityKind)) return null;
  const spec = OWNER_RECORD_POLICY_CATALOG[item.entityKind];
  const expiresMs = Date.parse(item.expiresAt);
  const expired = !Number.isFinite(expiresMs) || expiresMs <= nowMs;
  const windowStatus = item.restoredAt ? "restored" : expired ? "expired" : "active";
  const daysRemaining =
    windowStatus === "active" ? Math.max(0, Math.ceil((expiresMs - nowMs) / MS_PER_DAY)) : 0;

  return {
    trashId: item.trashId,
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: item.entityKind,
    entityLabelAr: spec.entityLabelAr,
    entityId: Number(item.entityId),
    entityLabel: item.entityLabel,
    trashedAt: item.trashedAt,
    expiresAt: item.expiresAt,
    restoredAt: item.restoredAt,
    reason: item.reason,
    windowStatus,
    daysRemaining,
  };
}

export async function loadOwnerTrashBinView(
  client: DbClient,
  now = new Date(),
): Promise<OwnerTrashBinView> {
  const ledgerItems = await readTrashLedger(client, false);
  const nowMs = now.getTime();
  const views = ledgerItems
    .slice()
    .reverse()
    .map((item) => enrichTrashItem(item, nowMs))
    .filter((v): v is OwnerTrashItemView => v !== null);

  const activeContracts = activeSetFor(ledgerItems, "hr_contract");
  const activeStaff = activeSetFor(ledgerItems, "hr_staff");
  const activePatients = activeSetFor(ledgerItems, "patient");
  const activeAppointments = activeSetFor(ledgerItems, "appointment");
  const activeVisits = activeSetFor(ledgerItems, "visit");
  const activeLabOrders = activeSetFor(ledgerItems, "lab_order");
  const activeUsers = activeSetFor(ledgerItems, "user");

  const hasPatientsTable = await tableExists(client, "patients");
  const hasStaffTable = await tableExists(client, "hr_staff");

  let draftContracts: Array<{
    id: number;
    contractNumber: string;
    title: string;
    status: string;
    staffName: string | null;
  }> = [];
  if (await tableExists(client, "hr_contracts")) {
    const { rows } = await client.query<{
      id: number;
      contract_number: string;
      title: string;
      status: string;
      staff_name: string | null;
    }>(
      hasStaffTable
        ? `SELECT c.id, c.contract_number, c.title, c.status, s.full_name AS staff_name
             FROM hr_contracts c
             LEFT JOIN hr_staff s ON s.id = c.staff_id
            WHERE c.status IN ('draft', 'under_review')
              AND c.approved_at IS NULL
              AND c.signed_at IS NULL
            ORDER BY c.id DESC
            LIMIT 50`
        : `SELECT id, contract_number, title, status, NULL::text AS staff_name
             FROM hr_contracts
            WHERE status IN ('draft', 'under_review')
              AND approved_at IS NULL
              AND signed_at IS NULL
            ORDER BY id DESC
            LIMIT 50`,
    );
    draftContracts = rows
      .filter((row) => !activeContracts.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        contractNumber: row.contract_number,
        title: row.title,
        status: row.status,
        staffName: row.staff_name,
      }));
  }

  let staffProfiles: Array<{
    id: number;
    fullName: string;
    jobTitle: string | null;
    status: string;
    hasLinkedAccount: boolean;
  }> = [];
  if (hasStaffTable) {
    const cols = await getTableColumns(client, "hr_staff");
    const jobCol = cols.has("job_title") ? "job_title" : "NULL::text AS job_title";
    const statusCol = cols.has("work_status") ? "work_status" : "'active'::text AS work_status";
    const linkedCol = cols.has("user_id") ? "(user_id IS NOT NULL) AS has_linked_account" : "false AS has_linked_account";
    const whereUser = cols.has("user_id") ? "WHERE user_id IS NULL" : "";
    const { rows } = await client.query<{
      id: number;
      full_name: string;
      job_title: string | null;
      work_status: string;
      has_linked_account: boolean;
    }>(
      `SELECT id, full_name, ${jobCol}, ${statusCol}, ${linkedCol}
         FROM hr_staff
        ${whereUser}
        ORDER BY id DESC
        LIMIT 50`,
    );
    staffProfiles = rows
      .filter((row) => !activeStaff.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        fullName: row.full_name,
        jobTitle: row.job_title,
        status: row.work_status,
        hasLinkedAccount: Boolean(row.has_linked_account),
      }));
  }

  let patients: Array<{
    id: number;
    patientNumber: string | null;
    fullName: string;
    phone: string | null;
  }> = [];
  if (hasPatientsTable) {
    const cols = await getTableColumns(client, "patients");
    const phoneCol = cols.has("phone") ? "phone" : "NULL::text AS phone";
    const { rows } = await client.query<{
      id: number;
      patient_number: string | null;
      full_name: string;
      phone: string | null;
    }>(
      `SELECT id, patient_number, full_name, ${phoneCol}
         FROM patients
        ORDER BY id DESC
        LIMIT 50`,
    );
    patients = rows
      .filter((row) => !activePatients.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        patientNumber: row.patient_number ?? `#${row.id}`,
        fullName: row.full_name,
        phone: row.phone,
      }));
  }

  let appointments: Array<{
    id: number;
    patientId: number;
    patientName: string;
    scheduledDate: string;
    scheduledTime: string;
    status: string;
  }> = [];
  if (await tableExists(client, "appointments")) {
    const cols = await getTableColumns(client, "appointments");
    const arrivedClause = cols.has("arrived_at") ? "AND a.arrived_at IS NULL" : "";
    const { rows } = await client.query<{
      id: number;
      patient_id: number;
      patient_name: string | null;
      scheduled_date: string;
      scheduled_time: string;
      status: string;
    }>(
      hasPatientsTable
        ? `SELECT a.id, a.patient_id, p.full_name AS patient_name,
                  a.scheduled_date::text AS scheduled_date, a.scheduled_time::text AS scheduled_time, a.status
             FROM appointments a
             LEFT JOIN patients p ON p.id = a.patient_id
            WHERE a.status IN ('booked', 'confirmed', 'scheduled')
              ${arrivedClause}
            ORDER BY a.id DESC
            LIMIT 50`
        : `SELECT a.id, a.patient_id, NULL::text AS patient_name,
                  a.scheduled_date::text AS scheduled_date, a.scheduled_time::text AS scheduled_time, a.status
             FROM appointments a
            WHERE a.status IN ('booked', 'confirmed', 'scheduled')
              ${arrivedClause}
            ORDER BY a.id DESC
            LIMIT 50`,
    );
    appointments = rows
      .filter((row) => !activeAppointments.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        patientId: Number(row.patient_id),
        patientName: row.patient_name ?? `#${row.patient_id}`,
        scheduledDate: row.scheduled_date,
        scheduledTime: String(row.scheduled_time).slice(0, 5),
        status: row.status,
      }));
  }

  let visits: Array<{ id: number; patientName: string; visitDate: string; status: string }> = [];
  if (await tableExists(client, "visits")) {
    const cols = await getTableColumns(client, "visits");
    const signedClause = cols.has("signed_at") ? "AND signed_at IS NULL" : "";
    const invClause = cols.has("invoice_id") ? "AND invoice_id IS NULL" : "";
    const dateCol = cols.has("arrived_at")
      ? "COALESCE(arrived_at::date::text, '') AS visit_date"
      : "''::text AS visit_date";
    const { rows } = await client.query<{
      id: number;
      patient_name: string;
      visit_date: string;
      status: string;
    }>(
      `SELECT id, patient_name, ${dateCol}, status
         FROM visits
        WHERE status IN ('waiting', 'arrived')
          ${signedClause}
          ${invClause}
        ORDER BY id DESC
        LIMIT 50`,
    );
    visits = rows
      .filter((row) => !activeVisits.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        patientName: row.patient_name,
        visitDate: row.visit_date,
        status: row.status,
      }));
  }

  let labOrders: Array<{
    id: number;
    workType: string;
    labName: string | null;
    patientName: string;
    status: string;
  }> = [];
  if (await tableExists(client, "lab_orders")) {
    const cols = await getTableColumns(client, "lab_orders");
    const labNameCol = cols.has("lab_name") ? "l.lab_name" : "NULL::text AS lab_name";
    const { rows } = await client.query<{
      id: number;
      work_type: string;
      lab_name: string | null;
      patient_name: string | null;
      status: string;
    }>(
      hasPatientsTable
        ? `SELECT l.id, l.work_type, ${labNameCol}, p.full_name AS patient_name, l.status
             FROM lab_orders l
             LEFT JOIN patients p ON p.id = l.patient_id
            WHERE l.status = 'needed'
            ORDER BY l.id DESC
            LIMIT 50`
        : `SELECT l.id, l.work_type, ${labNameCol}, NULL::text AS patient_name, l.status
             FROM lab_orders l
            WHERE l.status = 'needed'
            ORDER BY l.id DESC
            LIMIT 50`,
    );
    labOrders = rows
      .filter((row) => !activeLabOrders.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        workType: row.work_type,
        labName: row.lab_name,
        patientName: row.patient_name ?? "",
        status: row.status,
      }));
  }

  const users = (await client.query<{id: number; username: string; display_name: string}>(
    "SELECT id, username, display_name FROM users WHERE NOT is_active AND role <> 'admin' AND NOT (id = ANY($1::int[])) ORDER BY id DESC LIMIT 50",
    [[...activeUsers]],
  )).rows.map(row => ({
    id: Number(row.id), username: row.username, displayName: row.display_name,
  }));

  return {
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    liveMutationKinds: [...OWNER_TRASH_LIVE_MUTATION_KINDS],
    modules: OWNER_TRASH_MODULES,
    policyCatalog: OWNER_RECORD_POLICY_CATALOG,
    activeItems: views.filter((item) => item.restoredAt === null),
    restoredHistory: views.filter((item) => item.restoredAt !== null),
    draftContracts,
    candidates: {
      draftContracts,
      staffProfiles,
      patients,
      appointments,
      visits,
      labOrders,
      users,
    },
  };
}

/**
 * A user is hidden only, never deleted. Only a disabled non-admin that has
 * never been linked/used is eligible; restoration keeps disabled status.
 * Lock the row during the actual mutation and recompute the entire preview.
 */
async function evaluateUserImpact(client: DbClient, entityId: number,
  ledger: readonly StoredTrashItem[], ownerUserId: number | null,
  lockRows: boolean): Promise<OwnerTrashImpactPreview> {
  const cols = await getTableColumns(client, "users");
  const party = cols.has("party_id") ? "party_id" : "NULL::integer AS party_id";
  const { rows: [user] } = await client.query<{
    id: number; username: string; display_name: string; role: string;
    is_active: boolean; party_id: number | null; row_revision: string;
  }>(`SELECT id, username, display_name, role, is_active, ${party}, xmin::text AS row_revision
       FROM users WHERE id=$1 ${lockRows ? "FOR UPDATE" : ""}`, [entityId]);
  if (!user) throw new OwnerHrContractTrashError("user_not_found", 404, "حساب المستخدم المطلوب غير موجود.");
  const blockers: OwnerTrashBlocker[] = [];
  if (ownerUserId === entityId) blockers.push({ code: "owner_account_protected", message: "حساب المالك المحمي مصون ولا يجوز حذفه أو تعطيله." });
  if (user.role === "admin") blockers.push({ code: "admin_account_protected", message: "الحساب الإداري محمي؛ استخدم التعطيل الموثق من /settings/users." });
  if (user.is_active) blockers.push({ code: "user_active", message: "عطّل الحساب من /settings/users أولاً، ثم أعد المعاينة." });
  if (activeSetFor(ledger, "user").has(entityId)) blockers.push({ code: "already_in_trash", message: "الحساب موجود في سلة المالك." });
  if (user.party_id !== null) blockers.push({ code: "user_has_clinician_party", message: "الحساب مرتبط بجهة قائمة؛ احفظ الارتباط والتاريخ واستخدم تعطيل الدخول." });
  let linked = 0;
  let actorHistory = 0;
  if (blockers.length === 0) {
    // Explicitly count references, not patient contents. Foreign-key names come
    // from the trusted PostgreSQL catalog and are accepted only as identifiers.
    const { rows: refs } = await client.query<{table_name: string; column_name: string}>(`
      SELECT DISTINCT c.relname AS table_name, a.attname AS column_name
        FROM pg_catalog.pg_constraint fk
        JOIN pg_catalog.pg_class c ON c.oid=fk.conrelid
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=fk.conkey[1]
       WHERE fk.contype='f' AND n.nspname='public'
         AND fk.confrelid='public.users'::regclass
         AND cardinality(fk.conkey)=1 AND cardinality(fk.confkey)=1
         AND fk.confkey[1]=(SELECT attnum FROM pg_catalog.pg_attribute
           WHERE attrelid='public.users'::regclass AND attname='id')
       ORDER BY c.relname,a.attname`);
    for (const ref of refs) {
      if (!/^[a-z_][a-z0-9_]*$/.test(ref.table_name) || !/^[a-z_][a-z0-9_]*$/.test(ref.column_name))
        throw new Error("Unexpected user reference identifier");
      const {rows:[found]}=await client.query<{linked:boolean}>(
        `SELECT EXISTS(SELECT 1 FROM public."${ref.table_name}" WHERE "${ref.column_name}"=$1) AS linked`, [entityId]);
      if (found?.linked) linked++;
    }
    // Historical installations may have links without foreign keys.
    linked += await countIfTableAndColumnExist(client, "hr_staff", "user_id", entityId);
    linked += await countIfTableAndColumnExist(client, "hr_staff_account_links", "user_id", entityId);
    // A previously unlinked account still owns immutable HR attribution.
    const staffHistoryCols = await getTableColumns(client, "hr_staff_changes");
    if (["field", "old_value", "new_value"].every((col) => staffHistoryCols.has(col))) {
      const { rows: [pastLink] } = await client.query<{ linked: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM hr_staff_changes WHERE field='user_id' AND (old_value=$1 OR new_value=$1)) AS linked",
        [String(entityId)],
      );
      if (pastLink?.linked) linked++;
    }
    // Doctor link/unlink audit events are about the subject, not necessarily
    // performed by it. A record of the prior link must block archive as well.
    const auditCols = await getTableColumns(client, "audit_log");
    if (["entity", "entity_id", "action", "details"].every((col) => auditCols.has(col))) {
      const { rows: [pastDoctorLink] } = await client.query<{ linked: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM audit_log WHERE entity='user' AND entity_id::text=$1
          AND (action='owner_identity.clinician_link' OR
            (action='user.update' AND details::jsonb ? 'الربط'))) AS linked`, [String(entityId)]);
      if (pastDoctorLink?.linked) linked++;
    }
    // Old records may persist the login as text instead of a user foreign key
    // (notably prescriptions.created_by with no doctor_party_id).
    const {rows: textRefs} = await client.query<{table_name:string; column_name:string}>(`
      SELECT c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_catalog, table_schema, table_name)
      WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
        AND c.data_type IN ('text','character varying','character')
        AND (c.column_name IN ('actor','actor_username','owner_username','actor_id','actor_name','actor_display_name','target_username','user_username')
          OR (c.column_name='username' AND c.table_name<>'users')
          OR c.column_name ~ '_by$' OR c.column_name ~ '_by_(name|label)$')
      ORDER BY c.table_name,c.column_name`);
    for (const ref of textRefs) {
      if (!/^[a-z_][a-z0-9_]*$/.test(ref.table_name) || !/^[a-z_][a-z0-9_]*$/.test(ref.column_name))
        throw new Error("Unexpected historical user reference identifier");
      const {rows:[found]}=await client.query<{linked:boolean}>(
        `SELECT EXISTS(SELECT 1 FROM public."${ref.table_name}" WHERE lower("${ref.column_name}") IN (lower($1),lower($2),lower($3))) AS linked`,
        [user.username, `user:${entityId}`, user.display_name]);
      if(found?.linked){actorHistory=1;break;}
    }
    if (linked > 0 || actorHistory > 0) blockers.push({code:"user_has_history",message:"للحساب روابط أو أحداث موثقة؛ يبقى معطلاً مع حفظ التاريخ بدلاً من نقله للسلة."});
  }
  const state={entityId,username:user.username,displayName:user.display_name,role:user.role,active:user.is_active,partyId:user.party_id,rowRevision:user.row_revision,linked,actorHistory,blockers:blockers.map(b=>b.code)};
  const eligible=blockers.length===0;
  return {
    moduleKey:"settings", moduleLabelAr:ownerTrashModuleLabel("settings"), entityKind:"user",
    entityLabelAr:OWNER_RECORD_POLICY_CATALOG.user.entityLabelAr, entityId,
    entityLabel:`${user.display_name} (@${user.username})`,eligible,liveMutationEnabled:true,
    readOnly:!eligible,retentionDays:OWNER_HR_TRASH_RETENTION_DAYS,autoPurge:false,
    version:versionOf(state),recommendedAlternative:eligible?"trash":"archive_deactivate",
    actionLabelAr:eligible?"نقل الحساب المعطّل إلى السلة (30 يومًا)":"تعطيل / تعليق الحساب عبر /settings/users",
    willDisappearSummaryAr:eligible?"سيختفي الحساب من قائمة المستخدمين ويبقى دخوله معطّلاً؛ لا يوجد حذف تلقائي بعد انتهاء مهلة الاستعادة.":"لن يُنقل الحساب؛ يمكن إيقاف دخوله دون محو التاريخ.",
    willRemainSummaryAr:"يبقى صف الحساب ومعرّفه واسم الدخول وسجل التدقيق محفوظًا؛ الاستعادة لا تفعّل الدخول.",
    previewDigest:digestOf(state),status:user.is_active?"active":"inactive",blockers,
  };
}

async function evaluateHrStaffImpact(
  client: DbClient,
  entityId: number,
  ledgerItems: readonly StoredTrashItem[],
  ownerUserId: number | null,
  lockRows: boolean,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG.hr_staff;
  if (!(await tableExists(client, "hr_staff"))) {
    throw new OwnerHrContractTrashError("staff_not_found", 404, "ملف الموظف المطلوب غير موجود.");
  }
  const cols = await getTableColumns(client, "hr_staff");
  const jobCol = cols.has("job_title") ? "job_title" : "NULL::text AS job_title";
  const statusCol = cols.has("work_status") ? "work_status" : "'active'::text AS work_status";
  const userCol = cols.has("user_id") ? "user_id" : "NULL::int AS user_id";
  const updatedCol = cols.has("updated_at") ? "updated_at::text AS updated_at" : "NULL::text AS updated_at";
  const lockSql = lockRows ? "FOR UPDATE" : "";

  const { rows: [staff] } = await client.query<{
    id: number;
    full_name: string;
    job_title: string | null;
    work_status: string;
    user_id: number | null;
    updated_at: string | null;
  }>(
    `SELECT id, full_name, ${jobCol}, ${statusCol}, ${userCol}, ${updatedCol}
       FROM hr_staff
      WHERE id = $1
      ${lockSql}`,
    [entityId],
  );
  if (!staff) {
    throw new OwnerHrContractTrashError("staff_not_found", 404, "ملف الموظف المطلوب غير موجود.");
  }

  const activeStaffTrash = activeSetFor(ledgerItems, "hr_staff");
  const activeContractTrash = activeSetFor(ledgerItems, "hr_contract");
  const blockers: OwnerTrashBlocker[] = [];

  if (activeStaffTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "ملف الموظف هذا موجود بالفعل في سلة محذوفات المالك.",
    });
  }

  const linkedUserIds: number[] = [];
  if (staff.user_id !== null) linkedUserIds.push(Number(staff.user_id));
  if (await tableExists(client, "hr_staff_account_links")) {
    const { rows } = await client.query<{ user_id: number }>(
      "SELECT user_id FROM hr_staff_account_links WHERE staff_id = $1 AND closed_at IS NULL",
      [entityId],
    );
    for (const r of rows) {
      if (!linkedUserIds.includes(Number(r.user_id))) linkedUserIds.push(Number(r.user_id));
    }
  }

  if (ownerUserId !== null && linkedUserIds.includes(ownerUserId)) {
    blockers.push({
      code: "protected_owner_immutable",
      message: "ملف المالك المحمي مصون ولا يجوز نقله إلى سلة المحذوفات.",
    });
  } else if (linkedUserIds.length > 0) {
    blockers.push({
      code: "staff_has_linked_account",
      message:
        "ملف الموظف مرتبط بحساب دخول قائم؛ استخدم «إنهاء الخدمة» أو «تعليق الدخول الأمني» لحفظ سجل الهوية والتدقيق.",
    });
  }

  let nonTrashedContractsCount = 0;
  if (await tableExists(client, "hr_contracts")) {
    const cCols = await getTableColumns(client, "hr_contracts");
    const attCol = cCols.has("attachment_refs") ? "attachment_refs" : "'[]'::jsonb AS attachment_refs";
    const { rows: contracts } = await client.query<{
      id: number;
      status: string;
      approved_at: unknown;
      signed_at: unknown;
      attachment_refs: unknown;
    }>(
      `SELECT id, status, approved_at, signed_at, ${attCol}
         FROM hr_contracts
        WHERE staff_id = $1
        ORDER BY id ASC`,
      [entityId],
    );
    const nonTrashed = contracts.filter((c) => !activeContractTrash.has(Number(c.id)));
    nonTrashedContractsCount = nonTrashed.length;
    const protectedContracts = nonTrashed.filter(
      (c) =>
        (c.status !== "draft" && c.status !== "under_review") ||
        c.approved_at !== null ||
        c.signed_at !== null ||
        (Array.isArray(c.attachment_refs) && c.attachment_refs.length > 0),
    );
    if (protectedContracts.length > 0) {
      blockers.push({
        code: "staff_has_approved_contracts",
        message:
          "يملك هذا الموظف عقودًا معتمدة أو موقّعة أو ذات مرفقات؛ لا يُنقل إلى السلة بل يُنهى تعاقده أو يُؤرشف.",
      });
    } else if (nonTrashed.length > 0) {
      blockers.push({
        code: "staff_has_active_contracts",
        message:
          "يملك هذا الموظف مسودات عقود غير منقولة؛ انقل مسودات العقود إلى السلة أولًا قبل نقل ملف الموظف.",
      });
    }
  }

  const payrollCnt = await countIfTableAndColumnExist(client, "hr_payroll_items", "staff_id", entityId);
  if (payrollCnt > 0) {
    blockers.push({
      code: "staff_has_payroll_history",
      message: "يملك هذا الموظف بنود رواتب مسجّلة؛ يُمنع نقله إلى سلة المحذوفات حفاظًا على الدفاتر المالية.",
    });
  }

  const attendanceCnt = await countIfTableAndColumnExist(client, "hr_attendance_records", "staff_id", entityId);
  const leaveCnt = await countIfTableAndColumnExist(client, "hr_leave_requests", "staff_id", entityId);
  if (attendanceCnt > 0 || leaveCnt > 0) {
    blockers.push({
      code: "staff_has_workforce_records",
      message: "يملك هذا الموظف سجلات حضور أو إجازات مسجّلة؛ استخدم إنهاء الخدمة بدل سلة المحذوفات.",
    });
  }

  const taskCnt = await countIfTableAndColumnExist(client, "hr_tasks", "assignee_staff_id", entityId);
  if (taskCnt > 0) {
    blockers.push({
      code: "staff_has_tasks",
      message: "يملك هذا الموظف مهام مسندة إليه؛ استخدم إنهاء الخدمة أو إعادة الإسناد بدل السلة.",
    });
  }

  let linkedPartyRefs = 0;
  if (await tableExists(client, "hr_staff_party_links")) {
    const { rows: [pl] } = await client.query<{ party_id: number }>(
      "SELECT party_id FROM hr_staff_party_links WHERE staff_id = $1 AND closed_at IS NULL LIMIT 1",
      [entityId],
    );
    if (pl) {
      const partyId = Number(pl.party_id);
      linkedPartyRefs += await countIfTableAndColumnExist(client, "payables", "party_id", partyId);
      linkedPartyRefs += await countIfTableAndColumnExist(client, "appointments", "doctor_id", partyId);
      linkedPartyRefs += await countIfTableAndColumnExist(client, "visits", "doctor_id", partyId);
      if (linkedPartyRefs > 0) {
        blockers.push({
          code: "staff_party_has_financial_or_clinical_records",
          message:
            "الجهة المرتبطة بهذا الملف تملك معاملات مالية أو سريرية؛ لا يُسمح بنقله إلى السلة.",
        });
      }
    }
  }

  const eligible = blockers.length === 0;
  const isProtected = blockers.some((b) => b.code === "protected_owner_immutable");
  const digestState = {
    entityKind: "hr_staff",
    entityId,
    fullName: staff.full_name,
    workStatus: staff.work_status,
    linkedUserIds,
    nonTrashedContractsCount,
    payrollCnt,
    attendanceCnt,
    leaveCnt,
    taskCnt,
    linkedPartyRefs,
    updatedAt: staff.updated_at,
    blockers: blockers.map((b) => b.code),
  };
  const previewDigest = digestOf(digestState);

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "hr_staff",
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: `${staff.full_name}${staff.job_title ? ` (${staff.job_title})` : ""}`,
    eligible,
    liveMutationEnabled: true,
    readOnly: !eligible,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: versionOf(digestState),
    recommendedAlternative: eligible
      ? "trash"
      : isProtected
        ? "protected_immutable"
        : "archive_or_terminate",
    actionLabelAr: eligible
      ? "نقل ملف الموظف إلى السلة (30 يومًا)"
      : isProtected
        ? "ملف المالك المحمي مصون"
        : "إنهاء الخدمة أو تعليق الدخول",
    willDisappearSummaryAr: eligible
      ? "سيختفي ملف الموظف من قوائم ودليل الموارد البشرية النشطة مع إمكانية استعادته بالمعرّف الأصلي خلال 30 يومًا."
      : "لا يُنقل الملف إلى السلة لوجود حساب دخول أو عقود أو تاريخ تشغيلي/مالي؛ يُدار عبر إنهاء الخدمة أو الأرشفة.",
    willRemainSummaryAr:
      "يبقى الصف محفوظًا في القاعدة دون حذف نهائي ويبقى سجل التدقيق التاريخي كاملًا.",
    previewDigest,
    status: eligible ? "clean_eligible" : staff.work_status,
    blockers,
  };
}

async function evaluatePatientImpact(
  client: DbClient,
  entityId: number,
  ledgerItems: readonly StoredTrashItem[],
  lockRows: boolean,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG.patient;
  if (!(await tableExists(client, "patients"))) {
    throw new OwnerHrContractTrashError("patient_not_found", 404, "ملف المريض المطلوب غير موجود.");
  }
  const cols = await getTableColumns(client, "patients");
  const phoneCol = cols.has("phone") ? "phone" : "NULL::text AS phone";
  const numCol = cols.has("patient_number") ? "patient_number" : "NULL::text AS patient_number";
  const lockSql = lockRows ? "FOR UPDATE" : "";

  const { rows: [patient] } = await client.query<{
    id: number;
    patient_number: string | null;
    full_name: string;
    phone: string | null;
  }>(
    `SELECT id, ${numCol}, full_name, ${phoneCol}
       FROM patients
      WHERE id = $1
      ${lockSql}`,
    [entityId],
  );
  if (!patient) {
    throw new OwnerHrContractTrashError("patient_not_found", 404, "ملف المريض المطلوب غير موجود.");
  }

  const activePatientTrash = activeSetFor(ledgerItems, "patient");
  const blockers: OwnerTrashBlocker[] = [];
  if (activePatientTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "ملف المريض موجود بالفعل في سلة محذوفات المالك.",
    });
  }

  const financialTables: ReadonlyArray<readonly [string, string]> = [
    ["invoices", "patient_id"],
    ["payments", "patient_id"],
    ["patient_opening_balances", "patient_id"],
    ["legacy_treatments", "patient_id"],
    ["legacy_treatment_agreements", "patient_id"],
    ["inventory_movements", "patient_id"],
  ];
  const clinicalTables: ReadonlyArray<readonly [string, string]> = [
    ["visits", "patient_id"],
    ["appointments", "patient_id"],
    ["treatment_plans", "patient_id"],
    ["patient_documents", "patient_id"],
    ["ortho_cases", "patient_id"],
    ["ceph_analyses", "patient_id"],
    ["prescriptions", "patient_id"],
    ["lab_orders", "patient_id"],
    ["patient_referrals", "patient_id"],
    ["clinical_cases", "patient_id"],
    ["patient_medical_history", "patient_id"],
    ["endo_treatments", "patient_id"],
  ];

  let financialRefs = 0;
  for (const [tbl, col] of financialTables) {
    financialRefs += await countIfTableAndColumnExist(client, tbl, col, entityId);
  }
  let clinicalRefs = 0;
  for (const [tbl, col] of clinicalTables) {
    clinicalRefs += await countIfTableAndColumnExist(client, tbl, col, entityId);
  }

  if (financialRefs > 0) {
    blockers.push({
      code: "patient_has_financial_history",
      message: "يملك ملف المريض فواتير أو دفعات أو أرصدة مالية؛ يُمنع نقله إلى سلة المحذوفات نهائيًا.",
    });
  }
  if (clinicalRefs > 0) {
    blockers.push({
      code: "patient_has_clinical_history",
      message:
        "يملك ملف المريض زيارات أو مواعيد أو مستندات أو تقويم/مختبر أو إحالات/حالات؛ لا يُنقل إلى السلة.",
    });
  }

  const eligible = blockers.length === 0;
  const alt: OwnerPolicyActionType = eligible
    ? "trash"
    : financialRefs === 0
      ? "merge_duplicate"
      : "protected_immutable";
  const patientNumber = patient.patient_number ?? `#${entityId}`;
  const digestState = {
    entityKind: "patient",
    entityId,
    patientNumber,
    fullName: patient.full_name,
    phone: patient.phone,
    financialRefs,
    clinicalRefs,
    blockers: blockers.map((b) => b.code),
  };

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "patient",
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: `${patient.full_name} (${patientNumber})`,
    eligible,
    liveMutationEnabled: true,
    readOnly: !eligible,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: versionOf(digestState),
    recommendedAlternative: alt,
    actionLabelAr: eligible
      ? "نقل ملف المريض الفارغ إلى السلة (30 يومًا)"
      : financialRefs === 0
        ? "دمج في ملف آخر أو الإبقاء عليه"
        : "ملف محمي بسجل مالي وسريري",
    willDisappearSummaryAr: eligible
      ? "سيختفي الملف من دليل المرضى والبحث النشط مع احتفاظه برقمه ومعرّفه دون إعادة استخدام رقم الملف إطلاقًا."
      : "سيبقى الملف ظاهرًا ومحميًا لأن له سجلًا ماليًا أو سريريًا.",
    willRemainSummaryAr:
      "يبقى الصف ورقم الملف محجوزين في القاعدة ولا يُمنح الرقم لأي مريض آخر، ويبقى سجل التدقيق محفوظًا.",
    previewDigest: digestOf(digestState),
    status: eligible ? "empty_unlinked" : "linked_history",
    blockers,
  };
}

async function evaluateAppointmentImpact(
  client: DbClient,
  entityId: number,
  ledgerItems: readonly StoredTrashItem[],
  lockRows: boolean,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG.appointment;
  if (!(await tableExists(client, "appointments"))) {
    throw new OwnerHrContractTrashError("appointment_not_found", 404, "الموعد المطلوب غير موجود.");
  }
  const cols = await getTableColumns(client, "appointments");
  const hasPatients = await tableExists(client, "patients");
  const arrivedCol = cols.has("arrived_at") ? "a.arrived_at::text AS arrived_at" : "NULL::text AS arrived_at";
  const doctorCol = cols.has("doctor_id") ? "a.doctor_id" : "NULL::int AS doctor_id";
  const lockSql = lockRows ? "FOR UPDATE OF a" : "";

  const { rows: [appt] } = await client.query<{
    id: number;
    patient_id: number;
    doctor_id: number | null;
    scheduled_date: string;
    scheduled_time: string;
    status: string;
    arrived_at: string | null;
    patient_name: string | null;
  }>(
    hasPatients
      ? `SELECT a.id, a.patient_id, ${doctorCol}, a.scheduled_date::text AS scheduled_date,
                a.scheduled_time::text AS scheduled_time, a.status, ${arrivedCol}, p.full_name AS patient_name
           FROM appointments a
           LEFT JOIN patients p ON p.id = a.patient_id
          WHERE a.id = $1
          ${lockSql}`
      : `SELECT a.id, a.patient_id, ${doctorCol}, a.scheduled_date::text AS scheduled_date,
                a.scheduled_time::text AS scheduled_time, a.status, ${arrivedCol}, NULL::text AS patient_name
           FROM appointments a
          WHERE a.id = $1
          ${lockSql}`,
    [entityId],
  );
  if (!appt) {
    throw new OwnerHrContractTrashError("appointment_not_found", 404, "الموعد المطلوب غير موجود.");
  }

  const activeApptTrash = activeSetFor(ledgerItems, "appointment");
  const blockers: OwnerTrashBlocker[] = [];
  if (activeApptTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "هذا الموعد موجود بالفعل في سلة محذوفات المالك.",
    });
  }

  const visitCount = await countIfTableAndColumnExist(client, "visits", "appointment_id", entityId);
  if (appt.arrived_at !== null || visitCount > 0) {
    blockers.push({
      code: "appointment_already_arrived",
      message: "تم تسجيل وصول هذا الموعد أو ربطه بزيارة فعلية؛ استخدم إلغاء الحالة بدل النقل للسلة.",
    });
  } else if (!APPOINTMENT_TRASHABLE_STATUSES.has(appt.status)) {
    blockers.push({
      code: "appointment_non_booked_status",
      message: `حالة الموعد الحالية (${appt.status}) ليست حجزًا قائمًا؛ الحالات التاريخية لا تدخل السلة.`,
    });
  }

  const eligible = blockers.length === 0;
  const timeShort = String(appt.scheduled_time).slice(0, 5);
  const digestState = {
    entityKind: "appointment",
    entityId,
    status: appt.status,
    arrivedAt: appt.arrived_at,
    visitCount,
    scheduledDate: appt.scheduled_date,
    scheduledTime: timeShort,
    doctorId: appt.doctor_id,
    blockers: blockers.map((b) => b.code),
  };

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "appointment",
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: `موعد #${entityId}${appt.patient_name ? ` — ${appt.patient_name}` : ""} (${appt.scheduled_date} ${timeShort})`,
    eligible,
    liveMutationEnabled: true,
    readOnly: !eligible,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: versionOf(digestState),
    recommendedAlternative: eligible
      ? "trash"
      : appt.arrived_at !== null || visitCount > 0
        ? "protected_immutable"
        : "cancel_status",
    actionLabelAr: eligible
      ? "نقل الموعد إلى سلة المحذوفات (30 يومًا)"
      : "إلغاء الموعد / سجل حضور محفوظ",
    willDisappearSummaryAr: eligible
      ? "سيختفي الموعد من جدول المواعيد النشط مع التحقق من عدم تعارض الوقت عند استعادته خلال 30 يومًا."
      : "يبقى الموعد ضمن سجل الحضور والحالات التاريخية.",
    willRemainSummaryAr:
      "يبقى ملف المريض وجميع المواعيد الأخرى وسجل حالة المواعيد محفوظين دون حذف نهائي.",
    previewDigest: digestOf(digestState),
    status: appt.status,
    blockers,
  };
}

async function evaluateVisitImpact(
  client: DbClient,
  entityId: number,
  ledgerItems: readonly StoredTrashItem[],
  lockRows: boolean,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG.visit;
  if (!(await tableExists(client, "visits"))) {
    throw new OwnerHrContractTrashError("visit_not_found", 404, "الزيارة المطلوبة غير موجودة.");
  }
  const cols = await getTableColumns(client, "visits");
  const signedCol = cols.has("signed_at") ? "signed_at::text AS signed_at" : "NULL::text AS signed_at";
  const invoiceCol = cols.has("invoice_id") ? "invoice_id" : "NULL::int AS invoice_id";
  const lockSql = lockRows ? "FOR UPDATE" : "";

  const { rows: [visit] } = await client.query<{
    id: number;
    patient_name: string;
    status: string;
    signed_at: string | null;
    invoice_id: number | null;
  }>(
    `SELECT id, patient_name, status, ${signedCol}, ${invoiceCol}
       FROM visits
      WHERE id = $1
      ${lockSql}`,
    [entityId],
  );
  if (!visit) {
    throw new OwnerHrContractTrashError("visit_not_found", 404, "الزيارة المطلوبة غير موجودة.");
  }

  const activeVisitTrash = activeSetFor(ledgerItems, "visit");
  const blockers: OwnerTrashBlocker[] = [];
  if (activeVisitTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "هذه الزيارة موجودة بالفعل في سلة محذوفات المالك.",
    });
  }
  if (visit.signed_at !== null) {
    blockers.push({
      code: "visit_signed",
      message: "الزيارة موقّعة سريريًا ولا يجوز نقلها إلى السلة.",
    });
  }
  const invoiceRefCnt = await countIfTableAndColumnExist(client, "invoices", "visit_id", entityId);
  if (visit.invoice_id !== null || invoiceRefCnt > 0) {
    blockers.push({
      code: "visit_invoiced",
      message: "الزيارة مرتبطة بفاتورة؛ أبطل الفاتورة من المسار المالي عند اللزوم ولا تحذف الزيارة.",
    });
  }
  if (!VISIT_TRASHABLE_STATUSES.has(visit.status)) {
    blockers.push({
      code: "visit_not_waiting",
      message: `الزيارة بحالة (${visit.status})؛ تُنقل فقط زيارة الانتظار الفارغة قبل الدخول السريري.`,
    });
  }

  const procCnt = await countIfTableAndColumnExist(client, "visit_procedures", "visit_id", entityId);
  const rxCnt = await countIfTableAndColumnExist(client, "prescriptions", "visit_id", entityId);
  const labCnt = await countIfTableAndColumnExist(client, "lab_orders", "visit_id", entityId);
  const docCnt = await countIfTableAndColumnExist(client, "patient_documents", "visit_id", entityId);
  const orthoCnt = await countIfTableAndColumnExist(client, "ortho_adjustments", "visit_id", entityId);
  const intentCnt = await countIfTableAndColumnExist(client, "lab_work_intents", "origin_visit_id", entityId);
  const clinicalRefSum = procCnt + rxCnt + labCnt + docCnt + orthoCnt + intentCnt;

  if (clinicalRefSum > 0) {
    blockers.push({
      code: "visit_has_clinical_work",
      message: "تحتوي الزيارة على إجراءات أو وصفات أو مستندات أو أعمال مختبر؛ محمية من السلة.",
    });
  }

  const eligible = blockers.length === 0;
  const digestState = {
    entityKind: "visit",
    entityId,
    status: visit.status,
    signedAt: visit.signed_at,
    invoiceId: visit.invoice_id,
    invoiceRefCnt,
    clinicalRefSum,
    blockers: blockers.map((b) => b.code),
  };

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "visit",
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: `زيارة #${entityId} — ${visit.patient_name}`,
    eligible,
    liveMutationEnabled: true,
    readOnly: !eligible,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: versionOf(digestState),
    recommendedAlternative: eligible ? "trash" : "protected_immutable",
    actionLabelAr: eligible
      ? "نقل زيارة الانتظار إلى السلة (30 يومًا)"
      : "زيارة سريرية/مفوترة محمية",
    willDisappearSummaryAr: eligible
      ? "ستختفي زيارة الانتظار الفارغة من طابور اليوم مع بقاء ملف المريض."
      : "تبقى الزيارة محفوظة في السجل الطبي والمالي.",
    willRemainSummaryAr: "تبقى ملفات المرضى والفواتير وسجلات المختبر والتدقيق دون تغيير.",
    previewDigest: digestOf(digestState),
    status: visit.status,
    blockers,
  };
}

async function evaluateLabOrderImpact(
  client: DbClient,
  entityId: number,
  ledgerItems: readonly StoredTrashItem[],
  lockRows: boolean,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG.lab_order;
  if (!(await tableExists(client, "lab_orders"))) {
    throw new OwnerHrContractTrashError("lab_order_not_found", 404, "أمر المختبر المطلوب غير موجود.");
  }
  const cols = await getTableColumns(client, "lab_orders");
  const labNameCol = cols.has("lab_name") ? "lab_name" : "''::text AS lab_name";
  const intentCol = cols.has("lab_work_intent_id")
    ? "lab_work_intent_id::text AS lab_work_intent_id"
    : "NULL::text AS lab_work_intent_id";
  const payableCol = cols.has("payable_id") ? "payable_id" : "NULL::int AS payable_id";
  const costCol = cols.has("cost_minor") ? "cost_minor::text AS cost_minor" : "NULL::text AS cost_minor";
  const lockSql = lockRows ? "FOR UPDATE" : "";

  const { rows: [order] } = await client.query<{
    id: number;
    status: string;
    work_type: string;
    lab_name: string;
    lab_work_intent_id: string | null;
    payable_id: number | null;
    cost_minor: string | null;
  }>(
    `SELECT id, status, work_type, ${labNameCol}, ${intentCol}, ${payableCol}, ${costCol}
       FROM lab_orders
      WHERE id = $1
      ${lockSql}`,
    [entityId],
  );
  if (!order) {
    throw new OwnerHrContractTrashError("lab_order_not_found", 404, "أمر المختبر المطلوب غير موجود.");
  }

  const activeLabTrash = activeSetFor(ledgerItems, "lab_order");
  const blockers: OwnerTrashBlocker[] = [];
  if (activeLabTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "أمر المختبر موجود بالفعل في سلة محذوفات المالك.",
    });
  }

  const intentCnt = await countIfTableAndColumnExist(client, "lab_work_intents", "initial_order_id", entityId);
  if (order.lab_work_intent_id !== null || intentCnt > 0) {
    blockers.push({
      code: "lab_order_intent_linked",
      message: "الأمر مرتبط بنية عمل مختبر موحّدة؛ يُدار عبر الإلغاء السريري ولا يُنقل للسلة.",
    });
  }

  const payablesCnt = await countIfTableAndColumnExist(client, "payables", "lab_order_id", entityId);
  let expensesCnt = await countIfTableAndColumnExist(client, "expenses", "lab_order_id", entityId);
  if (
    order.payable_id !== null &&
    (await tableExists(client, "expenses")) &&
    (await getTableColumns(client, "expenses")).has("payable_id")
  ) {
    const { rows: [expRow] } = await client.query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM expenses WHERE payable_id = $1",
      [order.payable_id],
    );
    expensesCnt += Number(expRow?.cnt ?? 0);
  }

  if (order.payable_id !== null || payablesCnt > 0 || expensesCnt > 0 || Number(order.cost_minor ?? 0) > 0) {
    blockers.push({
      code: "lab_order_financial_linked",
      message: "الأمر مرتبط بتكلفة مالية أو التزام معمل أو مصروف؛ استخدم الإلغاء والتسوية المالية.",
    });
  }

  if (order.status !== "needed") {
    blockers.push({
      code: "lab_order_dispatched_or_closed",
      message: `أمر المختبر بحالة (${order.status})؛ تُنقل فقط الطلبات بحالة needed قبل الإرسال والترحيل.`,
    });
  }

  const eligible = blockers.length === 0;
  const digestState = {
    entityKind: "lab_order",
    entityId,
    status: order.status,
    intent: order.lab_work_intent_id,
    intentCnt,
    payableId: order.payable_id,
    payablesCnt,
    expensesCnt,
    costMinor: order.cost_minor,
    blockers: blockers.map((b) => b.code),
  };

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "lab_order",
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: `أمر مختبر #${entityId} — ${order.work_type}${order.lab_name ? ` (${order.lab_name})` : ""}`,
    eligible,
    liveMutationEnabled: true,
    readOnly: !eligible,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: versionOf(digestState),
    recommendedAlternative: eligible
      ? "trash"
      : order.status === "cancelled" || order.status === "delivered"
        ? "protected_immutable"
        : "cancel_status",
    actionLabelAr: eligible
      ? "نقل طلب المختبر غير المرسل إلى السلة (30 يومًا)"
      : "إلغاء الطلب / سجل مخبري محمي",
    willDisappearSummaryAr: eligible
      ? "سيختفي طلب المختبر غير المرسل من قائمة المختبر النشطة مع إمكانية استعادته بنفس المعرّف خلال 30 يومًا."
      : "يبقى أمر المختبر ضمن السجل السريري والمحاسبي للمركز.",
    willRemainSummaryAr: "لا يتأثر رصيد المعمل أو عمولات الأطباء أو ملف المريض.",
    previewDigest: digestOf(digestState),
    status: order.status,
    blockers,
  };
}

async function readBasicEntityLabel(
  client: DbClient,
  entityKind: OwnerRecordEntityKind,
  entityId: number,
): Promise<{ label: string; status: string; found: boolean }> {
  const specs: Partial<Record<OwnerRecordEntityKind, { table: string; sql: string }>> = {
    user: {
      table: "users",
      sql: "SELECT username || ' (' || COALESCE(display_name, username) || ')' AS label, CASE WHEN is_active THEN 'active' ELSE 'inactive' END AS status FROM users WHERE id = $1",
    },
  };

  const querySpec = specs[entityKind];
  if (!querySpec) {
    return {
      label: `${OWNER_RECORD_POLICY_CATALOG[entityKind].entityLabelAr} #${entityId}`,
      status: "policy_classified",
      found: true,
    };
  }
  if (!(await tableExists(client, querySpec.table))) {
    return {
      label: `${OWNER_RECORD_POLICY_CATALOG[entityKind].entityLabelAr} #${entityId}`,
      status: "table_unavailable",
      found: true,
    };
  }
  const { rows } = await client.query<{ label: string; status: string }>(querySpec.sql, [entityId]);
  if (!rows[0]) {
    return {
      label: `${OWNER_RECORD_POLICY_CATALOG[entityKind].entityLabelAr} #${entityId}`,
      status: "not_found",
      found: false,
    };
  }
  return { label: rows[0].label.trim(), status: rows[0].status, found: true };
}

export async function previewOwnerTrashImpact(
  client: DbClient,
  entityKind: OwnerRecordEntityKind,
  entityId: number,
  ownerUserId?: number | null,
): Promise<OwnerTrashImpactPreview> {
  const spec = OWNER_RECORD_POLICY_CATALOG[entityKind];
  const liveMutationEnabled = isLiveSoftTrashEnabledInMini(entityKind);

  if (entityKind === "hr_contract") {
    const preview = await previewOwnerContractTrash(client, entityId);
    const blockers: OwnerTrashBlocker[] = preview.eligible
      ? []
      : [{ code: "contract_not_eligible", message: preview.message ?? "العقد غير قابل للنقل إلى السلة." }];
    return {
      moduleKey: spec.moduleKey,
      moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
      entityKind,
      entityLabelAr: spec.entityLabelAr,
      entityId,
      entityLabel: preview.label,
      eligible: preview.eligible,
      liveMutationEnabled,
      readOnly: !preview.eligible,
      retentionDays: preview.retentionDays,
      autoPurge: false,
      version: preview.version,
      recommendedAlternative: preview.eligible ? "trash" : "archive_or_terminate",
      actionLabelAr: preview.eligible
        ? "نقل مسودة العقد إلى السلة (30 يومًا)"
        : "إنهاء العقد / الأرشفة",
      willDisappearSummaryAr: preview.eligible
        ? "ستختفي المسودة من قوائم العقود النشطة دون حذف نهائي مع إمكانية الاستعادة بنفس رقمها خلال 30 يومًا."
        : "لن يُنقل العقد إلى السلة لأنه معتمد أو موقّع أو مرتبط بمرفقات أو ملاحق.",
      willRemainSummaryAr:
        "يبقى ملف الموظف الأصلي وسجل التدقيق محفوظين دون مسح، ولا يُعاد استخدام رقم العقد.",
      previewDigest: digestOf({
        entityKind,
        entityId,
        version: preview.version,
        eligible: preview.eligible,
        blockers: blockers.map((b) => b.code),
      }),
      status: preview.eligible ? "draft_eligible" : "protected",
      blockers,
    };
  }

  if (entityKind === "hr_staff") {
    const ledgerItems = await readTrashLedger(client, false);
    return evaluateHrStaffImpact(client, entityId, ledgerItems, ownerUserId ?? null, false);
  }

  if (entityKind === "patient") {
    const ledgerItems = await readTrashLedger(client, false);
    return evaluatePatientImpact(client, entityId, ledgerItems, false);
  }

  if (entityKind === "appointment") {
    const ledgerItems = await readTrashLedger(client, false);
    return evaluateAppointmentImpact(client, entityId, ledgerItems, false);
  }

  if (entityKind === "visit") {
    const ledgerItems = await readTrashLedger(client, false);
    return evaluateVisitImpact(client, entityId, ledgerItems, false);
  }

  if (entityKind === "lab_order") {
    const ledgerItems = await readTrashLedger(client, false);
    return evaluateLabOrderImpact(client, entityId, ledgerItems, false);
  }

  if (entityKind === "user") {
    return evaluateUserImpact(client, entityId, await readTrashLedger(client, false), ownerUserId ?? null, false);
  }

  const basic = await readBasicEntityLabel(client, entityKind, entityId);
  if (!basic.found) {
    throw new OwnerHrContractTrashError("record_not_found", 404, "السجل المطلوب غير موجود.");
  }

  const alternative = recommendedAlternativeForProtectedKind(entityKind);
  const blockers: OwnerTrashBlocker[] = [
    {
      code: "protected_by_policy",
      message: spec.policySummaryAr,
    },
  ];

  return {
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind,
    entityLabelAr: spec.entityLabelAr,
    entityId,
    entityLabel: basic.label,
    eligible: false,
    liveMutationEnabled: false,
    readOnly: true,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    version: null,
    recommendedAlternative: alternative,
    actionLabelAr: spec.defaultActionLabelAr,
    willDisappearSummaryAr:
      "لن يختفي هذا السجل عبر السلة؛ الحذف الصلب ممنوع في النظام وتُحفظ البيانات التاريخية كاملة.",
    willRemainSummaryAr: spec.policySummaryAr,
    previewDigest: digestOf({ entityKind, entityId, status: basic.status, alternative }),
    status: basic.status,
    blockers,
  };
}

export async function moveEntityToOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: {
    entityKind: OwnerRecordEntityKind;
    entityId: number;
    version: string;
    reason: string;
  },
  now = new Date(),
): Promise<StoredTrashItem> {
  if (!isLiveSoftTrashEnabledInMini(input.entityKind) || !isSoftTrashableKind(input.entityKind)) {
    throw new OwnerHrContractTrashError(
      "soft_trash_not_enabled",
      409,
      "هذا النوع من السجلات محمي بالسياسة ولا يُنقل إلى سلة المحذوفات؛ استخدم البديل النظامي الموضّح.",
    );
  }

  if (input.entityKind === "hr_contract") {
    return moveOwnerContractTrash(client, session, {
      id: input.entityId,
      version: input.version,
      reason: input.reason,
    }, now);
  }

  const ledgerItems = await readTrashLedger(client, true, session.username);
  let preview: OwnerTrashImpactPreview;
  if (input.entityKind === "user") {
    preview = await evaluateUserImpact(client, input.entityId, ledgerItems, session.userId, true);
  } else if (input.entityKind === "hr_staff") {
    preview = await evaluateHrStaffImpact(client, input.entityId, ledgerItems, session.userId, true);
  } else if (input.entityKind === "patient") {
    preview = await evaluatePatientImpact(client, input.entityId, ledgerItems, true);
  } else if (input.entityKind === "appointment") {
    preview = await evaluateAppointmentImpact(client, input.entityId, ledgerItems, true);
  } else if (input.entityKind === "visit") {
    preview = await evaluateVisitImpact(client, input.entityId, ledgerItems, true);
  } else {
    preview = await evaluateLabOrderImpact(client, input.entityId, ledgerItems, true);
  }

  if (!preview.eligible) {
    const first = preview.blockers[0];
    throw new OwnerHrContractTrashError(
      first?.code ?? "not_eligible",
      409,
      first?.message ?? "هذا السجل غير مؤهل للنقل إلى سلة محذوفات المالك.",
    );
  }

  if (!preview.version || input.version !== preview.version) {
    throw new OwnerHrContractTrashError(
      "stale_preview",
      409,
      "تغيّرت حالة السجل منذ المعاينة. أعد معاينة الأثر قبل النقل إلى السلة.",
    );
  }

  if (input.entityKind === "user") {
    // The checked user row is already locked FOR UPDATE. Advance its MVCC
    // version WITHOUT changing any logical field before the JSON tombstone.
    // A REPEATABLE READ writer with a pre-archive snapshot must serialize-fail
    // rather than reactivate/link the account by observing an older ledger.
    const fenced = await client.query(
      "UPDATE users SET is_active=is_active WHERE id=$1 AND NOT is_active RETURNING id",
      [input.entityId],
    );
    if (fenced.rows.length !== 1) {
      throw new OwnerHrContractTrashError("stale_preview", 409, "تغيّرت حالة الحساب؛ أعد المعاينة.");
    }
  }
  const item: StoredTrashItem = {
    trashId: randomUUID(),
    entityKind: input.entityKind,
    entityId: input.entityId,
    entityLabel: preview.entityLabel,
    reason: input.reason,
    trashedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + OWNER_HR_TRASH_RETENTION_DAYS * MS_PER_DAY).toISOString(),
    restoredAt: null,
  };

  await writeTrashLedger(client, [...ledgerItems, item], session);
  await insertAuditRow(client, {
    action: "settings.update",
    entity: input.entityKind,
    entityId: input.entityId,
    entityLabel: `نقل إلى سلة المالك (30 يومًا) — ${item.entityLabel}`,
    details: {
      ownerTrashOperation: "trash",
      entityKind: input.entityKind,
      trashId: item.trashId,
      reason: input.reason,
      retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
      autoPurge: false,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return item;
}

export async function restoreEntityFromOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: { trashId: string; reason: string },
  now = new Date(),
): Promise<StoredTrashItem> {
  const ledgerItems = await readTrashLedger(client, true, session.username);
  const item = ledgerItems.find((row) => row.trashId === input.trashId);
  if (!item) {
    throw new OwnerHrContractTrashError("trash_not_found", 404, "هذا السجل غير موجود في سلة المحذوفات.");
  }
  if (item.restoredAt !== null) {
    throw new OwnerHrContractTrashError("already_restored", 409, "تمت استعادة هذا السجل من السلة مسبقًا.");
  }

  if (item.entityKind === "hr_contract") {
    return restoreOwnerContractTrash(client, session, input, now);
  }

  const expiresMs = Date.parse(item.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    throw new OwnerHrContractTrashError(
      "restore_window_expired",
      409,
      "انتهت مدة الاستعادة (30 يومًا). السجل محفوظ ولم يُحذف نهائيًا.",
    );
  }

  const tableByKind: Record<Exclude<OwnerSoftTrashableKind, "hr_contract">, string> = {
    hr_staff: "hr_staff",
    patient: "patients",
    appointment: "appointments",
    visit: "visits",
    lab_order: "lab_orders",
    user: "users",
  };
  const targetTable = tableByKind[item.entityKind];
  if (!(await tableExists(client, targetTable))) {
    throw new OwnerHrContractTrashError("record_not_found", 404, "السجل الأصلي غير موجود في قاعدة البيانات.");
  }

  const { rows: [existing] } = await client.query<{ id: number }>(
    `SELECT id FROM ${targetTable} WHERE id = $1 FOR UPDATE`,
    [item.entityId],
  );
  if (!existing) {
    throw new OwnerHrContractTrashError("record_not_found", 404, "السجل الأصلي غير موجود للاستعادة.");
  }

  if (item.entityKind === "user") {
    if (item.entityId === session.userId) {
      throw new OwnerHrContractTrashError("owner_account_protected",409,"حساب المالك محمي.");
    }
    const {rows:[user]}=await client.query<{is_active:boolean;role:string}>(
      "SELECT is_active,role FROM users WHERE id=$1", [item.entityId]);
    if (!user || user.is_active || user.role==="admin")
      throw new OwnerHrContractTrashError("user_restore_conflict",409,"تغيّرت حالة الحساب؛ افحصها قبل الاستعادة.");
  }
  if (item.entityKind === "appointment") {
    const cols = await getTableColumns(client, "appointments");
    const doctorCol = cols.has("doctor_id") ? "doctor_id" : "NULL::int AS doctor_id";
    const { rows: [appt] } = await client.query<{
      patient_id: number;
      doctor_id: number | null;
      scheduled_date: string;
      scheduled_time: string;
    }>(
      `SELECT patient_id, ${doctorCol}, scheduled_date::text AS scheduled_date, scheduled_time::text AS scheduled_time
         FROM appointments
        WHERE id = $1`,
      [item.entityId],
    );
    if (appt) {
      const otherActiveTrashedAppts = new Set(
        ledgerItems
          .filter(
            (r) =>
              r.trashId !== item.trashId &&
              r.restoredAt === null &&
              r.entityKind === "appointment",
          )
          .map((r) => Number(r.entityId)),
      );
      const conflictSql = cols.has("doctor_id")
        ? `SELECT id FROM appointments
            WHERE id <> $1
              AND scheduled_date = $2::date
              AND scheduled_time = $3::time
              AND status IN ('booked', 'confirmed', 'scheduled')
              AND (patient_id = $4 OR ($5::int IS NOT NULL AND doctor_id = $5::int))`
        : `SELECT id FROM appointments
            WHERE id <> $1
              AND scheduled_date = $2::date
              AND scheduled_time = $3::time
              AND status IN ('booked', 'confirmed', 'scheduled')
              AND patient_id = $4`;
      const conflictParams = cols.has("doctor_id")
        ? [item.entityId, appt.scheduled_date, appt.scheduled_time, appt.patient_id, appt.doctor_id]
        : [item.entityId, appt.scheduled_date, appt.scheduled_time, appt.patient_id];
      const { rows: conflicts } = await client.query<{ id: number }>(conflictSql, conflictParams);
      const activeConflicts = conflicts.filter((c) => !otherActiveTrashedAppts.has(Number(c.id)));
      if (activeConflicts.length > 0) {
        throw new OwnerHrContractTrashError(
          "appointment_slot_conflict",
          409,
          "يوجد موعد نشط آخر في نفس التوقيت؛ لا يمكن استعادة الموعد قبل معالجة التعارض.",
        );
      }
    }
  }

  const restored: StoredTrashItem = {
    ...item,
    restoredAt: now.toISOString(),
  };
  await writeTrashLedger(
    client,
    ledgerItems.map((row) => (row.trashId === item.trashId ? restored : row)),
    session,
  );
  await insertAuditRow(client, {
    action: "settings.update",
    entity: item.entityKind,
    entityId: item.entityId,
    entityLabel: `استعادة من سلة المالك — ${item.entityLabel}`,
    details: {
      ownerTrashOperation: "restore",
      entityKind: item.entityKind,
      trashId: item.trashId,
      reason: input.reason,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return restored;
}

export async function moveDraftContractToOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: { entityId: number; version: string; reason: string },
) {
  return moveEntityToOwnerTrash(client, session, {
    entityKind: "hr_contract",
    entityId: input.entityId,
    version: input.version,
    reason: input.reason,
  });
}

export async function restoreDraftContractFromOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: { trashId: string; reason: string },
) {
  return restoreEntityFromOwnerTrash(client, session, input);
}
