import type { SessionPayload } from "./auth";
import { doctorOwnsPatient, ensureSchema, findUserByUsername, getPool, type DbClient } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { StaffAccessError, refuseStaffAccess } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { staffFinancialPatientInScope } from "./staff-financial-patient";
import { SETTING_DEFAULTS } from "./settings";
import { NextResponse } from "next/server";

export type HistoryAccess = Awaited<ReturnType<typeof historicalAccess>>;

export async function historicalAccess(client: DbClient, session: SessionPayload, patientId: number, write = false) {
  const mode = write ? undefined : "snapshot";
  const fresh = await revalidateSessionInTransaction(session, client, mode);
  if (!fresh) refuseStaffAccess("session-expired");
  if (!(await client.query("SELECT id FROM patients WHERE id=$1", [patientId])).rowCount ||
      !await staffFinancialPatientInScope(fresh, patientId, client, write ? "nowait" : "snapshot"))
    throw new StaffAccessError(404, "missing", "ملف المريض غير موجود.");
  const account = await findUserByUsername(fresh.username, client, mode);
  if (!account || !account.isActive) refuseStaffAccess("session-expired");
  const admin = fresh.role === "admin", desk = fresh.role === "reception", doctor = fresh.role === "doctor";
  const doctorMoney = doctor && account.permissions?.canViewPatientPayments === true;
  const ordinaryHistory = admin || desk || doctorMoney;
  const grant = (key: string, fallback: boolean) => staffActionVisible(fresh, key, fallback);
  const ledger = grant("finance.patient-ledger.view", ordinaryHistory || fresh.financeAccess?.viewPatientLedger === true);
  const settingKey = "finance.reception_adds_opening_balance";
  if (write) {
    const settingKeys = desk ? ["finance.locked_before", settingKey] : ["finance.locked_before"];
    for (const key of settingKeys) {
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('clinic-setting:' || $1))", [key]);
    }
  }
  const receptionSetting = desk && ((await client.query("SELECT value FROM settings WHERE key=$1" + (write ? " FOR SHARE" : ""), [settingKey]))
    .rows[0]?.value ?? SETTING_DEFAULTS[settingKey]) === "true";
  const sourceWriter = admin || receptionSetting;
  const canRecord = grant("finance.legacy.record", sourceWriter);
  const canEdit = grant("finance.opening-balances.manage", admin);
  return {
    fresh, ledger, sourceWriter, view: grant("patients.history.view", ordinaryHistory),
    onboarding: grant("patients.history.view", admin || desk || doctor || fresh.role === "assistant"),
    planSources: async () => admin || desk || (doctor && account.isActive && account.permissions?.canViewPlans !== false && !!account.partyId
      && await doctorOwnsPatient(account.partyId, patientId, client, write ? "nowait" : "snapshot")),
    canRecord, canEdit, arrange: ledger && grant("finance.legacy.record", admin || desk),
    void: ledger && grant("finance.legacy.void", admin),
    document: ledger && grant("patients.history.record", sourceWriter),
    correct: ledger && canEdit && grant("patients.history.correct", admin),
    price: { discount: grant("finance.discounts.apply", sourceWriter), discountOverride: grant("finance.discounts.override", admin),
      increase: grant("finance.price-increases.apply", admin) },
  };
}

export function requireHistory(allowed: boolean) {
  if (!allowed) refuseStaffAccess("forbidden");
}

export async function withPatientHistory<T>(session: SessionPayload, patientId: number, write: boolean,
  operation: (client: DbClient, access: HistoryAccess) => Promise<T>) {
  await ensureSchema();
  const client = await getPool().connect();
  let discard = false;
  try {
    await client.query(write ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    // The patient lock precedes scope checks, domain reads and idempotent replays.
    if (write) await client.query("SELECT id FROM patients WHERE id=$1 FOR NO KEY UPDATE", [patientId]);
    const access = await historicalAccess(client, session, patientId, write);
    const result = await operation(client, access);
    if (write) {
      // A grant can depend on the independently verified owner. Re-prove that
      // authority after domain and audit writes, including insert/lock waits.
      const final = await revalidateSessionInTransaction(session, client);
      if (!final) refuseStaffAccess("session-expired");
      for (const [key, granted] of Object.entries(access.fresh.staffAccessOverrides ?? {})) {
        if (granted && final.staffAccessOverrides?.[key] !== true) refuseStaffAccess("forbidden");
      }
    }
    if (access.fresh.expiresAt <= Date.now()) refuseStaffAccess("session-expired");
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}

export function historyAccessError(error: unknown) {
  if (error instanceof StaffAccessError)
    return NextResponse.json({code: error.code, message: error.message}, {status: error.status, headers: {"Cache-Control": "private, no-store"}});
  if ((error as {code?: string})?.code === "55P03")
    return NextResponse.json({code: "busy", message: "ملف المريض قيد التعديل. أعد المحاولة."}, {status: 409});
  return null;
}
