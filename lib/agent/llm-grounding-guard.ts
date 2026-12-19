/**
 * حارس التحقق الأرضي ومنع هلوسة النموذج اللغوي التوليدي (LLM Argument Grounding Guard)
 *
 * يمنع النموذج اللغوي (مثل Qwen2.5 أو أي نموذج مفتوح) من:
 * 1. خلط رقم ملف المريض (`patientNumber` مثل 7005 أو P-07000) مع المعرّف الداخلي للقاعدة (`patientId`)،
 *    وهو ما قد يفتح ملف مريض مختلف بالكامل!
 * 2. اختراع أسماء أطباء غير مذكورة في نص المستخدم (مثل اختراع "أحمد").
 * 3. اختراع أو خطأ حساب تواريخ وأوقات غير مطابقة لتوقيت العيادة (مثل تمرير اليوم بدل "بكرة").
 * 4. اختراع مبالغ مالية أو عملات لم يذكرها المستخدم.
 * 5. تشويه أو ترجمة أسماء المواد المخزنية (مثل "bastrat" بدل "براكت تقويم") أو اختراع أسماء مرضى.
 *
 * جميع التعديلات والحقول المحذوفة تُسجّل بشفافية في `strippedHallucinations` و`groundedCorrections`.
 */

import {
  extractExplicitPatientNumber,
  extractSafeMoneyAmount,
  extractSmartActionDate,
  extractSmartActionTime,
  normalizeArabic,
} from "./arabic-normalizer";
import type { Currency } from "../money";

export interface GroundingGuardInput {
  tool: string;
  rawArgs: Record<string, unknown>;
  userQuery: string;
  todayISO: string;
  pinnedPatientId?: number | null;
  pinnedPatientName?: string | null;
  pinnedPatientNumber?: string | null;
}

export interface GroundingGuardResult {
  sanitizedArgs: Record<string, unknown>;
  strippedHallucinations: string[];
  groundedCorrections: string[];
}

function extractGroundedDoctor(text: string): string | undefined {
  const m = text.match(
    /(?<![\u0621-\u064a])(?:للدكتورة|للدكتور|الدكتورة|الدكتور|دكتورة|دكتور|د\.)\s+([^\d,.:؛!?\n]{2,28}?)(?=\s+(?:غدا|غداً|بكرة|بكره|اليوم|السبت|الأحد|الاحد|الاثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|الجمعه|الساعة|الساعه|هذا|في|عن|المسجلة|المسجله|حسب|حالاً|حالا|بسرعة|الآن|لو\s+سمحت)(?=\s|$)|$)/i,
  );
  return m?.[1]?.trim();
}

function extractGroundedCurrency(text: string): Currency | undefined {
  const norm = normalizeArabic(text);
  if (norm.includes("دولار") || norm.includes("usd") || norm.includes("$")) return "USD";
  if (norm.includes("سعودي") || norm.includes("sar")) return "SAR";
  if (norm.includes("يمني") || norm.includes("yer")) return "YER";
  return undefined;
}

function extractGroundedInventoryItem(text: string): string | undefined {
  const norm = normalizeArabic(text);
  const known = ["براكت تقويم", "قفازات", "كمبوزيت", "اسلاك", "مخدر", "اقنعه", "شاش", "ابر"];
  const hit = known.find((k) => norm.includes(k));
  if (hit) return hit;
  const m = text.match(/(?:كم\s+(?:معنا|عندنا|لدينا|باقي\s+من)|رصيد|كمية)\s+([^\d؟?!\n]{2,30})/);
  return m?.[1]?.trim();
}

function tokenAppearsInText(value: string, haystackNorm: string): boolean {
  const normVal = normalizeArabic(value);
  if (!normVal || normVal.length < 2) return false;
  if (haystackNorm.includes(normVal)) return true;
  const tokens = normVal.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return false;
  // يجب أن تظهر على الأقل الكلمة الجوهرية في نص المستخدم
  return tokens.every((t) => haystackNorm.includes(t));
}

