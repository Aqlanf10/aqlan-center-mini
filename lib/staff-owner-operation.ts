import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { getPool, type DbClient } from "./db";
import { withTransaction } from "./transactions";
import { evaluateOwnerAuthorityForSession } from "./owner-proof-runtime";

/** Bulk exports and integration credentials belong to the independently bound
 * owner. Individual employee grants cannot authorize these operations. */
export async function ownerOperationRefusal(session: SessionPayload, client?: DbClient) {
  const proof = await evaluateOwnerAuthorityForSession(session, client);
  if (proof.kind === "verified_owner" && proof.isVerifiedOwner && proof.boundOwnerUserId === session.userId
    && session.expiresAt > Date.now()) return null;
  const unavailable = proof.proofState === "unconfigured" || proof.proofState === "unreachable";
  return NextResponse.json({ message: unavailable ? "تعذّر التحقق من إثبات المالك الآن." : "هذه العملية متاحة لمالك المركز الموثّق فقط." },
    { status: unavailable ? 503 : 403, headers: { "Cache-Control": "private, no-store" } });
}

export class OwnerOperationDenied extends Error {}
export async function requireBoundOwner(session: SessionPayload, client: DbClient) {
  if (await ownerOperationRefusal(session, client)) throw new OwnerOperationDenied();
}
export function withBoundOwner<T>(session: SessionPayload, work: (client: DbClient) => Promise<T>) {
  return withTransaction(getPool(), async client => {
    await requireBoundOwner(session, client);
    const result = await work(client);
    await requireBoundOwner(session, client);
    return result;
  });
}
