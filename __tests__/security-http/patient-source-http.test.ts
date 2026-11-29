import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { authedGet, authedMutation, harness } from "./_server";

/**
 * (P3-8ب) من أين جاء المريض — يُحفظ من ملفه، ويُدقَّق، ويظهر في تقرير المرضى الجدد.
 */

let h: Awaited<ReturnType<typeof harness>>;
let db: Client;
let patientId = 0;

beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
}, 120_000);
beforeEach(async () => {
  const stamp = crypto.randomUUID();
  const { rows: [row] } = await db.query<{ id: number }>(
    `INSERT INTO patients (patient_number, full_name) VALUES ($1, $2) RETURNING id`,
    [`SRC-${stamp}`, `مريض مصدر ${stamp}`],
  );
  patientId = row.id;
});

afterAll(async () => {
  await db?.end();
});

const saveSource = () => authedMutation(`/api/patients/${patientId}`, h.sessions.reception, "PATCH",
  JSON.stringify({ referralSource: "توصية مريض", referredBy: "أم خالد" }));

describe("P3-8ب — مصدر المريض", () => {
  it("الاستقبال يحفظ المصدر ومن أحاله، والتعديل يُدقَّق بتسميته العربية", async () => {
    const response = await saveSource();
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

  it("تحفظ تغييرات العنوان مصدر الإحالة وتحمي الملاحظة السريرية من تعديل الاستقبال", async () => {
    await db.query(`UPDATE patients SET referral_source='توصية مريض',referred_by='أم خالد',
      note='ملاحظة سريرية تجريبية' WHERE id=$1`, [patientId]);
    const path = `/api/patients/${patientId}`;
    const blocked = await authedMutation(path, h.sessions.reception, "PATCH",
      JSON.stringify({ note: "تغيير غير مصرح به", referralSource: "مصدر غير محفوظ" }));
    expect(blocked.status).toBe(403);
    const response = await authedMutation(path, h.sessions.reception, "PATCH",
      JSON.stringify({ address: "حي تجريبي" }));
    expect(response.status).toBe(200);
    const receipt = await response.json();
    expect(receipt).toMatchObject({ id: patientId });
    expect(receipt).not.toHaveProperty("note");
    const { rows: [saved] } = await db.query(
      "SELECT address, referral_source, referred_by, note FROM patients WHERE id=$1", [patientId]);
    expect(saved).toEqual({ address: "حي تجريبي", referral_source: "توصية مريض",
      referred_by: "أم خالد", note: "ملاحظة سريرية تجريبية" });
  });

  it("تقرير المرضى الجدد يعرض المصدر ويعدّ المرضى بحسبه", async () => {
    expect((await saveSource()).status).toBe(200);
    const response = await authedGet("/api/reports?report=patients&preset=this_month", h.sessions.admin);
    expect(response.status).toBe(200);
    const { result } = await response.json() as { result: { rows: { patientId: number; sourceLabel: string }[]; notes: string[] } };
    expect(result.rows.find((row) => row.patientId === patientId)?.sourceLabel).toBe("توصية مريض (أم خالد)");
    expect(result.notes.join(" ")).toMatch(/من أين جاؤوا: .*توصية مريض: \d+/);
  });
});
