import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { authedGet, authedMutation, harness } from "./_server";

/**
 * (P3-8ب) من أين جاء المريض — يُحفظ من ملفه، ويُدقَّق، ويظهر في تقرير المرضى الجدد.
 */

let h: Awaited<ReturnType<typeof harness>>;
let db: Client;
let patientId = 0;
const stamp = Date.now();

beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  const { rows: [row] } = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ($1, $2) RETURNING id`,
    [`SRC-${stamp}`, `مريض مصدر ${stamp}`],
  );
  patientId = row.id;
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("P3-8ب — مصدر المريض", () => {
  it("الاستقبال يحفظ المصدر ومن أحاله، والتعديل يُدقَّق بتسميته العربية", async () => {
    const response = await authedMutation(`/api/patients/${patientId}`, h.sessions.reception, "PATCH",
      JSON.stringify({ referralSource: "توصية مريض", referredBy: "أم خالد" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: patientId });
    const file = await (await authedGet(`/api/patients/${patientId}`, h.sessions.admin)).json();
    expect(file.patient).toMatchObject({ referralSource: "توصية مريض", referredBy: "أم خالد" });
    const { rows } = await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log WHERE action = 'patient.update' AND entity_id = $1 ORDER BY id DESC LIMIT 1`,
      [String(patientId)],
    );
    expect(JSON.stringify(rows[0]?.details)).toContain("مصدر_المريض");
  });

  it("تعديل حقلٍ آخر لا يمحو المصدر", async () => {
    const response = await authedMutation(`/api/patients/${patientId}`, h.sessions.reception, "PATCH",
      JSON.stringify({ address: "عنوان إداري اصطناعي" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: patientId });
    const file = await (await authedGet(`/api/patients/${patientId}`, h.sessions.admin)).json();
    expect(file.patient).toMatchObject({ referralSource: "توصية مريض" });
  });

  it("reception cannot overwrite or clear clinical notes or alerts", async () => {
    const original = { note: "SYNTHETIC CLINICAL NOTE", medicalAlert: "SYNTHETIC ALERT", address: "SYNTHETIC ORIGINAL ADDRESS" };
    const seeded = await authedMutation(`/api/patients/${patientId}`, h.sessions.admin, "PATCH", JSON.stringify(original));
    expect(seeded.status).toBe(200);
    for (const body of [
      { note: "changed" }, { medicalAlert: "changed" }, { note: "" }, { medicalAlert: null },
      { address: "SYNTHETIC REJECTED ADDRESS", note: "" },
      { address: "SYNTHETIC REJECTED ADDRESS", medicalAlert: null },
    ]) {
      const response = await authedMutation(`/api/patients/${patientId}`, h.sessions.reception, "PATCH", JSON.stringify(body));
      expect(response.status).toBe(403);
      expect(response.headers.get("Cache-Control")).toContain("no-store");
      expect(await response.json()).toEqual({ message: expect.any(String) });
    }
    const file = await (await authedGet(`/api/patients/${patientId}`, h.sessions.admin)).json();
    expect(file.patient).toMatchObject(original);

    const address = "SYNTHETIC ALLOWED ADDRESS";
    const allowed = await authedMutation(`/api/patients/${patientId}`, h.sessions.reception, "PATCH", JSON.stringify({ address }));
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("Cache-Control")).toContain("no-store");
    const receipt = await allowed.json();
    expect(receipt).toMatchObject({ id: patientId });
    expect(receipt).not.toHaveProperty("note");
    expect(receipt).not.toHaveProperty("medicalAlert");
    const after = await (await authedGet(`/api/patients/${patientId}`, h.sessions.admin)).json();
    expect(after.patient).toMatchObject({ ...original, address });
  });

  it("تقرير المرضى الجدد يعرض المصدر ويعدّ المرضى بحسبه", async () => {
    const response = await authedGet("/api/reports?report=patients&preset=this_month", h.sessions.admin);
    expect(response.status).toBe(200);
    const { result } = await response.json() as { result: { rows: { patientId: number; sourceLabel: string }[]; notes: string[] } };
    expect(result.rows.find((row) => row.patientId === patientId)?.sourceLabel).toBe("توصية مريض (أم خالد)");
    expect(result.notes.join(" ")).toMatch(/من أين جاؤوا: .*توصية مريض: \d+/);
  });
});
