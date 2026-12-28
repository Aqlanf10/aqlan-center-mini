import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { addDays, clinicDateString } from "../../lib/schedule";
import { authedMutation, harness } from "./_server";

let h: Awaited<ReturnType<typeof harness>>;
let db: Client;
beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
}, 120_000);
afterAll(async () => { await db?.end(); });

describe("ordinary booking requires verified patient identity", () => {
  it("does not choose the first family file; checks and writes the selected file only", async () => {
    const token = randomUUID();
    const phone = `77${randomInt(1000000, 9999999)}`;
    const addPatient = async (suffix: string, primary: string | null, alt: string | null) =>
      (await db.query<{ id: number; patient_number: string; full_name: string }>(
        "INSERT INTO patients(patient_number,full_name,phone,alt_phone) VALUES($1,$2,$3,$4) RETURNING id,patient_number,full_name",
        [`SYN-BOOK-${token}-${suffix}`, `SYNTHETIC FAMILY ${suffix}`, primary, alt],
      )).rows[0];
    const a = await addPatient("A", phone, null);
    const b = await addPatient("B", null, `967${phone}`);
    const outside = await addPatient("OTHER", null, null);
    const id = (await db.query<{ id: number }>(
      "INSERT INTO booking_requests(full_name,phone,reason,preferred_period) VALUES($1,$2,$3,'any') RETURNING id",
      ["SYNTHETIC FAMILY B", `967${phone}`, "synthetic booking"],
    )).rows[0].id;
    const date = addDays(clinicDateString(new Date(), "Asia/Aden"), 1010);
    const payload = { action: "confirm", date, time: "10:00", durationMinutes: 30 };
    const send = (extra: object = {}, session = h.sessions.reception) =>
      authedMutation(`/api/booking-requests/${id}`, session, "PATCH", JSON.stringify({ ...payload, ...extra }));
    const pending = async () => {
      expect((await db.query("SELECT status,appointment_id FROM booking_requests WHERE id=$1", [id])).rows[0])
        .toEqual({ status: "new", appointment_id: null });
    };
    const refusedDoctor = await send({}, h.sessions.doctorA);
    expect(refusedDoctor.status).toBe(403);
    const ambiguous = await send();
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.headers.get("cache-control")).toBe("private, no-store");
    expect(await ambiguous.json()).toMatchObject({
      code: "patient_selection_required", candidates: [
        { id: a.id, patientNumber: a.patient_number, fullName: a.full_name },
        { id: b.id, patientNumber: b.patient_number, fullName: b.full_name },
      ],
    });
    await pending();
    const unrelated = await send({ selectedPatientId: outside.id });
    expect(unrelated.status).toBe(409);
    expect(await unrelated.json()).toMatchObject({ code: "patient_selection_invalid" });
    await pending();
    // Only B has a same-day collision. If the judge still uses A, this would fail.
    await db.query("INSERT INTO appointments(patient_id,scheduled_date,scheduled_time,duration_minutes) VALUES($1,$2,'10:00',30)", [b.id, date]);
    const clash = await send({ selectedPatientId: b.id });
    expect(clash.status).toBe(409);
    expect((await clash.json()).message).toContain("المريض محجوز");
    await pending();
    const booked = await send({ selectedPatientId: b.id, time: "11:00" });
    expect(booked.status).toBe(201);
    const result = await booked.json();
    expect(result.patientId).toBe(b.id);
    expect((await db.query("SELECT patient_id FROM appointments WHERE id=$1", [result.appointmentId])).rows[0].patient_id).toBe(b.id);
    expect((await send({ selectedPatientId: b.id, time: "11:00" })).status).toBe(409);
    expect((await db.query("SELECT id FROM appointments WHERE patient_id=$1", [a.id])).rows).toEqual([]);
    expect((await db.query("SELECT id FROM appointments WHERE patient_id=$1", [b.id])).rows).toHaveLength(2);
  });
});
