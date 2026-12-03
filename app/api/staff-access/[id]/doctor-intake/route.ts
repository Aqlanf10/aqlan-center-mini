import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { getPool, insertAuditRow, usesSharedLocalDatabaseConnection } from "@/lib/db";
import { parseDoctorPermissions } from "@/lib/doctor-permissions";
import { doctorPermissionRevision, isDoctorPermissionRevision, type DoctorPermissionsAuthorityRow } from "@/lib/doctor-permissions-revision";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "@/lib/staff-permission-envelope";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});
const expired = () => reply({ message: "انتهت الجلسة." }, 401);
const denied = () => reply({ message: "ضبط إذن إضافة مريض للمالك الموثّق فقط." }, 403);
const invalid = () => reply({ message: "تحقّق من الحساب والإذن وسبب التغيير." }, 400);
const conflict = () => reply({ message: "تغيّر الحساب أو الإذن. أعد تحميله قبل الحفظ." }, 409);
const unavailable = () => reply({ message: "تعذّر التحقق من إذن الطبيب." }, 503);
const select = "SELECT id, role, is_active, party_id, permissions FROM users";

async function targetId(context: Context) {
  const { id } = await context.params;
  return /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647 ? Number(id) : null;
}

function staffView(row: DoctorPermissionsAuthorityRow | undefined) {
  const revision = row?.is_active ? doctorPermissionRevision(row) : null;
  return row && revision ? {
    id: row.id,
    revision,
    canAddPatient: parseDoctorPermissions(row.permissions, "doctor").canAddPatient,
  } : null;
}

export async function GET(_request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return expired();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await targetId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();
    const { rows: [row] } = await getPool().query<DoctorPermissionsAuthorityRow>(`${select} WHERE id=$1`, [id]);
    const view = row?.id === id ? staffView(row) : null;
    return view ? reply({ staff: view }) : conflict();
  } catch { return unavailable(); }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return expired();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await targetId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();
    let input: unknown;
    try { input = await readJsonBody(request, FORM_BODY_LIMIT_BYTES); }
    catch (error) { return reply({ message: "صيغة الطلب غير صالحة." }, bodyErrorResponse(error)?.status ?? 400); }
    if (!isPlainCapabilityRecord(input) || Object.keys(input).some(k => !["revision", "canAddPatient", "reason"].includes(k))
        || !isDoctorPermissionRevision(input.revision) || typeof input.canAddPatient !== "boolean"
        || typeof input.reason !== "string" || !input.reason.trim() || input.reason.trim().length > 240) return invalid();
    const { revision, canAddPatient, reason } = input;
    if (usesSharedLocalDatabaseConnection()) return unavailable();
    return await withTransaction(getPool(), async client => {
      const { rows } = await client.query<DoctorPermissionsAuthorityRow>(
        `${select} WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`, [[session.userId, id]],
      );
      if (!rows.some(row => row.id === session.userId && row.is_active)) return denied();
      const current = await evaluateOwnerAuthorityForSession(session, client);
      if (!current.isVerifiedOwner || current.boundOwnerUserId !== session.userId ||
          current.authorizationFingerprint !== owner.authorizationFingerprint) return denied();

      const target = rows.find(row => row.id === id);
      const view = staffView(target);
      if (!target || !view || view.revision !== revision) return conflict();
      if (view.canAddPatient === canAddPatient) return reply({ staff: view });
      const envelope = classifyStaffPermissionEnvelope(target.permissions);
      if (envelope.kind !== "legacy") return conflict();
      const permissions = JSON.stringify({ ...envelope.value, canAddPatient });
      const { rows: [written] } = await client.query<DoctorPermissionsAuthorityRow>(
        `UPDATE users SET permissions=$2 WHERE id=$1 AND role='doctor' AND is_active
           AND party_id IS NOT DISTINCT FROM $3 AND permissions IS NOT DISTINCT FROM $4
           RETURNING id, role, is_active, party_id, permissions`,
        [id, permissions, target.party_id, target.permissions],
      );
      const next = written?.id === id ? staffView(written) : null;
      if (!next || next.canAddPatient !== canAddPatient || next.revision === revision) throw new Error("Doctor intake update not applied");
      await insertAuditRow(client, {
        action: "doctor.permissions.update", entity: "user", entityId: id,
        actor: session.username, actorRole: session.role,
        details: { previous: view.canAddPatient, next: canAddPatient, permission: "canAddPatient", reason: reason.trim() },
      });
      return reply({ staff: next });
    });
  } catch { return unavailable(); }
}
