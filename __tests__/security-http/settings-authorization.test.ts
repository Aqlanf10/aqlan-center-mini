import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { authedGet, authedMutation, baseUrl, harness } from "./_server";

/**
 * تفويض الإعدادات على HTTP الحقيقي — لا إخفاءَ زرٍّ يُحاسَب عليه.
 *
 * الشاشة تُخفي ما لا يملكه المستخدم، وهذا لطفٌ لا حماية: `curl` واحدٌ يتجاوزه.
 * فالمُثبَت هنا أن **الخادم** يردّ — بلا جلسة، وبجلسةٍ لا تملك الفئة.
 */

let h: Awaited<ReturnType<typeof harness>>;

beforeAll(async () => {
  h = await harness();
}, 240_000);

type Session = Awaited<ReturnType<typeof harness>>["sessions"]["admin"];

const patch = (session: Session, body: unknown) =>
  authedMutation("/api/settings", session, "PATCH", JSON.stringify(body));

describe("تفويض الإعدادات في الخادم", () => {
  it("بلا جلسة: لا قراءة ولا كتابة ولا سجلّ", async () => {
    for (const path of ["/api/settings", "/api/settings/history"]) {
      const response = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
      expect(response.status, path).toBe(401);
    }
    const write = await fetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ "clinic.chairs": "9" }),
    });
    expect(write.status).toBe(401);
  });

  it("الاستقبال الافتراضي لا يقرأ الإعدادات ولا يكتبها — ولو أرسل الطلب مباشرةً", async () => {
    const read = await authedGet("/api/settings", h.sessions.reception);
    expect(read.status).toBe(403);
    const write = await patch(h.sessions.reception, { "clinic.name": "اسمٌ جديد" });
    expect(write.status).toBe(403);
  });

  it("والطبيب كذلك، ولا يفتح المالية", async () => {
    expect((await authedGet("/api/settings", h.sessions.doctorA)).status).toBe(200);
    expect((await patch(h.sessions.doctorA, { "finance.rate.USD": "600" })).status).toBe(403);
  });

  it("وسجلّ التغييرات للمدير وحده", async () => {
    expect((await authedGet("/api/settings/history", h.sessions.reception)).status).toBe(403);
    expect((await authedGet("/api/settings/history", h.sessions.admin)).status).toBe(200);
  });

  it("والقراءة لا تُعيد قيمة أي سرّ — تُعيد حالته", async () => {
    const response = await authedGet("/api/settings", h.sessions.admin);
    const payload = await response.json();
    expect(payload).toHaveProperty("__secrets");
    expect(payload).toHaveProperty("__versions");
    /* لا مفتاح سرّيّ مسجَّل اليوم — والمُثبَت أن القناة تحمل الحالة لا القيمة،
       فأولُ سرٍّ يُسجَّل يمرّ من هذا الطريق نفسه. */
    for (const [key, configured] of Object.entries(payload.__secrets as Record<string, boolean>)) {
      expect(typeof configured, key).toBe("boolean");
      expect(payload[key]).toBeUndefined();
    }
  });

  it("والقيمة المخالفة للنوع تُردّ باسم الحقل لا برسالة عامة", async () => {
    const response = await patch(h.sessions.admin, { "clinic.chairs": "ثلاثة" });
    expect(response.status).toBe(400);
    const payload = await response.json();
    expect(payload.key).toBe("clinic.chairs");
    expect(String(payload.message)).toContain("عدد الكراسي");
  });

  it("والمفتاح المجهول يُردّ — لا كتابة لما ليس معرَّفًا", async () => {
    const response = await patch(h.sessions.admin, { "ops.injected_key": "1" });
    expect(response.status).toBe(400);
  });

  it("ولا كتابة بلا نسخة رآها العميل — التزامن لا يُتجاوز بحذف الطابع", async () => {
    const response = await patch(h.sessions.admin, { "ops.follow_up_lookback_days": "10" });
    expect(response.status).toBe(409);
  });

  it("والمقفل يُرفض حتى للمدير", async () => {
    const settings = await (await authedGet("/api/settings", h.sessions.admin)).json();
    const response = await patch(h.sessions.admin, {
      "backup.destination_google_drive": "true",
      __versions: { "backup.destination_google_drive": settings.__versions["backup.destination_google_drive"] },
    });
    expect(response.status).toBe(400);
  });

  it("وسبب الإعداد الحساس يُفرض في الخادم", async () => {
    const settings = await (await authedGet("/api/settings", h.sessions.admin)).json();
    const response = await patch(h.sessions.admin, {
      "finance.locked_before": "2026-01-01",
      __versions: { "finance.locked_before": settings.__versions["finance.locked_before"] },
    });
    expect(response.status).toBe(400);
    expect(String((await response.json()).message)).toContain("سبب");
  });

  /* (TD-05) العملة الأساسية دستورية — محاولة تغييرها تُرفض حتى للمدير ولو
     أُرفق السبب والطابع، لأن المصدر الوحيد هو الكود (lib/money.ts). */
  it("والعملة الأساسية تُرفض كتابتها حتى للمدير مع السبب", async () => {
    const settings = await (await authedGet("/api/settings", h.sessions.admin)).json();
    const response = await patch(h.sessions.admin, {
      "finance.base_currency": "SAR",
      __versions: { "finance.base_currency": settings.__versions["finance.base_currency"] },
      __reason: "اختبار القفل الدستوري",
    });
    expect(response.status).toBe(400);
    expect(String((await response.json()).message)).toContain("ثابتُ نظام");
    const after = await (await authedGet("/api/settings", h.sessions.admin)).json();
    expect(after["finance.base_currency"]).toBe("YER");
  });

  it("والطابع القديم يُردّ 409 ولا يمحو القيمة الأحدث", async () => {
    const original = await (await authedGet("/api/settings", h.sessions.admin)).json();
    const expected = original.__versions["clinic.phone"];
    const firstValue = original["clinic.phone"] === "04-111111" ? "04-222222" : "04-111111";
    const staleValue = firstValue === "04-222222" ? "04-333333" : "04-222222";
    const first = await patch(h.sessions.admin, {
      "clinic.phone": firstValue,
      __versions: { "clinic.phone": expected },
    });
    expect(first.status).toBe(200);
    const stale = await patch(h.sessions.admin, {
      "clinic.phone": staleValue,
      __versions: { "clinic.phone": expected },
    });
    expect(stale.status).toBe(409);
    const latest = await (await authedGet("/api/settings", h.sessions.admin)).json();
    expect(latest["clinic.phone"]).toBe(firstValue);
    const restored = await patch(h.sessions.admin, {
      "clinic.phone": original["clinic.phone"],
      __versions: { "clinic.phone": latest.__versions["clinic.phone"] },
    });
    expect(restored.status).toBe(200);
  });
});


