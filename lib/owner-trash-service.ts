import { createHash } from "node:crypto";
import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import {
  listOwnerContractTrash,
  moveOwnerContractTrash,
  OwnerHrContractTrashError,
  previewOwnerContractTrash,
  restoreOwnerContractTrash,
} from "./owner-hr-contract-trash";
import { previewOwnerHrStaffTrash } from "./owner-hr-staff-trash-preview";
import { OWNER_HR_TRASH_RETENTION_DAYS } from "./owner-hr-trash-sql";
import {
  isLiveSoftTrashEnabledInMini,
  OWNER_RECORD_POLICY_CATALOG,
  OWNER_TRASH_LIVE_MUTATION_KINDS,
  OWNER_TRASH_MODULES,
  ownerTrashModuleLabel,
  recommendedAlternativeForProtectedKind,
  type OwnerPolicyActionType,
  type OwnerRecordEntityKind,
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
  readonly entityKind: "hr_contract";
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

export interface OwnerTrashBinView {
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly liveMutationKinds: readonly string[];
  readonly modules: typeof OWNER_TRASH_MODULES;
  readonly policyCatalog: typeof OWNER_RECORD_POLICY_CATALOG;
  readonly activeItems: readonly OwnerTrashItemView[];
  readonly restoredHistory: readonly OwnerTrashItemView[];
  readonly draftContracts: ReadonlyArray<{
    readonly id: number;
    readonly contractNumber: string;
    readonly title: string;
    readonly status: string;
  }>;
}

const MS_PER_DAY = 86_400_000;

function digestOf(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function enrichContractItem(
  item: {
    trashId: string;
    entityKind: "hr_contract";
    entityId: number;
    entityLabel: string;
    trashedAt: string;
    expiresAt: string;
    restoredAt: string | null;
    reason: string;
  },
  nowMs: number,
): OwnerTrashItemView {
  const spec = OWNER_RECORD_POLICY_CATALOG.hr_contract;
  const expiresMs = Date.parse(item.expiresAt);
  const expired = !Number.isFinite(expiresMs) || expiresMs <= nowMs;
  const windowStatus = item.restoredAt ? "restored" : expired ? "expired" : "active";
  const daysRemaining =
    windowStatus === "active" ? Math.max(0, Math.ceil((expiresMs - nowMs) / MS_PER_DAY)) : 0;

  return {
    trashId: item.trashId,
    moduleKey: spec.moduleKey,
    moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
    entityKind: "hr_contract",
    entityLabelAr: spec.entityLabelAr,
    entityId: item.entityId,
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
  const ledger = await listOwnerContractTrash(client);
  const nowMs = now.getTime();
  const views = ledger.items.map((item) => enrichContractItem(item, nowMs));
  const activeContractIds = new Set(
    ledger.items.filter((item) => item.restoredAt === null).map((item) => item.entityId),
  );

  let draftContracts: Array<{ id: number; contractNumber: string; title: string; status: string }> = [];
  const { rows: [reg] } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass('public.hr_contracts') IS NOT NULL AS ok",
  );
  if (reg?.ok) {
    const { rows } = await client.query<{
      id: number;
      contract_number: string;
      title: string;
      status: string;
    }>(
      `SELECT id, contract_number, title, status
         FROM hr_contracts
        WHERE status IN ('draft', 'under_review')
          AND approved_at IS NULL
          AND signed_at IS NULL
        ORDER BY id DESC
        LIMIT 50`,
    );
    draftContracts = rows
      .filter((row) => !activeContractIds.has(Number(row.id)))
      .map((row) => ({
        id: Number(row.id),
        contractNumber: row.contract_number,
        title: row.title,
        status: row.status,
      }));
  }

  return {
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    liveMutationKinds: [...OWNER_TRASH_LIVE_MUTATION_KINDS],
    modules: OWNER_TRASH_MODULES,
    policyCatalog: OWNER_RECORD_POLICY_CATALOG,
    activeItems: views.filter((item) => item.restoredAt === null),
    restoredHistory: views.filter((item) => item.restoredAt !== null),
    draftContracts,
  };
}

async function readBasicEntityLabel(
  client: DbClient,
  entityKind: OwnerRecordEntityKind,
  entityId: number,
): Promise<{ label: string; status: string; found: boolean }> {
  const specs: Partial<Record<OwnerRecordEntityKind, { table: string; sql: string }>> = {
    patient: {
      table: "patients",
      sql: "SELECT COALESCE(NULLIF(patient_number, ''), '#' || id::text) || ' — ' || full_name AS label, 'active' AS status FROM patients WHERE id = $1",
    },
    appointment: {
      table: "appointments",
      sql: "SELECT COALESCE(scheduled_date::text, '') || ' ' || COALESCE(scheduled_time::text, '') || ' (#' || id::text || ')' AS label, status FROM appointments WHERE id = $1",
    },
    visit: {
      table: "visits",
      sql: "SELECT COALESCE(visit_date::text, '') || ' (#' || id::text || ')' AS label, status FROM visits WHERE id = $1",
    },
    lab_order: {
      table: "lab_orders",
      sql: "SELECT COALESCE(NULLIF(work_type, ''), 'أمر مختبر') || ' (#' || id::text || ')' AS label, status FROM lab_orders WHERE id = $1",
    },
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
  const { rows: [reg] } = await client.query<{ ok: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS ok",
    [`public.${querySpec.table}`],
  );
  if (!reg?.ok) {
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
    const preview = await previewOwnerHrStaffTrash(client, entityId);
    if (!preview) {
      throw new OwnerHrContractTrashError("staff_not_found", 404, "ملف الموظف غير موجود.");
    }
    const blockers: OwnerTrashBlocker[] = [
      {
        code: "mini_read_only_preview",
        message: preview.message,
      },
    ];
    return {
      moduleKey: spec.moduleKey,
      moduleLabelAr: ownerTrashModuleLabel(spec.moduleKey),
      entityKind,
      entityLabelAr: spec.entityLabelAr,
      entityId,
      entityLabel: preview.label,
      eligible: false,
      liveMutationEnabled: false,
      readOnly: true,
      retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
      autoPurge: false,
      version: null,
      recommendedAlternative: "archive_or_terminate",
      actionLabelAr: "معاينة فقط — استخدم إنهاء الخدمة أو الأرشفة",
      willDisappearSummaryAr:
        "لن يُنقل ملف الموظف من هذه الشاشة حاليًا؛ هذا الفحص للقراءة فقط ولا يُجري أي تعديل أو حذف.",
      willRemainSummaryAr:
        "تبقى بيانات الموظف وحساب الدخول والعقود والرواتب وسجل التدقيق محفوظة بالكامل.",
      previewDigest: digestOf({ entityKind, entityId, eligible: false, message: preview.message }),
      status: "read_only_preflight",
      blockers,
    };
  }

  const basic = await readBasicEntityLabel(client, entityKind, entityId);
  if (!basic.found) {
    throw new OwnerHrContractTrashError("record_not_found", 404, "السجل المطلوب غير موجود.");
  }

  const alternative = recommendedAlternativeForProtectedKind(entityKind);
  const blockers: OwnerTrashBlocker[] = spec.supportsSoftTrashWhenClean
    ? [
        {
          code: "mini_soft_trash_not_enabled",
          message:
            "نقل هذا النوع إلى السلة غير مفعّل بعد في Mini لحماية سلامة الفهارس والسجلات المرتبطة. استخدم البديل النظامي الموضّح.",
        },
      ]
    : [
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

export async function moveDraftContractToOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: { entityId: number; version: string; reason: string },
) {
  return moveOwnerContractTrash(client, session, {
    id: input.entityId,
    version: input.version,
    reason: input.reason,
  });
}

export async function restoreDraftContractFromOwnerTrash(
  client: DbClient,
  session: SessionPayload,
  input: { trashId: string; reason: string },
) {
  return restoreOwnerContractTrash(client, session, input);
}
