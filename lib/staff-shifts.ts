import "server-only";
import { CLINIC_TIME_ZONE, closeShiftWith, getOpenShiftWith, getPool, insertAuditRow, listShiftExpensesWith, listShiftPaymentsWith, listShiftsWith, openShiftWith, shiftDrawerBreakdown, type CashierShift, type Payment, type Expense } from "./db";
import { findUserByUsername, type DbClient } from "./db";
import type { SessionPayload } from "./auth";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess } from "./staff-access-error";
import { canOperateShift, legacyShiftTotals, shiftAction } from "./staff-shift-policy";
import { staffActionVisible } from "./staff-access-types";
import { withTransaction } from "./transactions";
import { readReceiptProvenanceInSnapshot } from "./receipt-provenance-db";
import type { ReceiptProvenance } from "./receipt-provenance";
import { CURRENCIES, formatMoney, parseAmount, type Currency } from "./money";
import type { Amounts, DrawerBreakdown } from "./shift-close";

export const SHIFT_DETAIL_LIMIT = 1000;
type ShiftSummary = Omit<CashierShift, "note" | "differenceReason"> & Partial<Pick<CashierShift, "note" | "differenceReason">>;
type ShiftPayment = Pick<Payment, "id" | "receiptNumber" | "patientId" | "patientName" | "kind" | "amountMinor" | "currency" | "method" | "createdAt" | "note">;
type ShiftExpense = Pick<Expense, "id" | "voucherNumber" | "category" | "partyName" | "payeeText" | "amountMinor" | "currency" | "createdAt" | "note">;
export interface StaffShiftFeed {
  clinicTimeZone: string;
  open: (Pick<ShiftSummary, "id"> & Partial<ShiftSummary>) | null;
  drawer: DrawerBreakdown | null;
  recent: ShiftSummary[];
  canOperate: boolean;
  projection: { payments: boolean; expenses: boolean; notes: boolean; patientScope: "none" | "own" | "all" | "today" };
  payments?: ShiftPayment[];
  receiptProvenance?: Record<string, ReceiptProvenance>;
  paymentsTruncated?: boolean;
  expenses?: ShiftExpense[];
  expensesTruncated?: boolean;
}

/** Owner decision 2026-10-30: complete drawer aggregates under shifts.view;
 * receipt details additionally need payments.view AND the current patient scope;
 * expense details need expenses.view. Never derive drawer totals from filtered rows.
 * Free-text shift notes have no patient attribution, so require both detail grants
 * and the whole patient scope (the protected owner has all three).
 * No category/party/patient subtotals or hidden-row counts are published. */
