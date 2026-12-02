import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { findUserByUsername, getPool, type DbClient, type Laboratory, type Party } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { labAccountingVisible, labBacklogVisible, labBoardCostVisible, labCatalogManageVisible, labDirectoryVisible } from "./staff-access-lab";
import { staffActionVisible } from "./staff-access-types";
import { withTransaction } from "./transactions";

const financialFields = ["currency", "expenseAccountCode", "payableAccountCode", "autoPostJournal", "customAccountName"];
export function includesLabFinancialField(body: Record<string, unknown>) {
  return financialFields.some(key => Object.hasOwn(body, key));
}

export const privateLabJson = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
export const labAccessDenied = () => privateLabJson({ message: "لا تملك الصلاحية المطلوبة لدليل المختبر." }, 403);

export async function labDirectoryProjection(session: SessionPayload, client?: DbClient,readMode?:"snapshot") {
  const accounting = labAccountingVisible(session);
  const doctor = !accounting && session.role === "doctor" ? await findUserByUsername(session.username, client,readMode) : null;
  const currency = accounting || labBoardCostVisible(session, doctor?.permissions)
    || staffActionVisible(session, "finance.lab-price-list.view", session.role === "admin" || doctor?.permissions?.canViewCostPrices === true);
  return { accounting, currency, counts: labBacklogVisible(session), profile: labCatalogManageVisible(session) };
}

export function labDirectoryRow(lab: Laboratory, access: Awaited<ReturnType<typeof labDirectoryProjection>>) {
  const { id, name, phone, whatsapp, address, contactPerson, deliveryDays, isActive } = lab;
  return { id, name, phone, whatsapp, address, contactPerson, deliveryDays, isActive,
    ...(access.profile && { note: lab.note, createdAt: lab.createdAt }),
    ...(access.counts && { activeOrdersCount: lab.activeOrdersCount, totalOrdersCount: lab.totalOrdersCount }),
    ...(access.currency && { currency: lab.currency }),
    ...(access.accounting && { expenseAccountCode: lab.expenseAccountCode, payableAccountCode: lab.payableAccountCode,
      autoPostJournal: lab.autoPostJournal, customAccountName: lab.customAccountName }) };
}

export function labPartyRow(party: Party, session: SessionPayload, currency: boolean) {
  const { id, name, kind, isActive, phone, whatsapp, address, contactPerson, deliveryDays } = party;
  if (!labDirectoryVisible(session) && !(session.role === "accountant" && session.financeAccess?.viewSuppliers !== false)) return { id, name, kind, isActive };
  return { id, name, kind, isActive, phone, whatsapp, address, contactPerson, deliveryDays,
    ...(currency && { currency: party.currency }), ...(labCatalogManageVisible(session) && { note: party.note }) };
}

export class LabPartyWriteDenied extends Error {}

export async function authorizeLabPartyWrite(session: SessionPayload, client: DbClient) {
  const current = await revalidateSessionInTransaction(session, client);
  if (!current || !labCatalogManageVisible(current)) throw new LabPartyWriteDenied();
  return current;
}

export function withLabCatalogWrite(session: SessionPayload, services: boolean, financial: boolean,
  work: (client: DbClient, current: SessionPayload) => Promise<Response>) {
  return withTransaction(getPool(), async client => {
    const current = await revalidateSessionInTransaction(session, client);
    if (!current || !labCatalogManageVisible(current, services) || (financial && !labAccountingVisible(current))) return labAccessDenied();
    return work(client, current);
  });
}
