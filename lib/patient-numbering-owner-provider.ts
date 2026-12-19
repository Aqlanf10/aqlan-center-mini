import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { evaluateOwnerAuthorityForSession } from "./owner-proof-runtime";
import { canPerformOwnerOperation, type ResolvedStaffAccess } from "./staff-capabilities";

export type PatientNumberingOwnerGate =
  | { readonly kind: "unauthenticated" }
  | {
      readonly kind: "locked";
      readonly status: 503;
      readonly code: "owner_proof_unconfigured" | "owner_proof_unreachable";
      readonly message: string;
    }
  | {
      readonly kind: "forbidden";
      readonly status: 403;
      readonly code: "owner_unbound" | "owner_credential_rotated" | "not_verified_owner";
      readonly message: string;
    }
  | {
      readonly kind: "verified_owner";
      readonly access: ResolvedStaffAccess;
      readonly account: {
        readonly id: number;
        readonly username: string;
        readonly displayName: string;
        readonly role: string;
      };
    };

/**
 * Live server-side verified-owner gate for patient file numbering settings.
 * Delegates directly to the independent `owner_proof` authority (`evaluateOwnerAuthorityForSession`).
 * Fails closed (`503` when `owner_proof` is unconfigured/unreachable, `403` for non-owners/unbound accounts).
 */
export async function evaluatePatientNumberingOwnerGate(
  session: SessionPayload | null,
  client?: DbClient,
): Promise<PatientNumberingOwnerGate> {
  if (!session) return { kind: "unauthenticated" };
  const evaluated = await evaluateOwnerAuthorityForSession(session, client);
  if (!evaluated.account) return { kind: "unauthenticated" };

  if (evaluated.proofState === "unconfigured") {
    return {
      kind: "locked",
      status: 503,
      code: "owner_proof_unconfigured",
      message: "تفعيل الترقيم مقفل افتراضيًا: خدمة إثبات هوية المالك المستقلة غير مهيأة في هذه البيئة.",
    };
  }
  if (evaluated.proofState === "unreachable") {
    return {
      kind: "locked",
      status: 503,
      code: "owner_proof_unreachable",
      message: "تفعيل الترقيم مقفل احترازيًا: تعذّر التحقق اللحظي من خدمة إثبات هوية المالك المستقلة.",
    };
  }

  if (
    evaluated.kind === "verified_owner" &&
    evaluated.isVerifiedOwner &&
    evaluated.resolvedAccess &&
    canPerformOwnerOperation(evaluated.resolvedAccess, "settings.security.change")
  ) {
    return {
      kind: "verified_owner",
      access: evaluated.resolvedAccess,
      account: {
        id: evaluated.account.id,
        username: evaluated.account.username,
        displayName: evaluated.account.displayName,
        role: evaluated.account.role,
      },
    };
  }

  if (evaluated.state === "unbound") {
    return {
      kind: "forbidden",
      status: 403,
      code: "owner_unbound",
      message: "تعديل ترقيم الملفات مقفل حتى يربط المالك حسابه برمز التحقق لمرة واحدة.",
    };
  }
  if (evaluated.state === "credential_rotated_self") {
    return {
      kind: "forbidden",
      status: 403,
      code: "owner_credential_rotated",
      message: "تعديل ترقيم الملفات مقفل بعد تغيير بيانات الدخول حتى يُعاد ربط هوية المالك.",
    };
  }
  return {
    kind: "forbidden",
    status: 403,
    code: "not_verified_owner",
    message: "تعديل ترقيم الملفات حصري بحساب المالك الموثّق.",
  };
}

export async function loadPatientNumberingOwnerAccess(
  session: SessionPayload,
  client?: DbClient,
): Promise<ResolvedStaffAccess | null> {
  const gate = await evaluatePatientNumberingOwnerGate(session, client);
  return gate.kind === "verified_owner" ? gate.access : null;
}
