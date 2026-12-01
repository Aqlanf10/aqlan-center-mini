import { createHash } from "node:crypto";
import { Pool } from "pg";
import { sessionCredentialVersion, type SessionPayload } from "./auth";
import { clinicalCapabilityOf } from "./clinical-identity";
import { createParty, getPool, linkUserDoctor, recordAudit } from "./db";
import {
  OWNER_EXCLUSIVE_OPERATIONS_LIST,
  formatOwnerEnrollmentTarget,
  isValidOwnerCredentialVersion,
  isValidOwnerScopeSlug,
  normalizeOwnerEnrollmentCode,
  type OwnerIdentityBindingState,
  type OwnerIdentityStatusPayload,
} from "./owner-identity-contract";
import { revalidateSessionInTransaction } from "./session";
import {
  ownerContextFromTrustedBinding,
  resolveStaffCapabilities,
  staffAuthorizationFingerprint,
  type TrustedOwnerContext,
} from "./staff-capabilities";
import { withTransaction } from "./transactions";

export interface OwnerProofConfig {
  readonly redeemerUrl: string;
  readonly clinic: string;
  readonly environment: string;
}

export interface EvaluatedOwnerAuthority {
  readonly proofState: "unconfigured" | "unreachable" | "active";
  readonly state: OwnerIdentityBindingState;
  readonly isVerifiedOwner: boolean;
  readonly boundOwnerUserId: number | null;
  readonly bindingGeneration: string | null;
  readonly bindingVersionHash: string | null;
  readonly authorizationFingerprint: string | null;
  readonly trustedOwnerContext: TrustedOwnerContext | null;
  readonly scope: { readonly clinic: string; readonly environment: string } | null;
  readonly account: {
    readonly id: number;
    readonly username: string;
    readonly displayName: string;
    readonly role: string;
    readonly credentialVersion: string;
    readonly activeDoctorPartyId: number | null;
    readonly activeDoctorPartyName: string | null;
  } | null;
}

type ConfigResolution =
  | { readonly kind: "unconfigured" }
  | { readonly kind: "misconfigured"; readonly scope: { readonly clinic: string; readonly environment: string } | null }
  | { readonly kind: "configured"; readonly config: OwnerProofConfig };

let cachedPoolUrl: string | null = null;
let cachedPool: Pool | null = null;
let testPoolOverride: Pool | null = null;

function isLoopbackConnectionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const socketParam = parsed.searchParams.get("host") ?? "";
    if (socketParam.startsWith("/")) return true;
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function sslForProofUrl(rawUrl: string): false | { rejectUnauthorized: boolean } {
  const lowered = rawUrl.toLowerCase();
  if (lowered.includes("sslmode=disable") || isLoopbackConnectionUrl(rawUrl)) {
    return false;
  }
  return { rejectUnauthorized: false };
}

export function resolveOwnerProofConfig(): ConfigResolution {
  const redeemerUrl = (process.env.OWNER_PROOF_REDEEMER_URL ?? "").trim();
  const clinic = (process.env.OWNER_PROOF_CLINIC ?? "").trim();
  const environment = (process.env.OWNER_PROOF_ENVIRONMENT ?? "").trim();

  if (!redeemerUrl && !clinic && !environment && !testPoolOverride) {
    return { kind: "unconfigured" };
  }

  const validScope =
    isValidOwnerScopeSlug(clinic) && isValidOwnerScopeSlug(environment)
      ? { clinic, environment }
      : null;

  if ((!redeemerUrl && !testPoolOverride) || !validScope) {
    return { kind: "misconfigured", scope: validScope };
  }

  return {
    kind: "configured",
    config: {
      redeemerUrl: redeemerUrl || "postgresql://test-override/owner_proof",
      clinic: validScope.clinic,
      environment: validScope.environment,
    },
  };
}

export function isOwnerProofConfigured(): boolean {
  return resolveOwnerProofConfig().kind !== "unconfigured";
}