export function sanitizeLlmProposedArguments(input: GroundingGuardInput): GroundingGuardResult {
  const { rawArgs, userQuery, todayISO, pinnedPatientId, pinnedPatientName, pinnedPatientNumber } = input;
  const args: Record<string, unknown> = { ...rawArgs };
  const strippedHallucinations: string[] = [];
  const groundedCorrections: string[] = [];

  const normQuery = normalizeArabic(userQuery);
  const explicitFileNumber = extractExplicitPatientNumber(userQuery);

  // 1) التفريق الصارم بين patientId (معرّف داخلي موثّق فقط) وpatientNumber (رقم ملف المريض)
  if (args.patientId !== undefined && args.patientId !== null) {
    const proposedId = Number(args.patientId);
    const matchesPinnedId =
      typeof pinnedPatientId === "number" &&
      Number.isInteger(pinnedPatientId) &&
      proposedId === pinnedPatientId &&
      !explicitFileNumber;

    if (!matchesPinnedId) {
      // النموذج وضع رقم ملف المريض داخل patientId أو اخترع معرّفاً داخلياً!
      delete args.patientId;
      if (explicitFileNumber) {
        args.patientNumber = explicitFileNumber;
        groundedCorrections.push(`patientId(${proposedId})->patientNumber(${explicitFileNumber})`);
      } else if (Number.isInteger(proposedId) && normQuery.includes(String(proposedId))) {
        args.patientNumber = String(proposedId);
        groundedCorrections.push(`patientId(${proposedId})->patientNumber(${proposedId})`);
      } else {
        strippedHallucinations.push(`patientId:${String(rawArgs.patientId)}`);
      }
    }
  }

  // إذا ذكر المستخدم رقم ملف صريحاً نثبّته دائماً في patientNumber (وليس patientId)
  if (explicitFileNumber) {
    if (args.patientNumber !== explicitFileNumber) {
      args.patientNumber = explicitFileNumber;
      groundedCorrections.push(`patientNumber=${explicitFileNumber}`);
    }
    if (typeof args.patientName === "string" && args.patientName.trim() === explicitFileNumber) {
      delete args.patientName;
    }
  } else if (typeof args.patientNumber === "string" && args.patientNumber.trim()) {
    const normPn = normalizeArabic(args.patientNumber);
    const matchesPinnedPn = pinnedPatientNumber && normalizeArabic(pinnedPatientNumber) === normPn;
    if (!normQuery.includes(normPn) && !matchesPinnedPn) {
      delete args.patientNumber;
      strippedHallucinations.push(`patientNumber:${String(rawArgs.patientNumber)}`);
    }
  }

  // 2) منع اختراع اسم مريض غير موجود في نص المستخدم أو ذاكرة الجلسة
  if (typeof args.patientName === "string" && args.patientName.trim()) {
    const normPinnedName = pinnedPatientName ? normalizeArabic(pinnedPatientName) : "";
    const groundedInQuery = tokenAppearsInText(args.patientName, normQuery);
    const groundedInMem = Boolean(normPinnedName && tokenAppearsInText(args.patientName, normPinnedName));
    if (!groundedInQuery && !groundedInMem) {
      delete args.patientName;
      strippedHallucinations.push(`patientName:${String(rawArgs.patientName)}`);
    }
  }

  // 3) منع اختراع أسماء أطباء غير مذكورة في نص المستخدم
  if (typeof args.doctorName === "string" && args.doctorName.trim()) {
    const groundedDoc = extractGroundedDoctor(userQuery);
    if (groundedDoc) {
      if (normalizeArabic(args.doctorName) !== normalizeArabic(groundedDoc)) {
        args.doctorName = groundedDoc;
        groundedCorrections.push(`doctorName=${groundedDoc}`);
      }
    } else if (!tokenAppearsInText(args.doctorName, normQuery)) {
      delete args.doctorName;
      strippedHallucinations.push(`doctorName:${String(rawArgs.doctorName)}`);
    }
  } else {
    const groundedDoc = extractGroundedDoctor(userQuery);
    if (groundedDoc && ["book_appointment", "find_available_slots", "get_doctor_commission", "call_next_waiting_patient"].includes(input.tool)) {
      args.doctorName = groundedDoc;
      groundedCorrections.push(`doctorName=${groundedDoc}`);
    }
  }

  // 4) التحقق الصارم من التاريخ والوقت بتوقيت العيادة
  const dateInfo = extractSmartActionDate(userQuery, todayISO);
  if (dateInfo.explicit) {
    if (args.date !== dateInfo.date) {
      args.date = dateInfo.date;
      groundedCorrections.push(`date=${dateInfo.date}`);
    }
  } else if (typeof args.date === "string" && args.date.trim()) {
    if (!normQuery.includes(args.date.trim()) && args.date.trim() !== todayISO) {
      delete args.date;
      strippedHallucinations.push(`date:${String(rawArgs.date)}`);
    }
  }

  const timeInfo = extractSmartActionTime(userQuery);
  if (timeInfo.explicit) {
    if (args.time !== timeInfo.time) {
      args.time = timeInfo.time;
      groundedCorrections.push(`time=${timeInfo.time}`);
    }
  } else if (typeof args.time === "string" && args.time.trim()) {
    if (!normQuery.includes(args.time.trim())) {
      delete args.time;
      strippedHallucinations.push(`time:${String(rawArgs.time)}`);
    }
  }

  // 5) منع اختراع المبالغ والعملات
  const groundedAmount = extractSafeMoneyAmount(userQuery);
  if (args.amount !== undefined && args.amount !== null) {
    if (groundedAmount === undefined) {
      delete args.amount;
      strippedHallucinations.push(`amount:${String(rawArgs.amount)}`);
    } else if (Number(args.amount) !== groundedAmount) {
      args.amount = groundedAmount;
      groundedCorrections.push(`amount=${groundedAmount}`);
    }
  }
  const groundedCurrency = extractGroundedCurrency(userQuery);
  if (typeof args.currency === "string" && args.currency.trim()) {
    if (!groundedCurrency) {
      delete args.currency;
      strippedHallucinations.push(`currency:${String(rawArgs.currency)}`);
    } else if (args.currency.toUpperCase() !== groundedCurrency) {
      args.currency = groundedCurrency;
      groundedCorrections.push(`currency=${groundedCurrency}`);
    }
  }

  // 6) منع تشويه أو اختراع أسماء المواد المخزنية (مثل "bastrat" بدل "براكت تقويم")
  for (const itemKey of ["itemQuery", "itemName"] as const) {
    if (typeof args[itemKey] === "string" && args[itemKey].trim()) {
      const groundedItem = extractGroundedInventoryItem(userQuery);
      if (!tokenAppearsInText(String(args[itemKey]), normQuery)) {
        if (groundedItem) {
          args[itemKey] = groundedItem;
          groundedCorrections.push(`${itemKey}=${groundedItem}`);
        } else {
          delete args[itemKey];
          strippedHallucinations.push(`${itemKey}:${String(rawArgs[itemKey])}`);
        }
      }
    }
  }

  return { sanitizedArgs: args, strippedHallucinations, groundedCorrections };
}
