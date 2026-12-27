import "server-only";
import type { DbClient } from "../db";
import type {
  LabAgreementCadence,
  LabAgreementRecord,
  LabAgreementRemakePolicy,
} from "../lab-operations-custody-types";
import {
  cleanText,
  insertAuditTx,
  LabOperationsCustodyError,
  positiveInt,
  type LabCustodyActor,
} from "./shared";

/** Reads agreement SLAs, remake policy, and statement cadence for one lab party. */
export async function getLabAgreementOn(
  client: Pick<DbClient, "query">,
  partyId: number,
  options: { readonly includeCurrency?: boolean } = {},
): Promise<LabAgreementRecord | null> {
  const { rows: partyRows } = await client.query<{ id: number; delivery_days: number; currency: string | null }>(
    `SELECT id, delivery_days, currency FROM parties WHERE id = $1 AND kind = 'lab'`,
    [partyId],
  );
  const party = partyRows[0];
  if (!party) return null;
  const { rows: agRows } = await client.query<{
    party_id: number;
    work_turnaround_days: number;
    try_in_turnaround_days: number;
    adjustment_turnaround_days: number;
    glaze_turnaround_days: number;
    remake_policy: LabAgreementRemakePolicy;
    remake_warranty_days: number;
    statement_cadence: LabAgreementCadence;
    statement_day: number;
    currency: string;
    notes: string | null;
    updated_by: string | null;
    updated_at: Date | string;
  }>(
    `SELECT party_id, work_turnaround_days, try_in_turnaround_days, adjustment_turnaround_days,
            glaze_turnaround_days, remake_policy, remake_warranty_days, statement_cadence,
            statement_day, currency, notes, updated_by, updated_at
       FROM lab_agreements
      WHERE party_id = $1`,
    [partyId],
  );
  const ag = agRows[0];
  if (!ag) {
    return {
      partyId,
      workTurnaroundDays: party.delivery_days || 7,
      tryInTurnaroundDays: 3,
      adjustmentTurnaroundDays: 2,
      glazeTurnaroundDays: 2,
      remakePolicy: "free_if_lab_fault",
      remakeWarrantyDays: 30,
      statementCadence: "monthly",
      statementDay: 1,
      ...(options.includeCurrency ? { currency: party.currency || "YER" } : {}),
      notes: null,
      updatedBy: null,
      updatedAt: null,
      isDefault: true,
    };
  }
  return {
    partyId: ag.party_id,
    workTurnaroundDays: ag.work_turnaround_days,
    tryInTurnaroundDays: ag.try_in_turnaround_days,
    adjustmentTurnaroundDays: ag.adjustment_turnaround_days,
    glazeTurnaroundDays: ag.glaze_turnaround_days,
    remakePolicy: ag.remake_policy,
    remakeWarrantyDays: ag.remake_warranty_days,
    statementCadence: ag.statement_cadence,
    statementDay: ag.statement_day,
    ...(options.includeCurrency ? { currency: ag.currency } : {}),
    notes: ag.notes,
    updatedBy: ag.updated_by,
    updatedAt: new Date(ag.updated_at).toISOString(),
    isDefault: false,
  };
}

