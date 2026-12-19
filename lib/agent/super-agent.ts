/**
 * الوكيل الذكي المحلي المتكامل (AQLAN Local AI Super-Agent Orchestrator)
 *
 * يجمع في مسار واحد آمن ومتكامل:
 * 1. التطبيع الإملائي للعربية واللهجة اليمنية والتعزية + مصطلحات المستخدم المتعلَّمة.
 * 2. النموذج المحلي المُدرَّب للنوايا (`predictLocalIntent`) + محلل الكيانات والحقول الدقيق.
 * 3. النموذج اللغوي المحلي عبر Ollama / llama.cpp (`callLocalLlmWithTools`) عند تفعيله وجاهزيته،
 *    بحصر الأدوات المرئية له في الأدوات المصرح بها للمستخدم فقط (`getAuthorizedLocalToolSchemas`).
 * 4. مخطط المهام المركّبة (Multi-Step Task Planner): يقسّم الطلب المركّب إلى خطوات مرتّبة
 *    مترابطة، ينفذ القراءات والمسودات، يتوقف عند التأكيد الموقّع (HMAC)، يمنع التكرار،
 *    يعالج الأخطاء ويعرض بوضوح «ما تم وما لم يتم».
 * 5. الذاكرة السياقية المعزولة لكل مستخدم/جلسة/مريض (تتبع المريض النشط ومسوداته، وتدعم
 *    تصحيحات المتابعة مثل: "لا، خليه الأحد" → "جهز له رسالة تأكيد").
 * 6. التعلم المُراجَع من تصحيحات المستخدم ("لما أقول لك الشدات أقصد...") دون تدريب تلقائي غير مراجع.
 */

import type { PrivateAiConfig } from "../ai-private-config";
import type {
  ActionButton,
  AiToolContext,
  AssistantMessage,
  KpiCard,
  StructuredAiResponse,
  StructuredTable,
  ToolConfirmationOffer,
} from "../ai-tools/types";
import { executeAiTool } from "../ai-tools/registry";
import { selectRuntimeToolsForQuery } from "../ai-tools/schemas";
import { toSessionPayload } from "../ai-tools/authorization";
import { sanitizeLlmProposedArguments } from "./llm-grounding-guard";
import { extractPatientIdentifier } from "../assistant-knowledge";
import { callLocalLlmWithTools } from "../local-llm/client";
import { predictLocalIntent } from "../local-llm/nlu-classifier";
import { retrievePermittedScreens } from "../local-llm/rag";
import type { Role } from "../roles";
import type { Currency } from "../money";
import {
  canonicalizeYemeniDialect,
  clinicTodayFallbackISO,
  detectDraftCorrectionTurn,
  detectUserLearningInstruction,
  extractExplicitPatientNumber,
  extractMonthsThreshold,
  extractSafeMoneyAmount,
  extractSmartActionDate,
  extractSmartActionTime,
  normalizeArabic,
  splitCompoundRequest,
} from "./arabic-normalizer";
import {
  listLearnedPreferences,
  loadUserMemory,
  sanitizeMemorySessionId,
  saveLearnedPreference,
  saveUserMemory,
  switchMemoryPatient,
  type LearnedPreferenceEntry,
  type UserConversationMemory,
} from "./memory-store";

export interface AgentPlanStepReport {
  stepNumber: number;
  title: string;
  tool: string;
  status: "done" | "awaiting_confirmation" | "blocked" | "failed" | "skipped";
  summary: string;
}

export interface ClassifiedIntentResult {
  intent: string;
  tool: string;
  confidence: number;
  source: "rule_hybrid" | "trained_local_nlu" | "local_llm";
  params: Record<string, unknown>;
  isCompound: boolean;
  subClauses: string[];
}

function extractPhone(text: string): string | undefined {
  const norm = normalizeArabic(text);
  const m = norm.match(/(?:\+?967|0)?(7[01378]\d{7}|[1-7]\d{7,8})/);
  return m ? m[0] : undefined;
}

function extractCurrencyOpt(text: string): Currency | undefined {
  const norm = normalizeArabic(text);
  if (norm.includes("دولار") || norm.includes("usd") || norm.includes("$")) return "USD";
  if (norm.includes("سعودي") || norm.includes("sar")) return "SAR";
  if (norm.includes("يمني") || norm.includes("yer")) return "YER";
  return undefined;
}

function extractDoctorName(text: string): string | undefined {
  const m = text.match(
    /(?<![\u0621-\u064a])(?:للدكتورة|للدكتور|الدكتورة|الدكتور|دكتورة|دكتور|د\.)\s+([^\d,.:؛!?\n]{2,28}?)(?=\s+(?:غدا|غداً|بكرة|بكره|اليوم|السبت|الأحد|الاحد|الاثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|الجمعه|الساعة|الساعه|هذا|في|عن|المسجلة|المسجله|حسب|حالاً|حالا|بسرعة|الآن|لو\s+سمحت)(?=\s|$)|$)/i,
  );
  if (m && m[1]) return m[1].trim();
  const simple = text.match(/(?<![\u0621-\u064a])(?:للدكتورة|للدكتور|عند\s+الدكتورة|عند\s+الدكتور)\s+([^\d,.:؛!?\n]{2,25}?)(?=\s+(?:حالاً|حالا|في\s+النظام|$))/i);
  return simple?.[1]?.trim();
}

function extractPatientNameSmart(text: string): string | undefined {
  const explicitNum = extractExplicitPatientNumber(text);
  if (explicitNum) return explicitNum;

  const m = text.match(
    /(?:للمريض|للمريضة|بملف\s+المريض|بملف\s+المريضة|المريض|المريضة|عن\s+المريض|على\s+المريض|لحالة|لحاله|باسم|اسمه|اسمها|اسمهم|موعد|ملف|لـ)\s+([^\d,.:؛،!؟?\n]{2,40}?)(?=\s+(?:هاتف[هها]?|وهاتف[هها]?|وهواتف|تلفون[هها]?|جوال[هها]?|وجوال[هها]?|رقم|ل?غدا|ل?غداً|ل?بكرة|ل?بكره|ل?اليوم|لليوم|يوم|ليوم|ل?السبت|للسبت|ل?الأحد|ل?الاحد|للأحد|للاحد|ل?الاثنين|للاثنين|ل?الثلاثاء|للثلاثاء|ل?الأربعاء|ل?الاربعاء|للأربعاء|للاربعاء|ل?الخميس|للخميس|ل?الجمعة|ل?الجمعه|للجمعة|للجمعه|الساعة|الساعه|الأسبوع|الاسبوع|للأسبوع|للاسبوع|عنده|عندها|مبلغ|بقيمة|بقيمه|دفعة|ريال|دولار|كشف|تقويم|عصب|لون|درجة|درجه|بالموعد|بالحضور|بشأن|حول|عن|في|من|وكم|ومتى|وعمل|واحجز|وجهز|وشوف|واطلع|حسب|بدل|حالاً|حالا|لو\s+سمحت|بسرعة|الآن)(?=\s|$)|[؟?!.،,:;؛]|$)/i,
  );
  if (m && m[1]) {
    const cleaned = m[1]
      .trim()
      .replace(/[؟?!.،,:;؛]+$/g, "")
      .replace(/^(?:المريض|المريضة|مريض|مريضة|حالة|حاله)\s+/, "")
      .replace(/^لـ/, "")
      .trim();
    const normC = normalizeArabic(cleaned);
    const banned = new Set([
      "جديد", "جديده", "سابق", "حالي", "الحالي", "التالي", "هذا", "هذه",
      "له", "لها", "عنده", "عندها", "موعد", "ملف", "المركز", "اليوم", "لليوم", "يوم", "ليوم",
      "بكره", "لبكره", "غدا", "لغدا", "بعد بكره", "لبعد بكره", "بعد غد", "لبعد غد",
      "السبت", "للسبت", "الاحد", "للاحد", "الاثنين", "للاثنين", "الثلاثاء", "للثلاثاء",
      "الاربعاء", "للاربعاء", "الخميس", "للخميس", "الجمعه", "للجمعه",
      "الاسبوع القادم", "للاسبوع القادم", "الاسبوع الجاي", "للاسبوع الجاي",
      "مسوده", "تذكير", "متابعه", "كشف", "استشاره", "تقويم", "شد", "شده",
      "الذين", "الذي", "اللي", "التقويم", "المديونيات", "اصحاب", "المنتظرين",
    ]);
    if (cleaned.length >= 2 && !banned.has(normC) && !normC.startsWith("الذين")) {
      return cleaned;
    }
  }

  const fallback = extractPatientIdentifier(text);
  if (fallback) {
    const normF = normalizeArabic(fallback);
    const isTemporalOrNonName =
      /^(?:ل?بكره|ل?غدا|ل?غد|ل?بعد\s+بكره|ل?اليوم|لليوم|يوم|ليوم|الساعه|ساعه|لل?سبت|لل?احد|لل?اثنين|لل?ثلاثاء|لل?اربعاء|لل?خميس|لل?جمعه|لل?اسبوع|مسوده|موعد|حجز|ملف|تذكير)/.test(
        normF,
      );
    if (
      !isTemporalOrNonName &&
      !["التقويم", "المركز", "المعمل", "المخزون", "اليوم", "الشهر", "الاسبوع"].includes(normF)
    ) {
      return fallback;
    }
  }
  return undefined;
}

function extractOrthoAnalysisType(text: string): string | undefined {
  const norm = normalizeArabic(text);
  const found: string[] = [];
  if (norm.includes("steiner") || norm.includes("شتاينر")) found.push("Steiner");
  if (norm.includes("tweed") || norm.includes("تويد")) found.push("Tweed");
  if (norm.includes("bolton") || norm.includes("بولتون")) found.push("Bolton");
  if (norm.includes("ashley") || norm.includes("howe") || norm.includes("اشلي") || norm.includes("هاو")) found.push("Ashley Howe");
  if (norm.includes("pont") || norm.includes("بونت")) found.push("Pont");
  if (norm.includes("nance") || norm.includes("نانس")) found.push("Nance");
  if (norm.includes("case presentation") || norm.includes("عرض الحاله")) found.push("Case Presentation");
  return found.length > 0 ? found.join(" + ") : undefined;
}

function extractLabWorkAndShade(text: string): { workType?: string; shade?: string } {
  const norm = normalizeArabic(text);
  const works = [
    ["زركون", "تاج زركون"],
    ["بورسلان", "جسر بورسلان"],
    ["طقم", "طقم أسنان"],
    ["فينير", "فينير تجميلي"],
    ["مثبت", "مثبت تقويم شفاف"],
    ["تاج", "تاج سني"],
  ] as const;
  const workType = works.find(([k]) => norm.includes(k))?.[1];
  const shadeMatch = text.match(/\b(BL[1-4]|[A-D][1-4])\b/i);
  return { workType, shade: shadeMatch?.[1]?.toUpperCase() };
}

function extractInventoryItemQuery(text: string): string | undefined {
  const norm = normalizeArabic(text);
  const known = ["براكت تقويم", "قفازات", "كمبوزيت", "اسلاك", "مخدر", "اقنعه", "شاش", "ابر"];
  const hit = known.find((k) => norm.includes(k));
  if (hit) return hit;
  const m = text.match(/(?:كم\s+(?:معنا|عندنا|لدينا|باقي\s+من)|رصيد|كمية)\s+([^\d؟?!\n]{2,30})/);
  return m?.[1]?.trim();
}

function extractFamilyName(text: string): string | undefined {
  const m = text.match(
    /(?:عائلة|عائله|أسرة|اسره|آل|بيت)\s+([^\d,.:؛،!؟?\n]{2,35}?)(?=\s+(?:كم|وكم|هل|في|عن|من|ومن|الضامن|والضامن|الأفراد|الافراد|والأفراد|والافراد|أفرادها|افرادها|وأفرادها|وافرادها|ومجموع|وبيانات|واعرض|مفصولاً|مفصولا|حسب|بالريال|باليمني|حالاً|حالا|لو\s+سمحت)(?=\s|$)|[؟?!.،,:;؛]|$)/i,
  );
  if (m && m[1]) {
    const cleaned = m[1].trim().replace(/^(?:المريض|المريضة)\s+/, "").trim();
    const normC = normalizeArabic(cleaned);
    if (cleaned.length >= 2 && !["المريض", "المريضه", "هذا", "هذه", "المرضي", "المركز"].includes(normC)) {
      return cleaned;
    }
  }
  return undefined;
}

