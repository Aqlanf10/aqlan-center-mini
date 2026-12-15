import { describe, expect, it } from "vitest";
import { nameTokens } from "../lib/duplicates";
import { ADMIN_ASSISTANT_SYSTEM_PROMPT, externalConsultPlan, hasClinicalSignal, redactPersonNames } from "../lib/ai-scope";
import { SETTING_DEFAULTS, validateSetting } from "../lib/settings";
import { AI_PROVIDER_PRESETS } from "../lib/ai-providers/presets";

/**
 * (P2-11 — قرار المالك) Claude للمهام الإدارية فقط: النص السريري لا يخرج من المركز
 * إلا بتفعيلٍ صريح، والإداري يخرج برسالته الأخيرة وحدها.
 */

const base = { hasKey: true, clinicalExternalAllowed: false, clinicalIdentity: true, message: "" };
const clinicalQuestion = "ما جرعة المضاد الحيوي للخراج؟";
const adminRequest = "اكتب إعلانًا للمرضى أن المركز مغلق يوم العيد";

describe("external consult plan", () => {
  it("clinical questions stay inside the clinic by default — even for a linked doctor", () => {
    for (const intent of ["pharmacology", "anesthesia", "endo_emergency", "orthodontics", "post_op"]) {
      expect(externalConsultPlan({ ...base, intent, message: clinicalQuestion }), intent)
        .toEqual({ kind: "clinical_blocked", reason: "scope" });
    }
    expect(externalConsultPlan({ ...base, intent: "clinical_general", message: clinicalQuestion }))
      .toEqual({ kind: "clinical_blocked", reason: "scope" });
  });

  it("clinical goes out only when the owner enables it, and only for a clinical identity", () => {
    const enabled = { ...base, clinicalExternalAllowed: true, message: clinicalQuestion };
    expect(externalConsultPlan({ ...enabled, intent: "pharmacology" })).toEqual({ kind: "clinical" });
    expect(externalConsultPlan({ ...enabled, clinicalIdentity: false, intent: "pharmacology" }))
      .toEqual({ kind: "clinical_blocked", reason: "identity" });
  });

  it("an unmatched question with no clinical signal is administrative — for any role", () => {
    for (const clinicalIdentity of [true, false]) {
      expect(externalConsultPlan({ ...base, clinicalIdentity, intent: "clinical_general", message: adminRequest }))
        .toEqual({ kind: "administrative" });
    }
  });

  it("answers built from the clinic's data or guide stay local", () => {
    for (const intent of ["clinic_ops", "system_guide", "triage", "today_appointments", "patient_query", "action_record_payment"]) {
      expect(externalConsultPlan({ ...base, intent, message: adminRequest }), intent).toEqual({ kind: "none" });
    }
  });

  it("no key, no provider", () => {
    expect(externalConsultPlan({ ...base, hasKey: false, clinicalExternalAllowed: true, intent: "pharmacology", message: clinicalQuestion }))
      .toEqual({ kind: "none" });
    expect(externalConsultPlan({ ...base, hasKey: false, intent: "clinical_general", message: adminRequest })).toEqual({ kind: "none" });
  });

  it("clinical signals: one clinical word keeps the text inside", () => {
    expect(hasClinicalSignal(clinicalQuestion)).toBe(true);
    expect(hasClinicalSignal("مريض عنده ألم بعد القلع")).toBe(true);
    expect(hasClinicalSignal("what dose of amoxicillin")).toBe(true);
    expect(hasClinicalSignal(adminRequest)).toBe(false);
    expect(hasClinicalSignal("رتب لي جدول دوام الاستقبال للأسبوع القادم")).toBe(false);
    // مقاطع قصيرة لا توقع نصًّا إداريًّا في الفخ.
    for (const text of ["راجع طلبات الحجز الجديدة", "نحتاج حملة تسويقية", "عندي فكرة للسكرتارية", "اكتب رسالة شكر للمرضى"]) {
      expect(hasClinicalSignal(text), text).toBe(false);
    }
  });

  it("blocks hidden or vocalized clinical words from the administrative external path", () => {
    for (const message of [
      "اكتب رسالة عن ع\u200Bصب",
      "اكتب رسالة عن تخ\u2060دير",
      "اكتب رسالة عن تَخْدِير",
      "اكتب رسالة عن عـصب",
      "اكتب رسالة عن amoxi\u00ADcillin",
      "اكتب رسالة عن ا\u0654لم",
      "اكتب رسالة عن ا\u2062\u0654لم",
      "اكتب رسالة عن ع\u06D6صب",
      "اكتب رسالة عن تخ\u2062دير",
      "اكتب رسالة عن ﺗﻘﻮﻳﻢ",
      "اكتب رسالة عن ａｍｏｘｉｃｉｌｌｉｎ",
      "اكتب رسالة عن ضغط\u2062الدم",
      "اكتب رسالة عن ضغط\u200Bالدم",
      "اكتب رسالة عن ضغ\u2062ط\u2060الدم",
      "اكتب رسالة عن ضغطالدم",
      "اكتب رسالة عن ضغط الدم",
    ]) {
      expect(hasClinicalSignal(message), message).toBe(true);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "clinical_blocked", reason: "scope" });
      expect(externalConsultPlan({ ...base, intent: "clinical_scope_rejection", clinicalIdentity: false, message }))
        .toEqual({ kind: "none" });
    }
    expect(externalConsultPlan({ ...base, intent: "clinical_general", message: adminRequest }))
      .toEqual({ kind: "administrative" });
  });

  it("keeps accented and canonically equivalent clinical terms clinical and keeps ordinary staff copy administrative", () => {
    for (const term of ["amoxicilliń", "paracétamol", "تَخْدِير"]) {
      expect(hasClinicalSignal(term.normalize("NFC"))).toBe(true);
      expect(hasClinicalSignal(term.normalize("NFD"))).toBe(true);
    }
    expect(hasClinicalSignal(adminRequest)).toBe(false);
  });

  it("keeps mixed Arabic-English dental requests out of the administrative external path", () => {
    for (const term of ["root canal","endodontic retreatment","pulpitis","toothache","orthodontic traction","malocclusion","cephalometric analysis","periodontitis","gingivitis","dental implant","tooth extraction","local anesthesia","local anaesthesia","oral surgery","dental crown"]) {
      for (const variant of [term, term.toUpperCase(), term.replace(" ", "\u2060")]) {
        const message = "اكتب رسالة عن " + variant;
        expect(hasClinicalSignal(message), message).toBe(true);
        expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
          .toEqual({ kind: "clinical_blocked", reason: "scope" });
        expect(externalConsultPlan({ ...base, intent: "clinical_scope_rejection", clinicalIdentity: false, message }))
          .toEqual({ kind: "none" });
      }
    }
    for (const message of ["اكتب إعلانًا للمرضى أن المركز مغلق يوم العيد","رتب لي جدول دوام الاستقبال للأسبوع القادم","نحتاج حملة تسويقية","اكتب رسالة عن staff meeting","اكتب رسالة عن payment schedule"]) {
      expect(hasClinicalSignal(message), message).toBe(false);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "administrative" });
    }
  });

  it("keeps dash-separated multiword clinical topics out of the administrative route", () => {
    for (const term of ["root-canal", "dental–implant", "tooth—extraction", "oral‑surgery", "local-anesthesia", "ضغط-الدم"]) {
      const message = "اكتب رسالة عن " + term;
      expect(hasClinicalSignal(message), message).toBe(true);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "clinical_blocked", reason: "scope" });
      expect(externalConsultPlan({ ...base, intent: "clinical_scope_rejection", clinicalIdentity: false, message }))
        .toEqual({ kind: "none" });
    }
    for (const message of ["اكتب رسالة عن staff-meeting", "اكتب رسالة عن payment-schedule", "نحتاج حملة تسويقية", adminRequest]) {
      expect(hasClinicalSignal(message), message).toBe(false);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "administrative" });
    }
  });

  it("keeps punctuation-separated multiword clinical terms local by default", () => {
    for (const term of ["root/canal", "root.canal", "root_canal", "dental/implant",
      "tooth:extraction", "oral،surgery", "local(anesthesia)", "ضغط/الدم", "ضغط،الدم"]) {
      const message = "اكتب رسالة عن " + term;
      expect(hasClinicalSignal(message), message).toBe(true);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "clinical_blocked", reason: "scope" });
      expect(externalConsultPlan({ ...base, intent: "clinical_scope_rejection", clinicalIdentity: false, message }))
        .toEqual({ kind: "none" });
    }
    for (const message of ["اكتب رسالة عن staff/meeting", "اكتب رسالة عن payment.schedule", adminRequest]) {
      expect(hasClinicalSignal(message), message).toBe(false);
      expect(externalConsultPlan({ ...base, intent: "clinical_general", message }))
        .toEqual({ kind: "administrative" });
    }
  });

  it("the administrative prompt forbids clinical advice", () => {
    expect(ADMIN_ASSISTANT_SYSTEM_PROMPT).toContain("لا تقدّم أي رأي سريري");
  });
});

