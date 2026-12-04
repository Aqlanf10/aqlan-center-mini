/**
 * طبقة الخصوصية وإلغاء تحديد الهوية السريرية (Clinical Privacy & De-Identification)
 *
 * تنفيذاً للمادة 202 من الدستور الطبي للمركز:
 * لا تخرج أي معلومة تعرّف بالهوية الصريحة لأي مريض (الاسم، الهاتف، رقم الملف السكني،
 * العنوان، البريد، الهوية) إلى أي مزوّد خارجي إطلاقاً.
 */

/**
 * تنظيف وتعقيم النصوص والسياق السريري الموجه لأي مزود خارجي (LLM)
 * لضمان عدم تسريب أي بيانات تعريفية شخصية (PII).
 */
export function deIdentifyClinicalContext(
  text: string,
  knownNames: string[] = [],
): string {
  if (!text) return "";

  let cleaned = text;

  // 1. تقنيع البريد الإلكتروني
  cleaned = cleaned.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[بريد محمي]");

  // Explicit file-number labels can carry an owner-configured prefix (e.g. BRW).
  // Mask before generic long-digit matching; avoid touching unlabeled clinical codes.
  cleaned = cleaned.replace(/(?:رقم\s+(?:الملف|ملف(?:\s+المريض(?:ة)?)?)|ملف)\s*[:#]?\s*[`'"]?[\p{L}]{1,16}-[0-9\u0660-\u0669\u06f0-\u06f9]+(?![\p{L}\p{N}])[`'"]?/giu, "ملف [محمي]");

  // 2. تقنيع أرقام الهواتف (اليمنية والدولية والأرقام الطويلة 7-15 خانة)
  // Treat ASCII, Arabic-Indic and Eastern Arabic-Indic digits identically,
  // including mixed-script numbers and common 3-3-3 phone grouping.
  cleaned = cleaned.replace(/(?<![0-9\u0660-\u0669\u06f0-\u06f9])(?:\+?[9٩۹][6٦۶][7٧۷][\s-]?)?[0٠۰]?[7138٧١٣٨۷۱۳۸](?:[0-9\u0660-\u0669\u06f0-\u06f9]{2}[\s-]?[0-9\u0660-\u0669\u06f0-\u06f9]{3}[\s-]?[0-9\u0660-\u0669\u06f0-\u06f9]{3}|[0-9\u0660-\u0669\u06f0-\u06f9][\s-]?[0-9\u0660-\u0669\u06f0-\u06f9]{3}[\s-]?[0-9\u0660-\u0669\u06f0-\u06f9]{3,4})(?![0-9\u0660-\u0669\u06f0-\u06f9])/g, "[هاتف محمي] •••");
  cleaned = cleaned.replace(/[0-9\u0660-\u0669\u06f0-\u06f9]{7,}/g, "[رقم محمي] •••");

  // 3. تقنيع أرقام الملفات السكنية بنمط P-001 أو P-123 أو م-123
  // Match Arabic-Indic and Eastern Arabic-Indic digits as well as ASCII.
  // Short file numbers must not depend on the generic long-phone redactor.
  cleaned = cleaned.replace(/\b[Pp]-?[0-9\u0660-\u0669\u06f0-\u06f9]+(?![\w\u0660-\u0669\u06f0-\u06f9])/g, "[ملف محمي]");
  cleaned = cleaned.replace(/(?<![\p{L}\p{N}])م-[0-9\u0660-\u0669\u06f0-\u06f9]+(?![\p{L}\p{N}])/gu, "[ملف محمي]");
  cleaned = cleaned.replace(/(?:ملف|رقم\s+الملف)\s*[:#]?\s*[`'"]?[Pp]?-?[0-9\u0660-\u0669\u06f0-\u06f9]+[`'"]?/gi, "ملف [محمي]");

  // 4. Mask known names longest-first and match whitespace variants
  // without normalizing the surrounding clinical text.
  const normalizedNames = knownNames
    .map((name) => name?.trim().replace(/\s+/gu, " ") ?? "")
    .filter((name) => name.length >= 2)
    .sort((a, b) => b.length - a.length);
  for (const name of normalizedNames) {
    const escaped = name.split(" ")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    cleaned = cleaned.replace(new RegExp(escaped, "giu"), "[المريض]");
  }

  // 5. تقنيع أنماط الأسماء الصريحة التي تبدأ بـ "المريض فلان" أو "المريضة فلانة"
  cleaned = cleaned.replace(
    /(?:المريض|المريضة|مريض|مريضة)\s+([^\s؟?,،.:!\[\]]+(?:\s+[^\s؟?,،.:!\[\]]+){1,3})/gi,
    (match, capturedName) => {
      if (capturedName.includes("[") || capturedName.includes("]")) {
        return match;
      }
      // تجنب استبدال الكلمات السريرية العامة مثل "حساسية بنسلين" أو "مرض السكري"
      const lower = capturedName.trim().toLowerCase();
      if (
        lower.includes("سكري") ||
        lower.includes("ضغط") ||
        lower.includes("قلب") ||
        lower.includes("حساسية") ||
        lower.includes("نزيف") ||
        lower.includes("عصب") ||
        lower.includes("تقويم") ||
        lower.includes("طفل") ||
        lower.includes("حامل")
      ) {
        return match;
      }
      return "[المريض]";
    },
  );

  // 6. تقنيع العناوين المفصلة الصريحة
  cleaned = cleaned.replace(/(?:العنوان|عنوانه|عنوانها)\s*:\s*[^\n,،.]+/gi, "العنوان: [عنوان محمي]");

  return cleaned;
}