export async function readStaffShifts(session: SessionPayload): Promise<StaffShiftFeed> {
  return withTransaction(getPool(), async query => {
    await query.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const fresh = await revalidateSessionInTransaction(session, query, "snapshot");
    if (!fresh) refuseStaffAccess("session-expired");
    const employee = await findUserByUsername(fresh.username, query, "snapshot");
    if (!employee) refuseStaffAccess("session-expired");
    const released = legacyShiftTotals(fresh.role, employee.permissions);
    const view = staffActionVisible(fresh, shiftAction.view, released);
    const canOperate = canOperateShift(fresh);
    if (!view && !canOperate && fresh.role !== "reception") refuseStaffAccess("forbidden");
    const open = await getOpenShiftWith(query);
    if (!view) return { clinicTimeZone: CLINIC_TIME_ZONE, open: open ? { id: open.id } : null,
      recent: [], drawer: null, canOperate, projection: { payments: false, expenses: false, notes: false, patientScope: "none" } };
    let patientScope: "all" | "own" | "today" | "none" = "none";
    if (["admin", "reception", "cashier", "accountant"].includes(fresh.role)) patientScope = "all";
    if (fresh.role === "assistant") patientScope = "today";
    if (fresh.role === "doctor") {
      if (employee.permissions?.canViewAllPatients) patientScope = "all";
      else if (fresh.partyId && (await query.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active", [fresh.partyId])).rows.length) patientScope = "own";
    }
    const payments = staffActionVisible(fresh, shiftAction.payments, released) && patientScope !== "none";
    const expenses = staffActionVisible(fresh, shiftAction.expenses, released);
    const notes = payments && expenses && patientScope === "all";
    const projectShift = ({ note, differenceReason, ...summary }: CashierShift): ShiftSummary =>
      ({ ...summary, ...(notes ? { note, differenceReason } : {}) });
    const drawer = open ? await shiftDrawerBreakdown(open, query) : null;
    const recent = await listShiftsWith(query, 15);
    const out: StaffShiftFeed = { clinicTimeZone: CLINIC_TIME_ZONE,
      open: open ? projectShift(open) : null, drawer, recent: recent.map(projectShift),
      canOperate,
      projection: { payments, expenses, notes, patientScope } };
    if (payments) {
      const rows = open ? await listShiftPaymentsWith(query, open.id, {
        doctorPartyId: patientScope === "own" ? fresh.partyId ?? null : null, todayOnly: patientScope === "today",
        limit: SHIFT_DETAIL_LIMIT + 1,
      }) : [];
      out.paymentsTruncated = rows.length > SHIFT_DETAIL_LIMIT;
      out.payments = rows.slice(0, SHIFT_DETAIL_LIMIT).map(({ id, receiptNumber, patientId, patientName, kind, amountMinor, currency, method, createdAt, note }) =>
        ({ id, receiptNumber, patientId, patientName, kind, amountMinor, currency, method, createdAt, note }));
      out.receiptProvenance = await readReceiptProvenanceInSnapshot(query, out.payments.map(row => row.id));
    }
    if (expenses) {
      const rows = open ? await listShiftExpensesWith(query, open.id, SHIFT_DETAIL_LIMIT + 1) : [];
      out.expensesTruncated = rows.length > SHIFT_DETAIL_LIMIT;
      out.expenses = rows.slice(0, SHIFT_DETAIL_LIMIT).map(({ id, voucherNumber, category, partyName, payeeText, amountMinor, currency, createdAt, note }) =>
        ({ id, voucherNumber, category, partyName, payeeText, amountMinor, currency, createdAt, note }));
    }
    return out;
  });
}

/** M2 slice 26. One clinic drawer, as in the existing shift contract. This lock
 * serializes canonical open/close commands even when no open row exists. It is
 * taken AFTER canonical authority, and BEFORE the same shift row lock used by
 * payment/expense writers. Their money writers and rules are unchanged. */
const SHIFT_LIFECYCLE_LOCK = "aqlan.canonical.cashier-shift-lifecycle.v1";


export class ShiftCommandRefusal extends Error {
  constructor(readonly code: "invalid_shift" | "shift_already_open" | "shift_not_open" | "difference_reason_required",
    readonly status: 400 | 409, message: string,
    readonly difference?: Amounts, readonly expected?: Amounts) {
    super(message);
    this.name = "ShiftCommandRefusal";
  }
}

/** Same three currencies, major→minor conversion and empty→zero semantics as
 * the legacy route. Never accept caller-calculated expected balances or actor. */
function amounts(body: Record<string, unknown>, field: "opening" | "counted"): Amounts {
  const value = body[field] ?? {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ShiftCommandRefusal("invalid_shift", 400, "المبالغ غير صالحة.");
  }
  const result: Record<Currency, number> = { YER: 0, SAR: 0, USD: 0 };
  for (const currency of CURRENCIES) {
    const raw = (value as Record<string, unknown>)[currency];
    if (raw === null || raw === undefined) continue;
    if (typeof raw !== "string" && typeof raw !== "number") {
      throw new ShiftCommandRefusal("invalid_shift", 400, "المبالغ غير صالحة.");
    }
    if (String(raw).trim() === "") continue;
    const minor = parseAmount(String(raw), currency);
    if (minor === null) throw new ShiftCommandRefusal("invalid_shift", 400, field === "opening" ? "مبلغ افتتاحي غير صحيح." : "مبلغ الجرد غير صحيح.");
    result[currency] = minor;
  }
  return result;
}
const optionalText = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null;

async function shiftOperator(client: DbClient, session: SessionPayload) {
  const current = await revalidateSessionInTransaction(session, client);
  if (!current) refuseStaffAccess("session-expired");
  if (!canOperateShift(current)) refuseStaffAccess("forbidden");
  return current;
}

export async function commandStaffShiftOpen(session: SessionPayload, body: Record<string, unknown>, pool = getPool()) {
  const opening = amounts(body, "opening");
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [SHIFT_LIFECYCLE_LOCK]);
    const identity = await shiftOperator(client, session);
    const shift = await openShiftWith(client, { openedBy: identity.username, opening });
    // INSERT may itself wait on a concurrently inserted unique open row.
    await shiftOperator(client, session);
    if (!shift) throw new ShiftCommandRefusal("shift_already_open", 409, "هناك وردية مفتوحة بالفعل. أغلقها أولًا.");
    await insertAuditRow(client, { action: "shift.open", entity: "shift", entityId: shift.id,
      details: { الافتتاحي: shift.opening }, actor: identity.username, actorRole: identity.role });
    return shift;
  });
}

