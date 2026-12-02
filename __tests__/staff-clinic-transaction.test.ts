import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { arriveAppointment, createAppointment, createPatient, ensureSchema, getPool, recordDocument, resetPoolForTesting, savePrescription } from "../lib/db";

/** Local disposable database. Simulate a revocation between initial admission and persistence. */
beforeAll(async () => {
  vi.stubEnv("USE_LOCAL_DB", "true");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("RAILWAY_PROJECT_ID", "");
  await ensureSchema();
}, 30000);
afterAll(async () => { await resetPoolForTesting(); vi.unstubAllEnvs(); });

it("rolls back every patient-side effect if the final authority check refuses", async () => {
  const patient = await createPatient({ fullName: "Synthetic staff access", phone: null, altPhone: null, gender: "male",
    birthYear: null, address: null, medicalAlert: null, note: null });
  const appointment = await createAppointment({ patientId: patient.id, date: "2026-11-29", time: "09:00", durationMinutes: 20, note: null });
  expect(appointment).toBeTruthy();
  const denied = new Error("authority revoked");
  const revoke = async () => { throw denied; };
  const actor = { actor: "synthetic-staff", actorRole: "cashier" };
  // A selected patient that differs from the stored appointment never triggers an arrival.
  expect(await arriveAppointment(appointment!.id, actor, revoke, patient.id + 1)).toBe(false);
  await expect(arriveAppointment(appointment!.id, actor, revoke, patient.id)).rejects.toBe(denied);
  await expect(recordDocument({ patientId: patient.id, visitId: null, kind: "xray", title: "synthetic",
    mimeType: "image/png", sizeBytes: 1, sha256: "a".repeat(64), storageKey: "synthetic",
    note: null, takenOn: null, uploadedBy: actor.actor }, revoke)).rejects.toBe(denied);
  await expect(savePrescription({ patientId: patient.id, visitId: null, diagnosis: "", notes: "",
    instructionsLang: "both", items: [], authorize: revoke }, actor.actor)).rejects.toBe(denied);
  const { rows } = await getPool().query(
    `SELECT a.status, (SELECT count(*)::int FROM visits WHERE appointment_id = a.id) AS visits,
       (SELECT count(*)::int FROM patient_documents WHERE patient_id = a.patient_id) AS documents,
       (SELECT count(*)::int FROM prescriptions WHERE patient_id = a.patient_id) AS prescriptions
       FROM appointments a WHERE a.id = $1`, [appointment!.id]);
  expect(rows).toEqual([{ status: "booked", visits: 0, documents: 0, prescriptions: 0 }]);
  expect(await arriveAppointment(appointment!.id, actor, async (_client, actualPatient) => {
    expect(actualPatient).toBe(patient.id);
  }, patient.id)).toBe(true);
});
