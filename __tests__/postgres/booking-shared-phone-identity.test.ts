import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";

assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");

beforeAll(async () => {
  await dropPublicSchema(assertRealPostgresUrl());
  await db.ensureSchema();
}, 120_000);
afterAll(async () => { await db.resetPoolForTesting(); });

let serial = 0;
async function fixture(shared = true) {
  const phone = `77${String(6000000 + ++serial)}`;
  const patient = (label: string, p: string | null, alt: string | null = null) => db.createPatient({
    fullName: `SYNTHETIC BOOKING ${label} ${serial}`, phone: p, altPhone: alt,
    gender: "unknown", birthYear: null, address: null, medicalAlert: null, note: null,
  });
  const first = await patient("A", phone);
  const second = shared ? await patient("B", null, `967${phone}`) : null;
  const unrelated = await patient("OTHER", null);
  const request = await db.createBookingRequest({ fullName: "SYNTHETIC REQUEST", phone: `967${phone}`, reason: "synthetic", preferredDate: null, preferredPeriod: "any" }, null);
  const input = { id: request.id, date: "2027-02-01", time: "10:00", durationMinutes: 30 };
  return { first, second, unrelated, request, input };
}
async function untouched(id: number) {
  const row = (await db.getPool().query("SELECT status, appointment_id FROM booking_requests WHERE id=$1", [id])).rows[0];
  expect(row).toEqual({ status: "new", appointment_id: null });
}
async function appointmentCount(...ids: number[]) {
  return Number((await db.getPool().query("SELECT count(*) FROM appointments WHERE patient_id=ANY($1::int[])", [ids])).rows[0].count);
}

describe("shared contact is not a patient identity", () => {
  it("rejects missing selection even with one match; writes nothing", async () => {
    const f = await fixture(false);
    await expect(db.confirmBookingRequest(f.input)).rejects.toMatchObject({ code: "patient_selection_required" });
    await untouched(f.request.id);
    expect(await appointmentCount(f.first.id)).toBe(0);
  });
  it("matches normalized primary and alternative contact, never an unrelated id", async () => {
    const f = await fixture();
    await expect(db.confirmBookingRequest(f.input)).rejects.toMatchObject({
      code: "patient_selection_required",
      candidates: [{ id: f.first.id, patientNumber: f.first.patientNumber, fullName: f.first.fullName },
        { id: f.second!.id, patientNumber: f.second!.patientNumber, fullName: f.second!.fullName }],
    });
    await expect(db.confirmBookingRequest({ ...f.input, selectedPatientId: f.unrelated.id })).rejects.toMatchObject({ code: "patient_selection_invalid" });
    await untouched(f.request.id);
    expect(await appointmentCount(f.first.id, f.second!.id, f.unrelated.id)).toBe(0);
  });
  it("uses the selected second file for capacity and persisted appointment, and retries do not create duplicates", async () => {
    const f = await fixture();
    const selectedPatientId = f.second!.id;
    const result = await db.writeAppointmentInDay({
      date: f.input.date,
      judge: async (_day, client) => {
        expect(await db.existingPatientForBookingRequest(f.request.id, client, selectedPatientId)).toBe(selectedPatientId);
        return { ok: true as const };
      },
      commit: client => db.confirmBookingRequest({ ...f.input, selectedPatientId }, client),
    });
    expect(result).toMatchObject({ ok: true, value: { patientId: selectedPatientId } });
    expect(await db.confirmBookingRequest({ ...f.input, selectedPatientId })).toBeNull();
    expect(await appointmentCount(f.first.id)).toBe(0);
    expect(await appointmentCount(selectedPatientId)).toBe(1);
  });
  it("allows a genuinely new family member only by explicit new-file choice", async () => {
    const f = await fixture();
    const result = await db.confirmBookingRequest({ ...f.input, selectedPatientId: null });
    expect(result?.patientId).not.toBe(f.first.id);
    expect(result?.patientId).not.toBe(f.second!.id);
    expect(await appointmentCount(f.first.id, f.second!.id)).toBe(0);
    expect(await appointmentCount(result!.patientId)).toBe(1);
  });
  it("keeps an unmatched request and duplicate confirmation behavior", async () => {
    const request = await db.createBookingRequest({ fullName: "SYNTHETIC UNMATCHED", phone: "967776999999", reason: null, preferredDate: null, preferredPeriod: "any" }, null);
    const input = { id: request.id, date: "2027-02-02", time: "11:00", durationMinutes: 30 };
    const result = await db.confirmBookingRequest(input);
    expect(result).not.toBeNull();
    expect(await db.confirmBookingRequest(input)).toBeNull();
    expect(await appointmentCount(result!.patientId)).toBe(1);
  });
});
