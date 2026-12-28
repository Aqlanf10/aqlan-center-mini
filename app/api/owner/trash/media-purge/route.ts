import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { getPool, insertAuditRow, type DbClient } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import {
  DEFAULT_MEDIA_PURGE_STORAGE,
  finalizePendingMediaPurge,
  inspectDocumentPurgeEligibility,
  loadOwnerTrashedMediaView,
  OwnerMediaPurgeError,
  prepareOwnerTrashedMediaPurge,
  reconcilePendingMediaPurges,
  restoreTrashedDocumentForOwner,
  softTrashDocumentForOwner,
} from "@/lib/owner-trash-media-purge";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
const denied = () =>
  json(
    {
      code: "owner_proof_required",
      message:
        "الحذف النهائي الآمن للصور والمستندات من سلة المحذوفات متاح لحساب المالك المحمي الموثّق فقط، ومنفصل تمامًا عن صلاحيات النسخ الاحتياطي.",
    },
    403,
  );
const verificationError = () =>
  json(
    {
      code: "verification_failed",
      message: "تعذّر التحقق من صلاحية المالك أو تنفيذ العملية. أعد المحاولة.",
    },
    503,
  );

function parsePositiveId(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647) {
    return value;
  }
  if (typeof value === "string" && /^[1-9]\d*$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 2147483647 ? parsed : null;
  }
  return null;
}

async function authenticateVerifiedOwner(): Promise<
  | { ok: true; session: SessionPayload; fingerprint: string }
  | { ok: false; response: NextResponse }
> {
  const session = await requireSession();
  if (!session) {
    return { ok: false, response: json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401) };
  }
  if (session.role !== "admin") return { ok: false, response: denied() };

  const initial = await evaluateOwnerAuthorityForSession(session);
  if (
    !initial.isVerifiedOwner ||
    initial.boundOwnerUserId !== session.userId ||
    !initial.authorizationFingerprint
  ) {
    return { ok: false, response: denied() };
  }
  return { ok: true, session, fingerprint: initial.authorizationFingerprint };
}

async function runVerifiedOwnerTx<T>(
  session: SessionPayload,
  fingerprint: string,
  action: (client: DbClient, liveSession: SessionPayload) => Promise<T>,
): Promise<T> {
  return withTransaction(getPool(), async (client) => {
    const live = await revalidateSessionInTransaction(session, client);
    if (!live || live.role !== "admin") {
      throw new OwnerMediaPurgeError(
        "owner_proof_required",
        403,
        "الحذف النهائي الآمن متاح لحساب المالك الموثّق فقط.",
      );
    }

    const current = await evaluateOwnerAuthorityForSession(live, client);
    if (
      !current.isVerifiedOwner ||
      current.boundOwnerUserId !== live.userId ||
      current.authorizationFingerprint !== fingerprint
    ) {
      throw new OwnerMediaPurgeError(
        "owner_proof_required",
        403,
        "الحذف النهائي الآمن متاح لحساب المالك الموثّق فقط.",
      );
    }

    const value = await action(client, live);

    const confirmed = await evaluateOwnerAuthorityForSession(live, client);
    if (
      !confirmed.isVerifiedOwner ||
      confirmed.boundOwnerUserId !== live.userId ||
      confirmed.authorizationFingerprint !== fingerprint ||
      live.expiresAt <= Date.now()
    ) {
      throw new OwnerMediaPurgeError(
        "owner_changed",
        403,
        "تغيّر إثبات الملكية أثناء تنفيذ الطلب؛ تم إلغاء العملية بالكامل.",
      );
    }

    return value;
  });
}

