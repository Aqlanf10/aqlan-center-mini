import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { canAccessPatient } from "./patient-access";
import {
  CLINIC_TIME_ZONE,
  closeReferralOn,
  createInternalReferralOn,
  createReferralOn,
  ensureSchema,
  findUserByUsername,
  getPool,
  getReferralWith,
  transitionInternalReferralOnClient,
  type DbClient,
} from "./db";
import { IDEMPOTENCY_KEY_PATTERN } from "./idempotency-key";
import {
  canActOnReferral,
  checkInternalReferralDraft,
  checkReferralClose,
  checkReferralDraft,
  checkReferralTransition,
  type Referral,
} from "./referrals";
import {
  referralActions as actions,
  referralClinicianRole,
  referralDeskRole,
  type DeskReferral,
} from "./staff-access-referrals";
import { clinicDateString } from "./schedule";
import { staffActionAllowed } from "./staff-action-access";
import { StaffAccessError } from "./staff-access-error";
import { withTransaction } from "./transactions";

const denied = () => new StaffAccessError(403, "forbidden", "لا تملك صلاحية هذه الخطوة في نطاق الإحالة.");
const missing = () => new StaffAccessError(404, "missing", "لا توجد إحالة أو ملف متاح بهذا الرقم.");
const stale = () => new StaffAccessError(409, "stale", "تغيّرت الإحالة أو موعدها. حدّث الصفحة قبل المتابعة.");
const invalid = (message: string) => new StaffAccessError(400, "invalid", message);
export const referralHeaders = { "Cache-Control": "private, no-store" };
export function referralError(error: unknown) {
  const failure =
    error instanceof StaffAccessError ? error : (error as { code?: string })?.code === "55P03" ? stale() : null;
  return NextResponse.json(
    { message: failure?.message ?? "تعذّر إكمال الإحالة. أعد المحاولة." },
    { status: failure?.status ?? 500, headers: referralHeaders },
  );
}

async function inScope(session: SessionPayload, patientId: number, client: DbClient) {
  if (session.role === "cashier" || session.role === "accountant") return true;
  return canAccessPatient(session, patientId, undefined, client, "nowait");
}

async function requireAction(session: SessionPayload, key: string, patientId: number, client: DbClient) {
  const clinical = key.startsWith("clinical.");
  const inherited = clinical ? referralClinicianRole(session.role) : referralDeskRole(session.role);
  if ((clinical && !inherited) || !(await staffActionAllowed(session, key, inherited, client))) throw denied();
  if (!(await inScope(session, patientId, client))) throw referralDeskRole(session.role) ? denied() : missing();
}

async function withReferral<T>(work: (client: DbClient) => Promise<T>) {
  await ensureSchema();
  return withTransaction(getPool(), work);
}

function checkExpected(referral: Referral, expected: unknown, required: boolean) {
  if (expected === undefined && !required) return;
  if (!expected || typeof expected !== "object" || Array.isArray(expected))
    throw invalid("حدّث الإحالة لتأكيد حالتها.");
  const value = expected as Record<string, unknown>;
  if (
    value.status !== referral.status ||
    value.workflowState !== referral.workflowState ||
    value.appointmentId !== referral.appointmentId
  )
    throw stale();
}

