import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { authedMutation, baseUrl, harness } from "./_server";

/**
 * (P1-3) إقفال الوردية على HTTP الحقيقي — التطبيق المبني نفسه.
 *
 * الجرد الأعمى: الخادم يحسب المتوقَّع لحظة الإقفال، فإن خالفه المعدود رفض برسالةٍ
 * عربية تطلب سبب الفرق؛ ومع السبب يُقفَل ويُدقَّق بالمتوقَّع والفرق والسبب.
 * وتقرير الإقفال (Z) منفصل عن تشغيل الوردية: يُطبع للإدارة والكاشير والمحاسب فقط.
 */

let h: Awaited<ReturnType<typeof harness>>;
let db: Client;
let shiftId = 0;

beforeAll(async () => {
  h = await harness();
  db = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
  await db.connect();
  /* ورديةٌ خاصة بهذا الملف بافتتاحيٍّ معروف: ملفات الأمن تتشارك قاعدةً واحدة، وترتيبها
     يختلف بين CI والجهاز — فالوردية المفتوحة قد تحمل صرفًا من ملفٍ آخر يجعل متوقَّعها
     سالبًا. تُقفل أي وردية مفتوحة (قفلًا بنيويًّا بلا فرق) وتُفتح وردية الاختبار. */
  await db.query(`UPDATE cashier_shifts SET status = 'closed', closed_at = NOW() WHERE status = 'open'`);
  const { rows: [open] } = await db.query<{ id: number }>(
    `INSERT INTO cashier_shifts (opened_by, opening_yer, opening_sar, opening_usd)
     VALUES ('p13-http', 1000, 0, 0) RETURNING id`,
  );
  shiftId = open.id;
}, 240_000);

afterAll(async () => {
  // تبقى وردية مفتوحة لبقية ملفات الأمن.
  await db?.query(
    `INSERT INTO cashier_shifts (opened_by, opening_yer, opening_sar, opening_usd)
     SELECT 'p13-http-reopen', 0, 0, 0 WHERE NOT EXISTS (SELECT 1 FROM cashier_shifts WHERE status = 'open')`,
  );
  await db?.end();
});

const close = (body: unknown) => authedMutation("/api/shifts", h.sessions.reception, "PATCH", JSON.stringify(body));

describe("إقفال الوردية — جردٌ أعمى وفرقٌ لا يُقفَل بلا سبب", () => {
  it("تظهر الوردية للاستقبال وتفاصيل الدرج للإدارة", async () => {
    const response = await fetch(`${baseUrl}/api/shifts`, { headers: { cookie: h.sessions.reception.cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const payload = await response.json();
    expect(payload).toEqual({ open: { id: shiftId } });
    const admin = await fetch(`${baseUrl}/api/shifts`, { headers: { cookie: h.sessions.admin.cookie } });
    expect(admin.headers.get("cache-control")).toBe("private, no-store");
    expect((await admin.json()).drawer?.expected).toBeTruthy();
  });

  it.each(["POST", "PATCH"] as const)("يرفض JSON غير صالح في %s بلا تخزين مؤقت أو تغيير الوردية", async (method) => {
    const response = await authedMutation("/api/shifts", h.sessions.reception, method, "{");
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ message: "طلب غير صالح." });
    const { rows: [row] } = await db.query<{ status: string }>(
      `SELECT status FROM cashier_shifts WHERE id = $1`, [shiftId],
    );
    expect(row.status).toBe("open");
  });

  it.each(["POST", "PATCH"] as const)("يرفض الجسم الزائد في %s بلا تخزين مؤقت أو تغيير الوردية", async (method) => {
    // Above the default route limit (256 KiB), below the proxy limit (2 MiB).
    const oversized = JSON.stringify({ padding: "x".repeat(300 * 1024) });
    const response = await authedMutation("/api/shifts", h.sessions.reception, method, oversized);
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ message: "حجم الطلب يتجاوز الحد المسموح (256 كيلوبايت)." });
    const { rows: [row] } = await db.query<{ status: string }>(
      `SELECT status FROM cashier_shifts WHERE id = $1`, [shiftId],
    );
    expect(row.status).toBe("open");
  });

  it("معدودٌ مخالف بلا سبب ⇒ 409 برسالة تطلب سبب الفرق، والوردية تبقى مفتوحة", async () => {
    // المتوقَّع = الافتتاحي ١٠٠٠ (لا حركة في وردية الاختبار)؛ المعدود ١٧٧٧ ⇒ زيادة ٧٧٧.
    const response = await close({ id: shiftId, counted: { YER: "1777", SAR: "0", USD: "0" } });
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const payload = await response.json();
    expect(payload.code).toBe("difference_reason_required");
    expect(payload.message).toContain("سبب الفرق");
    expect(payload.message).not.toMatch(/777|زيادة/);
    const { rows: [row] } = await db.query<{ status: string }>(`SELECT status FROM cashier_shifts WHERE id = $1`, [shiftId]);
    expect(row.status).toBe("open");
  });

  it("مع السبب ⇒ يُقفَل، ويُدقَّق بالمعدود والمتوقَّع والفرق والسبب", async () => {
    const response = await close({
      id: shiftId, counted: { YER: "1777", SAR: "0", USD: "0" },
      differenceReason: "مبلغ زائد تركه مريض للتسوية غدًا",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const closed = await response.json();
    expect(closed).toEqual({ id: shiftId });
    const { rows: [audit] } = await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log WHERE action = 'shift.close' AND entity_id = $1 ORDER BY id DESC LIMIT 1`,
      [String(shiftId)],
    );
    expect(audit.details["سبب_الفرق"]).toBe("مبلغ زائد تركه مريض للتسوية غدًا");
    expect((audit.details["الفرق"] as Record<string, number>).YER).toBe(777);
  });

  it.each(["admin", "cashier", "accountant"] as const)("تقرير الإقفال (Z) يُطبع لدور %s", async (role) => {
    const ok = await fetch(`${baseUrl}/print/shift/${shiftId}`, { headers: { cookie: h.sessions[role].cookie } });
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain("تقرير إقفال الوردية");
    expect(html).toContain("مبلغ زائد تركه مريض");
  });

  it.each(["reception", "doctorA"] as const)("تقرير الإقفال (Z) لا يُفتح لدور %s", async (role) => {
    const denied = await fetch(`${baseUrl}/print/shift/${shiftId}`, { redirect: "manual", headers: { cookie: h.sessions[role].cookie } });
    expect(denied.status).toBe(role === "reception" ? 307 : 404);
    expect(await denied.text()).not.toContain("مبلغ زائد تركه مريض");
  });
});