function getRedeemerPool(redeemerUrl: string): Pool {
  if (testPoolOverride) return testPoolOverride;
  if (cachedPool && cachedPoolUrl === redeemerUrl) return cachedPool;
  if (cachedPool) {
    const stale = cachedPool;
    cachedPool = null;
    cachedPoolUrl = null;
    void stale.end().catch(() => {});
  }
  const pool = new Pool({
    connectionString: redeemerUrl,
    ssl: sslForProofUrl(redeemerUrl),
    max: 4,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    statement_timeout: 5000,
  });
  pool.on("error", () => {
    // Background socket disconnects on the independent proof DB must never
    // terminate the clinic application process; each request fails closed.
  });
  cachedPool = pool;
  cachedPoolUrl = redeemerUrl;
  return pool;
}

export async function resetOwnerProofPoolForTesting(): Promise<void> {
  testPoolOverride = null;
  if (cachedPool) {
    const active = cachedPool;
    cachedPool = null;
    cachedPoolUrl = null;
    await active.end().catch(() => {});
  }
}

export function setOwnerProofPoolForTesting(pool: Pool | null): void {
  testPoolOverride = pool;
}

async function loadVerifiedStaffAccount(session: SessionPayload): Promise<{
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: string;
  readonly credentialVersion: string;
  readonly activeDoctorPartyId: number | null;
  readonly activeDoctorPartyName: string | null;
} | null> {
  try {
    return await withTransaction(getPool(), async (client) => {
      const revalidated = await revalidateSessionInTransaction(session, client);
      if (!revalidated?.credentialVersion) return null;
      const { rows } = await client.query<{
        id: number;
        username: string;
        display_name: string | null;
        role: string;
        is_active: boolean;
        password_hash: string;
        party_id: number | null;
      }>(
        `SELECT id, username, display_name, role, is_active, password_hash, party_id
           FROM users
          WHERE id = $1
          FOR SHARE`,
        [revalidated.userId],
      );
      const user = rows[0];
      if (!user || !user.is_active) return null;
      const credentialVersion = sessionCredentialVersion(user.password_hash);
      if (
        credentialVersion !== revalidated.credentialVersion ||
        !isValidOwnerCredentialVersion(credentialVersion)
      ) {
        return null;
      }

      let activeDoctorPartyId: number | null = null;
      let activeDoctorPartyName: string | null = null;
      if (user.party_id !== null && Number.isSafeInteger(user.party_id) && user.party_id > 0) {
        const { rows: partyRows } = await client.query<{ id: number; name: string }>(
          `SELECT id, name
             FROM parties
            WHERE id = $1 AND kind = 'doctor' AND is_active = TRUE
            FOR SHARE`,
          [user.party_id],
        );
        if (partyRows[0]) {
          activeDoctorPartyId = Number(partyRows[0].id);
          activeDoctorPartyName = partyRows[0].name;
        }
      }

      return Object.freeze({
        id: Number(user.id),
        username: user.username,
        displayName: user.display_name?.trim() || user.username,
        role: user.role,
        credentialVersion,
        activeDoctorPartyId,
        activeDoctorPartyName,
      });
    });
  } catch {
    return null;
  }
}

