/**
 * الفصل بين رقم الملف الظاهر الذي يكتبه الموظف (`patients.patient_number`)
 * والمعرّف الداخلي الذي يستخدمه التطبيق (`patients.id`).
 *
 * القاعدة الحاكمة:
 * 1. أي رقم أو رمز يكتبه الموظف في المساعد (مثل «45» أو «0045» أو «BRW-01500» أو «BRW-7000» أو «P-0012»)
 *    يُفسَّر حصراً كرقم ملف ظاهر (`patient_number`) أو رقم هاتف، ولا يُستعلم به أبداً عن `patients.id`.
 * 2. المعرّف الداخلي (`patients.id`) يُستخدم فقط عند تمريره برمجياً من سياق مسار موثّق بعد فحص الوصول.
 */

/** توحيد الأرقام العربية-الهندية والفارسية إلى أرقام لاتينية معيارية دون المساس بالحروف. */
export function normalizeVisibleDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** تجريد بادئة الهاتف اليمنية والدولية (00967 / 967 / 0) حين يتبعها 7 أرقام فأكثر. */
export function stripYemenPhonePrefix(digits: string): string {
  return digits.replace(/^(?:00967|967|0)(?=\d{7,})/, "");
}

export type StaffPatientTermClassification =
  | { kind: "prefixed_file_number"; fileNumber: string }
  | { kind: "short_paper_file_number"; fileNumber: string }
  | { kind: "phone_or_file_number"; rawTerm: string; normalizedPhone: string }
  | { kind: "name_or_text"; term: string };

/**
 * يصنّف النص الذي كتبه الموظف للبحث عن مريض:
 * - `prefixed_file_number`: رقم ملف ذو بادئة حرفية (مثل `P-001` أو `BRW-01500` أو `BRW-7000` أو `SECA-001`).
 * - `short_paper_file_number`: رقم ملف ورقي قصير (1 إلى 6 أرقام مثل `45` أو `0045` أو `1500`) — يُطابق `patient_number` بدقة ولا يُحوَّل إلى `patients.id`.
 * - `phone_or_file_number`: رقم هاتف (7 إلى 18 رقماً، مع أو بدون `+967` / `0` / مسافات / شرطات) — يُطابق الهاتف و`patient_number` بدقة دون حدّ تقريبي ضيق.
 * - `name_or_text`: اسم مريض أو عبارة نصية.
 */
export function classifyStaffPatientTerm(raw: string): StaffPatientTermClassification {
  const normalized = normalizeVisibleDigits(raw).trim();
  if (!normalized) {
    return { kind: "name_or_text", term: "" };
  }

  if (/^[A-Za-z]{1,8}-\d{1,18}$/.test(normalized) && normalized.length <= 27) {
    return { kind: "prefixed_file_number", fileNumber: normalized };
  }

  if (/^\d{1,6}$/.test(normalized)) {
    return { kind: "short_paper_file_number", fileNumber: normalized };
  }

  if (/^[+\d][\d\s()-]{5,24}$/.test(normalized)) {
    const compactDigits = normalized.replace(/[\s()+-]/g, "");
    if (/^\d{7,18}$/.test(compactDigits)) {
      return {
        kind: "phone_or_file_number",
        rawTerm: normalized,
        normalizedPhone: stripYemenPhonePrefix(compactDigits),
      };
    }
  }

  return { kind: "name_or_text", term: raw.trim() };
}

/** هل يمثّل النص معرّف مريض ظاهراً مهيكلاً (رقم ملف ذو بادئة، رقم ورقي قصير، أو رقم هاتف)؟ */
export function isStructuredPatientIdentifier(raw: string): boolean {
  const classified = classifyStaffPatientTerm(raw);
  return classified.kind !== "name_or_text";
}
