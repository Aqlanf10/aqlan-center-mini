import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { getPool, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { messageRights } from "./staff-access-operations";
import { withTransaction } from "./transactions";

export const messageRefusal = () => NextResponse.json({ message: "لا تملك صلاحية هذه العملية في المراسلات." },
  { status: 403, headers: { "Cache-Control": "private, no-store" } });
export class MessageActionDenied extends Error {}
export function runMessageCommand<T>(session: SessionPayload, action: "send" | "edit" | "remove",
  work: (client: DbClient, current: SessionPayload) => Promise<T>, target?: { patient?: number; broadcast?: boolean }) {
  return withTransaction(getPool(), async client => {
    const current = await revalidateSessionInTransaction(session, client);
    const rights = messageRights(current);
    if (!current || !rights[action] || ((target?.patient || target?.broadcast) && !rights.clinical)) throw new MessageActionDenied();
    if (target?.patient && !await canAccessPatient(current, target.patient, undefined, client)) throw new MessageActionDenied();
    const result = await work(client, current);
    if (current.expiresAt <= Date.now()) throw new MessageActionDenied();
    return result;
  });
}
