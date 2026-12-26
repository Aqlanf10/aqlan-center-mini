import { sqlExcludeTrashedUser } from "@/lib/owner-hr-trash-sql";
import { NextResponse } from "next/server";
import { describeAudit, sanitizeDetails, type AuditAction } from "@/lib/audit";
import { hashPassword } from "@/lib/auth";
import * as dbModule from "@/lib/db";
import type { DbClient } from "@/lib/db";
import {
  assertNoPrivilegeEscalationKeys,
  buildHrOnboardingPlanPreview,
  HrOnboardingPreviewError,
  loadHrOnboardingCatalogPreviewOn,
} from "@/lib/hr-onboarding-preview";
import {
  cleanDate,
  cleanJobTitle,
  cleanOptionalText,
  isHrContractKind,
  isHrDepartment,
  validatePayTermsInput,
  type HrContractKind,
  type HrDepartment,
  type PayTermsInput,
} from "@/lib/hr-shared";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { isRole, type Role } from "@/lib/roles";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
const denied = () =>
  json(
    { code: "owner_proof_required", message: "دليل ومعاينة وتنفيذ التوظيف الموحّد متاح للمالك المحمي الموثّق فقط." },
    403,
  );

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

class OnboardingCommitError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OnboardingCommitError";
  }
}

interface ParsedCommitInput {
  staff:
    | {
        mode: "create_new";
        fullName: string;
        jobTitle: string;
        department: HrDepartment;
        hireDate: string | null;
        contractKind: HrContractKind;
        payTerms: PayTermsInput | null;
        phone: string | null;
        note: string | null;
      }
    | {
        mode: "link_existing";
        staffId: number;
      };
  party:
    | { mode: "none" }
    | { mode: "link_existing"; partyId: number }
    | {
        mode: "create_new";
        name: string | null;
        phone: string | null;
        commissionPercent: number;
      };
  account:
    | { mode: "none" }
    | { mode: "link_existing"; userId: number }
    | {
        mode: "create_new";
        username: string;
        displayName: string | null;
        password: string;
        role: Role;
        specialty: string | null;
        branch: string | null;
      };
  reason: string;
}

function parsePositiveInt(value: unknown): number | null {
  const num = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function parseCommissionPercent(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return 0;
  const normalized = String(value).replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0 || num > 100) return null;
  return Math.round(num * 100) / 100;
}

function parseOptionalText(
  value: unknown,
  max: number,
  code: string,
  message: string,
): string | null {
  if (value === undefined || value === null) return null;
  const cleaned = cleanOptionalText(value, max);
  if (cleaned === undefined) {
    throw new OnboardingCommitError(code, 400, message);
  }
  return cleaned;
}

function parseOptionalDate(value: unknown, code: string, message: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  const cleaned = cleanDate(value);
  if (cleaned === undefined) {
    throw new OnboardingCommitError(code, 400, message);
  }
  return cleaned;
}

