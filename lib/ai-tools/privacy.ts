/**
 * طبقة الخصوصية وإلغاء تحديد الهوية السريرية (Clinical Privacy & De-Identification)
 *
 * تنفيذاً للمادة 202 من الدستور الطبي للمركز:
 * لا تخرج أي معلومة تعرّف بالهوية الصريحة لأي مريض (الاسم، الهاتف، رقم الملف السكني،
 * العنوان، البريد، الهوية) إلى أي مزوّد خارجي إطلاقاً.
 */

// Match the chat route's normalization at the common outbound boundary.
export function stripPrivacyFormattingControls(text: string): string {
  return text.replace(/\p{Cf}/gu, "");
}

// Redact scalar and compound identity values in complete JSON documents without reserializing
// adjacent clinical data. Token boundaries, not regex nesting guesses, determine
// the end of each sensitive object/array (including escaped strings and nested arrays).
export function maskStructuredIdentityValues(text: string): string {
  if (!/^\s*[\[{]/.test(text)) return text;
  try { JSON.parse(text); } catch { return text; }

  const markerForKey = (key: string): string | undefined => {
    const normalized = stripPrivacyFormattingControls(key).normalize("NFKC").replace(/[\s_\-\u0640\p{M}]+/gu, "").toLowerCase();
    if (/^(?:patient(?:id|number|fileid|filenumber)|medicalrecord(?:id|number)|(?:file|record)(?:id|number)|mrn|رقمالملف(?:الطبي)?|معر[ّ]?فالمريض(?:ة)?|رقمالمريض(?:ة)?)$/u.test(normalized)) return "[معرف مريض محمي]";
    if (/^(?:national(?:id|identity)(?:number)?|passport(?:id|number)?|رقم(?:الهوية(?:الوطنية)?|البطاقة(?:الشخصية)?|جوازالسفر))$/u.test(normalized)) return "[وثيقة هوية محمية]";
    if (/^(?:dateofbirth|birthdate|dob|تاريخ(?:الميلاد|الولادة))$/u.test(normalized)) return "[تاريخ ميلاد محمي]";
    if (/^(?:(?:patient)?(?:phone(?:number)?|mobile(?:number)?|telephone|email)|(?:رقم)?(?:الهاتف|الجوال|الموبايل)|البريدالإلكتروني|هاتفالمريض(?:ة)?)$/u.test(normalized)) return "[بيانات اتصال محمية]";
    if (/^(?:patientaddress|address|العنوان|عنوان(?:المريض(?:ة)?|المراجع(?:ة)?))$/u.test(normalized)) return "[عنوان محمي]";
    if (/^(?:patient(?:full)?name|fullname|اسم(?:المريض(?:ة)?|المراجع(?:ة)?))$/u.test(normalized)) return "[اسم مريض محمي]";
    return undefined;
  };
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]/g;
  const compound = /[ \t\r\n]*:[ \t\r\n]*([\[{])/y;
  const scalar = /[ \t\r\n]*:[ \t\r\n]*("(?:\\[\s\S]|[^"\\])*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \t\r\n]*[,}\]])/y;
  const chunks: string[] = [];
  let cursor = 0;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(text)) !== null) {
    if (token[0][0] !== '"') continue;
    const marker = markerForKey(JSON.parse(token[0]));
    if (!marker) continue;
    scalar.lastIndex = tokens.lastIndex;
    const scalarMatch = scalar.exec(text);
    if (scalarMatch) {
      const start = scalar.lastIndex - scalarMatch[1].length;
      chunks.push(text.slice(cursor, start), JSON.stringify(marker));
      cursor = scalar.lastIndex;
      tokens.lastIndex = cursor;
      continue;
    }
    compound.lastIndex = tokens.lastIndex;
    if (!compound.exec(text)) continue;
    const start = compound.lastIndex - 1;
    tokens.lastIndex = compound.lastIndex;
    let depth = 1;
    while (depth > 0 && (token = tokens.exec(text)) !== null) {
      if (token[0] === "{" || token[0] === "[") depth++;
      else if (token[0] === "}" || token[0] === "]") depth--;
    }
    // Valid JSON was established above; the matched container must close.
    if (depth !== 0) return text;
    chunks.push(text.slice(cursor, start), JSON.stringify(marker));
    cursor = tokens.lastIndex;
  }
  return chunks.length ? chunks.join("") + text.slice(cursor) : text;
}

/**
 * تنظيف وتعقيم النصوص والسياق السريري الموجه لأي مزود خارجي (LLM)
 * لضمان عدم تسريب أي بيانات تعريفية شخصية (PII).
 */