export async function issueStaffReferral(
  session: SessionPayload,
  patientId: number,
  body: Record<string, unknown>,
  key: string | null,
) {
  const draft = body.kind === "internal" ? checkInternalReferralDraft(body) : checkReferralDraft(body);
  if (!draft.ok) throw invalid(draft.message);
  if (key !== null && !IDEMPOTENCY_KEY_PATTERN.test(key)) throw invalid("مفتاح إعادة الإرسال غير صالح.");
  return withReferral(async (client) => {
    const receipt =
      key &&
      createHash("sha256")
        .update(JSON.stringify(["referral.issue.v1", session.userId, key]))
        .digest("hex");
    if (receipt) await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [receipt]);
    await requireAction(session, actions.issue, patientId, client);
    const {
      rows: [issuer],
    } = await client.query<{ id: number }>(
      "SELECT p.id FROM users u JOIN parties p ON p.id=u.party_id WHERE u.id=$1 AND p.kind='doctor' AND p.is_active FOR SHARE OF p",
      [session.userId],
    );
    if (!issuer) throw new StaffAccessError(403, "issuer", "خطاب الإحالة يصدره طبيب مرتبط بحساب نشط.");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([patientId, issuer.id, draft.value]))
      .digest("hex");
    if (receipt) {
      const {
        rows: [prior],
      } = await client.query<{ id: string; fingerprint: string }>(
        `SELECT details->>'الإحالة' AS id, details->>'referralIntent' AS fingerprint FROM audit_log
          WHERE action='referral.create' AND details->>'referralReceipt'=$1 LIMIT 1`,
        [receipt],
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw stale();
        const existing = await getReferralWith(client, Number(prior.id));
        if (!existing || existing.patientId !== patientId) throw missing();
        return existing;
      }
    }
    const actor = { patientId, doctorPartyId: issuer.id, actor: session.username, actorRole: session.role };
    const audit = receipt ? { referralReceipt: receipt, referralIntent: fingerprint } : undefined;
    if ("toPartyId" in draft.value) {
      const result = await createInternalReferralOn(client, { ...draft.value, ...actor }, audit);
      if (!result.ok) {
        if (result.reason === "no_patient") throw missing();
        throw invalid(
          {
            bad_receiver: "الطبيب المحال إليه غير موجود أو غير نشط.",
            self: "لا تُحال الحالة إلى المحيل نفسه.",
            bad_link: "الارتباط المختار لا يخص هذا المريض أو غير متاح.",
          }[result.reason],
        );
      }
      return (await getReferralWith(client, result.id))!;
    }
    const referral = await createReferralOn(client, { ...draft.value, ...actor }, audit);
    if (!referral) throw missing();
    return referral;
  });
}

export async function closeStaffReferral(session: SessionPayload, id: number, body: Record<string, unknown>) {
  const input = checkReferralClose(body);
  if (!input.ok) throw invalid(input.message);
  return withReferral(async (client) => {
    if (!(await staffActionAllowed(session, actions.close, referralDeskRole(session.role), client)))
      throw denied();
    const {
      rows: [row],
    } = await client.query<{ patient_id: number }>(
      "SELECT patient_id FROM patient_referrals WHERE id=$1 FOR UPDATE",
      [id],
    );
    if (!row) throw missing();
    await requireAction(session, actions.close, row.patient_id, client);
    const referral = (await getReferralWith(client, id))!;
    checkExpected(referral, body.expected, !referralDeskRole(session.role));
    if (referral.kind !== "external")
      throw new StaffAccessError(409, "internal", "الإحالة الداخلية تُدار بخطواتها لا بالإغلاق المباشر.");
    const result = await closeReferralOn(client, {
      id,
      ...input.value,
      actor: session.username,
      actorRole: session.role,
    });
    if (!result.ok) throw stale();
    const show =
      referralClinicianRole(session.role) && (await staffActionAllowed(session, actions.view, true, client));
    return show ? result.referral : { id, status: result.referral.status };
  });
}

