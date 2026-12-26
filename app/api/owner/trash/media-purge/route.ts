import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { getPool, insertAuditRow, type DbClient } from "@/lib/db";
import type { StagedFileRemoval } from "@/lib/files";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import {
  DEFAULT_MEDIA_PURGE_STORAGE,
  executeOwnerTrashedMediaPurge,
  inspectDocumentPurgeEligibility,
  loadOwnerTrashedMediaView,
  OwnerMediaPurgeError,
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

async function runVerifiedOwnerTx<T>(
  action: (
    client: DbClient,
    session: SessionPayload,
    registerStaged: (staged: StagedFileRemoval | null) => void,
  ) => Promise<T>,
  onStorageFailure?: (session: SessionPayload, error: OwnerMediaPurgeError) => Promise<void>,
): Promise<NextResponse> {
  let verifiedSession: SessionPayload | null = null;
  let pendingStaged: StagedFileRemoval | null = null;
  let committed = false;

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

    const result = await withTransaction(getPool(), async (client) => {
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
        current.authorizationFingerprint !== initial.authorizationFingerprint
      ) {
        throw new OwnerMediaPurgeError(
          "owner_proof_required",
          403,
          "الحذف النهائي الآمن متاح لحساب المالك الموثّق فقط.",
        );
      }
      verifiedSession = live;

      const value = await action(client, live, (staged) => {
        pendingStaged = staged;
      });

      const confirmed = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !confirmed.isVerifiedOwner ||
        confirmed.boundOwnerUserId !== live.userId ||
        confirmed.authorizationFingerprint !== initial.authorizationFingerprint ||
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

    committed = true;
    if (pendingStaged) {
      await DEFAULT_MEDIA_PURGE_STORAGE.commitStagedRemoval(pendingStaged);
      pendingStaged = null;
    }

    return json(result);
  } catch (error) {
    if (!committed && pendingStaged) {
      await DEFAULT_MEDIA_PURGE_STORAGE.rollbackStagedRemoval(pendingStaged);
      pendingStaged = null;
    }
    if (error instanceof OwnerMediaPurgeError) {
      if (error.code === "storage_delete_failed" && verifiedSession && onStorageFailure) {
        await onStorageFailure(verifiedSession, error).catch(() => {});
      }
      return json({ code: error.code, message: error.message }, error.status);
    }
    return verificationError();
  }
}

export function GET(): Promise<NextResponse> {
  return runVerifiedOwnerTx((client) => loadOwnerTrashedMediaView(client));
}

export function POST(request: Request): Promise<NextResponse> {
  let failedDocumentId: number | null = null;
  let failedReason = "";

  return runVerifiedOwnerTx(
    async (client, session, registerStaged) => {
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
        return inspectDocumentPurgeEligibility(client, documentId);
      }

      if (operation === "soft_trash") {
        return softTrashDocumentForOwner(client, session, { documentId, reason });
      }

      if (operation === "restore") {
        return restoreTrashedDocumentForOwner(client, session, { documentId, reason });
      }

      if (operation === "purge") {
        const purgeToken = typeof body.purgeToken === "string" ? body.purgeToken : "";
        const confirmPermanentDelete = body.confirmPermanentDelete === true;
        const confirmPhrase = typeof body.confirmPhrase === "string" ? body.confirmPhrase : "";
        const idempotencyKey =
          typeof body.idempotencyKey === "string" ? body.idempotencyKey : null;

        const { result, stagedRemoval } = await executeOwnerTrashedMediaPurge(client, session, {
          documentId,
          purgeToken,
          reason,
          confirmPermanentDelete,
          confirmPhrase,
          idempotencyKey,
        });
        registerStaged(stagedRemoval);
        return result;
      }

      throw new OwnerMediaPurgeError(
        "unsupported_operation",
        400,
        "العملية المطلوبة في سلة الوسائط غير مدعومة.",
      );
    },
    async (session, error) => {
      if (!failedDocumentId) return;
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
        actor: session.username,
        actorRole: session.role,
      });
    },
  );
}
