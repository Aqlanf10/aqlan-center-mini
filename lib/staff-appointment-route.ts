import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import { rescheduleAppointment } from "./book-appointment";
import { closeBookedAppointment, getPool } from "./db";
import { bodyErrorResponse, readJsonBody } from "./http-body";
import { JSON_BODY_LIMIT_BYTES } from "./security-limits";
import { StaffAccessError } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { appointmentChangeGuard } from "./staff-appointment-change";
import { usualIntakeRole } from "./staff-intake-authority";
import { withTransaction } from "./transactions";

const json = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});
const invalid = () => json({ message: "راجع رقم الملف وبيانات الموعد." }, 400);
const date = (raw: unknown): raw is string => {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const epoch = Date.parse(raw + "T00:00:00Z");
  return Number.isFinite(epoch) && new Date(epoch).toISOString().startsWith(raw + "T");
};
const time = (raw: unknown): raw is string => typeof raw === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw);

export async function changeDeskAppointment(request: Request, session: SessionPayload, id: number) {
  let raw: unknown;
  try { raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { return bodyErrorResponse(error) ?? invalid(); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid();
  const body = raw as Record<string, unknown>;
  const { action, patientNumber, fromDate, fromTime, reason } = body;
  if (action !== "cancel" && action !== "reschedule") return invalid();
  const key = action === "cancel" ? "appointments.cancel" : "appointments.reschedule";
  if (!staffActionVisible(session, key, usualIntakeRole(session.role))) return json({ message: "الإجراء غير متاح." }, 403);
  const allowed = ["action", "patientNumber", "fromDate", "fromTime", "reason"];
  if (action === "reschedule") allowed.push("date", "time", "nearbyAppointmentConfirmation");
  if (Object.keys(body).some(field => !allowed.includes(field))
    || typeof patientNumber !== "string" || !patientNumber.trim() || patientNumber.length > 64
    || !date(fromDate) || !time(fromTime) || typeof reason !== "string" || reason.trim().length < 3 || reason.length > 300) return invalid();
  const guard = appointmentChangeGuard(session, id, key, { patientNumber: patientNumber.trim(), fromDate, fromTime });
  try {
    if (action === "cancel") {
      const cancelled = await closeBookedAppointment(id, "cancelled", { actor: session.username, actorRole: session.role, reason: reason.trim() }, guard);
      return cancelled ? json({ ok: true }, 200) : json({ message: "الموعد غير متاح." }, 404);
    }
    const { date: targetDate, time: targetTime, nearbyAppointmentConfirmation } = body;
    if (!date(targetDate) || !time(targetTime) || (targetDate === fromDate && targetTime === fromTime)
      || (nearbyAppointmentConfirmation !== undefined && (typeof nearbyAppointmentConfirmation !== "string" || nearbyAppointmentConfirmation.length > 4096))) return invalid();
    // The legacy capacity engine reads the appointment before the day lock. Establish
    // initial scope here and repeat on its actual connection before judging the move.
    await withTransaction(getPool(), guard);
    const moved = await rescheduleAppointment({
      appointmentId: id, date: targetDate, time: targetTime, reason: reason.trim(),
      nearbyAppointmentConfirmation: typeof nearbyAppointmentConfirmation === "string" ? nearbyAppointmentConfirmation : null,
    }, { userId: session.userId, username: session.username, role: session.role, doctorPartyId: session.partyId,
      canOverrideCapacity: false, channel: "ui" }, guard);
    if (moved.ok) return json({ ok: true }, 200);
    if (moved.conflict?.kind === "nearby_patient_appointments") {
      return json({ kind: moved.conflict.kind, confirmationToken: moved.conflict.confirmationToken, restricted: true }, 409);
    }
    return json({ message: "تعذّر نقل الموعد. راجع الوقت والحالة." }, moved.status);
  } catch (error) {
    if (error instanceof StaffAccessError) return json({ message: error.message }, error.status);
    return json({ message: "تعذّر إكمال تعديل الموعد." }, 503);
  }
}