function parseCommitInput(body: Record<string, unknown>): ParsedCommitInput {
  assertNoPrivilegeEscalationKeys(body);

  const rawStaffMode = typeof body.staffMode === "string" ? body.staffMode : "create_new";
  const staffMode =
    rawStaffMode === "link_existing" || rawStaffMode === "use_existing"
      ? "link_existing"
      : rawStaffMode === "create_new"
        ? "create_new"
        : null;
  if (!staffMode) {
    throw new OnboardingCommitError("invalid_staff_mode", 400, "وضع ملف الموظف غير صالح.");
  }

  let staff: ParsedCommitInput["staff"];
  if (staffMode === "link_existing") {
    const staffId = parsePositiveInt(body.staffId ?? body.existingStaffId);
    if (!staffId) {
      throw new OnboardingCommitError("invalid_staff_id", 400, "اختر معرّف ملف موظف قائم وصالح.");
    }
    staff = { mode: "link_existing", staffId };
  } else {
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    if (fullName.length < 2 || fullName.length > 120) {
      throw new OnboardingCommitError("invalid_full_name", 400, "اكتب اسم الموظف الكامل (من حرفين إلى 120).");
    }
    const jobTitle = body.jobTitle === undefined || body.jobTitle === null ? "" : cleanJobTitle(body.jobTitle);
    if (jobTitle === null) {
      throw new OnboardingCommitError("invalid_job_title", 400, "المسمّى الوظيفي نصّ حتى 80 حرفًا.");
    }
    if (!isHrDepartment(body.department)) {
      throw new OnboardingCommitError("invalid_department", 400, "اختر قسم الموظف من القائمة المعتمدة.");
    }
    if (!isHrContractKind(body.contractKind)) {
      throw new OnboardingCommitError("invalid_contract_kind", 400, "اختر نوع التعاقد: نسبة أو راتب أو راتب ونسبة.");
    }
    const hireDate = parseOptionalDate(
      body.hireDate,
      "invalid_hire_date",
      "تاريخ الالتحاق يجب أن يكون بصيغة YYYY-MM-DD.",
    );
    const phone = parseOptionalText(body.phone, 40, "invalid_phone", "رقم الهاتف حتى 40 حرفًا فقط.");
    const note = parseOptionalText(body.note, 2000, "invalid_note", "الملاحظة حتى 2000 حرف فقط.");

    let payTerms: PayTermsInput | null = null;
    const payCheck = validatePayTermsInput(body);
    if (typeof payCheck === "string") {
      throw new OnboardingCommitError("invalid_pay_terms", 400, payCheck);
    }
    if (body.contractKind === "commission") {
      if (payCheck !== null) {
        throw new OnboardingCommitError(
          "commission_forbids_salary",
          400,
          "تعاقد «نسبة» لا يقبل راتبًا ثابتًا؛ اختر «راتب» أو «راتب ونسبة».",
        );
      }
    } else {
      if (payCheck === null) {
        throw new OnboardingCommitError(
          "salary_required",
          400,
          "لنوع التعاقد المختار: أدخل مبلغ الراتب وعملته ودوريته وتاريخ سريانه.",
        );
      }
      payTerms = payCheck;
    }

    staff = {
      mode: "create_new",
      fullName,
      jobTitle,
      department: body.department,
      hireDate: hireDate ?? null,
      contractKind: body.contractKind,
      payTerms,
      phone: phone ?? null,
      note: note ?? null,
    };
  }

  const rawPartyMode = typeof body.partyMode === "string" ? body.partyMode : "none";
  let party: ParsedCommitInput["party"];
  if (rawPartyMode === "none") {
    party = { mode: "none" };
  } else if (rawPartyMode === "link_existing") {
    const partyId = parsePositiveInt(body.existingPartyId ?? body.partyId);
    if (!partyId) {
      throw new OnboardingCommitError("invalid_party_id", 400, "اختر معرّف جهة طبيب قائمة وصالحة.");
    }
    party = { mode: "link_existing", partyId };
  } else if (rawPartyMode === "create_new") {
    const rawPartyName = typeof body.partyName === "string" ? body.partyName.trim() : "";
    if (rawPartyName.length > 120) {
      throw new OnboardingCommitError("invalid_party_name", 400, "اسم جهة الطبيب حتى 120 حرفًا.");
    }
    if (rawPartyName.length > 0 && rawPartyName.length < 2) {
      throw new OnboardingCommitError("invalid_party_name", 400, "اسم جهة الطبيب حرفان على الأقل.");
    }
    const commissionPercent = parseCommissionPercent(body.commissionPercent);
    if (commissionPercent === null) {
      throw new OnboardingCommitError("invalid_commission_percent", 400, "نسبة عمولة الطبيب بين 0 و100.");
    }
    const partyPhone = parseOptionalText(
      body.partyPhone ?? body.phone,
      40,
      "invalid_phone",
      "رقم هاتف الجهة حتى 40 حرفًا فقط.",
    );
    party = {
      mode: "create_new",
      name: rawPartyName || null,
      phone: partyPhone,
      commissionPercent,
    };
  } else {
    throw new OnboardingCommitError("invalid_party_mode", 400, "وضع جهة الطبيب غير صالح.");
  }

  const rawAccountMode = typeof body.accountMode === "string" ? body.accountMode : "none";
  let account: ParsedCommitInput["account"];
  if (rawAccountMode === "none") {
    account = { mode: "none" };
  } else if (rawAccountMode === "link_existing") {
    const userId = parsePositiveInt(body.existingUserId ?? body.userId);
    if (!userId) {
      throw new OnboardingCommitError("invalid_user_id", 400, "اختر معرّف حساب دخول قائم وصالح.");
    }
    account = { mode: "link_existing", userId };
  } else if (rawAccountMode === "create_new") {
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!USERNAME_RE.test(username)) {
      throw new OnboardingCommitError(
        "invalid_username",
        400,
        "اسم الدخول بالإنجليزية والأرقام والنقطة والشرطة فقط، من 3 إلى 32 حرفًا.",
      );
    }
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8 || password.length > 128) {
      throw new OnboardingCommitError("invalid_password", 400, "كلمة المرور يجب ألا تقل عن 8 أحرف.");
    }
    if (!isRole(body.role)) {
      throw new OnboardingCommitError(
        "invalid_role",
        400,
        "اختر دورًا صالحًا للحساب (مدير، طبيب، استقبال، مساعد، كاشير، محاسب).",
      );
    }
    const rawDisplayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (rawDisplayName.length > 80) {
      throw new OnboardingCommitError("invalid_display_name", 400, "الاسم الظاهر للحساب حتى 80 حرفًا.");
    }
    const specialty = parseOptionalText(body.specialty, 80, "invalid_specialty", "التخصص حتى 80 حرفًا.");
    const branch = parseOptionalText(body.branch, 80, "invalid_branch", "الفرع حتى 80 حرفًا.");
    account = {
      mode: "create_new",
      username,
      displayName: rawDisplayName || null,
      password,
      role: body.role,
      specialty: body.role === "doctor" ? specialty : null,
      branch,
    };
  } else {
    throw new OnboardingCommitError("invalid_account_mode", 400, "وضع حساب الدخول غير صالح.");
  }

  const reason = parseOptionalText(body.reason, 300, "invalid_reason", "سبب التوظيف حتى 300 حرف.");

  return {
    staff,
    party,
    account,
    reason: reason ?? "توظيف وربط موحّد",
  };
}

