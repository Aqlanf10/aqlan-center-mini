import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool } from "@/lib/db";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { requireSession } from "@/lib/session";
import { mayEditPatientTags } from "@/lib/patient-tags";
import { sectionActions, type ClinicSection } from "@/lib/staff-access-clinic";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { ClinicActionDenied, clinicDenied, documentAllowed, inStaffPatientScope } from "@/lib/staff-clinic-authority";
import { admitBookedAppointment, legacyClinicDesk } from "@/lib/staff-clinic-operations";
import { withTransaction } from "@/lib/transactions";

export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const unavailable = () => json({ message: "الملف غير متاح." }, 404);
const invalid = () => json({ message: "طلب غير صالح." }, 400);

const listQueries = {
  appointments: `SELECT id, scheduled_date::text || ' ' || to_char(scheduled_time, 'HH24:MI') AS date, status
    FROM appointments WHERE patient_id = $1 ORDER BY scheduled_date DESC, scheduled_time DESC, id DESC LIMIT 30`,
  visits: `SELECT id, to_char(arrived_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS date, status
    FROM visits WHERE patient_id = $1 ORDER BY arrived_at DESC, id DESC LIMIT 30`,
  waiting: `SELECT id, to_char(created_at AT TIME ZONE $2, 'YYYY-MM-DD HH24:MI') AS date, status
    FROM waiting_list WHERE patient_id = $1 ORDER BY created_at DESC, id DESC LIMIT 30`,
  lab: `SELECT id, due_date::text AS date, work_type AS title, status
    FROM lab_orders WHERE patient_id = $1 ORDER BY due_date DESC, id DESC LIMIT 30`,
  ortho: `SELECT id, start_date::text AS date, status
    FROM ortho_cases WHERE patient_id = $1 ORDER BY start_date DESC, id DESC LIMIT 30`,
} as const;
const clinician = (role: string) => role === "doctor" || role === "admin";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return json({ message: "انتهت الجلسة." }, 401);
  const params = new URL(request.url).searchParams;
  const rawView = params.get("view");
  const number = params.get("number")?.trim();
  if (!rawView || !Object.hasOwn(sectionActions, rawView) || !number || number.length > 64 || params.size !== 2) return invalid();
  const section = rawView as ClinicSection;
  const desk = legacyClinicDesk(session.role);
  const legacy = section === "identity" ? desk || session.role === "accountant" || session.role === "cashier"
    : ["chart", "prescriptions", "history", "vitals"].includes(section) ? clinician(session.role)
    : section === "lab" || section === "arrive" ? desk : false;
  try {
    return await withTransaction(getPool(), async client => {
      const media = section === "documents" || section === "upload";
      // Action first, then scope the server-resolved patient before returning any identity or rows.
      if (!media && section !== "tags" && !await staffActionAllowed(session, sectionActions[section], legacy, client)) return clinicDenied();
      const { rows: [patient] } = await client.query<{ id: number; fullName: string; patientNumber: string; phone: string | null }>(
        `SELECT id, full_name AS "fullName", patient_number AS "patientNumber", phone
           FROM patients WHERE patient_number = $1 FOR SHARE`, [number]);
      if (!patient || !await inStaffPatientScope(session, patient.id, client)) return unavailable();
      if (section === "tags" && !await mayEditPatientTags(session, patient.id, client)) return unavailable();
      if (media && !await documentAllowed(session, patient.id, section === "documents" ? "view" : "upload", client)) return unavailable();
      if (section === "identity") return json({ patient });
      if (Object.hasOwn(listQueries, section)) {
        const sql = listQueries[section as keyof typeof listQueries];
        const bindings = section === "waiting" || section === "visits" ? [patient.id, CLINIC_TIME_ZONE] : [patient.id];
        const { rows } = await client.query(sql, bindings);
        return json(section === "waiting" ? { rows, patientId: patient.id } : { rows });
      }
      return json({ patientId: patient.id });
    });
  } catch { return json({ message: "تعذّر فتح الملف." }, 500); }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return json({ message: "انتهت الجلسة." }, 401);
  if (!await staffActionAllowed(session, "appointments.arrive", legacyClinicDesk(session.role))) return clinicDenied();
  let raw: unknown;
  try { raw = await readJsonBody(request, 1024); } catch (error) { return bodyErrorResponse(error) ?? invalid(); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const { appointmentId, patientId } = raw as Record<string, unknown>;
  const validId = (id: unknown): id is number => typeof id === "number" && Number.isInteger(id) && id > 0 && id <= 2147483647;
  if (Object.keys(raw).length !== 2 || !validId(appointmentId) || !validId(patientId)) return invalid();
  try {
    if (!await inStaffPatientScope(session, patientId)) return clinicDenied();
    return await admitBookedAppointment(session, appointmentId, patientId)
      ? json({ ok: true }) : json({ message: "الموعد غير متاح لتسجيل الوصول." }, 409);
  } catch (error) {
    return error instanceof ClinicActionDenied ? clinicDenied() : json({ message: "تعذّر تسجيل الوصول." }, 500);
  }
}
