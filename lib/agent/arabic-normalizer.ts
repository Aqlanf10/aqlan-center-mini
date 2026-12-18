/**
 * مطبّع اللغة العربية واللهجة اليمنية/التعزية ومحلّل الكيانات الزمنية والمالية
 * (Arabic, Yemeni & Taizzi Orthographic Normalizer + Entity Extractor)
 *
 * يحلّ قصور المحرك السابق في:
 * 1. توحيد الهمزات (أ/إ/آ/ٱ → ا) والتاء المربوطة (ة → ه) والألف المقصورة (ى → ي)
 *    والتشكيل والتطويل والأرقام العربية الهندية (٠–٩ / ۰–۹ → 0–9).
 * 2. ترجمة الصياغات اليمنية والتعزية الدارجة إلى دلالات معيارية مع الحفاظ على النص الأصلي.
 * 3. استخراج التواريخ النسبية وأيام الأسبوع (السبت..الجمعة، الأسبوع القادم، بعد 3 أيام، منذ 6 أشهر)
 *    والأوقات (الساعة أربعة، 4:30 عصراً) والمبالغ بأمان دون خطأ حرف k داخل الكلمات الإنجليزية.
 * 4. تقسيم الأوامر المركّبة إلى خطوات فرعية مترابطة مع الحفاظ على سياق المريض.
 */

import { addDays, clinicDateString } from "../schedule";
import { resolveClinicZone } from "../clinicZone";

/**
 * تاريخ اليوم بتوقيت المركز المعتمد (عبر resolveClinicZone وCLINIC_TIME_ZONE) لا بتوقيت UTC.
 */
export function clinicTodayFallbackISO(now: Date = new Date()): string {
  return clinicDateString(now, resolveClinicZone(process.env.CLINIC_TIME_ZONE));
}

/**
 * الوقت الحالي HH:MM بتوقيت المركز المعتمد (عبر resolveClinicZone وCLINIC_TIME_ZONE).
 */
export function clinicNowHHMM(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: resolveClinicZone(process.env.CLINIC_TIME_ZONE),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
}

const ARABIC_INDIC_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

const ARABIC_DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640]/g;

/** توحيد الأرقام العربية الهندية والفارسية إلى أرقام لاتينية. */
export function normalizeArabicDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (d) => ARABIC_INDIC_MAP[d] ?? d);
}