async function writeAudit(
  client: DbClient,
  input: {
    action: AuditAction;
    entity: string;
    entityId: string | number;
    entityLabel: string;
    details: Record<string, unknown>;
    actor: string;
    actorRole: string;
  },
): Promise<void> {
  let insertFn: typeof dbModule.insertAuditRow | undefined;
  try {
    if (Object.prototype.hasOwnProperty.call(dbModule, "insertAuditRow")) {
      insertFn = dbModule.insertAuditRow;
    }
  } catch {
    insertFn = undefined;
  }
  if (typeof insertFn === "function") {
    await insertFn(client, input);
    return;
  }
  await client.query(
    `INSERT INTO audit_log (action, entity, entity_id, summary, details, actor, actor_role)
     VALUES ($1, $2::text, $3::text, $4, $5::jsonb, $6, $7::text)`,
    [
      input.action,
      input.entity,
      String(input.entityId),
      describeAudit(input.action, input.entityLabel),
      JSON.stringify(sanitizeDetails(input.details)),
      input.actor,
      input.actorRole,
    ],
  );
}

async function requireVerifiedOwner() {
  const session = await requireSession();
  if (!session) return { error: json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401) };
  if (session.role !== "admin") return { error: denied() };

  const initial = await evaluateOwnerAuthorityForSession(session);
  if (
    !initial.isVerifiedOwner ||
    initial.boundOwnerUserId !== session.userId ||
    !initial.authorizationFingerprint
  ) {
    return { error: denied() };
  }
  return { session, fingerprint: initial.authorizationFingerprint };
}