describe("(review) administrative dispatch is explicit, clinical-safe and name-free", () => {
  it("a clinical question without a listed keyword is not treated as administrative", () => {
    const question = "ما توصياتك لحالة مصابة بقرحة فموية؟";
    expect(externalConsultPlan({ ...base, intent: "clinical_general", message: question }).kind).not.toBe("administrative");
    expect(hasClinicalSignal("عنده كسر في السن الأمامي")).toBe(true);
  });

  it("an unmatched text with no administrative request stays local", () => {
    expect(externalConsultPlan({ ...base, intent: "clinical_general", message: "ما رأيك؟" }).kind).not.toBe("administrative");
  });

  it("reception and unlinked admins reach the administrative assistant (the local gate rejected it as clinical)", () => {
    expect(externalConsultPlan({ ...base, clinicalIdentity: false, intent: "clinical_scope_rejection", message: adminRequest }))
      .toEqual({ kind: "administrative" });
    expect(externalConsultPlan({ ...base, clinicalIdentity: false, intent: "clinical_scope_rejection", message: clinicalQuestion }))
      .toEqual({ kind: "none" });
  });

  it("masks names split by Unicode controls or written with compatibility letters", () => {
    const tokens = new Set(["سعيد", "احمد", "alice"]);
    for (const name of ["س\u2062عيد", "ﺳﻌﻴﺪ", "ا\u0654حمد", "س\u06D6عيد", "Ａｌｉｃｅ"]) {
      expect(redactPersonNames("إعلان إلى " + name + " غدًا", tokens), name)
        .toBe("إعلان إلى [اسم] غدًا");
    }
    expect(redactPersonNames("إعلان عام غدًا", tokens)).toBe("إعلان عام غدًا");
  });

  it("canonicalizes the legacy registered-name dictionary on both sides of redaction", () => {
    const pairs = [
      ["ا\u0654حمد", "أحمد"],
      ["Ａｌｉｃｅ", "Alice"],
      ["س\u2062عيد", "ولسعيد"],
      ["س\u06D6عيد", "سعيد"],
      ["ﺳﻌﻴﺪ", "سعيد"],
    ];
    for (const [registered, outbound] of pairs) {
      // Use exactly the legacy token builder used by personNameTokens in db.ts.
      const tokens = new Set(nameTokens(registered));
      expect(redactPersonNames("إعلان إلى " + registered + " غدًا", tokens), registered)
        .toBe("إعلان إلى [اسم] غدًا");
      expect(redactPersonNames("إعلان إلى " + outbound + " غدًا", tokens), outbound)
        .toBe("إعلان إلى [اسم] غدًا");
      expect(redactPersonNames("إعلان عام غدًا", tokens)).toBe("إعلان عام غدًا");
    }
  });

  it("masks spaced and joined compound Arabic names from the legacy dictionary", () => {
    const tokens = new Set([...nameTokens("عبد الله"), ...nameTokens("عبد الرحمن")]);
    for (const name of ["عبد الله", "عبدالله", "ولعبد الله", "عَبْدُ  اللَّه",
      "عبد\tالرحمن", "ولعبد الرحمن", "عبد\u00a0الله", "ﻋﺒﺪ الله"]) {
      expect(redactPersonNames("إعلان إلى " + name + " غدًا", tokens), name)
        .toBe("إعلان إلى [اسم] غدًا");
    }
    expect(redactPersonNames("عبد مجهول، إعلان عام غدًا", tokens))
      .toBe("عبد مجهول، إعلان عام غدًا");
    for (const name of ["عبد، الله", "عبد-الله", "عبد.الله", "ولعبد–الله", "عبد, الرحمن"]) {
      expect(redactPersonNames("إعلان إلى " + name + " غدًا", tokens), name)
        .toBe("إعلان إلى [اسم] غدًا");
    }
    for (const name of ["عبد/الله", "عبد : الله", "عبد؛الله", "عبد_الرحمن", "ولعبد/الله"]) {
      expect(redactPersonNames("إعلان إلى " + name + " غدًا", tokens), name)
        .toBe("إعلان إلى [اسم] غدًا");
    }
    expect(redactPersonNames("عبد 42 الله", tokens)).toBe("عبد 42 الله");
    expect(redactPersonNames("عبد/مجهول", tokens)).toBe("عبد/مجهول");
    expect(redactPersonNames("عبد، مجهول", tokens)).toBe("عبد، مجهول");
    expect(redactPersonNames("عبد الله", new Set())).toBe("عبد الله");
    expect(redactPersonNames("عبد الله وسعيد", new Set([...tokens, "سعيد"])))
      .toBe("[اسم] [اسم]");
  });

  it("masks registered names joined by formatting controls without regressing embedded controls", () => {
    const tokens = new Set([...nameTokens("أحمد علي"), ...nameTokens("عبد الله"), ...nameTokens("Alice Bob")]);
    for (const name of ["أحمد\u2062علي", "أحمد\u200Dعلي", "ولأحمد\u2060وعلي",
      "أح\u2062مد\u2062علي", "عبد\u2062الله", "أح\u2062مد", "Alice\u2062Bob",
      "أحمد\u2062مجهول", "مجهول\u2062علي"]) {
      expect(redactPersonNames("إعلان إلى " + name + " غدًا", tokens), name)
        .toBe("إعلان إلى [اسم] غدًا");
    }
    expect(redactPersonNames("إعلان عام غدًا", tokens)).toBe("إعلان عام غدًا");
    expect(redactPersonNames("إعلان إلى أحمد علي غدًا", tokens)).toBe("إعلان إلى [اسم] [اسم] غدًا");
  });

  it("names of people registered in the clinic are masked before anything leaves", () => {
    const tokens = new Set(["احمد", "علي", "سعيد"]);
    const out = redactPersonNames("اكتب رسالة إلى أحمد علي ولسعيد أن المركز مغلق غدًا", tokens);
    expect(out).not.toMatch(/أحمد|علي|سعيد/);
    expect(out).toContain("المركز مغلق");
    expect(out).toContain("[اسم]");
  });
});

describe("setting and provider preset", () => {
  it("ai.clinical_external defaults to off and accepts only true/false", () => {
    expect(SETTING_DEFAULTS["ai.clinical_external"]).toBe("false");
    expect(validateSetting("ai.clinical_external", "true")).toBeNull();
    expect(validateSetting("ai.clinical_external", "yes")).toMatch(/true أو false/);
  });

  it("the Claude preset offers current models, economical Haiku by default", () => {
    const claude = AI_PROVIDER_PRESETS.find((preset) => preset.id === "anthropic")!;
    expect(claude.defaultModel).toBe("claude-haiku-4-5-20251001");
    expect(claude.suggestedModels).toEqual(["claude-haiku-4-5-20251001", "claude-sonnet-5", "claude-opus-5-5"]);
  });
});
