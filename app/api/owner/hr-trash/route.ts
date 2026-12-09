import { NextResponse } from "next/server";
import { getPool, type DbClient } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import {
  listOwnerContractTrash, moveOwnerContractTrash, OwnerHrContractTrashError,
  previewOwnerContractTrash, restoreOwnerContractTrash,
} from "@/lib/owner-hr-contract-trash";
import { previewOwnerHrStaffTrash } from "@/lib/owner-hr-staff-trash-preview";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import type { SessionPayload } from "@/lib/auth";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });
const denied = () => json({ message: "سلة الموارد البشرية للمالك المحمي فقط." }, 403);
const verificationError = () => json({ message: "تعذّر التحقق من السلة. أعد المحاولة." }, 503);

async function ownerAction(action: (client: DbClient, session: SessionPayload) => Promise<unknown>) {
  try {
    const session = await requireSession();
    if (!session) return json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
    if (session.role !== "admin") return denied();
    const initial = await evaluateOwnerAuthorityForSession(session);
    if (!initial.isVerifiedOwner || initial.boundOwnerUserId !== session.userId || !initial.authorizationFingerprint) return denied();
    return await withTransaction(getPool(), async client => {
      const live = await revalidateSessionInTransaction(session, client);
      if (!live || live.role !== "admin") return denied();
      const current = await evaluateOwnerAuthorityForSession(live, client);
      if (!current.isVerifiedOwner || current.boundOwnerUserId !== live.userId
        || current.authorizationFingerprint !== initial.authorizationFingerprint) return denied();
      const result = await action(client, live);
      const confirmed = await evaluateOwnerAuthorityForSession(live, client);
      if (!confirmed.isVerifiedOwner || confirmed.boundOwnerUserId !== live.userId
        || confirmed.authorizationFingerprint !== initial.authorizationFingerprint || live.expiresAt <= Date.now()) {
        throw new OwnerHrContractTrashError("owner_changed", 403, "تغيّر إثبات الملكية أثناء الطلب.");
      }
      return json(result);
    });
  } catch (error) {
    if (error instanceof OwnerHrContractTrashError) return json({ code: error.code, message: error.message }, error.status);
    return verificationError();
  }
}

export function GET() {
  return ownerAction(client => listOwnerContractTrash(client));
}

export function POST(request: Request) {
  return ownerAction(async (client, session) => {
    let body: unknown;
    try { body = await readJsonBody(request, 4096); }
    catch (error) {
      const bounded = bodyErrorResponse(error);
      throw new OwnerHrContractTrashError("invalid_body", bounded?.status ?? 400, "بيانات طلب السلة غير صالحة.");
    }
    const data = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const entity = data.entityId;
    const reason = typeof data.reason === "string" ? data.reason.trim() : "";
    if (data.operation === "restore" && typeof data.trashId === "string"
      && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.trashId) && reason && reason.length <= 240) {
      return restoreOwnerContractTrash(client, session, { trashId: data.trashId, reason });
    }
    if (data.operation === "preview" && data.entityKind === "hr_staff"
      && typeof entity === "number" && Number.isSafeInteger(entity) && entity > 0) {
      const preview = await previewOwnerHrStaffTrash(client, entity);
      if (!preview) throw new OwnerHrContractTrashError("staff_not_found", 404, "ملف الموظف غير موجود.");
      return preview;
    }
    if (data.entityKind === "hr_contract" && typeof entity === "number" && Number.isSafeInteger(entity) && entity > 0) {
      if (data.operation === "preview") return previewOwnerContractTrash(client, entity);
      if (data.operation === "trash" && typeof data.version === "string" && data.version && data.version.length <= 80
        && reason && reason.length <= 240) return moveOwnerContractTrash(client, session, { id: entity, version: data.version, reason });
    }
    throw new OwnerHrContractTrashError("unsupported_request", 400, "هذا المسار يدعم معاينة ونقل واستعادة مسودات العقود فقط.");
  });
}