export function deIdentifyClinicalContext(
  text: string,
  knownNames: string[] = [],
): string {
  if (!text) return "";

  let cleaned = maskStructuredIdentityValues(text);

  // Redact explicit JSON patient identifiers before generic text/number rules.
  // Keep the key and a valid quoted placeholder for both string and numeric values.
  cleaned = cleaned.replace(/("(?:patient[ \t_-]?(?:id|number)|(?:medical[ \t_-]*record|patient[ \t_-]*file|file|record)[ \t_-]*(?:id|number)|mrn|رقم[ \t]+الملف|معر[ّ]?ف[ \t]+المريض(?:ة)?|رقم[ \t]+المريض(?:ة)?)"[ \t\r\n]*:[ \t\r\n]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \t\r\n]*[,}\]])/giu, '$1"[معرف مريض محمي]"');

  // Government document identifiers may be short or alphanumeric; mask the whole JSON scalar.
  // Keep the JSON key, null values and neighbouring clinical fields intact.
  cleaned = cleaned.replace(/("(?:national[ \t_-]*(?:id|identity)(?:[ \t_-]*number)?|passport(?:[ \t_-]*(?:id|number))?|رقم[ \t]+(?:الهوية(?:[ \t]+الوطنية)?|البطاقة(?:[ \t]+الشخصية)?|جواز[ \t]+السفر))"[ \t\r\n]*:[ \t\r\n]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \t\r\n]*[,}\]])/giu, '$1"[وثيقة هوية محمية]"');

  // Explicitly labelled identity document tokens can also appear in free text.
  // Preserve adjacent clinical fields and the closing quote of a JSON note.
  cleaned = cleaned.replace(/(^|[,،;؛][ \t]*)(?:national[ \t_-]+(?:id|identity)(?:[ \t_-]+number)?|passport[ \t_-]+(?:id|number)|رقم[ \t]+(?:الهوية(?:[ \t]+الوطنية)?|البطاقة(?:[ \t]+الشخصية)?|جواز[ \t]+السفر))[ \t]*[:：=#][ \t]*[\p{L}\p{N}][\p{L}\p{N}_.\/\u2010-\u2015-]*(?=$|[ \t\r\n\u2028\u2029,،;؛"\\}\]])/gimu, "$1[وثيقة هوية محمية]");

  // Exact birth dates are identifying; retain age and clinical dates separately.
  cleaned = cleaned.replace(/("(?:date[ \t_-]*of[ \t_-]*birth|birth[ \t_-]*date|dob|تاريخ[ \t]+(?:الميلاد|الولادة))"[ \t\r\n]*:[ \t\r\n]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \t\r\n]*[,}\]])/giu, '$1"[تاريخ ميلاد محمي]"');

  // Redact explicitly labelled calendar dates in notes, retaining clinical delimiters.
  cleaned = cleaned.replace(/(^|[,،;؛][ \t]*)(?:date[ \t_-]+of[ \t_-]+birth|birth[ \t_-]+date|dob|تاريخ[ \t]+(?:الميلاد|الولادة))[ \t]*[:：=#][ \t]*(?:\p{Nd}{4}[-/.]\p{Nd}{1,2}[-/.]\p{Nd}{1,2}|\p{Nd}{1,2}[-/.]\p{Nd}{1,2}[-/.]\p{Nd}{4})(?=$|[ \t\r\n\u2028\u2029,،;؛"\\}\]])/gimu, "$1[تاريخ ميلاد محمي]");

  // Mask explicit contact fields as whole JSON scalars before free-text rules.
  // This includes short extensions and quoted international numbers; retain valid JSON.
  cleaned = cleaned.replace(/("(?:patient[ \t_-]*)?(?:phone(?:[ \t_-]*number)?|mobile(?:[ \t_-]*number)?|telephone|e[ \t_-]?mail)"[ \t\r\n]*:[ \t\r\n]*|"(?:الهاتف|الجوال|الموبايل|رقم[ \t]+(?:الهاتف|الجوال|الموبايل)|البريد[ \t]+الإلكتروني|هاتف[ \t]+المريض(?:ة)?)"[ \t\r\n]*:[ \t\r\n]*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?=[ \t\r\n]*[,}\]])/giu, '$1"[بيانات اتصال محمية]"');

  // Explicit plain-text archive labels can contain nonstandard alphanumeric IDs.
  // Limit redaction to a labelled line/field; do not consume adjacent clinical fields.
  cleaned = cleaned.replace(/^[ \t]*(?:mrn|medical[ \t_-]+record[ \t_-]+(?:id|number)|patient[ \t_-]+file[ \t_-]+(?:id|number)|رقم[ \t]+الملف(?:[ \t]+الطبي)?)[ \t]*[:：=#][ \t]*[^\r\n\u2028\u2029,،;؛]+/gimu, "[معرف مريض محمي]");

  // A delimited inline archive field can follow an unrelated clinical field.
  // Only mask an unquoted identifier token; never swallow adjacent JSON syntax.
  cleaned = cleaned.replace(/([,،;؛][ \t]*)(?:mrn|medical[ \t_-]+record[ \t_-]+(?:id|number)|patient[ \t_-]+file[ \t_-]+(?:id|number)|رقم[ \t]+الملف(?:[ \t]+الطبي)?)[ \t]*[:：=#][ \t]*[\p{L}\p{N}][\p{L}\p{N}_.\/\u2010-\u2015-]*(?=$|[ \t\r\n\u2028\u2029,،;؛"\\}\]])/giu, "$1[معرف مريض محمي]");

  // Explicit plain-text phone labels can carry short extensions and non-Yemeni
  // formatted numbers. Do not consume the next clinical field or JSON keys.
  cleaned = cleaned.replace(/^[ \t]*(?:(?:patient[ \t_-]+)?(?:phone(?:[ \t_-]+number)?|mobile(?:[ \t_-]+number)?|telephone)|(?:رقم[ \t]+)?(?:الهاتف|الجوال|الموبايل)|هاتف[ \t]+المريض(?:ة)?)[ \t]*[:：][ \t]*[^\r\n\u2028\u2029,،;؛]+/gimu, "[بيانات اتصال محمية]");

  // Short labelled contact values may appear after a clinical field or inside a JSON note.
  // Restrict the match to complete digit tokens and preserve structural delimiters.
  cleaned = cleaned.replace(/([,،;؛][ \t]*)(?:(?:patient[ \t_-]+)?(?:phone(?:[ \t_-]+number)?|mobile(?:[ \t_-]+number)?|telephone)|(?:رقم[ \t]+)?(?:الهاتف|الجوال|الموبايل)|هاتف[ \t]+المريض(?:ة)?)[ \t]*[:：][ \t]*[0-9\u0660-\u0669\u06F0-\u06F9]{1,6}(?=[ \t]*(?:$|[\r\n\u2028\u2029,،;؛"\\}\]]))/giu, "$1[بيانات اتصال محمية]");

  // 1. تقنيع البريد الإلكتروني
  // Mask Unicode local parts and domains as a whole, including mixed-script addresses.
  cleaned = cleaned.replace(/[\p{L}\p{M}\p{N}._%+\uFF0E\uFF3F\uFF05\uFF0B\uFF0D-]+[@\uFF20][\p{L}\p{M}\p{N}\uFF0D-]+(?:[.\uFF0E\u3002\uFF61][\p{L}\p{M}\p{N}\uFF0D-]+)+/gu, "[بريد محمي]");

  // Canonical UUIDs can identify patient records even without a label.
  // Mask the complete identifier before any numeric-fragment redaction.
  cleaned = cleaned.replace(/(?<![\p{L}\p{N}_])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}_])/giu, "[معرف محمي]");

  // Redact explicit short patient identifiers before generic numeric matching.
  // Preserve clinical numbers without an identity label (FDI, measurements, doses).
  cleaned = cleaned.replace(/(?<![\p{L}\p{N}_])(?:patient[ _-]?id|patient[ _-]?number|معر[ّ]?ف\s+المريض|رقم\s+المريض)["']?\s*[:=#]\s*["']?[0-9\u0660-\u0669\u06F0-\u06F9]+(?![0-9\u0660-\u0669\u06F0-\u06F9])["']?/giu, "[معرف مريض محمي]");
 
  // 2. تقنيع أرقام الهواتف (اليمنية والدولية والأرقام الطويلة 7-15 خانة)
  // Consume explicit international prefixes together with the entire mobile number.
  // Do not span line breaks or leave a localized/00 country prefix behind.
  cleaned = cleaned.replace(/(?<![0-9\u0660-\u0669\u06F0-\u06F9])(?:\+|[0٠۰]{2})[9٩۹][6٦۶][7٧۷][ \t\u00A0\u202F\-\u2010-\u2015]*[7٧۷][0-9\u0660-\u0669\u06F0-\u06F9]{2}[ \t\u00A0\u202F\-\u2010-\u2015]*[0-9\u0660-\u0669\u06F0-\u06F9]{3}[ \t\u00A0\u202F\-\u2010-\u2015]*[0-9\u0660-\u0669\u06F0-\u06F9]{3}(?![0-9\u0660-\u0669\u06F0-\u06F9])/gu, "[هاتف محمي] •••");
  // Mask common 3-3-3 Yemen mobile formatting before shorter ASCII matches.
  // Accept mixed digit scripts and horizontal separators without joining separate lines.
  cleaned = cleaned.replace(/(?<![0-9\u0660-\u0669\u06F0-\u06F9])(?:\+[9٩۹][6٦۶][7٧۷][ \t\u00A0\u202F\-\u2010-\u2015]*)?[7٧۷][0-9\u0660-\u0669\u06F0-\u06F9]{2}[ \t\u00A0\u202F\-\u2010-\u2015]+[0-9\u0660-\u0669\u06F0-\u06F9]{3}[ \t\u00A0\u202F\-\u2010-\u2015]+[0-9\u0660-\u0669\u06F0-\u06F9]{3}(?![0-9\u0660-\u0669\u06F0-\u06F9])/gu, "[هاتف محمي] •••");
  // Preserve the phone-specific marker but never match part of a mixed-script digit run.
  cleaned = cleaned.replace(/(?<![0-9\u0660-\u0669\u06F0-\u06F9])(?:\+?967[\s-]?)?0?[7138]\d{1}[\s-]?\d{3}[\s-]?\d{3,4}\b(?![0-9\u0660-\u0669\u06F0-\u06F9])/gu, "[هاتف محمي] •••");
  // A mixed-script identifier must not survive as several individually short runs.
  cleaned = cleaned.replace(/(?<![0-9\u0660-\u0669\u06F0-\u06F9])[0-9\u0660-\u0669\u06F0-\u06F9]{7,}(?![0-9\u0660-\u0669\u06F0-\u06F9])/gu, "[رقم محمي] •••");

  // 3. تقنيع أرقام الملفات السكنية بنمط P-001 أو P-123 أو م-123
  // Patient numbers may use ASCII, Arabic-Indic, Eastern Arabic-Indic or fullwidth forms.
  cleaned = cleaned.replace(/(?<![A-Za-z0-9_\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A])(?:[Pp\uFF30\uFF50]\s*[-\u2010-\u2015\uFF0D]?\s*|م\s*[-\u2010-\u2015\uFF0D]\s*)[0-9\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]+(?![0-9\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19])/gu, "[ملف محمي]");
  cleaned = cleaned.replace(/(?:ملف|رقم\s+الملف)\s*[:#]?\s*[`'"]?[Pp]?-?[0-9\u0660-\u0669\u06F0-\u06F9]+[`'"]?/gi, "ملف [محمي]");

  // Mask quoted JSON address values before the plain-text address rule.
  // Preserve adjacent fields and escaped quotes in the original JSON.
  cleaned = cleaned.replace(/("(?:patient[ \t_-]*address|address|العنوان|عنوان[ \t]+(?:المريض(?:ة)?|المراجع(?:ة)?))"[ \t\r\n]*:[ \t\r\n]*)"(?:\\[^\r\n]|[^"\\\r\n])*"/giu, '$1"[عنوان محمي]"');

  // JSON-shaped pasted clinical notes can contain quoted keys and escaped quotes.
  // Replace only the value, preserving adjacent clinical fields and valid JSON.
  cleaned = cleaned.replace(/("(?:patient[ \t_-]*(?:full[ \t_-]*)?name|اسم[ \t]+(?:المريض(?:ة)?|المراجع(?:ة)?))"[ \t\r\n]*:[ \t\r\n]*)"(?:\\[^\r\n]|[^"\\\r\n])*"/giu, '$1"[اسم مريض محمي]"');

  // Explicit patient-name fields may contain an unregistered name in either language.
  // Mask only the labelled line; do not consume subsequent clinical lines.
  cleaned = cleaned.replace(/(?<![\p{L}\p{N}_])(?:patient[ \t_-]+(?:full[ \t_-]+)?name|اسم[ \t]+(?:المريض(?:ة)?|المراجع(?:ة)?))[ \t]*[:：][ \t]*[^\r\n\u2028\u2029]+/giu, "[اسم مريض محمي]");

  // 4. تقنيع الأسماء المعروفة الممررة صراحة
  for (const name of knownNames) {
    if (name && name.trim().length >= 2) {
      const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const reg = new RegExp(escaped, "gi");
      cleaned = cleaned.replace(reg, "[المريض]");
    }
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
  // A labelled address can contain commas and periods; mask its entire line.
  // Never consume a following clinical line.
  cleaned = cleaned.replace(/(?<![\p{L}\p{N}_])(?:patient[ \t_-]+address|address|العنوان|عنوانه|عنوانها)[ \t]*[:：][ \t]*[^\r\n]+/giu, "العنوان: [عنوان محمي]");

  return cleaned;
}