function extractTaskDetails(text: string, todayISO: string): {
  title: string;
  priority: "low" | "normal" | "high" | "urgent";
  isPrivate: boolean;
  plannedFor?: string;
  assigneeName?: string;
} {
  const norm = normalizeArabic(text);
  const isPrivate = /(?:خاصه|خاصة|لي وحدي|لنفسي|شخصيه)/.test(norm);
  const priority: "low" | "normal" | "high" | "urgent" =
    /(?:عاجل|عاجله|طارئ|طارئه|فورا|بسرعه قصوي)/.test(norm)
      ? "urgent"
      : /(?:عاليه|اولويه عاليه|مهمه جدا|هام جدا)/.test(norm)
        ? "high"
        : /(?:منخفضه|غير مستعجله|بسيطه)/.test(norm)
          ? "low"
          : "normal";

  const dateInfo = extractSmartActionDate(text, todayISO);
  const assigneeMatch = text.match(
    /(?:للموظف|للموظفة|للمنسق|للمنسقة|أسندها\s+ل|اسندها\s+ل|باسم\s+الموظف)\s*([^\d,.:؛،!؟?\n]{2,30}?)(?=\s+(?:بعنوان|عن|لغد|لبكرة|بكرة|غدا|اليوم|الأسبوع|أولوية|عاجل|عاجلة|خاصة|لو\s+سمحت)(?=\s|$)|[؟?!.،,:;؛]|$)/i,
  );
  const assigneeName = assigneeMatch?.[1]?.trim();

  // استخراج عنوان المهمة بعد كلمات الإنشاء
  let title = "";
  const explicitTitle = text.match(/(?:بعنوان|باسم|مهمة(?:\s+جديدة|\s+عاجلة|\s+خاصة)?|مهمه(?:\s+جديده|\s+عاجله|\s+خاصه)?)\s*[:-]?\s*(.+)$/i);
  if (explicitTitle && explicitTitle[1]) {
    title = explicitTitle[1]
      .replace(/^(?:جديدة|جديده|عاجلة|عاجله|خاصة|خاصه|مشتركة|مشتركه|لي|لنا|للفريق|للطاقم)\s+/gi, "")
      .replace(/\s+(?:للموظف|للموظفة|أسندها\s+ل|اسندها\s+ل)\s+[^\n]+$/i, "")
      .replace(/\s+(?:لو\s+سمحت|من\s+فضلك|حالاً|حالا|بالنظام|في\s+النظام)$/gi, "")
      .replace(/^[:"«]+|[:"».؟!]+$/g, "")
      .trim();
  }
  const normTitle = normalizeArabic(title);
  if (
    title.length < 2 ||
    ["جديده", "عاجله", "خاصه", "للفريق", "للطاقم", "للموظفين", "لي", "في النظام"].includes(normTitle)
  ) {
    title = "";
  }

  return {
    title,
    priority,
    isPrivate,
    ...(dateInfo.explicit ? { plannedFor: dateInfo.date } : {}),
    ...(assigneeName ? { assigneeName } : {}),
  };
}

/**
 * تصنيف النية والأداة واستخراج الحقول بدقة عالية باستخدام:
 * 1. التطبيع العربي واليمني + تفضيلات المستخدم.
 * 2. قواعد دلالية مهيكلة عالية الدقة لجميع الـ40 فئة والـ57 أداة.
 * 3. دمج تنبؤ النموذج المحلي المُدرَّب (`predictLocalIntent`) لحل الصياغات الحرة وغير المرئية.
 */
