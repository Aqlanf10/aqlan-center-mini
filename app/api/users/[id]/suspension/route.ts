import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { getPool, type DbClient } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import {
  evaluateSecuritySuspensionDecision,
  previewUserSuspensionOn,
  StaffLifecyclePolicyError,
} from "@/lib/staff-lifecycle-policy";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
const denied = () =>
  json(
    { code: "owner_proof_required", message: "إدارة تعليق الدخول الأمني متاحة للمالك المحمي الموثّق فقط." },
    403,
  );

function parseId(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function runOwnerSuspension<T>(
  action: (client: DbClient, session: SessionPayload, boundOwnerUserId: number) => Promise<T>,
): Promise<NextResponse> {
  try {
    const session = await requireSession();
    if (!session) return json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
    if (session.role !== "admin") return denied();

    const initial = await evaluateOwnerAuthorityForSession(session);
    if (
      !initial.isVerifiedOwner ||
      initial.boundOwnerUserId !== session.userId ||
      !initial.authorizationFingerprint
    ) {
      return denied();
    }

    return await withTransaction(getPool(), async (client) => {
      const live = await revalidateSessionInTransaction(session, client);
      if (!live || live.role !== "admin") return denied();

      const current = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !current.isVerifiedOwner ||
        current.boundOwnerUserId !== live.userId ||
        current.authorizationFingerprint !== initial.authorizationFingerprint
      ) {
        return denied();
      }

      const result = await action(client, live, current.boundOwnerUserId);
      return json(result);
    });
  } catch (error) {
    if (error instanceof StaffLifecyclePolicyError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    return json({ code: "suspension_error", message: "تعذّر قراءة حالة تعليق الدخول الأمني." }, 503);
  }
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const userId = parseId(id);
  if (!userId) return json({ code: "invalid_user_id", message: "معرّف الحساب غير صالح." }, 400);

  return runOwnerSuspension((client, session, boundOwnerUserId) =>
    previewUserSuspensionOn(client, userId, session.userId, boundOwnerUserId),
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const userId = parseId(id);
  if (!userId) return json({ code: "invalid_user_id", message: "معرّف الحساب غير صالح." }, 400);

  return runOwnerSuspension(async (client, session, boundOwnerUserId) => {
    let raw: unknown;
    try {
      raw = await readJsonBody(request, 4096);
    } catch (error) {
      const bounded = bodyErrorResponse(error);
      throw new StaffLifecyclePolicyError("invalid_body", bounded?.status ?? 400, "بيانات الطلب غير صالحة.");
    }
    const body = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
    const action = typeof body.action === "string" ? body.action : "";

    const preview = await previewUserSuspensionOn(client, userId, session.userId, boundOwnerUserId);

    if (action === "preview" || action === "suspend") {
      evaluateSecuritySuspensionDecision({
        targetUserId: userId,
        actorUserId: session.userId,
        protectedOwnerUserId: boundOwnerUserId,
        targetRole: preview.role,
        targetIsActive: preview.isActive,
        activeAdminCount: preview.isLastActiveAdmin ? 1 : 2,
        reason: body.reason,
      });

      if (action === "preview") {
        return {
          preview,
          readOnly: true,
          mutationEnabled: false,
        };
      }
    }

    if (action === "suspend" || action === "unsuspend") {
      if (!preview.schemaReady) {
        throw new StaffLifecyclePolicyError(
          "suspension_schema_not_installed",
          503,
          "جدول user_access_suspensions مقترح ولم يُثبَّت بعد في قاعدة بيانات Mini. لم يتم أي تعديل.",
        );
      }
      throw new StaffLifecyclePolicyError(
        "mutation_pending_coordinator_hook",
        503,
        "تنفيذ تعليق الدخول معلّق لحين ربط حارس الجلسات في lib/session.ts وlib/auth.ts بواسطة المنسق.",
      );
    }

    throw new StaffLifecyclePolicyError("unsupported_action", 400, "إجراء تعليق الدخول غير مدعوم.");
  });
}