export async function stepStaffReferral(session: SessionPayload, id: number, body: Record<string, unknown>) {
  const step = checkReferralTransition(body);
  if (!step.ok) throw invalid(step.message);
  const action = step.value.action;
  if (
    !referralDeskRole(session.role) &&
    action === "schedule" &&
    Object.keys(body).some((key) => !["action", "expected", "appointmentId"].includes(key))
  ) {
    throw invalid("ربط موعد الإحالة يحتاج الموعد والحالة المعروضة فقط.");
  }
  return withReferral(async (client) => {
    const key = action === "schedule" ? actions.schedule : actions.transition;
    if (
      !(await staffActionAllowed(
        session,
        key,
        action === "schedule" ? referralDeskRole(session.role) : referralClinicianRole(session.role),
      ))
    )
      throw denied();
    // The composed writer locks appointments before the referral. Its callback checks
    // patient scope and authority on that locked row before any state is disclosed.
    const result = await transitionInternalReferralOnClient(
      client,
      { id, ...step.value, actor: session.username, actorRole: session.role },
      {
        authorize: async (current) => {
          await requireAction(session, key, current.patient_id, client);
          const actor = await findUserByUsername(session.username, client);
          const crossRole = action === "schedule" && !referralDeskRole(session.role);
          if (
            !crossRole &&
            !canActOnReferral({
              action,
              role: session.role,
              actorPartyId: actor?.partyId ?? null,
              referringPartyId: current.doctor_party_id,
              receivingPartyId: current.to_party_id,
            })
          ) {
            const who = {
              accept: "الطبيب المحال إليه",
              decline: "الطبيب المحال إليه",
              complete: "الطبيب المحال إليه",
              schedule: "الاستقبال أو الطبيب المحال إليه",
              cancel: "الطبيب المحيل",
              acknowledge: "الطبيب المحيل",
            }[action];
            throw new StaffAccessError(403, "step", `هذه الخطوة يقوم بها ${who}.`);
          }
          checkExpected((await getReferralWith(client, id))!, body.expected, crossRole);
        },
      },
    );
    if (!result.ok) {
      if (result.reason === "not_found") throw missing();
      if (result.reason === "bad_appointment")
        throw invalid("اختر موعدًا محجوزًا قادمًا لهذا المريض مع الطبيب المحال إليه، غير مرتبط بإحالة أخرى.");
      throw new StaffAccessError(409, "state", "لا تصحّ هذه الخطوة في حالة الإحالة الآن — حدّث الصفحة.");
    }
    const referral = (await getReferralWith(client, id))!;
    return referralClinicianRole(session.role) &&
      (await staffActionAllowed(session, actions.view, true, client))
      ? referral
      : {
          id,
          status: referral.status,
          workflowState: referral.workflowState,
          appointmentId: referral.appointmentId,
        };
  });
}

export async function readReferralDesk(session: SessionPayload, number: string) {
  if (!number.trim() || number.length > 64) throw invalid("أدخل رقم ملف المريض.");
  return withReferral(async (client) => {
    if (!(await staffActionAllowed(session, actions.desk, referralDeskRole(session.role), client)))
      throw denied();
    const {
      rows: [patient],
    } = await client.query<{ id: number }>("SELECT id FROM patients WHERE patient_number=$1", [number.trim()]);
    if (!patient || !(await inScope(session, patient.id, client))) throw missing();
    const schedule = await staffActionAllowed(
      session,
      actions.schedule,
      referralDeskRole(session.role),
      client,
    );
    const actor = session.role === "doctor" ? await findUserByUsername(session.username, client) : null;
    const { rows } = await client.query<DeskReferral>(
      `SELECT r.id,r.kind,r.workflow_state AS "workflowState",r.status,(SELECT a.id FROM appointments a WHERE a.referral_id=r.id AND a.status NOT IN ('cancelled','no_show') ORDER BY a.scheduled_date DESC,a.scheduled_time DESC,a.id DESC LIMIT 1) AS "appointmentId",
         CASE WHEN $2::boolean AND r.kind='internal' AND r.workflow_state IN ('requested','accepted','scheduled')
           AND ($3::boolean OR r.to_party_id=$4::int) THEN COALESCE((
             SELECT jsonb_agg(to_jsonb(slot) ORDER BY slot.date,slot.time,slot.id) FROM (
               SELECT a.id,a.scheduled_date::text AS date,to_char(a.scheduled_time,'HH24:MI') AS time
               FROM appointments a WHERE a.patient_id=r.patient_id AND a.doctor_id=r.to_party_id AND a.status='booked'
                 AND a.scheduled_date >= $5::date AND (a.referral_id IS NULL OR a.referral_id=r.id)
               ORDER BY a.scheduled_date,a.scheduled_time,a.id LIMIT 40) slot),'[]'::jsonb) ELSE '[]'::jsonb END AS appointments
       FROM patient_referrals r WHERE r.patient_id=$1 ORDER BY r.id DESC LIMIT 100`,
      [
        patient.id,
        schedule,
        session.role !== "doctor",
        actor?.partyId ?? null,
        clinicDateString(new Date(), CLINIC_TIME_ZONE),
      ],
    );
    return { referrals: rows };
  });
}