describe("إعدادات المدير المفوّض حسب الصلاحيات الفردية الحية", () => {
  it("لا يكشف الإعدادات المالية الحساسة أو النسخ أو الطاقم، ويحفظ مرجع الصرف للمعمل وحده", async () => {
    const client = new Client({ connectionString: h.seeded.dbUrl, ssl: false });
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(h.seeded.dbUrl).hostname);
    await client.connect();
    const username = "secadmin";
    const original = (await client.query<{ permissions: string | null }>(
      "SELECT permissions::text FROM users WHERE username = $1", [username],
    )).rows[0]?.permissions ?? null;
    const restricted = {
      ...(original ? JSON.parse(original) : {}),
      canViewSettings: true, canViewClinicFinance: false, canEditFinanceSettings: false,
      canViewCostPrices: true, canManageLabAccounting: true, canEditOperationalSettings: false,
      canExportData: false, canManageUsers: false, canViewAudit: false,
    };
    const set = (permissions: unknown) => client.query(
      "UPDATE users SET permissions = $1 WHERE username = $2", [JSON.stringify(permissions), username]);
    try {
      await set(restricted);
      const response = await authedGet("/api/settings", h.sessions.admin);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const snapshot = await response.json();
      expect(snapshot["clinic.name"]).toBeTruthy();
      expect(snapshot["finance.rate.SAR"]).toBeUndefined();
      const reference = await authedGet("/api/settings?projection=lab-fx", h.sessions.admin);
      expect(reference.status).toBe(200);
      expect(Object.keys(await reference.json()).sort()).toEqual(["finance.base_currency", "finance.rate.SAR", "finance.rate.USD"]);
      for (const key of ["finance.locked_before", "finance.commission_material_rate",
        "backup.schedule_time", "backup.enabled", "workflow.doctor_financial_view", "clinic.login_photo_asset"]) {
        expect(snapshot[key]).toBeUndefined();
        expect(snapshot.__versions[key]).toBeUndefined();
        expect(snapshot.__secrets[key]).toBeUndefined();
      }
      expect((await authedGet("/api/settings/history", h.sessions.admin)).status).toBe(403);
      expect((await authedGet("/api/settings/material-rates", h.sessions.admin)).status).toBe(403);
      await set({ ...restricted, canManageLabAccounting: false });
      const revoked = await (await authedGet("/api/settings", h.sessions.admin)).json();
      expect(revoked["finance.rate.SAR"]).toBeUndefined();
      expect(revoked.__versions["finance.rate.SAR"]).toBeUndefined();
      expect((await authedGet("/api/settings?projection=lab-fx", h.sessions.admin)).status).toBe(403);
      await set({ ...restricted, canViewSettings: false, canEditOperationalSettings: true });
      expect((await authedGet("/api/settings", h.sessions.admin)).status).toBe(403);
      expect((await authedGet("/api/settings?projection=lab-fx", h.sessions.admin)).status).toBe(200);
      expect((await authedGet("/api/settings?projection=lab-fx", h.sessions.doctorA)).status).toBe(403);
      expect((await patch(h.sessions.admin, {
        "clinic.name": "لا يجب الحفظ", __versions: { "clinic.name": null },
      })).status).toBe(403);
    } finally {
      await client.query("UPDATE users SET permissions = $1 WHERE username = $2", [original, username]);
      await client.end();
    }
  });
});