export async function commandStaffShiftClose(session: SessionPayload, body: Record<string, unknown>, pool = getPool()) {
  const id = Number(body.id);
  if ((typeof body.id !== "number" && typeof body.id !== "string") || !Number.isSafeInteger(id) || id <= 0) {
    throw new ShiftCommandRefusal("invalid_shift", 400, "رقم الوردية غير صالح.");
  }
  const counted = amounts(body, "counted"), note = optionalText(body.note), differenceReason = optionalText(body.differenceReason);
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [SHIFT_LIFECYCLE_LOCK]);
    await shiftOperator(client, session);
    // Re-prove admission AFTER the row wait and BEFORE reading the drawer or
    // writing. closeShiftWith reacquires this same held row on the same client.
    await client.query("SELECT id FROM cashier_shifts WHERE id=$1 AND status='open' FOR UPDATE", [id]);
    const identity = await shiftOperator(client, session);
    const result = await closeShiftWith(client, { id, closedBy: identity.username, counted, note, differenceReason });
    if (result.reason === "not_open") throw new ShiftCommandRefusal("shift_not_open", 409, "الوردية مغلقة بالفعل أو غير موجودة.");
    if (result.reason === "difference_reason_required" && result.difference && result.breakdown) {
      const employee = await findUserByUsername(identity.username, client);
      if (!staffActionVisible(identity, shiftAction.view, legacyShiftTotals(identity.role, employee?.permissions))) {
        throw new ShiftCommandRefusal("difference_reason_required", 409, "راجع العدّ وأدخل سبب الفرق لإقفال الوردية.");
      }
      const parts = CURRENCIES.filter(currency => result.difference![currency] !== 0).map(currency => {
        const value = result.difference![currency];
        return `${value < 0 ? "عجز" : "زيادة"} ${formatMoney(Math.abs(value), currency)}`;
      });
      throw new ShiftCommandRefusal("difference_reason_required", 409,
        `الجرد لا يطابق المتوقَّع (${parts.join("، ")}). راجع العدّ، وإن صحّ فاكتب سبب الفرق لإقفال الوردية.`,
        result.difference, result.breakdown.expected);
    }
    await insertAuditRow(client, { action: "shift.close", entity: "shift", entityId: id,
      details: { المعدود: counted, المتوقع: result.breakdown?.expected, الفرق: result.difference,
        سبب_الفرق: result.shift?.differenceReason ?? null, ملاحظة: note }, actor: identity.username, actorRole: identity.role });
    if (!result.shift) throw new Error("Missing closed shift");
    return result.shift;
  });
}
