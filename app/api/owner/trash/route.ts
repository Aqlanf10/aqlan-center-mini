import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { getPool, type DbClient } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { isOwnerRecordEntityKind } from "@/lib/owner-trash-policy";
import {
  loadOwnerTrashBinView,
  moveDraftContractToOwnerTrash,
  OwnerTrashError,
  previewOwnerTrashImpact,
  restoreDraftContractFromOwnerTrash,
} from "@/lib/owner-trash-service";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
const denied = () =>
  json(
    { code: "owner_proof_required", message: "سلة محذوفات المالك متاحة لحساب المالك المحمي الموثّق فقط." },
    403,
  );
const verificationError = () =>
  json({ code: "verification_failed", message: "تعذّر التحقق من سلة محذوفات المالك. أعد المحاولة." }, 503);

const UUID_RE = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function parsePositiveId(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^[1-9]\d*$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

async function runOwnerProtected<T>(
  action: (client: DbClient, session: SessionPayload) => Promise<T>,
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

      const result = await action(client, live);

      const confirmed = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !confirmed.isVerifiedOwner ||
        confirmed.boundOwnerUserId !== live.userId ||
        confirmed.authorizationFingerprint !== initial.authorizationFingerprint ||
        live.expiresAt <= Date.now()
      ) {
        throw new OwnerTrashError("owner_changed", 403, "تغيّر إثبات الملكية أثناء تنفيذ الطلب.");
      }

      return json(result);
    });
  } catch (error) {
    if (error instanceof OwnerTrashError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    return verificationError();
  }
}

export function GET(): Promise<NextResponse> {
  return runOwnerProtected((client) => loadOwnerTrashBinView(client));
}

export function POST(request: Request): Promise<NextResponse> {
  return runOwnerProtected(async (client, session) => {
    let raw: unknown;
    try {
      raw = await readJsonBody(request, 4096);
    } catch (error) {
      const bounded = bodyErrorResponse(error);
      throw new OwnerTrashError("invalid_body", bounded?.status ?? 400, "بيانات طلب سلة المالك غير صالحة.");
    }

    const body = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
    const operation = typeof body.operation === "string" ? body.operation : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";

    if (operation === "preview") {
      if (!isOwnerRecordEntityKind(body.entityKind)) {
        throw new OwnerTrashError("invalid_entity_kind", 400, "نوع السجل غير مدعوم.");
      }
      const entityId = parsePositiveId(body.entityId);
      if (!entityId) {
        throw new OwnerTrashError("invalid_entity_id", 400, "أدخل معرّف سجل رقمي صالح (#ID).");
      }
      return previewOwnerTrashImpact(client, body.entityKind, entityId);
    }

    if (operation === "trash") {
      if (!isOwnerRecordEntityKind(body.entityKind)) {
        throw new OwnerTrashError("invalid_entity_kind", 400, "نوع السجل غير مدعوم.");
      }
      const entityId = parsePositiveId(body.entityId);
      if (!entityId) {
        throw new OwnerTrashError("invalid_entity_id", 400, "أدخل معرّف سجل رقمي صالح (#ID).");
      }
      if (body.entityKind !== "hr_contract") {
        throw new OwnerTrashError(
          "soft_trash_not_enabled",
          409,
          "الحذف الآمن القابل للاستعادة مفعّل حاليًا لمسودات العقود فقط. السجلات الأخرى محمية وتُدار بالإبطال أو الأرشفة.",
        );
      }
      if (reason.length < 3 || reason.length > 240) {
        throw new OwnerTrashError(
          "reason_required",
          400,
          "أدخل سببًا توثيقيًا (من 3 إلى 240 حرفًا) قبل النقل إلى السلة.",
        );
      }
      const version = typeof body.version === "string" ? body.version.trim() : "";
      if (!version || version.length > 80) {
        throw new OwnerTrashError(
          "preview_version_required",
          400,
          "أعد معاينة أثر المسودة أولًا قبل تأكيد النقل إلى السلة.",
        );
      }
      const item = await moveDraftContractToOwnerTrash(client, session, {
        entityId,
        version,
        reason,
      });
      return {
        ...item,
        summaryAr: "نُقلت مسودة العقد إلى سلة المالك لمدة 30 يومًا دون حذف نهائي.",
      };
    }

    if (operation === "restore") {
      const trashId = typeof body.trashId === "string" ? body.trashId.trim() : "";
      if (!UUID_RE.test(trashId)) {
        throw new OwnerTrashError("invalid_trash_id", 400, "معرّف عنصر السلة غير صالح.");
      }
      if (reason.length < 3 || reason.length > 240) {
        throw new OwnerTrashError(
          "reason_required",
          400,
          "أدخل سببًا توثيقيًا للاستعادة (من 3 إلى 240 حرفًا).",
        );
      }
      if (body.allowExpiredOverride === true) {
        throw new OwnerTrashError(
          "expired_override_disabled",
          409,
          "تجاوز مهلة 30 يومًا غير مفعّل في Mini؛ السجل محفوظ ولم يُحذف نهائيًا.",
        );
      }
      const restored = await restoreDraftContractFromOwnerTrash(client, session, {
        trashId,
        reason,
      });
      return {
        ...restored,
        summaryAr: "استُعيدت مسودة العقد بمعرّفها ورقمها الأصليين.",
      };
    }

    throw new OwnerTrashError("unsupported_operation", 400, "عملية السلة المطلوبة غير مدعومة.");
  });
}