export async function GET(): Promise<NextResponse> {
  try {
    const auth = await authenticateVerifiedOwner();
    if (!auth.ok) return auth.response;

    // قراءة نقية بلا أي آثار جانبية على القرص أو قاعدة البيانات:
    // لا تُنفّذ GET أي حذف فيزيائي ولا تُعدّل الإيصالات المعلّقة؛ الاستئناف يتم عبر POST صريح فقط.
    const view = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client) =>
      loadOwnerTrashedMediaView(client, new Date(), DEFAULT_MEDIA_PURGE_STORAGE),
    );
    return json(view);
  } catch (error) {
    if (error instanceof OwnerMediaPurgeError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    return verificationError();
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  let failedDocumentId: number | null = null;
  let failedReason = "";
  let verifiedSession: SessionPayload | null = null;

  try {
    const auth = await authenticateVerifiedOwner();
    if (!auth.ok) return auth.response;
    verifiedSession = auth.session;

    let raw: unknown;
    try {
      raw = await readJsonBody(request, 4096);
    } catch (error) {
      const bounded = bodyErrorResponse(error);
      throw new OwnerMediaPurgeError(
        "invalid_body",
        bounded?.status ?? 400,
        "بيانات طلب الحذف النهائي الآمن غير صالحة.",
      );
    }

    const body =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const operation = typeof body.operation === "string" ? body.operation.trim() : "";

    if (operation === "reconcile") {
      const targetPurgeId =
        typeof body.purgeId === "string" && body.purgeId.trim()
          ? body.purgeId.trim().slice(0, 80)
          : null;
      const reconciled = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client, live) =>
        reconcilePendingMediaPurges(
          client,
          live,
          new Date(),
          DEFAULT_MEDIA_PURGE_STORAGE,
          targetPurgeId,
        ),
      );
      const statusCode = reconciled.unverifiableBackup > 0 ? 503 : 200;
      return json(
        {
          ok: reconciled.unverifiableBackup === 0,
          ...reconciled,
          ...(reconciled.unverifiableBackup > 0 ? { code: "backup_lease_unverifiable" } : {}),
          summaryAr:
            reconciled.unverifiableBackup > 0
              ? "تعذّر التحقق من عقود النسخ الاحتياطية على القرص؛ أُوقف استئناف الإزالة احترازيًا (المساحة المحرّرة 0 بايت). أعد المحاولة بعد التحقق من التخزين."
              : reconciled.completed > 0
                ? `تم استئناف وإثبات إزالة ${reconciled.completed} ملف معلّق من القرص وتحرير ${reconciled.bytesFreedNow.toLocaleString("en-US")} بايت فعليًا.`
                : reconciled.deferredForBackup > 0
                  ? "توجد نسخة احتياطية كاملة قيد التنفيذ؛ أُجِّل استئناف الإزالة حتى اكتمالها (المساحة المحرّرة 0 بايت)."
                  : reconciled.failed > 0
                    ? "لا تزال بعض الملفات المعلّقة تنتظر تعافي وحدة التخزين (المساحة المحرّرة 0 بايت)."
                    : "لا توجد ملفات معلّقة بانتظار الإزالة حاليًا.",
        },
        statusCode,
      );
    }

    const documentId = parsePositiveId(body.documentId);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    failedDocumentId = documentId;
    failedReason = reason;

    if (!documentId) {
      throw new OwnerMediaPurgeError(
        "invalid_document_id",
        400,
        "أدخل معرّف مستند رقمي صالح (#ID).",
      );
    }

    if (operation === "preview") {
      const preview = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client) =>
        inspectDocumentPurgeEligibility(client, documentId, new Date(), DEFAULT_MEDIA_PURGE_STORAGE),
      );
      return json(preview);
    }

    if (operation === "soft_trash") {
      const trashed = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client, live) =>
        softTrashDocumentForOwner(client, live, { documentId, reason }),
      );
      return json(trashed);
    }

    if (operation === "restore") {
      const restored = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client, live) =>
        restoreTrashedDocumentForOwner(client, live, { documentId, reason }),
      );
      return json(restored);
    }

    if (operation === "purge") {
      const purgeToken = typeof body.purgeToken === "string" ? body.purgeToken : "";
      const confirmPermanentDelete = body.confirmPermanentDelete === true;
      const confirmPhrase = typeof body.confirmPhrase === "string" ? body.confirmPhrase : "";
      const idempotencyKey =
        typeof body.idempotencyKey === "string" ? body.idempotencyKey : null;

      // Phase 1 TX: detach DB row & durably record pending_unlink with bytesFreed = 0.
      const prepared = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client, live) =>
        prepareOwnerTrashedMediaPurge(
          client,
          live,
          {
            documentId,
            purgeToken,
            reason,
            confirmPermanentDelete,
            confirmPhrase,
            idempotencyKey,
          },
          new Date(),
          DEFAULT_MEDIA_PURGE_STORAGE,
        ),
      );

      if (prepared.kind === "already_completed") {
        return json(prepared.result);
      }

      // Phase 2 + 3 TX: physically unlink file under exclusive storage_key lock, verify ENOENT,
      // and ONLY THEN record verified bytesFreed & final immutable audit!
      const finalized = await runVerifiedOwnerTx(auth.session, auth.fingerprint, (client, live) =>
        finalizePendingMediaPurge(
          client,
          live,
          prepared.receipt.purgeId,
          new Date(),
          DEFAULT_MEDIA_PURGE_STORAGE,
        ),
      );

      if (finalized.status === "pending_unlink") {
        const lastErr = finalized.receipt.lastUnlinkError;
        const statusCode = lastErr === "deferred_for_active_backup" ? 202 : 503;
        const code =
          lastErr === "deferred_for_active_backup"
            ? "deferred_for_active_backup"
            : lastErr === "backup_lease_unverifiable"
              ? "backup_lease_unverifiable"
              : "storage_unlink_pending_retry";
        return json(
          {
            ...finalized,
            code,
            message: finalized.summaryAr,
          },
          statusCode,
        );
      }

      return json(finalized);
    }

    throw new OwnerMediaPurgeError(
      "unsupported_operation",
      400,
      "العملية المطلوبة في سلة الوسائط غير مدعومة.",
    );
  } catch (error) {
    if (error instanceof OwnerMediaPurgeError) {
      if (error.code === "storage_delete_failed" && verifiedSession && failedDocumentId) {
        await insertAuditRow(getPool(), {
          action: "document.permanent_purge_failed",
          entity: "patient_document",
          entityId: failedDocumentId,
          entityLabel: `مستند #${failedDocumentId}`,
          details: {
            code: error.code,
            reason: failedReason.slice(0, 240),
            rolledBackCleanly: true,
          },
          actor: verifiedSession.username,
          actorRole: verifiedSession.role,
        }).catch(() => {});
      }
      return json({ code: error.code, message: error.message }, error.status);
    }
    return verificationError();
  }
}
