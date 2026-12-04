import { describe, expect, it } from "vitest";
import { deIdentifyClinicalContext } from "../lib/ai-tools/privacy";

describe("طبقة الخصوصية وإلغاء تحديد الهوية السريرية (Clinical Privacy & De-Identification)", () => {
  it("تقنّع أرقام الهواتف اليمنية والدولية والأرقام الطويلة بدقة", () => {
    const text = "تواصل مع المريض على 777123456 أو 967712345678 أو +967-733445566";
    const cleaned = deIdentifyClinicalContext(text);

    expect(cleaned).not.toContain("777123456");
    expect(cleaned).not.toContain("712345678");
    expect(cleaned).not.toContain("733445566");
    expect(cleaned).toContain("[هاتف محمي]");
  });

  it.each(["777123456","967712345678","+967-733445566","۷۷۷۱۲۳۴۵۶","+٩٦٧-٧٧٧ ١٢٣ ٤٥٦","۷7٧-۱2٣-۴5٦","777 123 456","١٢۳4٥۶٧٨","۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶"])(
    "redacts mixed or localized phone/identifier digits: %s",
    (identifier) => {
      const cleaned = deIdentifyClinicalContext(`مرجع ${identifier}، زاوية ANB 4 و SNA ٨٢ وجرعة ۰.۰۴ مجم`);
      expect(cleaned).not.toContain(identifier);
      expect(cleaned).toMatch(/محمي/);
      expect(cleaned).toContain("ANB 4 و SNA ٨٢ وجرعة ۰.۰۴ مجم");
      expect(cleaned.replace("ANB 4 و SNA ٨٢ وجرعة ۰.۰۴ مجم", "")).not.toMatch(/[0-9\u0660-\u0669\u06f0-\u06f9]/);
    },
  );

  it("تقنّع أرقام الملفات السكنية P-001 و P-123", () => {
    const text = "رقم ملف المريض هو P-001 وملف آخر p-142";
    const cleaned = deIdentifyClinicalContext(text);

    expect(cleaned).not.toContain("P-001");
    expect(cleaned).not.toContain("p-142");
    expect(cleaned).toContain("[ملف محمي]");
  });

  it.each(["P-٠٧٠٠٠", "p-۰۷۰۰۱", "م-٠٧٠٠٢", "رقم الملف: ٠٧٠٠٣", "رقم الملف: ۰۷۰۰۴", "P-07005"])(
    "redacts a localized short patient file number: %s",
    (identifier) => {
      const cleaned = deIdentifyClinicalContext(`مرجع ${identifier}، زاوية ANB 4 درجات`);
      expect(cleaned).not.toMatch(/[0-9\u0660-\u0669\u06f0-\u06f9]{5}/);
      expect(cleaned).toContain("محمي");
      expect(cleaned).toContain("ANB 4");
    },
  );

  it.each(["رقم الملف: BRW-07429","رقم ملف المريض BRW-٠٧٤٢٩","ملف: عيادة-۰۷۴۲۹","رقم الملف: ABC-123456789","رقم ملف المريضة: \"ZZ-٠٧٠٠١\""])("redacts explicitly labeled custom file numbers: %s", (identifier) => {
    const clinical = "زاوية ANB-4، سلك NiTi-16، جرعة 0.04 مجم";
    expect(deIdentifyClinicalContext(identifier + "، " + clinical)).toBe("ملف [محمي]، " + clinical);
  });

  it("تقنّع عناوين البريد الإلكتروني", () => {
    const text = "بريد المريض info@example.com ومراسلات aqlan.clinic@test.ye";
    const cleaned = deIdentifyClinicalContext(text);

    expect(cleaned).not.toContain("info@example.com");
    expect(cleaned).not.toContain("aqlan.clinic@test.ye");
    expect(cleaned).toContain("[بريد محمي]");
  });

  it("تقنّع الأسماء الصريحة الممررة لقائمة الحماية", () => {
    const text = "المريض سالم أحمد علي حضر اليوم ودفع حسابه كاملاً";
    const cleaned = deIdentifyClinicalContext(text, ["سالم أحمد علي", "سالم أحمد"]);

    expect(cleaned).not.toContain("سالم أحمد علي");
    expect(cleaned).toContain("[المريض]");
  });

  it("redacts longer known names before overlapping shorter names", () => {
    expect(deIdentifyClinicalContext("مرجع سالم أحمد علي، ANB 4", ["سالم أحمد", "سالم أحمد علي"]))
      .toBe("مرجع [المريض]، ANB 4");
  });

  it.each(["سالم   أحمد علي", "سالم\u00a0أحمد\tعلي"])(
    "redacts known names with varied whitespace: %s",
    (name) => {
      expect(deIdentifyClinicalContext("مرجع " + name + "، جرعة 0.04 مجم", [" سالم  أحمد علي "]))
        .toBe("مرجع [المريض]، جرعة 0.04 مجم");
    },
  );

  it("تقنّع صيغ الأسماء المسبوقة بالمريض فلان دون المساس بالمصطلحات السريرية", () => {
    const textWithPatient = "المريض عبدالله عثمان يحتاج قلع جراحي";
    const cleanedPatient = deIdentifyClinicalContext(textWithPatient);
    expect(cleanedPatient).not.toContain("عبدالله عثمان");
    expect(cleanedPatient).toContain("[المريض]");

    // المصطلحات السريرية لا تُمس
    const clinicalText = "مريض سكري ومريض ضغط ومريض لديه حساسية بنسلين";
    const cleanedClinical = deIdentifyClinicalContext(clinicalText);
    expect(cleanedClinical).toContain("سكري");
    expect(cleanedClinical).toContain("ضغط");
    expect(cleanedClinical).toContain("حساسية بنسلين");
  });

  it("تحافظ على القيم الرقمية والجرعات السريرية والزوايا السيفالومترية", () => {
    const text = "جرعة الأدرينالين 0.04 مجم وأمبولتان، وزاوية SNA 82 درجة وزاوية ANB 4 درجات";
    const cleaned = deIdentifyClinicalContext(text);

    expect(cleaned).toContain("0.04 مجم");
    expect(cleaned).toContain("82");
    expect(cleaned).toContain("ANB");
  });
});