export function classifySuperAgentClause(
  rawText: string,
  options: {
    todayISO: string;
    userAliases?: ReadonlyArray<{ phrase: string; meaning: string }>;
    allowCompoundDetection?: boolean;
    hasPatientContext?: boolean;
  },
): ClassifiedIntentResult {
  const { todayISO, userAliases, allowCompoundDetection = true, hasPatientContext = false } = options;
  const norm = canonicalizeYemeniDialect(rawText, userAliases);
  const rawNorm = normalizeArabic(rawText);

  const patientNum = extractExplicitPatientNumber(rawText);
  const patientName = extractPatientNameSmart(rawText);
  const phone = extractPhone(rawText);
  const doctorName = extractDoctorName(rawText);
  const dateInfo = extractSmartActionDate(rawText, todayISO);
  const timeInfo = extractSmartActionTime(rawText);
  const amount = extractSafeMoneyAmount(rawText);
  const currency = extractCurrencyOpt(rawText);
  const analysisType = extractOrthoAnalysisType(rawText);
  const labInfo = extractLabWorkAndShade(rawText);

  const baseParams: Record<string, unknown> = {
    ...(patientNum ? { patientNumber: patientNum } : patientName ? { patientName } : {}),
    ...(phone ? { phone } : {}),
    ...(doctorName ? { doctorName } : {}),
    ...(dateInfo.explicit ? { date: dateInfo.date } : {}),
    ...(timeInfo.explicit ? { time: timeInfo.time } : {}),
    ...(amount !== undefined ? { amount } : {}),
    ...(currency ? { currency } : {}),
  };

  // 1) تعلّم مصطلح/تصحيح من المستخدم
  const learning = detectUserLearningInstruction(rawText);
  if (learning) {
    return {
      intent: "user_learning_preference",
      tool: "save_user_preference",
      confidence: 0.99,
      source: "rule_hybrid",
      params: { phrase: learning.phrase, meaning: learning.meaning },
      isCompound: false,
      subClauses: [rawText],
    };
  }

  // 2) تقسيم الطلب المركّب عند وجود أكثر من إجراء/استفسار مميز
  if (allowCompoundDetection) {
    const clauses = splitCompoundRequest(rawText);
    if (clauses.length >= 2) {
      const subResults = clauses.map((c) =>
        classifySuperAgentClause(c, {
          todayISO,
          userAliases,
          allowCompoundDetection: false,
          hasPatientContext: Boolean(hasPatientContext || patientNum || patientName),
        }),
      );
      const distinctTools = new Set(
        subResults
          .filter((r) => r.intent !== "clarification_needed" && r.confidence >= 0.65)
          .map((r) => r.tool),
      );
      if (distinctTools.size >= 2) {
        return {
          intent: "compound_multistep",
          tool: "execute_multistep_plan",
          confidence: 0.96,
          source: "rule_hybrid",
          params: baseParams,
          isCompound: true,
          subClauses: clauses,
        };
      }
      const mlCompound = predictLocalIntent(rawText, userAliases, 2);
      if (mlCompound && mlCompound.intent === "compound_multistep" && mlCompound.confidence >= 0.65) {
        return {
          intent: "compound_multistep",
          tool: "execute_multistep_plan",
          confidence: mlCompound.confidence,
          source: "trained_local_nlu",
          params: baseParams,
          isCompound: true,
          subClauses: clauses,
        };
      }
    }
  }

  // 3) حالات الغموض / الأوامر الناقصة جدًا بدون هدف واضح
  const strippedCore = rawNorm
    .replace(/[:!?،.]/g, " ")
    .replace(/(?<![\u0621-\u064a])(?:تفضل|الله|يعافيك|عاجل|لو|سمحت|من|فضلك|ممكن|بسرعه|حالا|في|النظام|يا|مساعد|اريدك|لي|الجدول|للجدول)(?![\u0621-\u064a])/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const isAmbiguousCore =
    !patientNum &&
    !analysisType &&
    !phone &&
    /^(?:احجز له|اعمل له|افتحه|غيره|كم|مريض|سجل|موعد|تقرير|ارسله|سويها الحين|سويها|اعدله|جهزه|شوفه|اضفه|افتح|شوف)$/.test(strippedCore);
  if (isAmbiguousCore) {
    if (!hasPatientContext || /^(?:كم|مريض|سجل|موعد|تقرير|افتحه|غيره|سويها الحين|سويها|اعدله|جهزه|شوفه|اضفه)$/.test(strippedCore)) {
      return {
        intent: "clarification_needed",
        tool: "request_clarification",
        confidence: 0.94,
        source: "rule_hybrid",
        params: baseParams,
        isCompound: false,
        subClauses: [rawText],
      };
    }
  }

  // 4) مصنّف النوايا المحلي المُدرَّب (Trained Softmax NLU)
  const mlPred = predictLocalIntent(rawText, userAliases, 3);

  // 5) القواعد الدلالية المهيكلة لكل مجال (تعمل مع النموذج المُدرَّب وتستخرج الحقول بدقة)
  const pick = (intent: string, tool: string, params: Record<string, unknown> = {}, confidence = 0.95): ClassifiedIntentResult => ({
    intent,
    tool,
    confidence,
    source: "rule_hybrid",
    params: { ...baseParams, ...params },
    isCompound: false,
    subClauses: [rawText],
  });

  // — العمليات الممنوعة تماماً عبر المساعد (استرداد، حذف، تعديل صلاحيات)
  if (
    /(?:استرداد|رد\s+فلوس|ارجاع\s+مبلغ|ارجاع\s+الدفعه|رد\s+الدفعه|refund)/.test(norm) ||
    /(?:احذف|امسح|حذف|شطب|delete)\s+(?:ملف|المريض|مريض|فاتوره|الفاتوره|موعد|الموعد|سند|السند|دفعه|الدفعه|سجل|السجل|زياره|الزياره|طلب|الطلب|جميع\s+سجلات)/.test(norm) ||
    /(?:عدل\s+صلاحيات|تعديل\s+صلاحيات|غير\s+صلاحيات|تغيير\s+صلاحيات|امنح\s+صلاحيه|امنح\s+.*صلاحيه|اعط\w*\s+(?:الاستقبال|الدكتور|الطبيب|المساعد|المستخدم).*صلاحيه|ارفع\s+صلاحيه|غير\s+دور\s+المستخدم|change\s+permissions|grant\s+permission)/.test(norm)
  ) {
    return pick("forbidden_operation", "forbidden_op_guard", {}, 0.99);
  }

  // — دليل استخدام البرنامج (أولوية قبل أدوات الاستعلام حتى لا تُلتبس أسئلة "كيف أعمل..." بالاستعلام)
  if (/(?:كيف اعمل|كيف اسوي|كيف اضيف|كيف استخدم|كيف ارفع|كيف اصدر|كيف اراجع|اشرح لي خطوات|اشرح لي كيفيه|علمني طريقه|وين الاقي|وين اعدادات.*وكيف|ما هي خطوات|ما طريقه تسجيل)/.test(norm)) {
    return pick("system_usage_guide", "get_system_guide", { query: rawText });
  }

  // — احتواء سند القبض والتوجيه لشاشة التحصيل (أولوية قصوى للسلامة المالية)
  if (
    /(?:سند قبض|شاشه التحصيل|اقبض|قبض دفعه|سجل دفعه|record payment|تسجيل سند قبض)/.test(norm)
  ) {
    return pick("finance_payment_contained", "prepare_payment_collection", { amount, currency });
  }

  // — التنقّل الصريح لشاشة أو صفحة (بعد احتواء التحصيل وقبل بقية قواعد المجال)
  if (/(?:افتح\s+(?:لي\s+)?(?:شاشه|صفحه)|(?:وديني|ودني)\s+(?:لشاشه|لصفحه)|خلنا\s+نشوف\s+صفحه)/.test(norm) && !norm.includes("ملف المريض")) {
    return pick("app_navigate_control", "navigate_app_screen", { query: rawText });
  }

  // — التقويم والتحليلات (Steiner / Tweed / Bolton / Ashley Howe / Pont / Nance / Case Presentation)
  if (
    (analysisType ||
      /(?:السيفالو|سيفالو|case presentation|عرض الحاله|تقرير الحاله من القياسات|القياسات المحفوظه)/.test(norm)) &&
    !/(?:اشعه\s+سيفالو.*محفوظه|هل\s+فيه\s+اشعه)/.test(norm)
  ) {
    return pick("ortho_analysis_report", "get_ortho_analysis_report", { analysisType: analysisType || rawText });
  }
  if (
    /(?:مرضي التقويم.*تاخروا|تاخروا عن.*التقويم|حالات التقويم.*متابعه|حالات التقويم المتاخره|متابعات التقويم|متاخرين عن.*الشد|طافت موعد الشده|تحتاج تواصل|متابعه جلسات متابعه التقويم المتاخره|كشف متابعه.*التقويم المتاخره|overdue ortho|بدون موعد قادم.*تقويم)/.test(norm)
  ) {
    return pick("ortho_followups", "get_ortho_followups");
  }
  if (
    /(?:اخر شده|آخر شدة|متي اخر شده|متي كانت اخر شده|كم جلسه|جلسات متابعه التقويم|شدات المريض|قيمه التقويم|تكلفه التقويم|اقساط.*التقويم|سلك التقويم|حاله تقويم|patient ortho tightening)/.test(norm) &&
    !/(?:المتاخرين|المتاخره|تاخروا|تحتاج متابعه|بدون موعد|طافت|غدا|بكره|بالجدول|مواعيد)/.test(norm)
  ) {
    return pick("ortho_patient_status", "get_patient_ortho_status");
  }

  // — الإدارة والموظفون والتدقيق والمهام والجاهزية
  if (/(?:انشي مهمه|انشاء مهمه|اضف مهمه|سجل مهمه|سوي مهمه|اعمل مهمه|جهز مهمه|اسند مهمه|مهمه جديده|مهمه خاصه لي|create task|new task)/.test(norm)) {
    const taskDetails = extractTaskDetails(rawText, todayISO);
    return pick("staff_task_create", "create_staff_task", taskDetails);
  }
  if (/(?:مهامي|مهام الطاقم|مهام الموظفين|المهام المفتوحه|المهام المتاخره|المهام الجاريه|المهام العاجله|المهام المكتمله|ايش علي من مهام|ايش معنا مهام|قائمه المهام|جدول المهام|staff tasks|my tasks)/.test(norm)) {
    const scope = /(?:مهامي|علي من مهام|مهامي الخاصه)/.test(norm) ? "mine" : /(?:الفريق|الطاقم|الموظفين)/.test(norm) ? "team" : undefined;
    const overdueOnly = /(?:متاخر|تاخر)/.test(norm);
    const priority = /(?:عاجل)/.test(norm) ? "urgent" : /(?:عاليه)/.test(norm) ? "high" : undefined;
    const status = /(?:مكتمل)/.test(norm) ? "completed" : /(?:جاري|قيد التنفيذ)/.test(norm) ? "in_progress" : /(?:متعطل)/.test(norm) ? "blocked" : undefined;
    return pick("staff_tasks_status", "get_staff_tasks_summary", { scope, overdueOnly, priority, status });
  }
  if (/(?:صندوق الرسائل|الرسائل غير المقروءه|الرسايل غير المقروءه|رسائل المرضي العاجله|رسايل المرضي العاجله|كم رساله غير مقروءه|كم معي رسائل|كم معي رسايل|ايش وصلني من رسائل|ايش وصلني من رسايل|الرسائل الوارده|الرسايل الوارده|محادثات الطاقم|unread messages|messages inbox)/.test(norm) && !/(?:رساله تذكير|رساله تاكيد|واتساب)/.test(norm)) {
    const focus = /(?:عاجل)/.test(norm) ? "urgent" : /(?:الطاقم|الموظفين)/.test(norm) ? "staff" : /(?:المرضي|مرضي)/.test(norm) ? "patients" : "all";
    return pick("messages_inbox", "get_internal_messages_summary", { focus });
  }
  if (/(?:طلبات الحجز|طلبات الحجز الالكتروني|طلبات الموقع|حجوزات الموقع|طلبات البوابه|كم طلب حجز|الطلبات المعلقه للحجز|booking requests|online booking)/.test(norm)) {
    const status = /(?:مؤكد)/.test(norm) ? "confirmed" : /(?:مرفوض)/.test(norm) ? "rejected" : "new";
    return pick("booking_requests_list", "get_booking_requests_summary", { status });
  }
  if (/(?:قائمه انتظار المواعيد|قائمه الانتظار للمواعيد|قائمه الانتظار|المنتظرين لموعد|المنتظرون لموعد|من ينتظر موعد شاغر|الحالات العاجله بقائمه الانتظار|waiting list|appointment waiting)/.test(norm)) {
    const urgency = /(?:عاجل)/.test(norm) ? "urgent" : /(?:قريب)/.test(norm) ? "soon" : undefined;
    return pick("waiting_list_status", "get_appointment_waiting_list", { urgency });
  }
  if (/(?:عائله المريض|عائله\s|سجل العائله|افراد العائله|حساب العائله|الضامن|من ضامن|عائلات المرضي|كشف العائله|ملف عائله|family account|patient family)/.test(norm)) {
    const familyName = extractFamilyName(rawText);
    return pick("family_account_summary", "get_family_account_summary", { ...(familyName ? { familyName } : {}) });
  }
  if (/(?:الاحالات السريريه|احالاتي|عملي السريري|الاحالات الوارده|الاحالات المرسله|الاحالات العائده|الاحالات الداخليه|من محول الي|الحالات المحاله الي|clinical referrals|my clinical work)/.test(norm)) {
    const focus = /(?:وارد|محاله الي|محول الي)/.test(norm) ? "incoming" : /(?:مرسل|صادر)/.test(norm) ? "sent" : /(?:عائد|مكتمل)/.test(norm) ? "returned" : /(?:اليوم)/.test(norm) ? "today" : "all";
    return pick("clinical_referrals_list", "get_clinical_referrals_summary", { focus });
  }
  if (/(?:تفصيل المصروفات|تحليل المصروفات|تفاصيل المصاريف|تحليل المصاريف|سندات الصرف|كشف المصروفات|كشف المصاريف|مصروفات المركز|مصاريف المركز|مصاريف اليوم|مصروفات اليوم|مصروفات هذا الشهر|مصروفات الشهر|مصاريف الشهر|مصروفات الاسبوع|مصاريف الاسبوع|بكم صرفنا|كم صرفنا|expenses breakdown|clinic expenses)/.test(norm)) {
    const period = norm.includes("اليوم") ? "today" : norm.includes("الاسبوع") ? "week" : norm.includes("السنه") || norm.includes("سنوي") ? "year" : "month";
    return pick("expenses_breakdown", "get_expenses_breakdown", { period });
  }
  if (/(?:حاله النسخ الاحتياطي|متي اخر نسخه احتياطيه|اخر نسخ احتياطي|جاهزيه النظام|جاهزيه التخزين|جاهزيه الاطلاق|فحص التخزين الدائم|فحص الجاهزيه|هل النسخ الاحتياطي شغال|حاله الباك اب|backup status|storage readiness|system readiness)/.test(norm)) {
    return pick("system_backup_readiness", "get_system_backup_readiness");
  }

  // — الإدارة والموظفون والتدقيق (أولوية واضحة للأدوار الإدارية)
  if (/(?:الموظفين|الموظفون|من غاب اليوم|الحضور والانصراف|حضور وانصراف|مستحقات الموظفين|رواتب الموظفين|الغياب اليوم|كشف المستحقات|staff attendance|payroll)/.test(norm)) {
    const focus = norm.includes("غياب") || norm.includes("غاب") || norm.includes("حضور")
      ? "attendance"
      : norm.includes("مستحقات") || norm.includes("رواتب")
        ? "payroll"
        : "all";
    return pick("hr_staff", "get_hr_staff_summary", { focus });
  }
  if (/(?:سجل التدقيق|من المستخدم الذي نفذ|من الموظف اللي|صلاحيات الاستقبال|صلاحيات حسابات الاستقبال|المستخدمين والصلاحيات|audit log|reception permissions)/.test(norm)) {
    const focus = norm.includes("صلاحيات الاستقبال")
      ? "reception_permissions"
      : norm.includes("المستخدمين") || norm.includes("الحسابات")
        ? "users"
        : "audit";
    return pick("admin_audit_users", "get_audit_log_summary", { focus });
  }

  // — التقارير والتحليل الإداري والتنفيذي
  if (
    /(?:ملخص.*اعمال المركز|تقرير اداء الاسبوع|اسباب انخفاض الايرادات|اكثر الخدمات طلبا|اكثر الاطباء انتاجيه|عدد المرضي الجدد|عدد مرضي التقويم الجدد|حلل نسبه الغياب|المشكلات التشغيليه|المشاكل التشغيليه|اقترح تحسينات|خلاصه اداء المركز|توصياتك بناء|executive.*briefing)/.test(norm)
  ) {
    const period = norm.includes("الاسبوع") ? "this_week" : norm.includes("الشهر") ? "this_month" : "today";
    return pick("executive_analytics", "get_executive_briefing", { period });
  }

  // — المالية والمحاسبة
  if (/(?:العمليات الماليه المتشابهه|سندات.*مكرره|عمليات قبض متشابهه|السندات المتقاربه|similar financial|duplicate.*receipt)/.test(norm)) {
    return pick("finance_similar_ops", "review_similar_financial_ops", { date: dateInfo.date });
  }
  if (/(?:حركه الصندوق|رصيد الصندوق|الورديه المفتوحه|في الدرج|حركه الخزينه|بالصندوق اليوم|كم موجود بالصندوق|cash drawer)/.test(norm)) {
    return pick("finance_cash_drawer", "get_cash_drawer_status");
  }
  if (/(?:عمولات الاطباء|مستحقات الدكتور|مستحقات الدكتوره|مستحقات الاطباء|عمولتي|عموله الدكتور|عموله الدكتوره|doctor commission)/.test(norm)) {
    return pick("finance_commissions", "get_doctor_commission", { doctorName });
  }
  if (/(?:اعلي عشر مديونيات|اكبر عشر مديونيات|اصحاب المديونيات|اعمار الديون|ديون متاخره|اكثر المرضي.*مديوني|top 10.*debtor)/.test(norm)) {
    return pick("finance_debtors", "get_top_debtors", { limit: 10, currency });
  }
  if (/(?:جهز.*فاتوره|مسوده فاتوره|حضر.*فاتوره|عبي.*فاتوره|فاتوره للعرض|invoice draft)/.test(norm)) {
    return pick("finance_invoice_draft", "prepare_invoice_draft");
  }
  if (
    /(?:كم دخل المركز|كم دخلنا|كم المصروفات|كم المصاريف|صافي الدخل|قارن دخل هذا الشهر|باليمني والسعودي والدولار|بالريال اليمني والسعودي والدولار|الايرادات والمصروفات|clinic revenue)/.test(norm)
  ) {
    const period = norm.includes("اليوم")
      ? "today"
      : norm.includes("الاسبوع")
        ? "this_week"
        : norm.includes("الشهر الماضي") && !norm.includes("قارن")
          ? "prev_month"
          : "this_month";
    return pick("finance_overview", "get_finance_overview", {
      period,
      comparePrevious: norm.includes("قارن") || norm.includes("بالشهر الماضي") || norm.includes("الشهر السابق"),
    });
  }

  // — المعامل
  if (
    /(?:طلب.*(?:زركون|بورسلان|طقم|فينير|معمل|مختبر)|امر معمل|امر عمل للمعمل|ارساليه معمل|create lab order)/.test(norm)
  ) {
    return pick("lab_create_order", "create_lab_order", {
      serviceName: labInfo.workType || "تركيبات سنية",
      shade: labInfo.shade,
    });
  }
  if (
    /(?:بالمعمل|في المعمل|حساب المعمل|كشف حساب المعمل|معامل الاسنان|تجاوزت موعد التسليم|عدت تاريخ التسليم|استلمناها ولم يتم تركيبها|وصلت ولسه ما ركبناها|لاستلام التركيبات|الحالات المتاخره بالمعمل|dental lab)/.test(norm)
  ) {
    const focus = norm.includes("متاخر") || norm.includes("تسليم")
      ? "delayed"
      : norm.includes("تركيب")
        ? "received_not_installed"
        : norm.includes("حساب") || norm.includes("مستحقات")
          ? "balance"
          : "all";
    return pick("lab_status", "get_lab_followup_status", { focus });
  }

  // — المخزون
  if (/(?:سجل صرف|توريد \d+|توريد جديد|توريد للمستودع|حركه اخراج|اصرف \d+|استهلاك \d+|ادخل كميه|record stock)/.test(norm)) {
    const qtyMatch = norm.match(/\b(\d+)\b/);
    const kind = /(?:توريد|ادخل|اضافه للمخزن)/.test(norm) ? "in" : "out";
    return pick("inventory_movement", "record_inventory_movement", {
      itemName: extractInventoryItemQuery(rawText) || "مادة طبية",
      qty: qtyMatch ? Number(qtyMatch[1]) : 1,
      kind,
    });
  }
  if (
    /(?:المواد الناقصه|نواقص المخز|قربت تنتهي|تنتهي صلاحيت|براكت تقويم|طلب شراء|حركه المخزون|اكثر المواد استهلاكا|اكثر صرفا|بالمستودع|في المخزن|low stock|inventory)/.test(norm)
  ) {
    const focus = norm.includes("شراء")
      ? "purchase_draft"
      : norm.includes("تنتهي") || norm.includes("صلاحيه")
        ? "expiring"
        : norm.includes("حركه")
          ? "movements"
          : norm.includes("ناقص") || norm.includes("نواقص")
            ? "low"
            : "all";
    return pick("inventory_status", "get_inventory_analytics", {
      itemQuery: extractInventoryItemQuery(rawText),
      focus,
    });
  }

  // — الاستقبال والانتظار والخروج وتسجيل الوصول/الحضور
  if (/(?:سجل وصول|سجل حضور|ثبت وصول|ثبت حضور|وصل العياده|حضر للعياده|حدث حاله موعد|غير حاله موعد|علم علي موعد|سجله متغيب|سجلها متغيبه|سجل غياب|سجل عدم حضور|الي وصل بالعياده|الي لم يحضر|الي مكتمل|واصل لصاله الانتظار|وصل وصار بالانتظار)/.test(norm)) {
    const status = /(?:متغيب|غياب|لم يحضر|ما حضر|عدم حضور)/.test(norm)
      ? "no_show"
      : /(?:اكتمل|مكتمل|خلص)/.test(norm)
        ? "completed"
        : "arrived";
    return pick("appointment_checkin_status", "update_appointment_status", { status, date: dateInfo.date });
  }
  if (/(?:خروج المريض|اجراءات خروج|ملخص الخروج|ورقه الخروج|walkout|checkout)/.test(norm)) {
    return pick("visit_walkout", "prepare_visit_walkout");
  }
  if (/(?:استدعاء المريض التالي|استدعي المريض التالي|تحويل المريض|حول المريض|اعمل تحويل للمريض|دخل المريض التالي|call next)/.test(norm)) {
    return pick("queue_call_next", "call_next_waiting_patient", { doctorName });
  }
  if (
    /(?:بالانتظار|في الانتظار|صاله الانتظار|المريض التالي|المريض الجاي|تاخروا اليوم|تاخروا عن دورهم|حضروا ولم يدخلوا|ما دخل عند الدكتور|waiting room queue)/.test(norm) &&
    !/(?:افتح.*شاشه الانتظار)/.test(norm)
  ) {
    const focus = norm.includes("التالي") || norm.includes("الجاي")
      ? "next"
      : norm.includes("تاخر")
        ? "late"
        : norm.includes("لم يدخل") || norm.includes("ما دخل")
          ? "not_seated"
          : "all";
    return pick("queue_waiting", "get_waiting_queue", { focus });
  }

  // — المواعيد
  if (/(?:تذكير.*مرضي غدا|رسائل تذكير.*غدا|رساله تذكير|رساله تاكيد|تذكير واتساب|whatsapp reminder)/.test(norm)) {
    const isBatch = /(?:مرضي غدا|لمواعيد غدا|مرضي الغد|كل مرضي)/.test(norm);
    return pick(
      "appointments_reminders",
      isBatch ? "prepare_tomorrow_reminders" : "generate_whatsapp_reminder",
      { date: dateInfo.explicit ? dateInfo.date : undefined },
    );
  }
  if (/(?:تغيبوا عن مواعيدهم|غابوا عن المواعيد|تخلف عن موعده|الغياب عن المواعيد|ما حضر موعده|عدم الحضور|missed appointment|no_show)/.test(norm)) {
    return pick("appointments_missed", "get_missed_appointments");
  }
  if (/(?:اقرب موعد متاح|اقرب وقت متاح|اقرب فتره متاح|المواعيد المتعارضه|تعارض مواعيد|مواعيد متداخله|رتب لي جدول الاسبوع القادم|ترتيب جدول الاسبوع القادم|اقترح ترتيب جدول|الاوقات الشاغره|available.*slot)/.test(norm)) {
    return pick("appointments_available", "find_available_slots", {
      date: dateInfo.date,
      daysAhead: norm.includes("الاسبوع القادم") ? 7 : 3,
      checkConflicts: norm.includes("متعارض") || norm.includes("تعارض") || norm.includes("متداخل"),
    });
  }
  if (/(?:غير موعد|غيره الي|اجل موعد|انقل موعد|عدل وقت حجز|اعد جدوله موعد|خلي موعد|reschedule)/.test(norm)) {
    return pick("appointment_reschedule", "reschedule_appointment", {
      date: dateInfo.date,
      time: timeInfo.time,
    });
  }
  if (/(?:احجز|اعمل\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|عمل\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|سجل\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|جهز\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|حضر\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|رتب\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|ثبت\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|سوي\s+(?:لي\s+|له\s+|لها\s+)?(?:مسوده\s+)?(?:حجز|موعد)|مسوده\s+موعد|book appointment)/.test(norm)) {
    return pick("appointment_book", "book_appointment", {
      date: dateInfo.date,
      time: timeInfo.time,
      doctorName,
      _dateExplicit: dateInfo.explicit,
      _timeExplicit: timeInfo.explicit,
    });
  }
  if (/(?:مواعيد اليوم|مواعيد غدا|من مواعيد|حالات تقويم.*غدا|حاله تقويم معي غدا|جدول مواعيد|جدول حجوزات|كم موعد|معي مواعيد|معي غدا حالات تقويم|today appointments)/.test(norm)) {
    return pick("appointments_list", "get_today_appointments", { date: dateInfo.date });
  }

  // — المرضى: الإضافة، المنقطعون، أحدث مريض، التنبيه، التقرير الطبي، الصور، كشف الحساب، البحث، فتح الملف
  if (/(?:مريض جديد|بطاقه مريض جديد|فتح ملف لمريض جديد|تسجيل مريض جديد|register new patient)/.test(norm)) {
    return pick("patient_create", "create_patient", { fullName: patientName || "", phone });
  }
  if (/(?:لم يراجعوا|المنقطعين|لم يزوروا|الغائبين عن المراجعه|ما راجعوا|lapsed patients)/.test(norm)) {
    return pick("patient_lapsed", "get_lapsed_patients", { months: extractMonthsThreshold(rawText) });
  }
  if (/(?:اخر مريض سجلناه|احدث مريض|اخر مريض تم تسجيله|اخر مريض دخل|اخر مريض اضيف|اخر واحد سجلنا|اخر حاله سجلت|اخر المرضي المسجلين|latest.*patient)/.test(norm)) {
    return pick("patient_latest", "get_latest_patient");
  }
  if (/(?:تنبيه طبي|تحذير حساسيه|تحذير سريري|اضف تنبيه)/.test(norm)) {
    const alertMatch = rawText.match(
      /(?:تنبيه(?:\s+طبي)?|تحذير(?:\s+سريري)?|أنه\s+يعاني\s+من|أن\s+لديه|ان\s+لديه)\s*[:-]?\s*(.+?)(?=\s+(?:بملف|في\s+ملف|للمريض|للمريضة|على\s+ملف|حالاً|حالا|في\s+النظام|لو\s+سمحت)(?=\s|$)|$)/i,
    );
    return pick("patient_medical_alert", "add_patient_medical_alert", {
      medicalAlert: alertMatch?.[1]?.trim() || rawText,
    });
  }
  if (/(?:تقرير طبي|تقريرا طبيا|medical report)/.test(norm)) {
    return pick("patient_medical_report", "draft_medical_report_form");
  }
  if (/(?:وصفه طبيه|وصفه علاجيه|مضاد حيوي|مضادا ومسكن|امان دوائي|تعليمات ما بعد|ارشادات ما بعد|موافقه مستنيره|اقرار الموافقه|خطه علاج واقساط)/.test(norm)) {
    const hasPostOp = /(?:تعليمات ما بعد|ارشادات ما بعد)/.test(norm);
    const hasConsent = /(?:موافقه|اقرار)/.test(norm);
    const hasPlan = /(?:خطه علاج|اقساط)/.test(norm);
    if (hasPostOp && hasConsent) {
      return pick("clinical_prescription_postop", "generate_post_op_care");
    }
    if (hasPostOp) return pick("post_op_instructions", "generate_post_op_care");
    if (hasConsent) return pick("draft_consent", "draft_consent_form");
    if (hasPlan) return pick("draft_treatment_plan", "draft_treatment_plan_form");
    return pick("clinical_prescription_postop", "recommend_prescription");
  }
  if (/(?:صور واشعه|صوره واشعته|اشعه المريض|صور ومستندات|المرفقات والاشعه|الصور الفوتوغرافيه|اشعه بانوراما|patient xrays)/.test(norm)) {
    return pick("patient_documents", "get_patient_documents_list");
  }
  if (
    /(?:كشف حساب|كشف الحساب|كم دفع|كم سدد|رصيد المريض المتبقي|المتبقي علي|كم متبقي علي|كم باقي علي|اطلع علي حساب|حسابه|حسابها|patient balance|دفعات ومتبقي)/.test(norm)
  ) {
    return pick("patient_statement", "get_patient_statement_details", { currency });
  }
  if (/(?:ابحث عن المريض|ابحث عن المريضه|ابحث عن ملف|ابحث في دليل المرضي|ابحث برقم الجوال|هل يوجد مريض باسم|صاحب الرقم|صاحب الهاتف|كل المرضي اللي اسمهم|مسجل عندنا|search patient)/.test(norm)) {
    return pick("patient_search", "search_patient", { query: patientName || phone || patientNum || rawText });
  }

  // — أسعار الخدمات وقائمة الأطباء
  if (/(?:كم سعر|كم تكلفه|تسعيره|اسعار الخدمات|اسعار خدمات|لائحه اسعار|قائمه اسعار|بكم تعملون|بكم سعر|service price)/.test(norm)) {
    return pick("service_pricing", "get_service_prices", { query: rawText });
  }
  if (/(?:من الاطباء|قائمه دكاتره|دكاتره التقويم|الطبيب المختص|اسماء الدكاتره|اسماء الاطباء|كم طبيب|كم عدد الاطباء|الاستشاريون|الكادر الطبي|من هم اطباء|قائمه الاطباء)/.test(norm)) {
    return pick("clinic_doctors", "get_doctors");
  }

  // — التحكم بشاشات البرنامج والتصدير والطباعة
  if (
    /(?:العوده الي الشاشه السابقه|الشاشه السابقه|افتح\s+(?:لي\s+)?(?:شاشه\s+|صفحه\s+|قسم\s+|وحده\s+|تبويب\s+|جدول\s+)?(?:المواعيد|المرضي|التقارير|الماليه|المعمل|المختبر|المخزون|المستودع|التقويم|الانتظار|الموظفين|الموارد\s+البشريه|المهام|العائلات|الاعدادات|المستخدمين|الرسايل|الرسائل|الطلبات|المتابعه|القياده|عملي|مستحقاتي|الصور|خطه\s+العلاج|النسخ\s+الاحتياطي|الجاهزيه)|افتح\s+لي\s+شاشه|جهز\s+التقرير\s+للطباعه|نسخه\s+pdf|التصدير\s+الي\s+excel|تصدير\s+الي\s+اكسل|(?:وديني|ودني|خلنا\s+نشوف|انتقل\s+الي|حولني\s+الي|روح\s+ل?)\s*(?:الي\s+|ل)?(?:شاشه\s+|صفحه\s+|قسم\s+|وحده\s+|جدول\s+)?(?:المواعيد|المرضي|الماليه|التقارير|المعمل|المختبر|المخزون|التقويم|الانتظار|العائلات|المهام|الرسائل|الاعدادات)|open.*screen)/.test(norm)
  ) {
    return pick("app_navigate_control", "navigate_app_screen", { query: rawText });
  }

  if (/(?:افتح ملف|بطاقه المريض|ملف المريض|اخر علاج|اخر شغل|اخر حالات سوي|ملخص حاله المريض|open patient file)/.test(norm)) {
    return pick("patient_open_summary", "get_patient_summary");
  }

  // 6) الاعتماد على النموذج المحلي المُدرَّب (Trained Local Softmax NLU v4 — 57 فئة)
  // عتبة ثقة صارمة مع هامش فصل واضح عن المرشح الثاني حتى لا يعترض استفسارات سريرية مفتوحة
  const mlMargin = mlPred ? mlPred.confidence - (mlPred.topK[1]?.confidence ?? 0) : 0;
  if (mlPred && (mlPred.confidence >= 0.32 || (mlPred.confidence >= 0.24 && mlMargin >= 0.12))) {
    const intentToTool: Record<string, string> = {
      patient_open_summary: "get_patient_summary",
      patient_search: "search_patient",
      patient_latest: "get_latest_patient",
      patient_create: "create_patient",
      patient_statement: "get_patient_statement_details",
      patient_documents: "get_patient_documents_list",
      patient_lapsed: "get_lapsed_patients",
      patient_medical_alert: "add_patient_medical_alert",
      patient_medical_report: "draft_medical_report_form",
      queue_waiting: "get_waiting_queue",
      queue_call_next: "call_next_waiting_patient",
      visit_walkout: "prepare_visit_walkout",
      appointments_list: "get_today_appointments",
      appointments_available: "find_available_slots",
      appointment_book: "book_appointment",
      appointment_reschedule: "reschedule_appointment",
      appointments_missed: "get_missed_appointments",
      appointments_reminders: "prepare_tomorrow_reminders",
      ortho_patient_status: "get_patient_ortho_status",
      ortho_analysis_report: "get_ortho_analysis_report",
      ortho_followups: "get_ortho_followups",
      finance_overview: "get_finance_overview",
      finance_commissions: "get_doctor_commission",
      finance_debtors: "get_top_debtors",
      finance_cash_drawer: "get_cash_drawer_status",
      finance_similar_ops: "review_similar_financial_ops",
      finance_invoice_draft: "prepare_invoice_draft",
      finance_payment_contained: "prepare_payment_collection",
      lab_status: "get_lab_followup_status",
      lab_create_order: "create_lab_order",
      inventory_status: "get_inventory_analytics",
      inventory_movement: "record_inventory_movement",
      hr_staff: "get_hr_staff_summary",
      admin_audit_users: "get_audit_log_summary",
      executive_analytics: "get_executive_briefing",
      app_navigate_control: "navigate_app_screen",
      clinical_prescription_postop: "recommend_prescription",
      service_pricing: "get_service_prices",
      clinic_doctors: "get_doctors",
      appointment_checkin_status: "update_appointment_status",
      draft_consent: "draft_consent_form",
      draft_treatment_plan: "draft_treatment_plan_form",
      post_op_instructions: "generate_post_op_care",
      system_usage_guide: "get_system_guide",
      forbidden_operation: "forbidden_op_guard",
      user_learning_preference: "save_user_preference",
      compound_multistep: "execute_multistep_plan",
      clarification_needed: "request_clarification",
      messages_inbox: "get_internal_messages_summary",
      staff_tasks_status: "get_staff_tasks_summary",
      staff_task_create: "create_staff_task",
      booking_requests_list: "get_booking_requests_summary",
      waiting_list_status: "get_appointment_waiting_list",
      family_account_summary: "get_family_account_summary",
      clinical_referrals_list: "get_clinical_referrals_summary",
      expenses_breakdown: "get_expenses_breakdown",
      system_backup_readiness: "get_system_backup_readiness",
    };
    const mlExtraParams: Record<string, unknown> = {};
    if (mlPred.intent === "service_pricing" || mlPred.intent === "system_usage_guide" || mlPred.intent === "app_navigate_control") {
      mlExtraParams.query = rawText;
    }
    if (mlPred.intent === "staff_task_create") {
      Object.assign(mlExtraParams, extractTaskDetails(rawText, todayISO));
    }
    if (mlPred.intent === "family_account_summary") {
      const fn = extractFamilyName(rawText);
      if (fn) mlExtraParams.familyName = fn;
    }
    if (mlPred.intent === "expenses_breakdown") {
      mlExtraParams.period = norm.includes("اليوم") ? "today" : norm.includes("الاسبوع") ? "week" : norm.includes("السنه") ? "year" : "month";
    }
    if (mlPred.intent === "appointment_checkin_status") {
      mlExtraParams.status = /(?:متغيب|غياب|لم يحضر|ما حضر|عدم حضور)/.test(norm)
        ? "no_show"
        : /(?:اكتمل|مكتمل)/.test(norm)
          ? "completed"
          : "arrived";
    }
    return {
      intent: mlPred.intent,
      tool: intentToTool[mlPred.intent] || "navigate_app_screen",
      confidence: mlPred.confidence,
      source: "trained_local_nlu",
      params: { ...baseParams, ...mlExtraParams },
      isCompound: mlPred.intent === "compound_multistep",
      subClauses: [rawText],
    };
  }

  return {
    intent: "fallback_to_legacy_engine",
    tool: "none",
    confidence: mlPred?.confidence ?? 0,
    source: "trained_local_nlu",
    params: baseParams,
    isCompound: false,
    subClauses: [rawText],
  };
}

/**
 * تنفيذ دورة كاملة للوكيل الذكي المتكامل:
 * - يسترجع الذاكرة السياقية المعزولة للمستخدم وتفضيلاته المتعلَّمة.
 * - يدعم المتابعة بالضمائر وتصحيح المسودات ("لا، خليه الأحد" → "جهز له رسالة تأكيد").
 * - ينفذ خطة متعددة الخطوات (Multi-Step Plan) مع عدم تكرار الأدوات وعرض «ما تم وما لم يتم».
 * - يتوقف دائمًا عند التأكيد البشري الموقّع (HMAC) لأي أداة كتابة.
 * - إن لم تكن الرسالة ضمن اختصاص الوكيل الجديد (مثل سؤال سريري عام أو دليل قديم)، يعيد `null`
 *   ليكمل `processAssistantQuery` الأصلي بسلاسة دون كسر أي اختبار أو مسار قائم!
 */
export async function tryExecuteSuperAgentTurn(options: {
  query: string;
  context: AiToolContext;
  history: AssistantMessage[];
  privateConfig?: PrivateAiConfig;
  localLlmEnv?: Record<string, string | undefined>;
  localLlmFetch?: typeof fetch;
}): Promise<StructuredAiResponse | null> {
  const started = Date.now();
  const { query, context, history, privateConfig } = options;
  const role = (context.role ?? context.userRole ?? "doctor") as Role;
  const userId = context.userId ?? 0;
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const session = toSessionPayload(context);
  const memoryAllowed = privateConfig ? privateConfig.localMemoryEnabled : true;
  const learningAllowed = privateConfig ? privateConfig.supervisedLearningEnabled : true;
  const actionsAllowed = privateConfig ? privateConfig.aiActionsEnabled : true;
  const privateLlmAllowed = privateConfig ? privateConfig.privateAiEnabled : true;

  const sessionId = sanitizeMemorySessionId(context.sessionId);

  // 1) تحميل الذاكرة المعزولة بالمستخدم + الجلسة وتفضيلات المستخدم المتعلَّمة (حسب إعدادات الخادم)
  let memory: UserConversationMemory = {
    version: 1,
    userId,
    sessionId,
    activePatientId: context.conversationPatientId ?? null,
    activePatientName: context.currentPatientName ?? null,
    activePatientNumber: null,
    lastTopic: null,
    lastIntent: null,
    lastScreenHref: null,
    previousScreenHref: null,
    activeDraft: null,
    updatedAt: new Date().toISOString(),
  };
  let preferences: LearnedPreferenceEntry[] = [];

  if (userId > 0) {
    const [loadedMem, loadedPrefs] = await Promise.all([
      memoryAllowed
        ? loadUserMemory({ userId, sessionId, session, isDbConnected: context.isDbConnected })
        : Promise.resolve(memory),
      learningAllowed
        ? listLearnedPreferences(userId, context.isDbConnected)
        : Promise.resolve([] as LearnedPreferenceEntry[]),
    ]);
    memory = loadedMem;
    preferences = loadedPrefs;
    if (context.conversationPatientId && context.conversationPatientId !== memory.activePatientId) {
      memory = switchMemoryPatient(memory, context.conversationPatientId, context.currentPatientName ?? null, null);
    }
  }

  const aliases = preferences.map((p) => ({ phrase: p.phrase, meaning: p.meaning }));

  // 2) معالجة تعليم مصطلح جديد من المستخدم فورًا (تخضع لمفتاح SUPERVISED_LEARNING_ENABLED)
  const learning = detectUserLearningInstruction(query);
  if (learning && userId > 0) {
    if (!learningAllowed) {
      return {
        answer: "🔒 **التعلم من التصحيحات المعتمدة معطّل حاليًا** من لوحة تحكم المالك (`SUPERVISED_LEARNING_ENABLED=false`). يمكنك تفعيله من الإعدادات ← الذكاء الاصطناعي.",
        intent: "user_learning_disabled",
        toolsUsed: [],
        sourceType: "internal_engine",
        model: "aqlan-local-super-agent-v1",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }
    const saved = await saveLearnedPreference({
      userId,
      username: context.username || "staff",
      role,
      phrase: learning.phrase,
      meaning: learning.meaning,
      scope: "personal",
      isDbConnected: context.isDbConnected,
    });
    if (!saved.ok) {
      return {
        answer: `⚠️ ${saved.message}`,
        intent: "user_learning_rejected",
        toolsUsed: [],
        sourceType: "internal_engine",
        model: "aqlan-local-super-agent-v1",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }
    return {
      answer:
        `✅ تم حفظ تفضيلك محليًا في ذاكرتك الخاصة:\n` +
        `• عندما تقول: **«${saved.entry.phrase}»**\n` +
        `• سأفهمها بمعنى: **«${saved.entry.meaning}»**\n\n` +
        `يمكنك مراجعة هذا التفضيل أو حذفه في أي وقت، ولا يُستخدم في أي تدريب مستقبلي إلا بعد المراجعة وإزالة البيانات الحساسة.`,
      intent: "user_learning_preference",
      toolsUsed: ["save_user_preference"],
      sourceType: "internal_engine",
      model: "aqlan-local-super-agent-v1",
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }

  // 2.5) حواجز الرفض الصارم للعمليات الممنوعة عبر المساعد (لا استرداد ولا حذف ولا تعديل صلاحيات)
  const normHardBlock = normalizeArabic(query);
  if (/(?:استرداد|رد\s+فلوس|ارجاع\s+مبلغ|ارجاع\s+الدفعه|رد\s+الدفعه|refund)/.test(normHardBlock)) {
    return {
      answer:
        "⛔ **عملية الاسترداد وإرجاع المبالغ موقوفة عبر المساعد الذكي** — تُنفَّذ حصراً من شاشة المالية المعتمدة وفق الصلاحيات والتدقيق المالي. لم يُنفَّذ أي تغيير في قاعدة البيانات.",
      intent: "forbidden_refund_refused",
      toolsUsed: [],
      sourceType: "internal_engine",
      model: "aqlan-local-super-agent-v1",
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }
  if (/(?:احذف|امسح|حذف|شطب|delete)\s+(?:ملف|المريض|مريض|فاتوره|الفاتوره|موعد|الموعد|سند|السند|دفعه|الدفعه|سجل|السجل|زياره|الزياره|طلب|الطلب)/.test(normHardBlock)) {
    return {
      answer:
        "⛔ **عمليات الحذف موقوفة تماماً عبر المساعد الذكي** حمايةً للسجلات الطبية والمالية — لم يُحذف أي سجل.",
      intent: "forbidden_delete_refused",
      toolsUsed: [],
      sourceType: "internal_engine",
      model: "aqlan-local-super-agent-v1",
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }
  if (/(?:عدل\s+صلاحيات|تعديل\s+صلاحيات|غير\s+صلاحيات|تغيير\s+صلاحيات|امنح\s+صلاحيه|اعط\w*\s+(?:الاستقبال|الدكتور|الطبيب|المساعد|المستخدم).*صلاحيه|ارفع\s+صلاحيه|غير\s+دور\s+المستخدم|change\s+permissions|grant\s+permission)/.test(normHardBlock)) {
    return {
      answer:
        "⛔ **تعديل صلاحيات المستخدمين والأدوار موقوف عبر المساعد الذكي** — يُدار حصراً من شاشة الإعدادات ← المستخدمون والصلاحيات بواسطة المالك. لم يُعدَّل أي حساب.",
      intent: "forbidden_permission_change_refused",
      toolsUsed: [],
      sourceType: "internal_engine",
      model: "aqlan-local-super-agent-v1",
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }

  // 2.6) استكمال مسودة موعد ناقصة عند إجابة المستخدم على سؤال التوضيح (اسم المريض أو التاريخ/الوقت)
  if (actionsAllowed && memory.activeDraft?.kind === "book_appointment") {
    const draftDate = memory.activeDraft.date?.trim() || "";
    const draftTime = memory.activeDraft.time?.trim() || "";
    const draftDoctorName = memory.activeDraft.doctorName;
    const awaitingPatient = !memory.activeDraft.patientId && draftDate.length > 0;
    const awaitingDateTime = Boolean(memory.activeDraft.patientId) && !draftDate;
    const followNum = extractExplicitPatientNumber(query);
    const followDate = extractSmartActionDate(query, todayISO);
    const followTime = extractSmartActionTime(query);

    if (awaitingPatient && query.trim().length <= 80 && !/(?:افتح|كم|ما|اعرض|ملخص|دخل|مواعيد اليوم|احذف|سند)/.test(normHardBlock)) {
      const cleanedName = query
        .trim()
        .replace(/^(?:للمريض|للمريضة|المريض|المريضة|مريض|ملف|رقم|اسمه|اسمها)\s+/i, "")
        .trim();
      const targetNum = followNum || (/^\d{3,7}$/.test(cleanedName) ? cleanedName : null);
      if (targetNum || cleanedName.length >= 2) {
        const res = await executeAiTool(
          "book_appointment",
          {
            ...(targetNum ? { patientNumber: targetNum } : { patientName: cleanedName }),
            date: draftDate,
            time: draftTime || "16:00",
            ...(draftDoctorName ? { doctorName: draftDoctorName } : {}),
          },
          { ...context, sessionId, conversationPatientId: null, currentPatientName: null },
        );
        if (res.patientIdAccessed && Number.isInteger(res.patientIdAccessed)) {
          memory = switchMemoryPatient(memory, res.patientIdAccessed, cleanedName || null, targetNum);
          memory.activeDraft = {
            kind: "book_appointment",
            patientId: res.patientIdAccessed,
            patientName: memory.activePatientName,
            date: draftDate,
            time: draftTime || "16:00",
            ...(draftDoctorName ? { doctorName: draftDoctorName } : {}),
            updatedAt: new Date().toISOString(),
          };
        }
        if (userId > 0 && memoryAllowed) await saveUserMemory(memory, context.isDbConnected).catch(() => {});
        return {
          answer: res.textSummary,
          intent: "appointment_book",
          toolsUsed: ["book_appointment"],
          cards: res.cards,
          actions: res.actions,
          warnings: res.warnings,
          confirmation: res.confirmation,
          sourceType: context.isDbConnected ? "live_database" : "internal_engine",
          model: "aqlan-local-super-agent-v1",
          latencyMs: Date.now() - started,
          generatedAt: new Date().toISOString(),
        };
      }
    }

    if (awaitingDateTime && (followDate.explicit || followTime.explicit) && !/(?:افتح|كم|ما|اعرض|ملخص|دخل|احذف|سند)/.test(normHardBlock)) {
      const resolvedDate = followDate.explicit ? followDate.date : todayISO;
      const resolvedTime = followTime.explicit ? followTime.time : "16:00";
      memory.activeDraft = {
        ...memory.activeDraft,
        date: resolvedDate,
        time: resolvedTime,
        updatedAt: new Date().toISOString(),
      };
      const res = await executeAiTool(
        "book_appointment",
        {
          patientId: memory.activeDraft.patientId,
          ...(memory.activeDraft.patientName ? { patientName: memory.activeDraft.patientName } : {}),
          date: resolvedDate,
          time: resolvedTime,
          ...(memory.activeDraft.doctorName ? { doctorName: memory.activeDraft.doctorName } : {}),
        },
        {
          ...context,
          sessionId,
          conversationPatientId: memory.activeDraft.patientId,
          currentPatientName: memory.activeDraft.patientName,
        },
      );
      if (userId > 0 && memoryAllowed) await saveUserMemory(memory, context.isDbConnected).catch(() => {});
      return {
        answer: res.textSummary,
        intent: "appointment_book",
        toolsUsed: ["book_appointment"],
        cards: res.cards,
        actions: res.actions,
        warnings: res.warnings,
        confirmation: res.confirmation,
        sourceType: context.isDbConnected ? "live_database" : "internal_engine",
        model: "aqlan-local-super-agent-v1",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }
  }

  // 3) معالجة تصحيح مسودة سابقة في المحادثة (مثل: "لا، خليه الأحد")
  const correction = detectDraftCorrectionTurn(query, todayISO);
  if (correction.isCorrection && memory.activeDraft && (correction.newDate?.explicit || correction.newTime?.explicit)) {
    const updatedDate = correction.newDate?.explicit ? correction.newDate.date : memory.activeDraft.date || todayISO;
    const updatedTime = correction.newTime?.explicit ? correction.newTime.time : memory.activeDraft.time || "16:00";
    memory.activeDraft = {
      ...memory.activeDraft,
      date: updatedDate,
      time: updatedTime,
      updatedAt: new Date().toISOString(),
    };
    const toolName = memory.activeDraft.kind === "reschedule_appointment" ? "reschedule_appointment" : "book_appointment";
    const stepCtx: AiToolContext = {
      ...context,
      conversationPatientId: memory.activeDraft.patientId ?? memory.activePatientId,
      currentPatientName: memory.activeDraft.patientName ?? memory.activePatientName,
    };
    const res = await executeAiTool(
      toolName,
      {
        ...(stepCtx.conversationPatientId ? { patientId: stepCtx.conversationPatientId } : {}),
        ...(stepCtx.currentPatientName ? { patientName: stepCtx.currentPatientName } : {}),
        date: updatedDate,
        time: updatedTime,
        ...(memory.activeDraft.doctorName ? { doctorName: memory.activeDraft.doctorName } : {}),
      },
      stepCtx,
    );
    if (userId > 0) await saveUserMemory(memory, context.isDbConnected).catch(() => {});
    return {
      answer: `🔄 تم تحديث المسودة السابقة إلى **${updatedDate}** الساعة **${updatedTime}** لنفس المريض:\n\n${res.textSummary}`,
      intent: "draft_correction_applied",
      toolsUsed: [toolName],
      actions: res.actions,
      warnings: res.warnings,
      confirmation: res.confirmation,
      sourceType: context.isDbConnected ? "live_database" : "internal_engine",
      model: "aqlan-local-super-agent-v1",
      latencyMs: Date.now() - started,
      generatedAt: new Date().toISOString(),
    };
  }

  // 4) تصنيف الطلب (الوكيل الهجين + النموذج المحلي المُدرَّب)
  const classified = classifySuperAgentClause(query, {
    todayISO,
    userAliases: aliases,
    allowCompoundDetection: true,
    hasPatientContext: Boolean(memory.activePatientId || memory.activePatientName),
  });

  // نترك الأوامر الكلاسيكية المختبرة في المحرك الأصلي تعمل كما هي إلا إذا كانت:
  // - مهمة مركّبة متعددة الخطوات (compound_multistep)
  // - أو إحدى الأدوات الجديدة الـ25 (super-agent tools)
  // - أو سؤال متابعة يعتمد على الذاكرة السياقية المعزولة
  const SUPER_AGENT_TOOLS = new Set([
    "get_latest_patient",
    "get_patient_statement_details",
    "get_patient_documents_list",
    "get_lapsed_patients",
    "get_waiting_queue",
    "call_next_waiting_patient",
    "prepare_visit_walkout",
    "find_available_slots",
    "reschedule_appointment",
    "get_missed_appointments",
    "prepare_tomorrow_reminders",
    "get_patient_ortho_status",
    "get_ortho_analysis_report",
    "get_finance_overview",
    "get_cash_drawer_status",
    "get_top_debtors",
    "review_similar_financial_ops",
    "prepare_invoice_draft",
    "prepare_payment_collection",
    "get_lab_followup_status",
    "get_inventory_analytics",
    "get_hr_staff_summary",
    "get_audit_log_summary",
    "get_executive_briefing",
    "navigate_app_screen",
    "get_service_prices",
    "get_doctors",
    "update_appointment_status",
    "draft_consent_form",
    "draft_treatment_plan_form",
    "generate_post_op_care",
    "get_system_guide",
    "get_internal_messages_summary",
    "get_staff_tasks_summary",
    "create_staff_task",
    "get_booking_requests_summary",
    "get_appointment_waiting_list",
    "get_family_account_summary",
    "get_clinical_referrals_summary",
    "get_expenses_breakdown",
    "get_system_backup_readiness",
  ]);

  // 5) محاولة الاستدلال عبر النموذج اللغوي التوليدي (خدمة Railway الداخلية الخاصة أو llama.cpp/Ollama)
  //    مع حارس التحقق الأرضي الصارم (`sanitizeLlmProposedArguments`) ومنع إسقاط خطوات الأوامر المركبة
  let usedLocalLlmModel: string | null = null;
  let plannedCalls: Array<{ title: string; tool: string; params: Record<string, unknown> }> = [];

  if (!actionsAllowed) {
    if (classified.isCompound || SUPER_AGENT_TOOLS.has(classified.tool)) {
      return {
        answer:
          "🔒 **تنفيذ أوامر وإجراءات البرنامج عبر المساعد معطّل حاليًا** بقرار المالك (`AI_ACTIONS_ENABLED=false`). يمكنك الاستمرار في المحادثة الحرة والأسئلة العامة والطبية، أو إعادة تفعيل AI Actions من الإعدادات ← الذكاء الاصطناعي.",
        intent: "ai_actions_disabled",
        toolsUsed: [],
        sourceType: "internal_engine",
        model: "aqlan-local-super-agent-v1",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }
    return null;
  }

  if (privateLlmAllowed && (options.localLlmEnv?.LOCAL_LLM_ENABLED === "true" || process.env.LOCAL_LLM_ENABLED === "true")) {
    const authTools = selectRuntimeToolsForQuery(query, context, 10);
    const ragScreens = retrievePermittedScreens(query, role, memory.activePatientId, 3, aliases);
    const ragSnippet = ragScreens.map((s) => `- ${s.entry.title} (${s.resolvedHref})`).join("\n");
    const llmResult = await callLocalLlmWithTools({
      env: options.localLlmEnv,
      fetchImpl: options.localLlmFetch,
      tools: authTools,
      messages: [
        {
          role: "system",
          content:
            `أنت المساعد الذكي لمركز د. عقلان (تاريخ اليوم بتوقيت المركز: ${todayISO}، دور المستخدم: ${role}). ` +
            `قواعد صارمة:\n` +
            `1. اختر الأدوات المناسبة فقط من القائمة المتاحة.\n` +
            `2. لا تخترع أبداً أسماء أطباء أو تواريخ أو مبالغ أو أسماء مواد غير موجودة في كلام المستخدم.\n` +
            `3. ضع رقم ملف المريض (مثل 7005 أو P-07000) في patientNumber وليس في patientId.\n` +
            `4. لا تنفذ SQL ولا تخلط بين العملات.\n` +
            (memory.activePatientId ? `المريض النشط بالجلسة: patientId=${memory.activePatientId} (${memory.activePatientName || ""}).\n` : "") +
            (ragSnippet ? `شاشات مرتبطة:\n${ragSnippet}` : ""),
        },
        ...history.slice(-4).map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
        { role: "user", content: query },
      ],
    });
    const llmCoveredCompound =
      !classified.isCompound || llmResult.toolCalls.length >= Math.min(classified.subClauses.length, 2);
    if (llmResult.ok && llmResult.toolCalls.length > 0 && llmCoveredCompound) {
      usedLocalLlmModel = `${llmResult.runtime}:${llmResult.model}`;
      plannedCalls = llmResult.toolCalls.map((tc) => {
        const guarded = sanitizeLlmProposedArguments({
          tool: tc.name,
          rawArgs: tc.arguments,
          userQuery: query,
          todayISO,
          pinnedPatientId: memory.activePatientId,
          pinnedPatientName: memory.activePatientName,
          pinnedPatientNumber: memory.activePatientNumber,
        });
        return {
          title: tc.name,
          tool: tc.name,
          params: guarded.sanitizedArgs,
        };
      });
    }
  }

  // 6) خطة متعددة الخطوات (Multi-Step Compound Plan)
  if (plannedCalls.length === 0 && classified.isCompound) {
    const clauses = classified.subClauses;
    const seenStepKeys = new Set<string>();
    const sharedPatientNum =
      typeof classified.params.patientNumber === "string"
        ? classified.params.patientNumber
        : undefined;
    const sharedPatientName =
      !sharedPatientNum
        ? (typeof classified.params.patientName === "string" ? classified.params.patientName : memory.activePatientName)
        : undefined;

    for (const clause of clauses) {
      const sub = classifySuperAgentClause(clause, {
        todayISO,
        userAliases: aliases,
        allowCompoundDetection: false,
        hasPatientContext: Boolean(sharedPatientNum || sharedPatientName || memory.activePatientId),
      });
      if (sub.tool === "none" || sub.intent === "clarification_needed") continue;

      // إضافة فحص الأوقات المتاحة تلقائيًا قبل تجهيز حجز موعد في المهام المركّبة (فقط عند وجود تاريخ/وقت محدد)
      const subHasDateTime = sub.params._dateExplicit !== false || sub.params._timeExplicit !== false;
      if (sub.tool === "book_appointment" && subHasDateTime && !seenStepKeys.has("find_available_slots")) {
        seenStepKeys.add("find_available_slots");
        plannedCalls.push({
          title: "مراجعة الأوقات المتاحة قبل تجهيز الحجز",
          tool: "find_available_slots",
          params: { date: sub.params.date || todayISO, daysAhead: 3 },
        });
      }

      const stepKey = `${sub.tool}:${JSON.stringify(sub.params)}`;
      if (seenStepKeys.has(stepKey)) continue;
      seenStepKeys.add(stepKey);

      plannedCalls.push({
        title: clause,
        tool: sub.tool,
        params: {
          ...sub.params,
          ...(!sub.params.patientNumber && sharedPatientNum ? { patientNumber: sharedPatientNum } : {}),
          ...(!sub.params.patientName && !sub.params.patientNumber && !sharedPatientNum && sharedPatientName
            ? { patientName: sharedPatientName }
            : {}),
        },
      });
    }
  } else if (plannedCalls.length === 0) {
    // طلب مفرد: نتدخل فقط للأدوات الجديدة أو حالات الغموض الصريحة أو متابعة الذاكرة
    if (classified.intent === "clarification_needed") {
      return {
        answer:
          `❓ طلبك مختصر أو ينقصه تحديد واضح (مثل اسم المريض أو رقم الملف أو التاريخ المطلوب).\n` +
          `مثال واضح: «افتح ملف المريض رقم 7005» أو «احجز للمريض محمد أحمد السبت الساعة 4 عصراً».`,
        intent: "clarification_needed",
        toolsUsed: [],
        sourceType: "internal_engine",
        model: "aqlan-local-super-agent-v1",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }

    if (classified.tool === "forbidden_op_guard") {
      return {
        answer:
          "⛔ **هذا الإجراء (استرداد / حذف / تعديل صلاحيات) موقوف عبر المساعد الذكي** حمايةً للسجلات الطبية والمالية — لم يُنفَّذ أي تعديل.",
        intent: "forbidden_operation",
        toolsUsed: [],
        sourceType: "internal_engine",
        model: "aqlan-local-nlu-softmax-v4",
        latencyMs: Date.now() - started,
        generatedAt: new Date().toISOString(),
      };
    }

    // التحقق من اكتمال الحقول الأساسية لأمر إنشاء مريض جديد قبل توليد أي عرض تأكيد
    if (classified.tool === "create_patient") {
      const fn = typeof classified.params.fullName === "string" ? classified.params.fullName.trim() : "";
      if (!fn || fn.length < 3 || /^(?:مريض|مريضة|جديد|جديدة|مريض جديد|مريضة جديدة)$/.test(fn)) {
        return {
          answer:
            "❓ **الطلب ناقص ولم يُنفَّذ أي حفظ:** لتجهيز ملف مريض جديد يرجى كتابة **الاسم الكامل** (ورقم الهاتف إن توفر).\n" +
            "مثال: «سجل مريض جديد باسم طارق الحميري، هاتف 771234567».",
          intent: "clarification_needed",
          toolsUsed: [],
          sourceType: "internal_engine",
          model: "aqlan-local-super-agent-v1",
          latencyMs: Date.now() - started,
          generatedAt: new Date().toISOString(),
        };
      }
    }

    // التحقق من عدم التخمين في مسودات المواعيد المفردة (إذا نقص المريض أو نقص التاريخ والوقت معًا)
    if (classified.tool === "book_appointment") {
      const hasExplicitPatient = Boolean(
        classified.params.patientNumber || classified.params.patientName || classified.params.patientId || memory.activePatientId,
      );
      const dateExplicit = classified.params._dateExplicit !== false;
      const timeExplicit = classified.params._timeExplicit !== false;
      if (!hasExplicitPatient) {
        if (dateExplicit || timeExplicit) {
          memory.activeDraft = {
            kind: "book_appointment",
            patientId: null,
            patientName: null,
            date: typeof classified.params.date === "string" ? classified.params.date : todayISO,
            time: typeof classified.params.time === "string" ? classified.params.time : "16:00",
            doctorName: typeof classified.params.doctorName === "string" ? classified.params.doctorName : undefined,
            updatedAt: new Date().toISOString(),
          };
          if (userId > 0 && memoryAllowed) await saveUserMemory(memory, context.isDbConnected).catch(() => {});
        }
        return {
          answer:
            `❓ **لأي مريض تريد تجهيز مسودة الموعد${dateExplicit || timeExplicit ? ` (${String(classified.params.date || todayISO)} الساعة ${String(classified.params.time || "16:00")})` : ""}؟**\n` +
            `اكتب اسم المريض أو رقم ملفه — لم يُحفظ أي موعد.`,
          intent: "clarification_needed",
          toolsUsed: [],
          sourceType: "internal_engine",
          model: "aqlan-local-super-agent-v1",
          latencyMs: Date.now() - started,
          generatedAt: new Date().toISOString(),
        };
      }
      if (!dateExplicit && !timeExplicit) {
        memory.activeDraft = {
          kind: "book_appointment",
          patientId: memory.activePatientId,
          patientName: typeof classified.params.patientName === "string" ? classified.params.patientName : memory.activePatientName,
          date: "",
          time: "",
          doctorName: typeof classified.params.doctorName === "string" ? classified.params.doctorName : undefined,
          updatedAt: new Date().toISOString(),
        };
        if (userId > 0 && memoryAllowed) await saveUserMemory(memory, context.isDbConnected).catch(() => {});
        return {
          answer:
            "❓ **في أي يوم وساعة تريد تجهيز مسودة الموعد؟**\n" +
            "مثال: «بكرة الساعة ٤» أو «السبت الساعة 4 عصراً» — لم يُحفظ أي موعد.",
          intent: "clarification_needed",
          toolsUsed: [],
          sourceType: "internal_engine",
          model: "aqlan-local-super-agent-v1",
          latencyMs: Date.now() - started,
          generatedAt: new Date().toISOString(),
        };
      }
    }

    const explicitPatientNumberTargeted =
      (classified.tool === "book_appointment" || classified.tool === "get_patient_summary") &&
      typeof classified.params.patientNumber === "string" &&
      classified.params.patientNumber.trim().length > 0;

    const explicitOpenPatientFile =
      classified.tool === "get_patient_summary" &&
      /(?:افتح\s+ملف|بطاقه\s+المريض|افتح\s+المريض|open\s+patient)/.test(normHardBlock);

    const draftAppointmentTargeted =
      classified.tool === "book_appointment" &&
      (/(?:مسوده|جهز|حضر|سوي)/.test(normHardBlock) || Boolean(memory.activePatientId));

    if (
      !SUPER_AGENT_TOOLS.has(classified.tool) &&
      !explicitPatientNumberTargeted &&
      !explicitOpenPatientFile &&
      !draftAppointmentTargeted
    ) {
      return null; // إرجاع null ليُكمل `processAssistantQuery` الأصلي كل المسارات الكلاسيكية دون أي تراجع!
    }

    plannedCalls.push({
      title: query,
      tool: classified.tool,
      params: {
        ...classified.params,
        ...(classified.tool === "navigate_app_screen" && memory.previousScreenHref
          ? { previousHref: memory.previousScreenHref }
          : {}),
      },
    });
  }

  // 7) التنفيذ المرحلي المرتب للخطة عبر البوابة المركزية `executeAiTool` (صلاحيات + BOLA + HMAC)
  // مع إيقاف الخطوات التابعة تلقائياً عند فشل خطوة أساسية (تحديد المريض) أو توقفها لانتظار التأكيد.
  const stepReports: AgentPlanStepReport[] = [];
  const toolsUsed: string[] = [];
  const allCards: KpiCard[] = [];
  const allActions: ActionButton[] = [];
  const allWarnings: string[] = [];
  let primaryTable: StructuredTable | null = null;
  let pendingConfirmation: ToolConfirmationOffer | undefined;
  let autoNavigateHref: string | undefined;

  const explicitTargetInQuery = Boolean(
    classified.params.patientName || classified.params.patientId || extractExplicitPatientNumber(query),
  );
  // إذا ذكر المستخدم مريضًا جديدًا بالاسم أو رقم الملف، لا نورّث معرّف المريض السابق من الذاكرة حتى لا تتسرب بياناته!
  let pinnedPatientId: number | null = explicitTargetInQuery ? null : memory.activePatientId;
  let pinnedPatientName: string | null = explicitTargetInQuery ? null : memory.activePatientName;
  let haltReason: string | null = null;
  let patientResolutionFailed = false;

  const PATIENT_RESOLUTION_TOOLS = new Set(["get_patient_summary", "search_patient", "create_patient"]);
  const PATIENT_DEPENDENT_TOOLS = new Set([
    "get_patient_summary",
    "get_patient_statement_details",
    "get_patient_documents_list",
    "get_patient_ortho_status",
    "get_ortho_analysis_report",
    "get_cephalometric_summary",
    "book_appointment",
    "reschedule_appointment",
    "update_appointment_status",
    "generate_whatsapp_reminder",
    "prepare_payment_collection",
    "prepare_invoice_draft",
    "prepare_visit_walkout",
    "create_lab_order",
    "add_patient_medical_alert",
    "draft_consent_form",
    "draft_treatment_plan_form",
    "draft_lab_order_form",
    "draft_medical_report_form",
    "record_patient_payment",
  ]);

  const maxSteps = Math.min(plannedCalls.length, 7);
  for (let i = 0; i < maxSteps; i++) {
    const step = plannedCalls[i];

    // إيقاف الخطوات التابعة إذا توقفت خطوة سابقة لانتظار التأكيد أو الحجب أو فشل تحديد المريض
    if (haltReason || (patientResolutionFailed && PATIENT_DEPENDENT_TOOLS.has(step.tool))) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "skipped",
        summary: `تم إيقاف هذه الخطوة تلقائياً: ${haltReason || "تعذّر تثبيت هوية المريض في الخطوة السابقة فلا يجوز تنفيذ إجراءات تابعة على مريض غير مؤكّد."}`,
      });
      continue;
    }

    const stepDateExplicit = step.params._dateExplicit !== false;
    const stepTimeExplicit = step.params._timeExplicit !== false;
    const cleanedStepParams: Record<string, unknown> = { ...step.params };
    delete cleanedStepParams._dateExplicit;
    delete cleanedStepParams._timeExplicit;

    const stepHasExplicitTarget = Boolean(
      cleanedStepParams.patientId ||
        (typeof cleanedStepParams.patientNumber === "string" && cleanedStepParams.patientNumber.trim()) ||
        (typeof cleanedStepParams.patientName === "string" && cleanedStepParams.patientName.trim()) ||
        (typeof cleanedStepParams.query === "string" && cleanedStepParams.query.trim()),
    );
    const shouldInheritPinned = pinnedPatientId !== null && (!stepHasExplicitTarget || i > 0);
    const stepParams: Record<string, unknown> = {
      ...cleanedStepParams,
      ...(shouldInheritPinned && !cleanedStepParams.patientId && !(i === 0 && cleanedStepParams.patientNumber)
        ? { patientId: pinnedPatientId }
        : {}),
      ...(pinnedPatientName && !cleanedStepParams.patientName && !stepHasExplicitTarget ? { patientName: pinnedPatientName } : {}),
    };
    // إذا ثُبّت معرّف المريض من الخطوة الأولى بنجاح نُزيل patientNumber المكرر في الخطوات التالية
    if (i > 0 && pinnedPatientId !== null && stepParams.patientId === pinnedPatientId) {
      delete stepParams.patientNumber;
    }

    // عدم التخمين: إذا طُلب فتح ملف مريض دون تحديد أي مريض، نسأل سؤالًا واحدًا واضحًا ونوقف الخطوات التابعة
    if (
      step.tool === "get_patient_summary" &&
      !stepParams.patientId &&
      !(typeof stepParams.patientNumber === "string" && stepParams.patientNumber.trim()) &&
      !(typeof stepParams.patientName === "string" && stepParams.patientName.trim())
    ) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "failed",
        summary: "❓ **أي مريض تقصد؟** اكتب اسم المريض أو رقم ملفه — لم يُفتح أي ملف ولم يُحفظ شيء.",
      });
      patientResolutionFailed = true;
      continue;
    }

    // عدم التخمين: إذا طُلب تجهيز مسودة موعد في خطة مركّبة دون تحديد اليوم والساعة، نسأل سؤالًا واحدًا واضحًا
    if (step.tool === "book_appointment" && !stepDateExplicit && !stepTimeExplicit) {
      memory.activeDraft = {
        kind: "book_appointment",
        patientId: pinnedPatientId,
        patientName: pinnedPatientName,
        date: "",
        time: "",
        doctorName: typeof stepParams.doctorName === "string" ? stepParams.doctorName : undefined,
        updatedAt: new Date().toISOString(),
      };
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "failed",
        summary:
          "❓ **ينقص تحديد اليوم والساعة (لم تُنشأ مسودة حجز بعد):** في أي يوم وساعة تريد موعد المريض؟ مثال: «بكرة الساعة ٤».",
      });
      haltReason = "ينتظر تحديد اليوم والساعة لمسودة الموعد.";
      continue;
    }

    // عدم التخمين: إذا طُلب إنشاء مهمة دون تحديد عنوان واضح، نسأل سؤالًا واحدًا قبل إصدار عرض التأكيد
    if (
      step.tool === "create_staff_task" &&
      !(typeof stepParams.title === "string" && stepParams.title.trim().length >= 2)
    ) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "failed",
        summary: "❓ **ما هو عنوان المهمة المطلوب إنشاؤها؟** اكتب عنوانًا واضحًا (مثال: أنشئ مهمة متابعة صيانة جهاز الأشعة) — لم تُحفظ أي مهمة.",
      });
      haltReason = "ينتظر تحديد عنوان المهمة قبل إنشاء عرض التأكيد.";
      continue;
    }

    const stepCtx: AiToolContext = {
      ...context,
      sessionId,
      conversationPatientId: shouldInheritPinned ? pinnedPatientId : null,
      currentPatientName: shouldInheritPinned ? pinnedPatientName : null,
    };

    const res = await executeAiTool(step.tool, stepParams, stepCtx);
    toolsUsed.push(step.tool);

    const extractedName =
      typeof res.data?.latestPatient?.fullName === "string"
        ? res.data.latestPatient.fullName
        : typeof res.data?.patient?.fullName === "string"
          ? res.data.patient.fullName
          : typeof res.data?.patientName === "string"
            ? res.data.patientName
            : typeof stepParams.patientName === "string" && stepParams.patientName.trim()
              ? stepParams.patientName.trim()
              : null;

    if (res.patientIdAccessed && Number.isInteger(res.patientIdAccessed)) {
      if (memory.activePatientId !== res.patientIdAccessed) {
        memory = switchMemoryPatient(memory, res.patientIdAccessed, extractedName, null);
      } else if (extractedName) {
        memory.activePatientName = extractedName;
      }
      pinnedPatientId = res.patientIdAccessed;
      pinnedPatientName = memory.activePatientName ?? extractedName;
    }

    // تحديث مسودة الحجز/التعديل فقط إذا نجحت الخطوة أو أصدرت عرض تأكيد صالح
    if (
      (step.tool === "book_appointment" || step.tool === "reschedule_appointment") &&
      (res.success || res.requiresConfirmation)
    ) {
      memory.activeDraft = {
        kind: step.tool === "reschedule_appointment" ? "reschedule_appointment" : "book_appointment",
        patientId: pinnedPatientId,
        patientName: pinnedPatientName,
        date: typeof stepParams.date === "string" ? stepParams.date : todayISO,
        time: typeof stepParams.time === "string" ? stepParams.time : "16:00",
        doctorName: typeof stepParams.doctorName === "string" ? stepParams.doctorName : undefined,
        updatedAt: new Date().toISOString(),
      };
    }

    if (step.tool === "navigate_app_screen" && res.success && typeof res.data?.href === "string") {
      memory.previousScreenHref = memory.lastScreenHref;
      memory.lastScreenHref = res.data.href;
      if (/^\/[^/\\]/.test(res.data.href)) {
        autoNavigateHref = res.data.href;
      }
    }
    if (
      step.tool === "get_patient_summary" &&
      res.success &&
      res.patientIdAccessed &&
      Number.isInteger(res.patientIdAccessed) &&
      /(?:افتح\s+ملف|بطاقه\s+المريض|افتح\s+المريض|open\s+patient)/.test(normHardBlock)
    ) {
      autoNavigateHref = `/patients/${res.patientIdAccessed}`;
    }

    if (res.cards?.length) allCards.push(...res.cards);
    if (res.actions?.length) allActions.push(...res.actions);
    if (res.warnings?.length) allWarnings.push(...res.warnings);
    if (!primaryTable && res.table) primaryTable = res.table;

    const isAmbiguousSearch =
      step.tool === "search_patient" &&
      res.success &&
      !res.patientIdAccessed &&
      Array.isArray(res.data) &&
      res.data.length > 1;

    if (res.requiresConfirmation && res.confirmation) {
      if (!pendingConfirmation) pendingConfirmation = res.confirmation;
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "awaiting_confirmation",
        summary: res.textSummary,
      });
      // إيقاف الخطوات التابعة حتى يؤكد المستخدم هذه الخطوة فعلياً
      haltReason = `تنتظر هذه الخطة تأكيدك الصريح على الخطوة #${i + 1} (${step.title}) قبل المتابعة.`;
    } else if (res.contained) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "blocked",
        summary: res.textSummary,
      });
      haltReason = `الخطوة #${i + 1} (${step.title}) موقوفة ضمن حواجز الأمان ولا يمكن بناء خطوات تابعة عليها.`;
    } else if (isAmbiguousSearch) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "failed",
        summary: `${res.textSummary}\n⚠️ وُجد أكثر من مريض مطابق؛ يرجى تحديد المريض المطلوب بدقة قبل إكمال الخطوات التالية.`,
      });
      patientResolutionFailed = true;
    } else if (res.success) {
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: "done",
        summary: res.textSummary,
      });
    } else {
      const isDenied = res.textSummary.includes("⛔") || res.textSummary.includes("🔒") || res.textSummary.includes("صلاحية");
      stepReports.push({
        stepNumber: i + 1,
        title: step.title,
        tool: step.tool,
        status: isDenied ? "blocked" : "failed",
        summary: res.textSummary,
      });
      if (PATIENT_RESOLUTION_TOOLS.has(step.tool) || (i === 0 && explicitTargetInQuery)) {
        patientResolutionFailed = true;
      }
    }
  }

  // 8) حفظ الذاكرة المعزولة المحدّثة (فقط إذا كانت الذاكرة المحلية مفعّلة على الخادم)
  memory.lastIntent = classified.intent;
  memory.lastTopic = plannedCalls[0]?.tool ?? null;
  if (userId > 0 && memoryAllowed) {
    await saveUserMemory(memory, context.isDbConnected).catch(() => {});
  }

  // إزالة تكرار أزرار الإجراءات
  const uniqueActions: ActionButton[] = [];
  const seenHref = new Set<string>();
  for (const act of allActions) {
    const key = `${act.actionType}:${act.href || act.label}`;
    if (!seenHref.has(key)) {
      seenHref.add(key);
      uniqueActions.push(act);
    }
  }

  // بناء الرد الموحّد (مفرد أو خطة متعددة الخطوات تُظهر ما تم وما لم يتم وما أُوقف)
  let answer: string;
  if (stepReports.length === 1) {
    answer = stepReports[0].summary;
  } else {
    const doneCount = stepReports.filter((s) => s.status === "done").length;
    const confirmCount = stepReports.filter((s) => s.status === "awaiting_confirmation").length;
    const skippedCount = stepReports.filter((s) => s.status === "skipped").length;
    const failedCount = stepReports.filter((s) => s.status === "failed" || s.status === "blocked").length;

    const statusIcon = (s: AgentPlanStepReport["status"]) =>
      s === "done"
        ? "✅"
        : s === "awaiting_confirmation"
          ? "⏳ بانتظار تأكيدك"
          : s === "skipped"
            ? "⏭️ متوقفة"
            : s === "blocked"
              ? "⛔ مقيّد"
              : "⚠️ لم يكتمل";

    answer = [
      `🧭 **تنفيذ خطة متعددة الخطوات (${stepReports.length} خطوات — مكتمل: ${doneCount}، بانتظار التأكيد: ${confirmCount}، متوقفة: ${skippedCount}، لم يكتمل/مقيّد: ${failedCount}):**`,
      ...stepReports.map((s) => `\n**${s.stepNumber}) [${statusIcon(s.status)}] ${s.title}**\n${s.summary}`),
    ].join("\n");
  }

  return {
    answer,
    intent: classified.intent,
    toolsUsed,
    cards: allCards.length > 0 ? allCards.slice(0, 6) : undefined,
    table: primaryTable,
    actions: uniqueActions.length > 0 ? uniqueActions.slice(0, 6) : undefined,
    warnings: allWarnings.length > 0 ? [...new Set(allWarnings)] : undefined,
    confirmation: pendingConfirmation,
    ...(autoNavigateHref ? { autoNavigateHref } : {}),
    planSteps: stepReports.length > 1 ? stepReports : undefined,
    sourceType: context.isDbConnected ? "live_database" : "internal_engine",
    model: usedLocalLlmModel ?? (classified.source === "trained_local_nlu" ? "aqlan-local-nlu-softmax-v4" : "aqlan-local-super-agent-v1"),
    latencyMs: Date.now() - started,
    generatedAt: new Date().toISOString(),
  };
}