async function queryAuthorityState(
  config: OwnerProofConfig,
  accountId: number,
  credentialVersion: string,
): Promise<{
  readonly selfBindingGeneration: string | null;
  readonly boundOwnerUserId: number | null;
  readonly scopeBindingGeneration: string | null;
}> {
  const pool = getRedeemerPool(config.redeemerUrl);
  const client = await pool.connect();
  let began = false;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED");
    began = true;
    const { rows: [selfRow] } = await client.query<{ version: string | null }>(
      "SELECT owner_proof.current_binding($1, $2, $3, $4)::text AS version",
      [config.clinic, config.environment, accountId, credentialVersion],
    );
    const { rows: boundRows } = await client.query<{
      owner_account_id: number;
      binding_version: string;
    }>(
      "SELECT owner_account_id, binding_version::text FROM owner_proof.bound_owner_account($1, $2)",
      [config.clinic, config.environment],
    );
    await client.query("COMMIT");
    began = false;
    return {
      selfBindingGeneration: selfRow?.version ?? null,
      boundOwnerUserId:
        boundRows[0]?.owner_account_id !== undefined && boundRows[0]?.owner_account_id !== null
          ? Number(boundRows[0].owner_account_id)
          : null,
      scopeBindingGeneration: boundRows[0]?.binding_version ?? null,
    };
  } catch (error) {
    if (began) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Live server-side owner authority evaluation.
 * Never trusts role === 'admin', first-account ordering, or cached cookie claims.
 * Fails closed when the independent proof authority is unconfigured or unreachable,
 * without blocking ordinary clinic authentication.
 */
export async function evaluateOwnerAuthorityForSession(
  session: SessionPayload | null,
): Promise<EvaluatedOwnerAuthority> {
  const configRes = resolveOwnerProofConfig();
  if (!session) {
    return {
      proofState: configRes.kind === "unconfigured" ? "unconfigured" : "unreachable",
      state: configRes.kind === "unconfigured" ? "unconfigured" : "unreachable",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope: configRes.kind === "configured"
        ? { clinic: configRes.config.clinic, environment: configRes.config.environment }
        : configRes.kind === "misconfigured"
          ? configRes.scope
          : null,
      account: null,
    };
  }

  const account = await loadVerifiedStaffAccount(session);
  if (!account) {
    return {
      proofState: configRes.kind === "unconfigured" ? "unconfigured" : "unreachable",
      state: configRes.kind === "unconfigured" ? "unconfigured" : "unreachable",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope: null,
      account: null,
    };
  }

  if (configRes.kind === "unconfigured") {
    return {
      proofState: "unconfigured",
      state: "unconfigured",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope: null,
      account,
    };
  }

  if (configRes.kind === "misconfigured") {
    return {
      proofState: "unreachable",
      state: "unreachable",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope: configRes.scope,
      account,
    };
  }

  const { config } = configRes;
  const scope = Object.freeze({ clinic: config.clinic, environment: config.environment });

  try {
    const authority = await queryAuthorityState(
      config,
      account.id,
      account.credentialVersion,
    );

    if (authority.selfBindingGeneration !== null) {
      const bindingVersionHash = createHash("sha256")
        .update(
          JSON.stringify([
            config.clinic,
            config.environment,
            authority.selfBindingGeneration,
          ]),
        )
        .digest("hex");
      const trustedContext = ownerContextFromTrustedBinding({
        ownerUserId: account.id,
        bindingVersion: bindingVersionHash,
      });
      const resolvedAccess = resolveStaffCapabilities(
        {
          subject: {
            userId: account.id,
            role: account.role,
            isActive: true,
            clinicianPartyId: account.activeDoctorPartyId,
          },
          permissionDocument: {
            schemaVersion: 1,
            revision: 1,
            patientScope: "all",
            appointmentScope: "all",
            grants: {},
          },
        },
        trustedContext,
      );
      const fingerprint = staffAuthorizationFingerprint(resolvedAccess);
      const verified = resolvedAccess.status === "allowed" && resolvedAccess.isOwner;
      return {
        proofState: "active",
        state: verified ? "bound_self" : "unbound",
        isVerifiedOwner: verified,
        boundOwnerUserId: account.id,
        bindingGeneration: authority.selfBindingGeneration,
        bindingVersionHash: verified ? bindingVersionHash : null,
        authorizationFingerprint: verified ? fingerprint : null,
        trustedOwnerContext: verified ? trustedContext : null,
        scope,
        account,
      };
    }

    if (authority.boundOwnerUserId === account.id) {
      return {
        proofState: "active",
        state: "credential_rotated_self",
        isVerifiedOwner: false,
        boundOwnerUserId: authority.boundOwnerUserId,
        bindingGeneration: authority.scopeBindingGeneration,
        bindingVersionHash: null,
        authorizationFingerprint: null,
        trustedOwnerContext: null,
        scope,
        account,
      };
    }

    if (authority.boundOwnerUserId !== null) {
      return {
        proofState: "active",
        state: "bound_other",
        isVerifiedOwner: false,
        boundOwnerUserId: authority.boundOwnerUserId,
        bindingGeneration: authority.scopeBindingGeneration,
        bindingVersionHash: null,
        authorizationFingerprint: null,
        trustedOwnerContext: null,
        scope,
        account,
      };
    }

    return {
      proofState: "active",
      state: "unbound",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope,
      account,
    };
  } catch {
    return {
      proofState: "unreachable",
      state: "unreachable",
      isVerifiedOwner: false,
      boundOwnerUserId: null,
      bindingGeneration: null,
      bindingVersionHash: null,
      authorizationFingerprint: null,
      trustedOwnerContext: null,
      scope,
      account,
    };
  }
}

async function listActiveDoctorParties(): Promise<ReadonlyArray<{ readonly id: number; readonly name: string }>> {
  try {
    const { rows } = await getPool().query<{ id: number; name: string }>(
      `SELECT id, name FROM parties WHERE kind = 'doctor' AND is_active = TRUE ORDER BY id`,
    );
    return rows.map((row) => Object.freeze({ id: Number(row.id), name: row.name }));
  } catch {
    return [];
  }
}

export async function buildOwnerIdentityStatusPayload(
  session: SessionPayload,
): Promise<OwnerIdentityStatusPayload | null> {
  const evaluated = await evaluateOwnerAuthorityForSession(session);
  if (!evaluated.account) return null;

  const enrollmentTarget =
    evaluated.scope !== null
      ? {
          clinic: evaluated.scope.clinic,
          environment: evaluated.scope.environment,
          accountId: evaluated.account.id,
          credentialVersion: evaluated.account.credentialVersion,
          descriptor: formatOwnerEnrollmentTarget({
            clinic: evaluated.scope.clinic,
            environment: evaluated.scope.environment,
            accountId: evaluated.account.id,
            credentialVersion: evaluated.account.credentialVersion,
          }),
        }
      : null;

  const capability = clinicalCapabilityOf({
    role: evaluated.account.role,
    doctorPartyId: evaluated.account.activeDoctorPartyId,
  });
  const availableDoctorParties = evaluated.isVerifiedOwner
    ? await listActiveDoctorParties()
    : [];

  return {
    state: evaluated.state,
    isOwner: evaluated.isVerifiedOwner,
    exclusiveOperationsAllowed: evaluated.isVerifiedOwner,
    proofServiceConfigured: evaluated.proofState !== "unconfigured",
    proofServiceReachable: evaluated.proofState === "active",
    numberingActivationLocked: true,
    account: {
      id: evaluated.account.id,
      username: evaluated.account.username,
      displayName: evaluated.account.displayName,
      role: evaluated.account.role,
    },
    clinicianProfile: {
      linkedPartyId: evaluated.account.activeDoctorPartyId,
      linkedPartyName: evaluated.account.activeDoctorPartyName,
      clinicalCapabilityActive: capability.ok,
      availableDoctorParties,
    },
    scope: evaluated.scope,
    enrollmentTarget,
    binding:
      evaluated.isVerifiedOwner &&
      evaluated.bindingGeneration !== null &&
      evaluated.bindingVersionHash !== null
        ? {
            bindingGeneration: evaluated.bindingGeneration,
            bindingVersionHash: evaluated.bindingVersionHash,
            authorizationFingerprint: evaluated.authorizationFingerprint,
          }
        : null,
    exclusiveOperations: OWNER_EXCLUSIVE_OPERATIONS_LIST,
  };
}

export async function linkVerifiedOwnerClinicianProfile(
  session: SessionPayload,
  input: { readonly partyId?: unknown; readonly createDoctorName?: unknown },
): Promise<
  | { readonly ok: true; readonly status: 200; readonly payload: OwnerIdentityStatusPayload }
  | { readonly ok: false; readonly status: number; readonly message: string }
> {
  const evaluated = await evaluateOwnerAuthorityForSession(session);
  if (!evaluated.account) {
    return {
      ok: false,
      status: 401,
      message: "انتهت الجلسة أو تغيّرت بيانات الدخول. سجّل الدخول من جديد.",
    };
  }

  if (isOwnerProofConfigured() && evaluated.proofState === "unreachable") {
    return {
      ok: false,
      status: 503,
      message:
        "خدمة إثبات هوية المالك غير متاحة حاليًا — يتعذّر تعديل ربط الملف السريري للمالك لحين عودة الخدمة.",
    };
  }

  if (!evaluated.isVerifiedOwner || evaluated.boundOwnerUserId !== evaluated.account.id) {
    await recordAudit({
      action: "user.protected_owner.denied",
      entity: "user",
      entityId: evaluated.boundOwnerUserId ?? evaluated.account.id,
      entityLabel: evaluated.account.username,
      details: {
        المحاولة: "تعديل ربط الملف السريري لحساب المالك",
        السبب: "الفاعل ليس المالك المرتبط",
      },
      actor: evaluated.account.username,
      actorRole: evaluated.account.role,
    }).catch(() => {});
    return {
      ok: false,
      status: 403,
      message: "ربط حساب المالك المحمي بملفه كطبيب متاح للمالك المرتبط وحده.",
    };
  }

  let targetPartyId: number | null = null;
  if (typeof input.createDoctorName === "string" && input.createDoctorName.trim()) {
    const doctorName = input.createDoctorName.trim();
    if (doctorName.length < 2 || doctorName.length > 120) {
      return {
        ok: false,
        status: 400,
        message: "اسم ملف الطبيب يجب أن يكون بين حرفين و120 حرفًا.",
      };
    }
    try {
      const { rows: existing } = await getPool().query<{ id: number }>(
        `SELECT id FROM parties
          WHERE kind = 'doctor' AND is_active = TRUE AND LOWER(name) = LOWER($1)
          ORDER BY id LIMIT 1`,
        [doctorName],
      );
      if (existing[0]) {
        targetPartyId = Number(existing[0].id);
      } else {
        const created = await createParty(
          {
            name: doctorName,
            kind: "doctor",
            phone: null,
            commissionPercent: 0,
            note: "الملف السريري لحساب المالك المحمي",
          },
          {
            actor: evaluated.account.username,
            actorRole: evaluated.account.role,
            reason: "إنشاء ملف المالك كطبيب",
          },
        );
        targetPartyId = created.id;
      }
    } catch {
      return {
        ok: false,
        status: 500,
        message: "تعذّر إنشاء ملف الطبيب المرتبط بالمالك.",
      };
    }
  } else if (input.partyId === null) {
    targetPartyId = null;
  } else {
    const parsedId = Number(input.partyId);
    if (!Number.isSafeInteger(parsedId) || parsedId <= 0) {
      return {
        ok: false,
        status: 400,
        message: "اختر ملف طبيب فاعلًا أو اكتب اسم الطبيب لإنشائه وربطه.",
      };
    }
    targetPartyId = parsedId;
  }

  const updated = await linkUserDoctor(evaluated.account.id, targetPartyId, {
    actor: evaluated.account.username,
    actorRole: evaluated.account.role,
    reason: "ربط حساب المالك المحمي بملفه كطبيب بنفس تسجيل الدخول",
  });
  if (!updated) {
    return {
      ok: false,
      status: 404,
      message: "الجهة المحددة ليست طبيبًا فاعلًا.",
    };
  }

  await recordAudit({
    action: "owner_identity.clinician_link",
    entity: "user",
    entityId: evaluated.account.id,
    entityLabel: evaluated.account.username,
    details: {
      الملف_السريري: updated.partyName ?? "فكّ الربط",
      معرف_الطبيب: updated.partyId,
      نفس_تسجيل_الدخول: true,
    },
    actor: evaluated.account.username,
    actorRole: evaluated.account.role,
  }).catch(() => {});

  const payload = await buildOwnerIdentityStatusPayload(session);
  if (!payload) {
    return {
      ok: false,
      status: 401,
      message: "انتهت الجلسة. سجّل الدخول من جديد.",
    };
  }
  return { ok: true, status: 200, payload };
}

export async function redeemOwnerIdentityCode(
  session: SessionPayload,
  rawCode: unknown,
): Promise<
  | { readonly ok: true; readonly status: 200; readonly payload: OwnerIdentityStatusPayload }
  | { readonly ok: false; readonly status: number; readonly message: string }
> {
  const normalizedHex = normalizeOwnerEnrollmentCode(rawCode);
  if (!normalizedHex) {
    return {
      ok: false,
      status: 400,
      message: "رمز ربط هوية المالك غير صالح — أدخل الرمز السداسي العشري المكوّن من 64 خانة.",
    };
  }

  const configRes = resolveOwnerProofConfig();
  if (configRes.kind === "unconfigured") {
    return {
      ok: false,
      status: 503,
      message: "خدمة إثبات هوية المالك غير مهيأة في هذه البيئة.",
    };
  }
  if (configRes.kind === "misconfigured") {
    return {
      ok: false,
      status: 503,
      message: "إعداد نطاق خدمة إثبات هوية المالك غير مكتمل في هذه البيئة.",
    };
  }

  const { config } = configRes;
  const codeBytes = Buffer.from(normalizedHex, "hex");

  let redeemedAccount: {
    id: number;
    username: string;
    role: string;
  } | null = null;
  let accepted = false;

  try {
    const outcome = await withTransaction(getPool(), async (client) => {
      const revalidated = await revalidateSessionInTransaction(session, client);
      if (!revalidated?.credentialVersion) {
        return { kind: "unauthorized" as const };
      }
      if (revalidated.role !== "admin" && revalidated.role !== "doctor") {
        return { kind: "forbidden-role" as const };
      }

      const { rows } = await client.query<{
        id: number;
        username: string;
        role: string;
        is_active: boolean;
        password_hash: string;
      }>(
        `SELECT id, username, role, is_active, password_hash
           FROM users
          WHERE id = $1
          FOR SHARE`,
        [revalidated.userId],
      );
      const user = rows[0];
      if (!user || !user.is_active) return { kind: "unauthorized" as const };
      const credentialVersion = sessionCredentialVersion(user.password_hash);
      if (credentialVersion !== revalidated.credentialVersion) {
        return { kind: "unauthorized" as const };
      }

      const proofPool = getRedeemerPool(config.redeemerUrl);
      const { rows: [proofRow] } = await proofPool.query<{ accepted: boolean }>(
        "SELECT owner_proof.redeem($1, $2, $3, $4, $5) AS accepted",
        [config.clinic, config.environment, user.id, credentialVersion, codeBytes],
      );
      return {
        kind: "checked" as const,
        accepted: proofRow?.accepted === true,
        account: { id: Number(user.id), username: user.username, role: user.role },
      };
    });

    if (outcome.kind === "unauthorized") {
      return {
        ok: false,
        status: 401,
        message: "انتهت الجلسة أو تغيّرت بيانات الدخول. سجّل الدخول من جديد.",
      };
    }
    if (outcome.kind === "forbidden-role") {
      return {
        ok: false,
        status: 403,
        message: "ربط هوية المالك متاح لحساب الإدارة أو الطبيب المصرّح له فقط.",
      };
    }

    redeemedAccount = outcome.account;
    accepted = outcome.accepted;
  } catch {
    return {
      ok: false,
      status: 503,
      message: "تعذّر الوصول إلى خدمة إثبات هوية المالك حاليًا. الدخول العادي متاح دون صلاحيات المالك الحصرية.",
    };
  } finally {
    codeBytes.fill(0);
  }

  // Metadata-only clinic audit: never store raw codes, digests, or credential versions.
  if (redeemedAccount) {
    await recordAudit({
      action: accepted ? "owner_identity.enroll" : "owner_identity.enroll_rejected",
      entity: "user",
      entityId: redeemedAccount.id,
      entityLabel: redeemedAccount.username,
      details: {
        العيادة: config.clinic,
        البيئة: config.environment,
        النتيجة: accepted ? "تم ربط هوية المالك" : "رفض رمز الربط",
      },
      actor: redeemedAccount.username,
      actorRole: redeemedAccount.role,
    }).catch(() => {});
  }

  if (!accepted) {
    return {
      ok: false,
      status: 403,
      message:
        "رُفض رمز الربط — تحقق أن الرمز لم تنتهِ صلاحيته ولم يُستخدم سابقًا وأنه صادر لهذا الحساب وهذه البيئة ونسخة الدخول الحالية.",
    };
  }

  const payload = await buildOwnerIdentityStatusPayload(session);
  if (!payload) {
    return {
      ok: false,
      status: 401,
      message: "انتهت الجلسة. سجّل الدخول من جديد.",
    };
  }

  return { ok: true, status: 200, payload };
}
