import { createHash, randomUUID } from "node:crypto";
import type { SessionPayload } from "./auth";
import { ensureSchema, getPool, insertAuditRow, recordAudit, type DbClient } from "./db";
import { HR_DEPARTMENTS, type HrDepartment } from "./hr-shared";
import {
  evaluateOwnerAuthorityForSession,
  type EvaluatedOwnerAuthority,
} from "./owner-proof-runtime";
import { withTransaction } from "./transactions";

export class OwnerSelfClinicianBindingError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OwnerSelfClinicianBindingError";
  }
}

export interface OwnerSelfClinicianBindingStatus {
  readonly isVerifiedOwner: boolean;
  readonly ownerState: string;
  readonly bound: boolean;
  readonly ownerUserId: number;
  readonly ownerUsername: string;
  readonly ownerDisplayName: string;
  readonly ownerRole: string;
  readonly clinicianPartyId: number | null;
  readonly clinicianPartyName: string | null;
  readonly specialty: string | null;
  readonly hrStaffId: number | null;
  readonly hrStaffName: string | null;
  readonly currentRevision: string;
  readonly currentBinding: {
    readonly clinicianPartyId: number | null;
    readonly clinicianPartyName: string | null;
    readonly specialty: string | null;
    readonly hrStaffId: number | null;
    readonly hrFullName: string | null;
    readonly hrJobTitle: string | null;
    readonly hrDepartment: string | null;
    readonly hrContractKind: string | null;
  };
  readonly availableDoctorParties: ReadonlyArray<{
    readonly id: number;
    readonly name: string;
    readonly phone: string | null;
    readonly claimedByUserId: number | null;
    readonly selectableForOwner: boolean;
  }>;
  readonly eligibleDoctorParties: ReadonlyArray<{
    readonly id: number;
    readonly name: string;
    readonly phone: string | null;
    readonly claimedByUserId: number | null;
    readonly selectableForOwner: boolean;
  }>;
  readonly availableOwnerStaffCandidates: ReadonlyArray<{
    readonly id: number;
    readonly fullName: string;
    readonly jobTitle: string;
    readonly department: string;
    readonly contractKind: string;
    readonly linkedUserId: number | null;
  }>;
}

export type ParsedOwnerSelfClinicianBindingInput =
  | {
      readonly action: "bind";
      readonly idempotencyKey: string;
      readonly expectedRevision: string | null;
      readonly reason: string;
      readonly party:
        | {
            readonly mode: "link_existing";
            readonly clinicianPartyId: number;
            readonly specialty: string | null;
          }
        | {
            readonly mode: "create_new";
            readonly name: string;
            readonly specialty: string | null;
            readonly phone: string | null;
          };
      readonly staff:
        | { readonly mode: "skip" }
        | {
            readonly mode: "create_or_update";
            readonly fullName: string;
            readonly jobTitle: string;
            readonly department: HrDepartment;
            readonly phone: string | null;
            readonly hireDate: string | null;
          }
        | {
            readonly mode: "link_existing";
            readonly staffId: number;
            readonly jobTitle: string | null;
          };
    }
  | {
      readonly action: "unbind";
      readonly idempotencyKey: string;
      readonly expectedRevision: string | null;
      readonly reason: string;
      readonly unlinkHrStaff: boolean;
    };

export interface OwnerSelfClinicianBindingResult {
  readonly ok: true;
  readonly action: "bind" | "unbind";
  readonly bound: boolean;
  readonly replayed: boolean;
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly ownerUserId: number;
  readonly clinicianPartyId: number | null;
  readonly clinicianPartyIdBefore: number | null;
  readonly clinicianPartyIdAfter: number | null;
  readonly clinicianPartyName: string | null;
  readonly specialty: string | null;
  readonly hrStaffId: number | null;
  readonly hrStaffIdBefore: number | null;
  readonly hrStaffIdAfter: number | null;
  readonly nextExpectedRevision: string;
  readonly summaryAr: string;
}