/** Upserts a laboratory's agreement terms without altering any historical order's cost. */
export async function upsertLabAgreementOn(
  client: DbClient,
  partyId: number,
  input: {
    workTurnaroundDays?: number;
    tryInTurnaroundDays?: number;
    adjustmentTurnaroundDays?: number;
    glazeTurnaroundDays?: number;
    remakePolicy?: LabAgreementRemakePolicy;
    remakeWarrantyDays?: number;
    statementCadence?: LabAgreementCadence;
    statementDay?: number;
    currency?: "YER" | "SAR" | "USD";
    notes?: string | null;
  },
  actor: LabCustodyActor,
  options: { readonly includeCurrency?: boolean } = {},
): Promise<LabAgreementRecord> {
  const { rows: partyRows } = await client.query<{ id: number; delivery_days: number; currency: string }>(
    `SELECT id, delivery_days, currency FROM parties WHERE id = $1 AND kind = 'lab' FOR UPDATE`,
    [partyId],
  );
  const party = partyRows[0];
  if (!party) throw new LabOperationsCustodyError("laboratory_not_found", 404, "المختبر غير موجود.");

  const validateDays = (val: number | undefined, min: number, max: number, fallback: number, code: string) => {
    if (val === undefined) return fallback;
    if (!Number.isInteger(val) || val < min || val > max) {
      throw new LabOperationsCustodyError(code, 400, `قيمة المدة خارج النطاق المسموح (${min}–${max} يوم).`);
    }
    return val;
  };

  const workDays = validateDays(input.workTurnaroundDays, 1, 90, party.delivery_days || 7, "invalid_work_days");
  const tryInDays = validateDays(input.tryInTurnaroundDays, 1, 60, 3, "invalid_try_in_days");
  const adjDays = validateDays(input.adjustmentTurnaroundDays, 1, 60, 2, "invalid_adjustment_days");
  const glazeDays = validateDays(input.glazeTurnaroundDays, 1, 60, 2, "invalid_glaze_days");
  const warrantyDays = validateDays(input.remakeWarrantyDays, 0, 365, 30, "invalid_warranty_days");
  const cadence: LabAgreementCadence = input.statementCadence === "weekly" ? "weekly" : "monthly";
  const maxDay = cadence === "weekly" ? 7 : 31;
  const statementDay =
    input.statementDay !== undefined && positiveInt(input.statementDay) && positiveInt(input.statementDay)! <= maxDay
      ? positiveInt(input.statementDay)!
      : 1;
  const validPolicies: readonly LabAgreementRemakePolicy[] = [
    "free_if_lab_fault",
    "shared_50_50",
    "full_charge_clinic_fault",
    "warranty_window",
  ];
  const remakePolicy: LabAgreementRemakePolicy =
    input.remakePolicy && validPolicies.includes(input.remakePolicy) ? input.remakePolicy : "free_if_lab_fault";
  const currency =
    input.currency && ["YER", "SAR", "USD"].includes(input.currency)
      ? input.currency
      : party.currency === "SAR" || party.currency === "USD"
        ? party.currency
        : "YER";
  const notes = cleanText(input.notes, 600);

  await client.query(
    `INSERT INTO lab_agreements (
       party_id, work_turnaround_days, try_in_turnaround_days, adjustment_turnaround_days,
       glaze_turnaround_days, remake_policy, remake_warranty_days, statement_cadence,
       statement_day, currency, notes, updated_by, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
     ON CONFLICT (party_id) DO UPDATE SET
       work_turnaround_days = EXCLUDED.work_turnaround_days,
       try_in_turnaround_days = EXCLUDED.try_in_turnaround_days,
       adjustment_turnaround_days = EXCLUDED.adjustment_turnaround_days,
       glaze_turnaround_days = EXCLUDED.glaze_turnaround_days,
       remake_policy = EXCLUDED.remake_policy,
       remake_warranty_days = EXCLUDED.remake_warranty_days,
       statement_cadence = EXCLUDED.statement_cadence,
       statement_day = EXCLUDED.statement_day,
       currency = EXCLUDED.currency,
       notes = EXCLUDED.notes,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [partyId, workDays, tryInDays, adjDays, glazeDays, remakePolicy, warrantyDays, cadence, statementDay, currency, notes, actor.username],
  );
  await insertAuditTx(
    client,
    "lab.update",
    "party",
    partyId,
    `مختبر #${partyId}`,
    { subAction: "agreement_update", workDays, tryInDays, adjDays, glazeDays, remakePolicy, warrantyDays, cadence, statementDay, currency },
    actor,
  );
  return (await getLabAgreementOn(client, partyId, options))!;
}
