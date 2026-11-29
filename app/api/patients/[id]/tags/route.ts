import { NextResponse } from "next/server";
import { auditChanges, PATIENT_AUDIT_FIELDS } from "@/lib/audit-diff";
import { getPool, insertAuditRow } from "@/lib/db";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { normalizePatientFlags, parseFlagList } from "@/lib/patient-identity";
import { mayEditPatientTags } from "@/lib/patient-tags";
import { canAccessPatient } from "@/lib/patient-access";
import { patientAppointmentId } from "@/lib/patient-appointments-contract";
import { requireSession } from "@/lib/session";
import { SETTING_DEFAULTS } from "@/lib/settings";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const denied = () => json({ message: "الملف غير متاح." }, 403);
const invalid = () => json({ message: "تعذّر التحقق من أعلام المريض." }, 400);
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const same = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => b[i] === item);

async function tags(request: Request, context: Context, write: boolean) {
  const session = await requireSession();
  if (!session) return json({ message: "انتهت الجلسة." }, 401);
  const id = patientAppointmentId((await context.params).id);
  if (id === null || new URL(request.url).searchParams.size) return invalid();
  let change: { flags: string[]; expectedFlags: string[] } | undefined;
  if (write) {
    let raw: unknown;
    try { raw = await readJsonBody(request, 16 * 1024); } catch (error) { return bodyErrorResponse(error) ?? invalid(); }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
    const { flags, expectedFlags } = raw as Record<string, unknown>;
    if (Object.keys(raw).length !== 2 || !strings(flags) || !strings(expectedFlags)) return invalid();
    change = { flags, expectedFlags };
  }
  try {
    return await withTransaction(getPool(), async client => {
      const editable = await mayEditPatientTags(session, id, client);
      if (!editable && (write || !["admin", "doctor", "reception"].includes(session.role)
        || !await canAccessPatient(session, id, undefined, client))) return denied();
      const { rows: [patient] } = await client.query<{ flags: string[] }>(
        "SELECT flags FROM patients WHERE id=$1" + (change ? " FOR UPDATE" : ""), [id]);
      if (!patient) return json({ message: "الملف غير متاح." }, 404);
      const { rows: [config] } = await client.query<{ value: string }>("SELECT value FROM settings WHERE key='patients.flags' FOR SHARE");
      const options = parseFlagList(config?.value ?? SETTING_DEFAULTS["patients.flags"]);
      if (!change) return json({ id, flags: patient.flags, options, editable });
      if (!same(change.expectedFlags, patient.flags)) return json({ message: "تغيّرت أعلام المريض. حدّث القائمة قبل تعديلها." }, 409);
      const result = normalizePatientFlags(change.flags, options, patient.flags);
      if (!result.ok) return json({ message: result.message }, 400);
      if (!same(result.flags, patient.flags)) {
        await client.query("UPDATE patients SET flags=$2::text[] WHERE id=$1", [id, result.flags]);
        await insertAuditRow(client, { action: "patient.update", entity: "patient", entityId: id,
          details: auditChanges({ flags: patient.flags }, { flags: result.flags }, { flags: PATIENT_AUDIT_FIELDS.flags }), actor: session.username, actorRole: session.role });
      }
      return json({ id, flags: result.flags, options, editable });
    });
  } catch (error) {
    if ((error as { code?: string }).code === "55P03") return json({ message: "ملف المريض قيد التعديل. أعد المحاولة." }, 409);
    return json({ message: "تعذّر التحقق من أعلام المريض." }, 500);
  }
}

export const GET = (request: Request, context: Context) => tags(request, context, false);
export const PATCH = (request: Request, context: Context) => tags(request, context, true);
