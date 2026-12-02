import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool, ledgerBalancesByCurrency, patientStatementSnapshot } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { canIssueStaffInvoice } from "@/lib/staff-invoice-access";
import { canCollectStaffPayment } from "@/lib/staff-collection-access";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { canViewPatientMoney } from "@/lib/patient-access";
import { staffFinancialPatientInScope } from "@/lib/staff-financial-patient";
import { clinicDateString } from "@/lib/schedule";
import { CURRENCIES } from "@/lib/money";

export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{id: string}> }) {
  const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
  const session = await requireSession();
  if (!session) return json({ message: "سجّل الدخول من جديد." }, 401);
  const id = Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return json({ message: "رقم المريض غير صالح." }, 400);
  const identity = new URL(_request.url).searchParams.get("view") === "identity";
  const permitted = identity
    ? await canIssueStaffInvoice(session) || await canCollectStaffPayment(session)
    : await staffActionAllowed(session, "finance.patient-ledger.view", await canViewPatientMoney(session, id));
  if (!permitted) return json({ message: "بيانات المريض غير متاحة." }, 403);
  if (!await staffFinancialPatientInScope(session, id)) return json({ message: "المريض غير متاح." }, 404);
  const { rows: [patient] } = await getPool().query<{ fullName: string; patientNumber: string }>(
    'SELECT full_name AS "fullName", patient_number AS "patientNumber" FROM patients WHERE id=$1', [id]);
  if (!patient) return json({ message: "المريض غير متاح." }, 404);
  if (identity) return json({ id, ...patient });
  const snapshot = await patientStatementSnapshot(id, clinicDateString(new Date(), CLINIC_TIME_ZONE));
  const balances = ledgerBalancesByCurrency(id, snapshot.ledger, snapshot.planCurrencies);
  return json({ id, ...patient, balances: CURRENCIES.map(currency => ({ currency, dueMinor: balances[currency].dueMinor })) });
}
