import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getPool, recordAudit } from "@/lib/db";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { withIsolation } from "@/lib/transactions";
import { canPerformOwnerOperation } from "@/lib/staff-capabilities";
import {
  evaluatePatientNumberingOwnerGate,
  loadPatientNumberingOwnerAccess,
} from "@/lib/patient-numbering-owner-provider";
import {
  configurePatientNumbering,
  inspectPatientNumberingReadiness,
  PatientNumberingError,
} from "@/lib/patient-numbering";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" } as const;

class UnauthenticatedNumberingError extends Error {}
class ForbiddenOwnerNumberingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
class LockedNumberingPrerequisiteError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const unauthorized = () =>
  NextResponse.json(
    { message: "انتهت الجلسة. سجّل الدخول من جديد." },
    { status: 401, headers: NO_STORE_HEADERS },
  );

async function recordLockReasonAudit(
  actor: { username: string; role: string; userId?: number },
  code: string,
  message: string,
) {
  await recordAudit({
    action: "patient_numbering.activation_blocked",
    entity: "patient_numbering",
    entityId: actor.userId ?? null,
    entityLabel: "ترقيم ملفات المرضى الجديدة",
    details: {
      السبب: code,
      التوضيح: message,
    },
    actor: actor.username,
    actorRole: actor.role,
  }).catch(() => {});
}

const forbiddenRole = () =>
  NextResponse.json(
    { locked: true, code: "forbidden", message: "إعداد ترقيم الملفات متاح للمالك الموثّق فقط." },
    { status: 403, headers: NO_STORE_HEADERS },
  );

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  const gate = await evaluatePatientNumberingOwnerGate(session);
  if (gate.kind === "unauthenticated") return unauthorized();
  if (gate.kind === "locked") {
    return NextResponse.json(
      { locked: true, canConfigure: false, code: gate.code, message: gate.message },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (gate.kind === "forbidden") {
    return NextResponse.json(
      { locked: true, canConfigure: false, code: gate.code, message: gate.message },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const readiness = await inspectPatientNumberingReadiness(getPool());
  if (!readiness.ready) {
    return NextResponse.json(
      { locked: true, canConfigure: false, code: readiness.code, message: readiness.message },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { locked: false, canConfigure: true, ...readiness.snapshot },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

async function mutatePatientNumbering(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  const initialAccess = await loadPatientNumberingOwnerAccess(session);
  if (!initialAccess || !canPerformOwnerOperation(initialAccess, "settings.security.change")) {
    const gate = await evaluatePatientNumberingOwnerGate(session);
    if (gate.kind === "unauthenticated") return unauthorized();
    if (gate.kind === "locked") {
      await recordLockReasonAudit(session, gate.code, gate.message);
      return NextResponse.json(
        { locked: true, code: gate.code, message: gate.message },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    const message =
      gate.kind === "forbidden"
        ? gate.message
        : "تعديل ترقيم الملفات مقفل حتى تثبت صلاحية المالك المستقلة.";
    const code = gate.kind === "forbidden" ? gate.code : "not_verified_owner";
    return NextResponse.json(
      { locked: true, code, message },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const raw = body as Record<string, unknown>;
  const headerKey = request.headers.get("Idempotency-Key")?.trim() || undefined;
  const bodyRequestId = typeof raw.requestId === "string" ? raw.requestId.trim() : undefined;
  if (headerKey && bodyRequestId && headerKey.toLowerCase() !== bodyRequestId.toLowerCase()) {
    return NextResponse.json(
      { message: "معرّف الطلب في الترويسة لا يطابق معرّف الطلب في الجسم.", code: "invalid_input" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  const effectiveRequestId = bodyRequestId ?? headerKey ?? "";
  const effectiveFirstNumber =
    typeof raw.firstNumber === "string"
      ? raw.firstNumber
      : typeof raw.startNumber === "string"
        ? raw.startNumber
        : typeof raw.next === "string"
          ? raw.next
          : (raw.firstNumber as string);

  try {
    const snapshot = await withIsolation(getPool(), "READ COMMITTED", async (client) => {
      const current = await revalidateSessionInTransaction(session, client);
      if (!current) throw new UnauthenticatedNumberingError();
      if (current.role !== "admin" && current.role !== "doctor") {
        throw new ForbiddenOwnerNumberingError(
          "forbidden",
          "إعداد ترقيم الملفات متاح للمالك الموثّق فقط.",
        );
      }
      const txAccess = await loadPatientNumberingOwnerAccess(current, client);
      if (!txAccess || !canPerformOwnerOperation(txAccess, "settings.security.change")) {
        const txGate = await evaluatePatientNumberingOwnerGate(current, client);
        if (txGate.kind === "locked") {
          throw new LockedNumberingPrerequisiteError(txGate.code, txGate.message);
        }
        throw new ForbiddenOwnerNumberingError(
          txGate.kind === "forbidden" ? txGate.code : "not_verified_owner",
          txGate.kind === "forbidden"
            ? txGate.message
            : "تعديل ترقيم الملفات مقفل حتى تثبت صلاحية المالك المستقلة.",
        );
      }

      const readiness = await inspectPatientNumberingReadiness(client);
      if (!readiness.ready) {
        throw new LockedNumberingPrerequisiteError(readiness.code, readiness.message);
      }

      return configurePatientNumbering(
        client,
        {
          prefix: raw.prefix as string,
          firstNumber: effectiveFirstNumber,
          requestId: effectiveRequestId,
        },
        {
          userId: current.userId,
          username: current.username,
          role: current.role,
        },
      );
    });
    return NextResponse.json(snapshot, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof UnauthenticatedNumberingError) return unauthorized();
    if (error instanceof ForbiddenOwnerNumberingError) {
      return NextResponse.json(
        { locked: true, code: error.code, message: error.message },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
    if (error instanceof LockedNumberingPrerequisiteError) {
      await recordLockReasonAudit(session, error.code, error.message);
      return NextResponse.json(
        { locked: true, code: error.code, message: error.message },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    if (error instanceof PatientNumberingError) {
      if (error.code === "invalid_input") {
        return NextResponse.json(
          { message: "تحقق من البادئة وأدخل رقم البداية ضمن النطاق المسموح.", code: error.code },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      if (error.code === "number_consumed") {
        return NextResponse.json(
          { message: "الرقم المطلوب مستخدم أو دون الحد الأدنى المتاح لهذه البادئة.", code: error.code },
          { status: 409, headers: NO_STORE_HEADERS },
        );
      }
      return NextResponse.json(
        { message: "استُخدم معرّف الطلب سابقًا لقيمة مختلفة.", code: error.code },
        { status: 409, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { message: "تعذّر حفظ ترقيم الملفات." },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: Request) {
  return mutatePatientNumbering(request);
}

export async function PUT(request: Request) {
  return mutatePatientNumbering(request);
}

export async function PATCH(request: Request) {
  return mutatePatientNumbering(request);
}