const FORBIDDEN_KEYS = [
  "role",
  "roleLabel",
  "isActive",
  "is_active",
  "active",
  "password",
  "passwordHash",
  "password_hash",
  "temporaryPassword",
  "permissions",
  "grants",
  "patientScope",
  "appointmentScope",
  "isOwner",
  "owner",
  "authorizationMode",
  "authorization_mode",
  "commissionPercent",
  "commission_percent",
  "commissionConfig",
  "commission_config",
  "salaryAmountMinor",
  "salary_amount_minor",
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const REVISION_RE = /^[0-9a-f]{64}$/;
const VALID_DEPARTMENTS = new Set<string>(HR_DEPARTMENTS);

function posInt(raw: unknown): number | null {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function sha256Hex(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function computeOwnerBindingRevision(state: {
  ownerUserId: number;
  partyId: number | null;
  specialty: string | null;
  hrStaffId: number | null;
  hrJobTitle: string | null;
}): string {
  return sha256Hex({
    v: 1,
    ownerUserId: state.ownerUserId,
    partyId: state.partyId,
    specialty: state.specialty ?? null,
    hrStaffId: state.hrStaffId,
    hrJobTitle: state.hrJobTitle ?? null,
  });
}

function assertNoForbiddenFields(obj: Record<string, unknown>): void {
  for (const key of FORBIDDEN_KEYS) {
    if (Object.hasOwn(obj, key) && obj[key] !== undefined) {
      throw new OwnerSelfClinicianBindingError(
        "forbidden_owner_mutation_field",
        403,
        "يُمنع تمرير حقول الدور أو التفعيل أو الصلاحيات أو كلمة المرور أو العمولة أو الراتب في مسار ربط المالك.",
      );
    }
  }
}

export function parseOwnerSelfClinicianBindingInput(
  raw: unknown,
  defaultAction: "bind" | "unbind" = "bind",
): ParsedOwnerSelfClinicianBindingInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new OwnerSelfClinicianBindingError("invalid_body", 400, "بيانات طلب ربط المالك غير صالحة.");
  }
  const body = raw as Record<string, unknown>;
  assertNoForbiddenFields(body);

  const rawAction = typeof body.action === "string" ? body.action.trim() : defaultAction;
  if (rawAction !== "bind" && rawAction !== "unbind") {
    throw new OwnerSelfClinicianBindingError("invalid_action", 400, "نوع العملية يجب أن يكون bind أو unbind.");
  }

  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (!IDEMPOTENCY_RE.test(idempotencyKey)) {
    throw new OwnerSelfClinicianBindingError(
      "invalid_idempotency_key",
      400,
      "مفتاح منع التكرار (idempotencyKey) مطلوب بطول 8 إلى 128 محرفًا.",
    );
  }

  let expectedRevision: string | null = null;
  if (
    body.expectedRevision !== undefined &&
    body.expectedRevision !== null &&
    body.expectedRevision !== ""
  ) {
    const normalizedRevision =
      typeof body.expectedRevision === "string" ? body.expectedRevision.trim().toLowerCase() : "";
    if (!REVISION_RE.test(normalizedRevision)) {
      throw new OwnerSelfClinicianBindingError(
        "invalid_expected_revision",
        400,
        "مرجع الحالة الحالية (expectedRevision) غير صالح.",
      );
    }
    expectedRevision = normalizedRevision;
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 3 || reason.length > 500) {
    throw new OwnerSelfClinicianBindingError(
      "reason_required",
      400,
      "سبب العملية مطلوب (من 3 إلى 500 حرف).",
    );
  }

  if (rawAction === "unbind") {
    return {
      action: "unbind",
      idempotencyKey,
      expectedRevision,
      reason,
      unlinkHrStaff: body.unlinkHrStaff === true,
    };
  }

  const topLevelSpecialty =
    typeof body.specialty === "string" && body.specialty.trim().length > 0
      ? body.specialty.trim().slice(0, 80)
      : null;

  let party: ParsedOwnerSelfClinicianBindingInput extends never
    ? never
    : Extract<ParsedOwnerSelfClinicianBindingInput, { action: "bind" }>["party"];

  const partyRaw = body.party;
  if (partyRaw !== undefined && partyRaw !== null) {
    if (typeof partyRaw !== "object" || Array.isArray(partyRaw)) {
      throw new OwnerSelfClinicianBindingError("invalid_party", 400, "بيانات جهة الطبيب مطلوبة.");
    }
    const p = partyRaw as Record<string, unknown>;
    assertNoForbiddenFields(p);

    const specialty =
      typeof p.specialty === "string" && p.specialty.trim().length > 0
        ? p.specialty.trim().slice(0, 80)
        : topLevelSpecialty;

    if (p.mode === "link_existing") {
      const clinicianPartyId = posInt(p.clinicianPartyId);
      if (!clinicianPartyId) {
        throw new OwnerSelfClinicianBindingError("invalid_party_id", 400, "معرّف جهة الطبيب غير صالح.");
      }
      party = { mode: "link_existing", clinicianPartyId, specialty };
    } else if (p.mode === "create_new") {
      const name = typeof p.name === "string" ? p.name.trim() : "";
      if (name.length < 2 || name.length > 120) {
        throw new OwnerSelfClinicianBindingError(
          "invalid_party_name",
          400,
          "اسم جهة الطبيب الجديدة مطلوب (2 إلى 120 حرفًا).",
        );
      }
      const phone =
        typeof p.phone === "string" && p.phone.trim().length > 0 ? p.phone.trim().slice(0, 40) : null;
      party = { mode: "create_new", name, specialty, phone };
    } else {
      throw new OwnerSelfClinicianBindingError(
        "invalid_party_mode",
        400,
        "يجب تحديد وضع جهة الطبيب: link_existing أو create_new.",
      );
    }
  } else if (body.clinicianPartyId !== undefined) {
    const clinicianPartyId = posInt(body.clinicianPartyId);
    if (!clinicianPartyId) {
      throw new OwnerSelfClinicianBindingError("invalid_party_id", 400, "معرّف جهة الطبيب غير صالح.");
    }
    party = { mode: "link_existing", clinicianPartyId, specialty: topLevelSpecialty };
  } else {
    throw new OwnerSelfClinicianBindingError("invalid_party", 400, "بيانات جهة الطبيب مطلوبة.");
  }

  let staff: Extract<ParsedOwnerSelfClinicianBindingInput, { action: "bind" }>["staff"] = {
    mode: "skip",
  };
  if (body.staff !== undefined && body.staff !== null) {
    if (typeof body.staff !== "object" || Array.isArray(body.staff)) {
      throw new OwnerSelfClinicianBindingError("invalid_staff", 400, "بيانات ملف الموارد البشرية غير صالحة.");
    }
    const s = body.staff as Record<string, unknown>;
    assertNoForbiddenFields(s);

    if (s.mode === "skip") {
      staff = { mode: "skip" };
    } else if (s.mode === "link_existing") {
      const staffId = posInt(s.staffId);
      if (!staffId) {
        throw new OwnerSelfClinicianBindingError("invalid_staff_id", 400, "معرّف ملف الموظف غير صالح.");
      }
      const jobTitle =
        typeof s.jobTitle === "string" && s.jobTitle.trim().length > 0
          ? s.jobTitle.trim().slice(0, 80)
          : null;
      staff = { mode: "link_existing", staffId, jobTitle };
    } else if (s.mode === "create_or_update") {
      const fullName = typeof s.fullName === "string" ? s.fullName.trim() : "";
      if (fullName.length < 2 || fullName.length > 120) {
        throw new OwnerSelfClinicianBindingError(
          "invalid_staff_name",
          400,
          "الاسم الكامل لملف الموارد البشرية مطلوب (2 إلى 120 حرفًا).",
        );
      }
      const jobTitle =
        typeof s.jobTitle === "string" ? s.jobTitle.trim().slice(0, 80) : "طبيب";
      const dept = typeof s.department === "string" ? s.department.trim() : "doctors";
      if (!VALID_DEPARTMENTS.has(dept)) {
        throw new OwnerSelfClinicianBindingError("invalid_department", 400, "القسم الوظيفي غير صالح.");
      }
      const phone =
        typeof s.phone === "string" && s.phone.trim().length > 0 ? s.phone.trim().slice(0, 40) : null;
      const hireDate =
        typeof s.hireDate === "string" && s.hireDate.trim().length > 0 ? s.hireDate.trim() : null;
      if (hireDate && !DATE_RE.test(hireDate)) {
        throw new OwnerSelfClinicianBindingError(
          "invalid_hire_date",
          400,
          "تاريخ التعيين يجب أن يكون بصيغة YYYY-MM-DD.",
        );
      }
      staff = {
        mode: "create_or_update",
        fullName,
        jobTitle,
        department: dept as HrDepartment,
        phone,
        hireDate,
      };
    } else {
      throw new OwnerSelfClinicianBindingError(
        "invalid_staff_mode",
        400,
        "وضع ملف الموارد البشرية يجب أن يكون skip أو link_existing أو create_or_update.",
      );
    }
  }

  return {
    action: "bind",
    idempotencyKey,
    expectedRevision,
    reason,
    party,
    staff,
  };
}

async function readOwnerBindingStateOnClient(
  client: DbClient,
  ownerUserId: number,
  isVerifiedOwner: boolean,
  ownerState: string,
): Promise<OwnerSelfClinicianBindingStatus> {
  const { rows: userRows } = await client.query<{
    id: number;
    username: string;
    display_name: string | null;
    role: string;
    party_id: number | null;
    specialty: string | null;
  }>(
    `SELECT id, username, display_name, role, party_id, specialty
       FROM users
      WHERE id = $1`,
    [ownerUserId],
  );
  const user = userRows[0];
  if (!user) {
    throw new OwnerSelfClinicianBindingError("not_found", 404, "حساب المالك غير موجود.");
  }

  let clinicianPartyName: string | null = null;
  if (user.party_id !== null) {
    const { rows: pRows } = await client.query<{ name: string }>(
      "SELECT name FROM parties WHERE id = $1 AND kind = 'doctor'",
      [user.party_id],
    );
    clinicianPartyName = pRows[0]?.name ?? null;
  }

  const { rows: staffRows } = await client.query<{
    id: number;
    full_name: string;
    job_title: string;
    department: string;
    contract_kind: string;
  }>(
    `SELECT id, full_name, job_title, department, contract_kind
       FROM hr_staff
      WHERE user_id = $1
      LIMIT 1`,
    [ownerUserId],
  );
  const linkedStaff = staffRows[0] ?? null;

  const { rows: doctorParties } = await client.query<{
    id: number;
    name: string;
    phone: string | null;
    claimed_by_user_id: number | null;
  }>(
    `SELECT p.id, p.name, p.phone,
            (SELECT u.id FROM users u WHERE u.party_id = p.id ORDER BY u.id LIMIT 1) AS claimed_by_user_id
       FROM parties p
      WHERE p.kind = 'doctor' AND p.is_active = TRUE
      ORDER BY p.id ASC`,
  );

  const { rows: staffCandidates } = await client.query<{
    id: number;
    full_name: string;
    job_title: string;
    department: string;
    contract_kind: string;
    user_id: number | null;
  }>(
    `SELECT id, full_name, job_title, department, contract_kind, user_id
       FROM hr_staff
      WHERE work_status <> 'ended' AND (user_id IS NULL OR user_id = $1)
      ORDER BY id ASC`,
    [ownerUserId],
  );

  const currentRevision = computeOwnerBindingRevision({
    ownerUserId: user.id,
    partyId: user.party_id,
    specialty: user.specialty,
    hrStaffId: linkedStaff?.id ?? null,
    hrJobTitle: linkedStaff?.job_title ?? null,
  });

  const availableDoctorParties = doctorParties.map((row) => ({
    id: Number(row.id),
    name: row.name,
    phone: row.phone,
    claimedByUserId: row.claimed_by_user_id === null ? null : Number(row.claimed_by_user_id),
    selectableForOwner:
      row.claimed_by_user_id === null || Number(row.claimed_by_user_id) === ownerUserId,
  }));

  const normalizedPartyId = user.party_id === null ? null : Number(user.party_id);
  const normalizedHrStaffId = linkedStaff ? Number(linkedStaff.id) : null;

  return {
    isVerifiedOwner,
    ownerState,
    bound: normalizedPartyId !== null,
    ownerUserId: Number(user.id),
    ownerUsername: user.username,
    ownerDisplayName: user.display_name?.trim() || user.username,
    ownerRole: user.role,
    clinicianPartyId: normalizedPartyId,
    clinicianPartyName,
    specialty: user.specialty,
    hrStaffId: normalizedHrStaffId,
    hrStaffName: linkedStaff?.full_name ?? null,
    currentRevision,
    currentBinding: {
      clinicianPartyId: normalizedPartyId,
      clinicianPartyName,
      specialty: user.specialty,
      hrStaffId: normalizedHrStaffId,
      hrFullName: linkedStaff?.full_name ?? null,
      hrJobTitle: linkedStaff?.job_title ?? null,
      hrDepartment: linkedStaff?.department ?? null,
      hrContractKind: linkedStaff?.contract_kind ?? null,
    },
    availableDoctorParties,
    eligibleDoctorParties: availableDoctorParties.filter((p) => p.selectableForOwner),
    availableOwnerStaffCandidates: staffCandidates.map((row) => ({
      id: Number(row.id),
      fullName: row.full_name,
      jobTitle: row.job_title,
      department: row.department,
      contractKind: row.contract_kind,
      linkedUserId: row.user_id === null ? null : Number(row.user_id),
    })),
  };
}

function assertVerifiedOwnerAuthority(
  authority: EvaluatedOwnerAuthority,
  session: SessionPayload,
): void {
  if (!authority.account) {
    throw new OwnerSelfClinicianBindingError("unauthorized", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
  }
  if (authority.proofState === "unconfigured") {
    throw new OwnerSelfClinicianBindingError(
      "owner_proof_unconfigured",
      503,
      "خدمة توثيق هوية المالك غير مهيأة في هذه البيئة.",
    );
  }
  if (authority.proofState === "unreachable") {
    throw new OwnerSelfClinicianBindingError(
      "owner_proof_unreachable",
      503,
      "تعذّر الوصول إلى سلطة توثيق هوية المالك. يرجى المحاولة لاحقًا.",
    );
  }
  if (!authority.isVerifiedOwner || authority.boundOwnerUserId !== session.userId) {
    throw new OwnerSelfClinicianBindingError(
      "forbidden_not_protected_owner",
      403,
      "هذا المسار محصور بحساب المالك الموثّق في هذه البيئة فقط.",
    );
  }
}

export async function getOwnerSelfClinicianBindingStatus(
  session: SessionPayload,
): Promise<OwnerSelfClinicianBindingStatus> {
  await ensureSchema();
  return withTransaction(getPool(), async (client) => {
    const authority = await evaluateOwnerAuthorityForSession(session, client);
    assertVerifiedOwnerAuthority(authority, session);
    return readOwnerBindingStateOnClient(client, session.userId, true, authority.state);
  });
}

export async function executeOwnerSelfClinicianBinding(
  session: SessionPayload,
  rawInput: unknown,
  defaultAction: "bind" | "unbind" = "bind",
): Promise<OwnerSelfClinicianBindingResult> {
  await ensureSchema();

  const preflightAuthority = await evaluateOwnerAuthorityForSession(session);
  if (!preflightAuthority.account) {
    throw new OwnerSelfClinicianBindingError("unauthorized", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
  }
  if (preflightAuthority.proofState === "unconfigured") {
    throw new OwnerSelfClinicianBindingError(
      "owner_proof_unconfigured",
      503,
      "خدمة توثيق هوية المالك غير مهيأة في هذه البيئة.",
    );
  }
  if (preflightAuthority.proofState === "unreachable") {
    throw new OwnerSelfClinicianBindingError(
      "owner_proof_unreachable",
      503,
      "تعذّر الوصول إلى سلطة توثيق هوية المالك. يرجى المحاولة لاحقًا.",
    );
  }
  if (!preflightAuthority.isVerifiedOwner || preflightAuthority.boundOwnerUserId !== session.userId) {
    await recordAudit({
      action: "user.protected_owner.denied",
      entity: "user",
      entityId: session.userId,
      actor: session.username,
      actorRole: session.role,
      entityLabel: "رفض محاولة ربط هوية المالك كطبيب من جلسة غير موثّقة بالملكية",
      details: {
        reason: "forbidden_not_protected_owner",
        ownerState: preflightAuthority.state,
        requestedAction: defaultAction,
      },
    });
    throw new OwnerSelfClinicianBindingError(
      "forbidden_not_protected_owner",
      403,
      "هذا المسار محصور بحساب المالك الموثّق في هذه البيئة فقط.",
    );
  }

  const input = parseOwnerSelfClinicianBindingInput(rawInput, defaultAction);

  const intentDigest = sha256Hex({
    ownerUserId: session.userId,
    action: input.action,
    reason: input.reason,
    ...(input.action === "bind"
      ? { party: input.party, staff: input.staff }
      : { unlinkHrStaff: input.unlinkHrStaff }),
  });

  return withTransaction(getPool(), async (client) => {
    const authority = await evaluateOwnerAuthorityForSession(session, client);
    assertVerifiedOwnerAuthority(authority, session);

    // Serialize concurrent owner binding attempts cleanly on one advisory lock.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `owner-self-clinician-binding:${session.userId}`,
    ]);

    const { rows: existingRun } = await client.query<{
      intent_digest: string;
      response: OwnerSelfClinicianBindingResult;
    }>(
      `SELECT intent_digest, response
         FROM owner_clinician_binding_runs
        WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    if (existingRun[0]) {
      if (existingRun[0].intent_digest !== intentDigest) {
        throw new OwnerSelfClinicianBindingError(
          "idempotency_conflict",
          409,
          "مفتاح منع التكرار مستخدم مسبقًا لعملية مختلفة. أعد التحميل بمفتاح جديد.",
        );
      }
      return { ...existingRun[0].response, replayed: true };
    }

    // Lock the owner's user row before inspecting revision and mutating links.
    const { rows: lockedUsers } = await client.query<{
      id: number;
      username: string;
      display_name: string | null;
      role: string;
      party_id: number | null;
      specialty: string | null;
    }>(
      `SELECT id, username, display_name, role, party_id, specialty
         FROM users
        WHERE id = $1
        FOR UPDATE`,
      [session.userId],
    );
    const ownerUser = lockedUsers[0];
    if (!ownerUser) {
      throw new OwnerSelfClinicianBindingError("not_found", 404, "حساب المالك غير موجود.");
    }

    const { rows: priorStaffRows } = await client.query<{
      id: number;
      job_title: string;
    }>(
      `SELECT id, job_title
         FROM hr_staff
        WHERE user_id = $1
        FOR UPDATE`,
      [session.userId],
    );
    const priorStaff = priorStaffRows[0] ?? null;

    const currentRevision = computeOwnerBindingRevision({
      ownerUserId: ownerUser.id,
      partyId: ownerUser.party_id,
      specialty: ownerUser.specialty,
      hrStaffId: priorStaff?.id ?? null,
      hrJobTitle: priorStaff?.job_title ?? null,
    });
    if (input.expectedRevision !== null && currentRevision !== input.expectedRevision) {
      throw new OwnerSelfClinicianBindingError(
        "stale_revision",
        409,
        "تغيّرت حالة ربط المالك منذ آخر تحميل. حدّث الصفحة وأعد المحاولة.",
      );
    }

    const runId = randomUUID();
    const partyIdBefore = ownerUser.party_id === null ? null : Number(ownerUser.party_id);
    const hrStaffIdBefore = priorStaff ? Number(priorStaff.id) : null;

    if (input.action === "unbind") {
      if (partyIdBefore === null && (!input.unlinkHrStaff || hrStaffIdBefore === null)) {
        throw new OwnerSelfClinicianBindingError(
          "not_bound",
          409,
          "حساب المالك غير مرتبط حاليًا بجهة طبيب.",
        );
      }
      await client.query("UPDATE users SET party_id = NULL WHERE id = $1", [session.userId]);
      let hrStaffIdAfter = hrStaffIdBefore;
      let hrJobTitleAfter: string | null = priorStaff?.job_title ?? null;

      if (input.unlinkHrStaff && priorStaff) {
        await client.query(
          "UPDATE hr_staff SET user_id = NULL, user_linked_at = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2",
          [priorStaff.id, session.userId],
        );
        await client.query(
          `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, old_value, new_value, reason)
           VALUES ($1, $2, $3, 'unlink_user', 'user_id', $4, NULL, $5)`,
          [priorStaff.id, session.username, session.role, String(session.userId), input.reason],
        );
        hrStaffIdAfter = null;
        hrJobTitleAfter = null;
      }

      const nextExpectedRevision = computeOwnerBindingRevision({
        ownerUserId: ownerUser.id,
        partyId: null,
        specialty: ownerUser.specialty,
        hrStaffId: hrStaffIdAfter,
        hrJobTitle: hrJobTitleAfter,
      });

      const response: OwnerSelfClinicianBindingResult = {
        ok: true,
        action: "unbind",
        bound: false,
        replayed: false,
        runId,
        idempotencyKey: input.idempotencyKey,
        ownerUserId: session.userId,
        clinicianPartyId: null,
        clinicianPartyIdBefore: partyIdBefore,
        clinicianPartyIdAfter: null,
        clinicianPartyName: null,
        specialty: ownerUser.specialty,
        hrStaffId: hrStaffIdAfter,
        hrStaffIdBefore,
        hrStaffIdAfter,
        nextExpectedRevision,
        summaryAr:
          "تم فك ربط حساب المالك عن جهة الطبيب بنجاح مع حفظ جميع الزيارات والوصفات والأسماء التاريخية كما هي.",
      };

      await client.query(
        `INSERT INTO owner_clinician_binding_runs (
           id, owner_user_id, idempotency_key, intent_digest, action,
           clinician_party_id_before, clinician_party_id_after,
           hr_staff_id_before, hr_staff_id_after, reason, response
         ) VALUES ($1, $2, $3, $4, 'unbind', $5, NULL, $6, $7, $8, $9::jsonb)`,
        [
          runId,
          session.userId,
          input.idempotencyKey,
          intentDigest,
          partyIdBefore,
          hrStaffIdBefore,
          hrStaffIdAfter,
          input.reason,
          JSON.stringify(response),
        ],
      );

      await insertAuditRow(client, {
        action: "owner_identity.clinician_unlink",
        entity: "user",
        entityId: session.userId,
        entityLabel: ownerUser.display_name ?? ownerUser.username,
        actor: session.username,
        actorRole: session.role,
        details: {
          runId,
          clinicianPartyIdBefore: partyIdBefore,
          clinicianPartyIdAfter: null,
          hrStaffIdBefore,
          hrStaffIdAfter,
          unlinkHrStaff: input.unlinkHrStaff,
          historicalRecordsMutated: false,
          reason: input.reason,
        },
      });

      return response;
    }

    // ── BIND FLOW ──────────────────────────────────────────────────────────
    let targetPartyId: number;
    let targetPartyName: string;
    const targetSpecialty = input.party.specialty ?? ownerUser.specialty;

    if (input.party.mode === "link_existing") {
      const { rows: partyRows } = await client.query<{
        id: number;
        name: string;
        kind: string;
        is_active: boolean;
      }>(
        "SELECT id, name, kind, is_active FROM parties WHERE id = $1 FOR UPDATE",
        [input.party.clinicianPartyId],
      );
      const existingParty = partyRows[0];
      if (!existingParty || existingParty.kind !== "doctor" || !existingParty.is_active) {
        throw new OwnerSelfClinicianBindingError(
          "clinician_party_invalid",
          409,
          "جهة الطبيب المختارة غير موجودة أو غير نشطة أو ليست جهة طبيب.",
        );
      }

      const { rows: claimants } = await client.query<{ id: number }>(
        "SELECT id FROM users WHERE party_id = $1 AND id <> $2 FOR UPDATE",
        [existingParty.id, session.userId],
      );
      if (claimants.length > 0) {
        throw new OwnerSelfClinicianBindingError(
          "duplicate_clinician_binding",
          409,
          "جهة الطبيب المختارة مرتبطة بالفعل بحساب مستخدم آخر ولا يمكن ربطها بحسابين.",
        );
      }

      if (partyIdBefore !== null && partyIdBefore !== Number(existingParty.id)) {
        throw new OwnerSelfClinicianBindingError(
          "already_bound_to_other_clinician",
          409,
          "حساب المالك مرتبط بالفعل بجهة طبيب أخرى. فك الربط الحالي أولًا قبل التبديل.",
        );
      }

      targetPartyId = Number(existingParty.id);
      targetPartyName = existingParty.name;
    } else {
      if (partyIdBefore !== null) {
        throw new OwnerSelfClinicianBindingError(
          "already_bound_to_other_clinician",
          409,
          "حساب المالك مرتبط بالفعل بجهة طبيب أخرى. فك الربط الحالي أولًا قبل إنشاء جهة جديدة.",
        );
      }
      const { rows: createdParties } = await client.query<{ id: number; name: string }>(
        `INSERT INTO parties (name, kind, phone, note, is_active)
         VALUES ($1, 'doctor', $2, $3, TRUE)
         RETURNING id, name`,
        [
          input.party.name,
          input.party.phone,
          targetSpecialty ? `تخصص: ${targetSpecialty}` : null,
        ],
      );
      targetPartyId = Number(createdParties[0].id);
      targetPartyName = createdParties[0].name;
    }

    await client.query(
      "UPDATE users SET party_id = $1, specialty = COALESCE($2, specialty) WHERE id = $3",
      [targetPartyId, input.party.specialty, session.userId],
    );

    let hrStaffIdAfter = hrStaffIdBefore;
    let hrJobTitleAfter = priorStaff?.job_title ?? null;

    if (input.staff.mode === "link_existing") {
      const { rows: targetStaffRows } = await client.query<{
        id: number;
        user_id: number | null;
        work_status: string;
        job_title: string;
      }>(
        "SELECT id, user_id, work_status, job_title FROM hr_staff WHERE id = $1 FOR UPDATE",
        [input.staff.staffId],
      );
      const targetStaff = targetStaffRows[0];
      if (!targetStaff || targetStaff.work_status === "ended") {
        throw new OwnerSelfClinicianBindingError(
          "staff_unavailable",
          404,
          "ملف الموارد البشرية المختار غير موجود أو منتهي الخدمة.",
        );
      }
      if (targetStaff.user_id !== null && Number(targetStaff.user_id) !== session.userId) {
        throw new OwnerSelfClinicianBindingError(
          "staff_already_claimed",
          409,
          "ملف الموارد البشرية المختار مرتبط بالفعل بحساب مستخدم آخر.",
        );
      }
      if (priorStaff && Number(priorStaff.id) !== Number(targetStaff.id)) {
        throw new OwnerSelfClinicianBindingError(
          "owner_staff_already_linked",
          409,
          "حساب المالك مرتبط بالفعل بملف موارد بشرية آخر. فك الربط أولًا قبل تغييره.",
        );
      }
      const nextJobTitle = input.staff.jobTitle ?? targetStaff.job_title;
      await client.query(
        `UPDATE hr_staff
            SET user_id = $1,
                user_linked_at = COALESCE(user_linked_at, NOW()),
                job_title = $2,
                updated_at = NOW()
          WHERE id = $3`,
        [session.userId, nextJobTitle, targetStaff.id],
      );
      await client.query(
        `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, old_value, new_value, reason)
         VALUES ($1, $2, $3, 'link_user', 'user_id', $4, $5, $6)`,
        [
          targetStaff.id,
          session.username,
          session.role,
          targetStaff.user_id === null ? null : String(targetStaff.user_id),
          String(session.userId),
          input.reason,
        ],
      );
      hrStaffIdAfter = Number(targetStaff.id);
      hrJobTitleAfter = nextJobTitle;
    } else if (input.staff.mode === "create_or_update") {
      if (priorStaff) {
        await client.query(
          `UPDATE hr_staff
              SET full_name = $1,
                  job_title = $2,
                  department = $3,
                  phone = COALESCE($4, phone),
                  hire_date = COALESCE($5::date, hire_date),
                  updated_at = NOW()
            WHERE id = $6`,
          [
            input.staff.fullName,
            input.staff.jobTitle,
            input.staff.department,
            input.staff.phone,
            input.staff.hireDate,
            priorStaff.id,
          ],
        );
        await client.query(
          `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, old_value, new_value, reason)
           VALUES ($1, $2, $3, 'update', 'job_title', $4, $5, $6)`,
          [
            priorStaff.id,
            session.username,
            session.role,
            priorStaff.job_title,
            input.staff.jobTitle,
            input.reason,
          ],
        );
        hrStaffIdAfter = Number(priorStaff.id);
        hrJobTitleAfter = input.staff.jobTitle;
      } else {
        const { rows: createdStaff } = await client.query<{ id: number }>(
          `INSERT INTO hr_staff (
             full_name, job_title, department, work_status, hire_date,
             contract_kind, user_id, user_linked_at, phone, created_by
           ) VALUES ($1, $2, $3, 'active', $4::date, 'commission', $5, NOW(), $6, $7)
           RETURNING id`,
          [
            input.staff.fullName,
            input.staff.jobTitle,
            input.staff.department,
            input.staff.hireDate,
            session.userId,
            input.staff.phone,
            session.username,
          ],
        );
        const newStaffId = Number(createdStaff[0].id);
        await client.query(
          `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, old_value, new_value, reason)
           VALUES ($1, $2, $3, 'create', 'user_id', NULL, $4, $5)`,
          [newStaffId, session.username, session.role, String(session.userId), input.reason],
        );
        hrStaffIdAfter = newStaffId;
        hrJobTitleAfter = input.staff.jobTitle;
      }
    }

    const nextExpectedRevision = computeOwnerBindingRevision({
      ownerUserId: ownerUser.id,
      partyId: targetPartyId,
      specialty: targetSpecialty,
      hrStaffId: hrStaffIdAfter,
      hrJobTitle: hrJobTitleAfter,
    });

    const response: OwnerSelfClinicianBindingResult = {
      ok: true,
      action: "bind",
      bound: true,
      replayed: false,
      runId,
      idempotencyKey: input.idempotencyKey,
      ownerUserId: session.userId,
      clinicianPartyId: targetPartyId,
      clinicianPartyIdBefore: partyIdBefore,
      clinicianPartyIdAfter: targetPartyId,
      clinicianPartyName: targetPartyName,
      specialty: targetSpecialty,
      hrStaffId: hrStaffIdAfter,
      hrStaffIdBefore,
      hrStaffIdAfter,
      nextExpectedRevision,
      summaryAr: `تم ربط حساب المالك الموثّق بجهة الطبيب «${targetPartyName}» بنجاح دون تعديل الدور أو الصلاحيات أو السجلات التاريخية.`,
    };

    await client.query(
      `INSERT INTO owner_clinician_binding_runs (
         id, owner_user_id, idempotency_key, intent_digest, action,
         clinician_party_id_before, clinician_party_id_after,
         hr_staff_id_before, hr_staff_id_after, reason, response
       ) VALUES ($1, $2, $3, $4, 'bind', $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        runId,
        session.userId,
        input.idempotencyKey,
        intentDigest,
        partyIdBefore,
        targetPartyId,
        hrStaffIdBefore,
        hrStaffIdAfter,
        input.reason,
        JSON.stringify(response),
      ],
    );

    await insertAuditRow(client, {
      action: "owner_identity.clinician_link",
      entity: "user",
      entityId: session.userId,
      entityLabel: targetPartyName,
      actor: session.username,
      actorRole: session.role,
      details: {
        runId,
        clinicianPartyIdBefore: partyIdBefore,
        clinicianPartyIdAfter: targetPartyId,
        clinicianPartyName: targetPartyName,
        hrStaffIdBefore,
        hrStaffIdAfter,
        partyMode: input.party.mode,
        staffMode: input.staff.mode,
        historicalRecordsMutated: false,
        reason: input.reason,
      },
    });

    return response;
  });
}