export async function GET(): Promise<NextResponse> {
  const auth = await requireVerifiedOwner();
  if (auth.error) return auth.error;

  try {
    return await withTransaction(dbModule.getPool(), async (client) => {
      const live = await revalidateSessionInTransaction(auth.session, client);
      if (!live || live.role !== "admin") return denied();
      const current = await evaluateOwnerAuthorityForSession(live, client);
      if (
        !current.isVerifiedOwner ||
        current.boundOwnerUserId !== live.userId ||
        current.authorizationFingerprint !== auth.fingerprint
      ) {
        return denied();
      }
      const catalog = await loadHrOnboardingCatalogPreviewOn(client);
      return json({
        ...catalog,
        miniNativeCommitEnabled: true,
      });
    });
  } catch {
    return json({ code: "onboarding_catalog_error", message: "تعذّر تحميل دليل التوظيف." }, 503);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const auth = await requireVerifiedOwner();
  if (auth.error) return auth.error;

  let raw: unknown;
  try {
    raw = await readJsonBody(request, 8192);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    return json({ code: "invalid_body", message: "بيانات طلب التوظيف غير صالحة." }, bounded?.status ?? 400);
  }

  const body = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const operation = typeof body.operation === "string" ? body.operation : "";

  try {
    if (operation === "preview") {
      return json(buildHrOnboardingPlanPreview(body));
    }

    if (operation === "create" || (operation === "commit" && Object.keys(body).length === 1)) {
      return json(
        {
          code: "onboarding_commit_requires_identity_cutover",
          message:
            "التوحيد متعدد الحسابات (0107) معطّل في Mini. لتنفيذ التوظيف الموحّد لملف وحساب وجهة أرسل بيانات الخطة كاملة مع operation=commit.",
        },
        409,
      );
    }

    if (operation === "commit") {
      const parsed = parseCommitInput(body);
      const passwordHash =
        parsed.account.mode === "create_new"
          ? await hashPassword(parsed.account.password)
          : null;

      const receipt = await withTransaction(dbModule.getPool(), async (client) => {
        const live = await revalidateSessionInTransaction(auth.session, client);
        if (!live || live.role !== "admin") {
          throw new OnboardingCommitError(
            "owner_proof_required",
            403,
            "تنفيذ التوظيف الموحّد متاح للمالك المحمي الموثّق فقط.",
          );
        }
        const current = await evaluateOwnerAuthorityForSession(live, client);
        if (
          !current.isVerifiedOwner ||
          current.boundOwnerUserId !== live.userId ||
          current.authorizationFingerprint !== auth.fingerprint
        ) {
          throw new OnboardingCommitError(
            "owner_proof_required",
            403,
            "تنفيذ التوظيف الموحّد متاح للمالك المحمي الموثّق فقط.",
          );
        }

        // 1. Resolve or create HR staff profile
        let staffId: number;
        let staffFullName: string;
        let staffCreated = false;

        if (parsed.staff.mode === "create_new") {
          const insertedStaff = await client.query<{ id: number; full_name: string }>(
            `INSERT INTO hr_staff
               (full_name, job_title, department, work_status, hire_date, end_date, contract_kind,
                salary_amount_minor, salary_currency, salary_period, salary_effective_on, phone, note, created_by)
             VALUES ($1, $2, $3, 'active', $4, NULL, $5, $6, $7, $8, $9, $10, $11, $12)
             RETURNING id, full_name`,
            [
              parsed.staff.fullName,
              parsed.staff.jobTitle,
              parsed.staff.department,
              parsed.staff.hireDate,
              parsed.staff.contractKind,
              parsed.staff.payTerms?.amountMinor ?? null,
              parsed.staff.payTerms?.currency ?? null,
              parsed.staff.payTerms?.period ?? null,
              parsed.staff.payTerms?.effectiveOn ?? null,
              parsed.staff.phone,
              parsed.staff.note,
              live.username,
            ],
          );
          staffId = Number(insertedStaff.rows[0].id);
          staffFullName = String(insertedStaff.rows[0].full_name);
          staffCreated = true;

          await client.query(
            `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, new_value, reason)
             VALUES ($1, $2, $3, 'create', NULL, $4, $5)`,
            [staffId, live.username, live.role, staffFullName, parsed.reason],
          );
          await writeAudit(client, {
            action: "hr.staff.create",
            entity: "hr_staff",
            entityId: String(staffId),
            entityLabel: `توظيف موحّد: إنشاء ملف الموظف «${staffFullName}»`,
            details: {
              department: parsed.staff.department,
              contractKind: parsed.staff.contractKind,
              workStatus: "active",
              via: "hr.onboarding",
            },
            actor: live.username,
            actorRole: live.role,
          });
        } else {
          const existingStaff = await client.query<{
            id: number;
            full_name: string;
            user_id: number | null;
          }>(
            `SELECT id, full_name, user_id FROM hr_staff WHERE id = $1 FOR UPDATE`,
            [parsed.staff.staffId],
          );
          if (existingStaff.rows.length === 0) {
            throw new OnboardingCommitError("staff_not_found", 404, "ملف الموظف المحدد غير موجود.");
          }
          const staffRow = existingStaff.rows[0];
          if (parsed.account.mode !== "none" && staffRow.user_id !== null) {
            throw new OnboardingCommitError(
              "staff_already_linked",
              409,
              "ملف الموظف مرتبط بالفعل بحساب دخول آخر.",
            );
          }
          staffId = Number(staffRow.id);
          staffFullName = String(staffRow.full_name);
        }

        // 2. Optionally resolve or create doctor party
        let partyId: number | null = null;
        let partyCreated = false;

        if (parsed.party.mode === "create_new") {
          const partyName = (parsed.party.name ?? staffFullName).trim();
          if (partyName.length < 2 || partyName.length > 120) {
            throw new OnboardingCommitError("invalid_party_name", 400, "اسم جهة الطبيب غير صالح.");
          }
          const insertedParty = await client.query<{ id: number; name: string }>(
            `INSERT INTO parties (name, kind, phone, commission_percent, is_active)
             VALUES ($1, 'doctor', $2, $3, TRUE)
             RETURNING id, name`,
            [partyName, parsed.party.phone, parsed.party.commissionPercent],
          );
          partyId = Number(insertedParty.rows[0].id);
          partyCreated = true;

          await writeAudit(client, {
            action: "party.create",
            entity: "party",
            entityId: String(partyId),
            entityLabel: partyName,
            details: {
              kind: "doctor",
              commissionPercent: parsed.party.commissionPercent,
              staffId,
              via: "hr.onboarding",
            },
            actor: live.username,
            actorRole: live.role,
          });
        } else if (parsed.party.mode === "link_existing") {
          const existingParty = await client.query<{
            id: number;
            name: string;
            kind: string;
            is_active: boolean;
          }>(
            `SELECT id, name, kind, is_active FROM parties WHERE id = $1 FOR UPDATE`,
            [parsed.party.partyId],
          );
          if (existingParty.rows.length === 0) {
            throw new OnboardingCommitError("party_not_found", 404, "جهة الطبيب المحددة غير موجودة.");
          }
          const partyRow = existingParty.rows[0];
          if (partyRow.kind !== "doctor") {
            throw new OnboardingCommitError(
              "party_not_doctor",
              400,
              "الجهة المختارة ليست جهة طبيب (doctor).",
            );
          }
          if (!partyRow.is_active) {
            throw new OnboardingCommitError(
              "party_inactive",
              409,
              "جهة الطبيب المختارة غير نشطة ولا يمكن ربطها.",
            );
          }
          const claimedByUser = await client.query<{ id: number }>(
            `SELECT id FROM users WHERE party_id = $1 LIMIT 1`,
            [partyRow.id],
          );
          const expectedLinkUserId =
            parsed.account.mode === "link_existing" ? parsed.account.userId : null;
          if (
            claimedByUser.rows.length > 0 &&
            Number(claimedByUser.rows[0].id) !== expectedLinkUserId
          ) {
            throw new OnboardingCommitError(
              "party_already_linked",
              409,
              "جهة الطبيب المختارة مرتبطة بالفعل بحساب مستخدم آخر.",
            );
          }
          partyId = Number(partyRow.id);
        }

        // 3. Optionally resolve or create login user account (never creates a second owner; permissions = NULL)
        let userId: number | null = null;
        let userCreated = false;

        if (parsed.account.mode === "create_new") {
          const duplicate = await client.query<{ id: number }>(
            `SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`,
            [parsed.account.username],
          );
          if (duplicate.rows.length > 0) {
            throw new OnboardingCommitError("username_exists", 409, "اسم الدخول مستخدم بالفعل.");
          }

          const displayName = (parsed.account.displayName ?? staffFullName).trim().slice(0, 80);
          if (displayName.length < 2) {
            throw new OnboardingCommitError("invalid_display_name", 400, "الاسم الظاهر للحساب غير صالح.");
          }

          const insertedUser = await client.query<{
            id: number;
            username: string;
            display_name: string;
            role: string;
          }>(
            `INSERT INTO users
               (username, display_name, password_hash, role, party_id, specialty, branch, permissions, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, TRUE)
             RETURNING id, username, display_name, role`,
            [
              parsed.account.username,
              displayName,
              passwordHash,
              parsed.account.role,
              partyId,
              parsed.account.specialty,
              parsed.account.branch,
            ],
          );
          userId = Number(insertedUser.rows[0].id);
          userCreated = true;

          await writeAudit(client, {
            action: "user.create",
            entity: "user",
            entityId: String(userId),
            entityLabel: insertedUser.rows[0].username,
            details: {
              الدور: insertedUser.rows[0].role,
              الاسم: insertedUser.rows[0].display_name,
              partyId,
              staffId,
              via: "hr.onboarding",
            },
            actor: live.username,
            actorRole: live.role,
          });
        } else if (parsed.account.mode === "link_existing") {
          if (parsed.account.userId === current.boundOwnerUserId) {
            throw new OnboardingCommitError(
              "owner_account_protected",
              403,
              "حساب المالك المحمي يُربط من صفحة إعداد حساب المالك فقط (/settings/owner-setup).",
            );
          }
          const existingUser = await client.query<{
            id: number;
            username: string;
            party_id: number | null;
          }>(
            `SELECT id, username, party_id FROM users WHERE id = $1 FOR UPDATE`,
            [parsed.account.userId],
          );
          if (existingUser.rows.length === 0) {
            throw new OnboardingCommitError("user_not_found", 404, "حساب الدخول المحدد غير موجود.");
          }
          const userRow = existingUser.rows[0];
          const availableUser = await client.query(
            `SELECT id FROM users WHERE id=$1 AND ${sqlExcludeTrashedUser("users.id")}`, [userRow.id],
          );
          if (!availableUser.rows.length) {
            throw new OnboardingCommitError("user_in_owner_trash", 409, "حساب الدخول في سلة المالك؛ استعده أولاً.");
          }
          const claimedStaff = await client.query<{ id: number }>(
            `SELECT id FROM hr_staff WHERE user_id = $1 LIMIT 1`,
            [userRow.id],
          );
          if (claimedStaff.rows.length > 0) {
            throw new OnboardingCommitError(
              "user_already_linked",
              409,
              "حساب الدخول المختار مرتبط بالفعل بملف موظف آخر.",
            );
          }
          if (partyId !== null) {
            if (userRow.party_id !== null && Number(userRow.party_id) !== partyId) {
              throw new OnboardingCommitError(
                "user_party_conflict",
                409,
                "حساب الدخول المختار مرتبط بجهة طبيب أخرى بالفعل.",
              );
            }
            if (userRow.party_id === null) {
              await client.query(`UPDATE users SET party_id = $1 WHERE id = $2`, [partyId, userRow.id]);
            }
          }
          userId = Number(userRow.id);
        }

        // 4. Link hr_staff.user_id & user_linked_at when an account is created or linked
        if (userId !== null) {
          await client.query(
            `UPDATE hr_staff SET user_id = $1, user_linked_at = NOW(), updated_at = NOW() WHERE id = $2`,
            [userId, staffId],
          );
          await client.query(
            `INSERT INTO hr_staff_changes (staff_id, actor, actor_role, action, field, old_value, new_value, reason)
             VALUES ($1, $2, $3, 'link_user', 'user_id', NULL, $4, $5)`,
            [staffId, live.username, live.role, String(userId), parsed.reason],
          );
          await writeAudit(client, {
            action: "hr.staff.link_user",
            entity: "hr_staff",
            entityId: String(staffId),
            entityLabel: `توظيف موحّد: ربط ملف «${staffFullName}» بالحساب #${userId}`,
            details: {
              userId,
              partyId,
              reason: parsed.reason,
              via: "hr.onboarding",
            },
            actor: live.username,
            actorRole: live.role,
          });
        }

        const parts: string[] = [
          staffCreated ? `تم إنشاء ملف الموارد البشرية #${staffId}` : `تم استخدام ملف الموارد البشرية #${staffId}`,
        ];
        if (userId !== null) {
          parts.push(userCreated ? `وإنشاء وربط حساب الدخول #${userId}` : `وربط حساب الدخول #${userId}`);
        }
        if (partyId !== null) {
          parts.push(partyCreated ? `وإنشاء جهة الطبيب #${partyId}` : `وربط جهة الطبيب #${partyId}`);
        }

        return {
          ok: true,
          staffId,
          userId,
          partyId,
          staffCreated,
          userCreated,
          partyCreated,
          summaryAr: `${parts.join(" ")} بنجاح في معاملة واحدة.`,
        };
      });

      return json(receipt, 201);
    }

    return json({ code: "unsupported_operation", message: "العملية المطلوبة غير مدعومة." }, 400);
  } catch (error) {
    if (error instanceof HrOnboardingPreviewError || error instanceof OnboardingCommitError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    const pgCode =
      error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
    if (pgCode === "23505") {
      return json(
        { code: "conflict_unique", message: "تعارض في البيانات: اسم الدخول أو ربط الحساب مستخدم بالفعل." },
        409,
      );
    }
    return json({ code: "onboarding_error", message: "تعذّر تنفيذ طلب التوظيف الموحّد." }, 500);
  }
}