/** تطبيع إملائي شامل للعربية: همزات، تاء مربوطة، ألف مقصورة، تشكيل، تطويل، وأرقام. */
export function normalizeArabic(text: string): string {
  return normalizeArabicDigits(text)
    .replace(ARABIC_DIACRITICS_RE, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[؟،؛]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** قاموس مصطلحات يمنية وتعزية شائعة في العيادات السنية → معادلها القياسي للفهم. */
const AR_PRE = "(?<![\\u0621-\\u064a])";
const AR_POST = "(?![\\u0621-\\u064a])";
const arWord = (pattern: string) => new RegExp(`${AR_PRE}(?:${pattern})${AR_POST}`, "g");

export const YEMENI_TAIZZI_SYNONYMS: ReadonlyArray<readonly [RegExp, string]> = [
  [arWord("اشتي|شتي|نشتي|ابغي|ابي|ودي"), "اريد"],
  [arWord("ايش|وش|اش|شوه"), "ما"],
  [arWord("معنا|معانا|عندنا"), "لدينا"],
  [arWord("شوف لي|شوفلي|وريني|طلع لي|طلعلي|هات لي|هاتلي"), "اعرض"],
  [arWord("دور لي|دورلي|تدور لي|تدورلي|فتش لي|ابحث لي|جد لي"), "ابحث عن"],
  [arWord("لبعد بكره|بعد بكره"), "بعد غد"],
  [arWord("لبكره|بكره"), "غدا"],
  [arWord("الشدات|شده تقويم|شده التقويم"), "جلسات متابعه التقويم"],
  [arWord("خليه|خليها|اجله|اجلها|حوله|حولها"), "غيره الي"],
  [arWord("كم عليه|كم باقي عليه|كم متبقي عليه|كم له|كم عليها|كم باقي عليها"), "رصيد المريض المتبقي"],
  [arWord("بيزه|فلوس|قروش|زلط"), "مبلغ"],
  [arWord("فاضي|فاضيه|شاغر|شاغره"), "متاح"],
  [arWord("اشغال|شغل|اعمال"), "حالات"],
  [arWord("الاسبوع الجاي|الاسبوع القادم|اسبوع جاي"), "الاسبوع القادم"],
  [arWord("الشهر الجاي|الشهر القادم"), "الشهر القادم"],
  [arWord("الشهر اللي فات|الشهر الي فات|الشهر الفائت"), "الشهر الماضي"],
  [arWord("حق التقويم|حقه التقويم"), "التقويم"],
  [arWord("عبي"), "تعبئه"],
  [arWord("ادخل المريض|دخل المريض"), "استدعاء المريض"],
  [arWord("ناد|نادي"), "استدعاء"],
  [arWord("رجعني|ارجع"), "العوده الي الشاشه السابقه"],
  [new RegExp(`${AR_PRE}(?:براكت|براكيت|حاصرات)${AR_POST}(?!\\s+تقويم)`, "g"), "براكت تقويم"],
  [arWord("سيفالوا|سيفالو|سيفالومتري|سيفالوميتري"), "سيفالو"],
];

/**
 * تطبيق التطبيع الإملائي + معجم اللهجة اليمنية/التعزية + مصطلحات المستخدم المتعلَّمة.
 */
export function canonicalizeYemeniDialect(
  text: string,
  userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>,
): string {
  let out = normalizeArabic(text);
  if (userAliases && userAliases.length > 0) {
    // الأطول أولاً لمنع الاستبدال الجزئي غير المقصود
    const sorted = [...userAliases].sort((a, b) => b.phrase.length - a.phrase.length);
    for (const alias of sorted) {
      const normPhrase = normalizeArabic(alias.phrase);
      const normMeaning = normalizeArabic(alias.meaning);
      if (normPhrase.length >= 2 && normMeaning.length >= 2 && out.includes(normPhrase)) {
        out = out.split(normPhrase).join(normMeaning);
      }
    }
  }
  for (const [pattern, replacement] of YEMENI_TAIZZI_SYNONYMS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, " ").trim();
}

const ARABIC_WORD_NUMBERS: Record<string, number> = {
  واحد: 1, واحده: 1, وحده: 1,
  اثنين: 2, اثنان: 2, ثنتين: 2,
  ثلاث: 3, ثلاثه: 3,
  اربع: 4, اربعه: 4,
  خمس: 5, خمسه: 5,
  ست: 6, سته: 6,
  سبع: 7, سبعه: 7,
  ثمان: 8, ثمانيه: 8,
  تسع: 9, تسعه: 9,
  عشر: 10, عشره: 10,
  احدي: 11, حداشر: 11,
  اثنا: 12, طناشر: 12,
};

/** تحويل الأرقام العربية المكتوبة بالحروف داخل النص إلى أعداد عند الحاجة. */
export function parseArabicNumberToken(token: string): number | null {
  const norm = normalizeArabic(token);
  if (/^\d+$/.test(norm)) return parseInt(norm, 10);
  return ARABIC_WORD_NUMBERS[norm] ?? null;
}

const WEEKDAY_INDEX: Record<string, number> = {
  الاحد: 0, احد: 0, sunday: 0, sun: 0,
  الاثنين: 1, اثنين: 1, monday: 1, mon: 1,
  الثلاثاء: 2, ثلاثاء: 2, الثلوث: 2, tuesday: 2, tue: 2,
  الاربعاء: 3, اربعاء: 3, الربوع: 3, wednesday: 3, wed: 3,
  الخميس: 4, خميس: 4, thursday: 4, thu: 4,
  الجمعه: 5, جمعه: 5, friday: 5, fri: 5,
  السبت: 6, سبت: 6, saturday: 6, sat: 6,
};

/**
 * استخراج التاريخ بدقة:
 * - YYYY-MM-DD أو DD/MM/YYYY
 * - اليوم / غداً / بكرة / بعد بكرة / أمس
 * - أيام الأسبوع (السبت، الأحد، الاثنين، الثلاثاء، الأربعاء، الخميس، الجمعة)
 * - الأسبوع القادم / بعد N أيام
 */
export function extractSmartActionDate(text: string, todayISO: string): {
  date: string;
  explicit: boolean;
  label: string;
} {
  const norm = normalizeArabic(text);

  const isoMatch = norm.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return { date: isoMatch[1], explicit: true, label: isoMatch[1] };

  const dmyMatch = norm.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  if (dmyMatch) {
    const d = dmyMatch[1].padStart(2, "0");
    const m = dmyMatch[2].padStart(2, "0");
    const iso = `${dmyMatch[3]}-${m}-${d}`;
    return { date: iso, explicit: true, label: iso };
  }

  if (/(?<![\u0621-\u064a])(?:ل?بعد بكره|ل?بعد غد)(?![\u0621-\u064a])/.test(norm)) {
    return { date: addDays(todayISO, 2), explicit: true, label: "بعد غد" };
  }
  if (/(?<![\u0621-\u064a])(?:ل?بكره|ل?غدا|ل?غد|tomorrow)(?![\u0621-\u064a])/.test(norm)) {
    return { date: addDays(todayISO, 1), explicit: true, label: "غداً" };
  }
  if (/(?<![\u0621-\u064a])(?:امس|البارحه|yesterday)(?![\u0621-\u064a])/.test(norm)) {
    return { date: addDays(todayISO, -1), explicit: true, label: "أمس" };
  }

  const afterDaysMatch = norm.match(/بعد\s+(\d+|واحد|اثنين|ثلاثه?|اربعه?|خمسه?|سته?|سبعه?|عشره?)\s*(?:يوم|ايام)/);
  if (afterDaysMatch) {
    const n = parseArabicNumberToken(afterDaysMatch[1]);
    if (n && n > 0 && n <= 180) {
      return { date: addDays(todayISO, n), explicit: true, label: `بعد ${n} أيام` };
    }
  }

  // أيام الأسبوع (مع دعم حرف الجر «لـ» مثل: للسبت، للأحد، للثلاثاء)
  for (const [dayWord, targetDow] of Object.entries(WEEKDAY_INDEX)) {
    const strippedAl = dayWord.startsWith("ال") ? dayWord.slice(2) : dayWord;
    const re = new RegExp(`(?:^|\\s)(?:${dayWord}|لل${strippedAl}|ل${dayWord})(?:\\s|$)`);
    if (re.test(norm)) {
      const base = new Date(`${todayISO}T12:00:00Z`);
      const currentDow = base.getUTCDay();
      let delta = (targetDow - currentDow + 7) % 7;
      if (delta === 0) delta = 7; // الأسبوع القادم بنفس اليوم
      if (norm.includes("الاسبوع القادم") || norm.includes("الاسبوع الجاي") || norm.includes("للاسبوع القادم")) {
        if (delta < 7) delta += 7;
      }
      return { date: addDays(todayISO, delta), explicit: true, label: dayWord };
    }
  }

  if (norm.includes("الاسبوع القادم") || norm.includes("للاسبوع القادم") || norm.includes("الاسبوع الجاي") || norm.includes("للاسبوع الجاي") || norm.includes("next week")) {
    return { date: addDays(todayISO, 7), explicit: true, label: "الأسبوع القادم" };
  }

  if (/(?<![\u0621-\u064a])(?:ل?اليوم|لليوم|today)(?![\u0621-\u064a])/.test(norm)) {
    return { date: todayISO, explicit: true, label: "اليوم" };
  }

  return { date: todayISO, explicit: false, label: "اليوم" };
}

/**
 * استخراج الوقت بدقة دون الخلط مع أرقام المرضى أو الأسنان أو الهواتف.
 * يدعم: "الساعة أربعة"، "الساعة 4:30 عصراً"، "5pm"، "16:00".
 */
export function extractSmartActionTime(text: string): { time: string; explicit: boolean } {
  const norm = normalizeArabic(text);

  // 1) صيغة الساعات الصريحة بالأرقام: 4:30 عصراً أو الساعة 4 أو 16:00 أو 5pm
  const numericTime = norm.match(
    /(?:الساعه\s*|ساعه\s*|at\s+)(\d{1,2})(?::(\d{2}))?\s*(صباحا|صباح|عصرا|عصر|مساء|مساءا|ظهرا|ظهر|م|ص|am|pm)?\b|\b(\d{1,2}):(\d{2})\s*(صباحا|صباح|عصرا|عصر|مساء|م|ص|am|pm)?\b|\b(\d{1,2})\s*(صباحا|صباح|عصرا|عصر|مساء|مساءا|am|pm)\b/,
  );
  if (numericTime) {
    const rawH = numericTime[1] || numericTime[4] || numericTime[7];
    const rawM = numericTime[2] || numericTime[5] || "00";
    const mod = (numericTime[3] || numericTime[6] || numericTime[8] || "").toLowerCase();
    let hours = parseInt(rawH, 10);
    const minutes = Math.min(59, Math.max(0, parseInt(rawM, 10)));
    if (hours >= 0 && hours <= 23) {
      if ((mod.includes("عصر") || mod.includes("مساء") || mod === "م" || mod === "pm") && hours < 12) {
        hours += 12;
      } else if ((mod.includes("صباح") || mod === "ص" || mod === "am") && hours === 12) {
        hours = 0;
      } else if (!mod && hours >= 1 && hours <= 8) {
        hours += 12; // ساعات العيادة المسائية المعتادة
      }
      return {
        time: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`,
        explicit: true,
      };
    }
  }

  // 2) صيغة الساعات المكتوبة بالحروف: "الساعة أربعة" / "الساعة خمسة ونص"
  const wordTime = norm.match(
    /(?:الساعه|ساعه)\s+(واحده?|اثنين|ثلاثه?|اربعه?|خمسه?|سته?|سبعه?|ثمانيه?|تسعه?|عشره?|احدي|اثنا)(?:\s+و\s*(نص|نصف|ربع))?\s*(صباحا|صباح|عصرا|عصر|مساء|م|ص)?/,
  );
  if (wordTime) {
    let hours = parseArabicNumberToken(wordTime[1]) ?? 16;
    const frac = wordTime[2] || "";
    const minutes = frac.startsWith("نص") ? 30 : frac === "ربع" ? 15 : 0;
    const mod = wordTime[3] || "";
    if ((mod.includes("عصر") || mod.includes("مساء") || mod === "م") && hours < 12) {
      hours += 12;
    } else if (!mod && hours >= 1 && hours <= 8) {
      hours += 12;
    }
    return {
      time: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`,
      explicit: true,
    };
  }

  return { time: "16:00", explicit: false };
}

/**
 * استخراج رقم ملف المريض الصريح (مثل: رقم 7005، P-7005، A-01200، ملف 7000).
 */
export function extractExplicitPatientNumber(text: string): string | null {
  const norm = normalizeArabicDigits(text);
  const codeMatch = norm.match(/\b([PA]-\d{3,7})\b/i);
  if (codeMatch) return codeMatch[1].toUpperCase();

  const numMatch = norm.match(/(?:المريض|المريضة|ملف|رقم)\s*(?:رقم|ملف|#)?\s*[:#]?\s*(\d{3,7})\b/);
  if (numMatch) return numMatch[1];

  return null;
}

/**
 * استخراج المبلغ المالي بدقة (يمنع خلط حرف k داخل كلمات مثل book أو check).
 */
export function extractSafeMoneyAmount(text: string): number | undefined {
  const norm = normalizeArabicDigits(text);
  const m = norm.match(
    /(?:مبلغ|بمبلغ|دفعة|سداد|سند|قيمة|بقيمة|قبض)\s*[:#]?\s*(\d+(?:[.,]\d+)?)\s*(ألف|الف|الاف|آلاف|k\b)?|(\d+(?:[.,]\d+)?)\s*(ألف|الف|الاف|آلاف|k\b)?\s*(?:ريال|دولار|\$|yer|sar|usd)/i,
  );
  if (!m) return undefined;
  const rawNum = m[1] || m[3];
  const mult = (m[2] || m[4] || "").toLowerCase();
  if (!rawNum) return undefined;
  let val = parseFloat(rawNum.replace(/,/g, ""));
  if (Number.isNaN(val) || val <= 0) return undefined;
  if (mult) val *= 1000;
  return val;
}

/**
 * استخراج عدد الأشهر للبحث عن المرضى المنقطعين (مثل "منذ ستة أشهر" أو "منذ 6 شهور").
 */
export function extractMonthsThreshold(text: string): number {
  const norm = normalizeArabic(text);
  const m = norm.match(/(?:منذ|قبل|اكثر من|لاكثر من)\s*(\d+|ثلاثه?|اربعه?|خمسه?|سته?|سبعه?|ثمانيه?|تسعه?|عشره?|سنه|عام)\s*(?:شهر|اشهر|شهور|سنه|عام)?/);
  if (m) {
    if (m[1] === "سنه" || m[1] === "عام") return 12;
    const n = parseArabicNumberToken(m[1]);
    if (n && n > 0 && n <= 60) return n;
  }
  return 6;
}

/**
 * استخراج تعليم/تصحيح صريح من المستخدم ليُحفظ كتفضيل محلي قابل للمراجعة والحذف.
 * مثال: "لما أقول لك الشدات أقصد جلسات متابعة التقويم"
 */
export function detectUserLearningInstruction(text: string): {
  phrase: string;
  meaning: string;
} | null {
  const cleaned = text.trim();
  const patterns: RegExp[] = [
    /(?:لما|عندما|حين|اذا|إذا)\s+(?:أقول|اقول|قلت|أكتب|اكتب)\s*(?:لك)?\s*[«"']?([^«"'\n]{2,60}?)[»"']?\s+(?:أقصد|اقصد|المقصود|فأقصد|يعني|اعني|أعني)\s*(?:بها|به)?\s*[«"']?([^«"'\n.!?]{3,140})[»"']?/,
    /(?:احفظ|تذكر|سجل)\s+(?:أن|ان|تفضيل|مصطلح)\s+[«"']?([^«"'\n]{2,60}?)[»"']?\s+(?:تعني|يعني|المقصود به|المقصود بها|=)\s*[«"']?([^«"'\n.!?]{3,140})[»"']?/,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m && m[1] && m[2]) {
      const phrase = m[1].trim().replace(/^[«"']+|[»"']+$/g, "");
      const meaning = m[2].trim().replace(/^[«"']+|[»"'.،]+$/g, "");
      if (phrase.length >= 2 && meaning.length >= 3 && phrase !== meaning) {
        return { phrase, meaning };
      }
    }
  }
  return null;
}

/**
 * كشف تصحيح أمر سابق في المحادثة (مثل: "لا، خليه الأحد" / "غيره للساعة 5").
 */
export function detectDraftCorrectionTurn(
  text: string,
  todayISO: string = clinicTodayFallbackISO(),
): {
  isCorrection: boolean;
  newDate?: { date: string; explicit: boolean; label: string };
  newTime?: { time: string; explicit: boolean };
} {
  const norm = normalizeArabic(text);
  const startsCorrection =
    /^(?:لا|لأ|اقصد|تعديل|غيره|خليه|خليها|عدله|بدل|بدلا من|خله|اجله|لا خليه)/.test(norm) ||
    /(?:خليه|غيره الي|عدله الي|بدله الي)\s+/.test(norm);
  if (!startsCorrection) return { isCorrection: false };
  return {
    isCorrection: true,
    newDate: extractSmartActionDate(text, todayISO),
    newTime: extractSmartActionTime(text),
  };
}

/**
 * تقسيم الطلب المركّب إلى جمل فرعية مرتّبة دون تقطيع التواريخ أو القيم أو الأسماء.
 * مثال:
 * "افتح ملف المريض رقم 7005 وشوف كم باقي عليه ومتى آخر شدة تقويم وعمل له موعد الأسبوع القادم وجهز له رسالة تذكير."
 */
export function splitCompoundRequest(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // لا نقسّم تعليمات التعلّم أو إضافة مريض بصيغة حقول مفصولة بفاصلة
  if (detectUserLearningInstruction(trimmed)) return [trimmed];
  const norm = normalizeArabic(trimmed);
  if (/(?:اضف|سجل|انشئ)\s+مريض\s+جديد/.test(norm) && !/(?:واحجز|وجهز|وشوف|وافحص|وفتح)/.test(norm)) {
    return [trimmed];
  }

  // استبدال فواصل الجمل الصريحة وأدوات الربط قبل أفعال الأوامر/الاستفهام (مع الهمزات وبدونها)
  const verbStarters =
    "افتح|أفتح|شوف|اعرض|أعرض|طلع|دور|ابحث|أبحث|احجز|أحجز|عمل|اعمل|أعمل|سجل|جهز|حضر|ارسل|أرسل|اكتب|أكتب|غير|عدل|اجل|أجل|قارن|حلل|اطبع|أطبع|صدر|ناد|استدع|حول|متي|متى|كم|ما|من|ايش|هل|وين|اين|أين|وريني|احسب|أحسب|راجع|اعرف|أعرف|رتب|اطلع|أطلع|افحص|أفحص|اعطني|أعطني|تذكير|رسالة|رساله|تحليل|اخر|آخر|ملخص|حالات|نواقص";
  const splitter = new RegExp(
    `\\s*(?:[؛;\\n]+|\\s+ثم\\s+|\\s+وبعدها\\s+|\\s+وبعدين\\s+|\\s+وكمان\\s+|\\s+مع\\s+(?=(?:رسالة|رساله|تذكير))|\\s+و(?=(?:${verbStarters})(?:\\s|$))|،\\s*(?=(?:و)?(?:${verbStarters})(?:\\s|$)))`,
    "g",
  );

  const rawParts = trimmed
    .split(splitter)
    .map((p) => p.replace(/^[\s،,.؛;-]+|[\s،,.؛;-]+$/g, "").trim())
    .filter((p) => p.length >= 3);

  // دمج الأجزاء القصيرة جدًا التي قد تكون تكملة (مثل "والدولار")
  const merged: string[] = [];
  for (const part of rawParts) {
    const pNorm = normalizeArabic(part);
    const isFragmentOnly =
      merged.length > 0 &&
      part.split(/\s+/).length <= 2 &&
      /^(?:السعودي|الدولار|اليمني|التحليل|التقرير|الاشعه|الصور|نانس|nance|pont|tweed|bolton)$/i.test(pNorm);
    if (isFragmentOnly) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} و${part}`;
    } else {
      merged.push(part);
    }
  }

  return merged.length > 0 ? merged : [trimmed];
}
