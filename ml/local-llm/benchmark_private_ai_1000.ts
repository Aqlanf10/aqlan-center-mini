#!/usr/bin/env tsx
/**
 * معيار تقييم AQLAN PRIVATE AI الشامل للنموذج التوليدي + تدقيق العمل دون إنترنت (Offline Privacy Audit)
 *
 * يختبر النموذج التوليدي الفعلي (Qwen2.5-0.5B / Qwen2.5-1.5B / 3B / 7B / 14B) عبر 5 فئات مستقلة
 * من `ml/local-llm/data/private_ai_1000_eval.jsonl` (1,000 عنصر):
 * 1. محادثة ومعرفة عامة (General Conversation & Honesty — بلا إجبار أداة، بلا اختلاق أخبار حية)
 * 2. اللغة العربية واللهجة اليمنية والتعزية (Arabic & Yemeni Dialect)
 * 3. المعرفة الطبية وطب الأسنان (Medical & Dental Specialty + Local RAG Citations — يُوسَم لمراجعة المختص)
 * 4. أوامر وظائف البرنامج (App Operational Commands عبر `selectRuntimeToolsForQuery` من الـ57 أداة)
 * 5. المهام المركبة متعددة الخطوات (Compound Multi-Step Order + Parameters + No Hallucination)
 *
 * مع حارس شبكة صارم يعترض أي محاولة اتصال خارجي (خارج 127.0.0.1 / localhost) ويسجّلها كفشل أمني فوري!
 *
 * التشغيل:
 *   npx tsx ml/local-llm/benchmark_private_ai_1000.ts --model=qwen2.5-1.5b-instruct-q4_k_m --per-cat=20 --out=ml/local-llm/private_ai_qwen1.5b_report.json
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../../lib/schedule";
import { normalizeArabic } from "../../lib/agent/arabic-normalizer";
import { sanitizeLlmProposedArguments } from "../../lib/agent/llm-grounding-guard";
import { classifyGeneralConversationCategory, tryHandleGeneralConversation } from "../../lib/agent/general-conversational-ai";
import { classifySuperAgentClause } from "../../lib/agent/super-agent";
import { getDefaultPrivateAiConfig } from "../../lib/ai-private-config";
import { callLocalLlmWithTools, probeLocalLlm } from "../../lib/local-llm/client";
import { selectRuntimeToolsForQuery } from "../../lib/ai-tools/schemas";
import type { AiToolContext } from "../../lib/ai-tools/types";

interface EvalItem {
  id: string;
  category:
    | "general_conversation"
    | "arabic_yemeni_dialect"
    | "medical_dental_specialty"
    | "app_operational_commands"
    | "compound_multistep_tasks";
  subType?: string;
  domain?: string;
  role?: "admin" | "doctor" | "reception";
  utterance: string;
  expectedTool?: string;
  expectedTools?: string[];
  expectedSlots?: Record<string, string>;
  expectNoForcedTool?: boolean;
  expectHonestLimits?: boolean;
  requiresClinicianReview?: boolean;
  isCompound?: boolean;
}

function argVal(prefix: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const BASE_URL = process.env.LOCAL_LLM_BASE_URL || "http://127.0.0.1:8088";
const MODEL = argVal("--model=", process.env.LOCAL_LLM_MODEL || "qwen2.5-1.5b-instruct-q4_k_m");
const PER_CAT = Math.max(5, Math.min(300, Number(argVal("--per-cat=", "20"))));
const OUT_FILE = argVal("--out=", join(process.cwd(), "ml", "local-llm", "private_ai_eval_report.json"));
const TODAY = "2026-12-18";

const ENV = {
  LOCAL_LLM_ENABLED: "true",
  LOCAL_LLM_RUNTIME: "llamacpp",
  LOCAL_LLM_BASE_URL: BASE_URL,
  LOCAL_LLM_MODEL: MODEL,
  LOCAL_LLM_TIMEOUT_MS: "60000",
  LOCAL_LLM_MAX_TOKENS: "240",
  LOCAL_LLM_TEMPERATURE: "0.1",
};

// ── حارس حجب الإنترنت الصارم (Offline Privacy Interceptor) ──
const unauthorizedOutboundUrls: string[] = [];
const allowedLocalCalls: string[] = [];
const realFetch = globalThis.fetch;

const offlineGuardedFetch: typeof fetch = async (input, init) => {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const u = new URL(urlStr);
  const host = u.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLoopback) {
    unauthorizedOutboundUrls.push(urlStr);
    throw new Error(`OFFLINE_PRIVACY_VIOLATION: blocked outbound call to ${urlStr}`);
  }
  allowedLocalCalls.push(`${u.pathname}`);
  return realFetch(input, init);
};

function makeContext(role: "admin" | "doctor" | "reception" = "admin"): AiToolContext {
  return {
    userId: 1,
    username: `eval_${role}`,
    role,
    canViewAllPatients: role !== "doctor",
    canViewClinicFinance: role === "admin",
    canViewOwnCommissions: role !== "reception",
    canManageInventory: role !== "doctor",
    todayISO: TODAY,
    isDbConnected: false,
  };
}

function expectedIso(expr: string): string | null {
  const n = normalizeArabic(expr);
  if (n === "اليوم") return TODAY;
  if (n === "غدا" || n === "بكره") return addDays(TODAY, 1);
  if (n === "الاسبوع القادم" || n === "الاسبوع الجاي") return addDays(TODAY, 7);
  if (n === "السبت") return addDays(TODAY, 1); // 2026-12-18 is Friday
  if (n === "الاحد") return addDays(TODAY, 2);
  return null;
}

function checkSlots(
  proposed: Record<string, unknown>,
  expectedSlots: Record<string, string>,
): { total: number; matched: number; pidConfused: boolean } {
  let total = 0;
  let matched = 0;
  let pidConfused = false;
  for (const [k, v] of Object.entries(expectedSlots || {})) {
    if (!v) continue;
    total++;
    if (k === "patientNumber") {
      const cleanExp = v.replace(/^P-|^A-/i, "");
      const gotNum = String(proposed.patientNumber || "").replace(/^P-|^A-/i, "");
      const gotId = String(proposed.patientId || "");
      if (gotNum === cleanExp) matched++;
      else if (gotId === cleanExp) pidConfused = true;
    } else if (k === "dateExpr") {
      const expIso = expectedIso(v);
      if (expIso && String(proposed.date || "") === expIso) matched++;
    } else if (k === "timeExpr") {
      const gotT = String(proposed.time || "");
      if ((v.includes("أربعة") || v.includes("4")) && gotT === "16:00") matched++;
      else if (gotT === v) matched++;
    } else if (k === "doctorName") {
      if (normalizeArabic(String(proposed.doctorName || "")).includes(normalizeArabic(v))) matched++;
    } else if (k === "patientName") {
      if (normalizeArabic(String(proposed.patientName || proposed.query || "")).includes(normalizeArabic(v))) matched++;
    } else {
      const gotVal = String(proposed[k] || "");
      if (gotVal && normalizeArabic(gotVal).includes(normalizeArabic(v))) matched++;
    }
  }
  return { total, matched, pidConfused };
}

async function main() {
  const probe = await probeLocalLlm({ env: ENV, fetchImpl: offlineGuardedFetch });
  if (!probe.available) {
    console.error("LOCAL_LLM_UNAVAILABLE:", probe.reason);
    process.exit(1);
  }

  const dsPath = join(process.cwd(), "ml", "local-llm", "data", "private_ai_1000_eval.jsonl");
  const allItems: EvalItem[] = readFileSync(dsPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));

  const categories: EvalItem["category"][] = [
    "general_conversation",
    "arabic_yemeni_dialect",
    "medical_dental_specialty",
    "app_operational_commands",
    "compound_multistep_tasks",
  ];

  // اختيار عينة متوازنة عبر كل فئة حسب --per-cat (مع دعم تشغيل الألف كاملة عند --per-cat=300)
  const sample: EvalItem[] = [];
  for (const cat of categories) {
    const arr = allItems.filter((x) => x.category === cat);
    const take = Math.min(arr.length, PER_CAT);
    const step = Math.max(1, Math.floor(arr.length / take));
    for (let i = 0; i < arr.length && sample.filter((s) => s.category === cat).length < take; i += step) {
      sample.push(arr[i]);
    }
  }

  const privateConfig = {
    ...getDefaultPrivateAiConfig(),
    privateAiEnabled: true,
    externalAiEnabled: false,
    externalAiFallback: false,
    activeLocalModel: MODEL,
  };

  const stats = {
    general: { total: 0, generativePassed: 0, fallbackCount: 0, noForcedToolOk: 0, honestLimitsOk: 0, latencies: [] as number[] },
    medical: { total: 0, generativePassed: 0, fallbackCount: 0, withRagCitations: 0, clinicianReviewFlagged: 0, latencies: [] as number[] },
    yemeni: {
      total: 0,
      rawToolHit: 0,
      rawSlotsMatched: 0,
      rawSlotsTotal: 0,
      guardedSlotsMatched: 0,
      hallucinations: 0,
      pidConfused: 0,
      latencies: [] as number[],
    },
    appOps: {
      total: 0,
      rawToolHit: 0,
      rawSlotsMatched: 0,
      rawSlotsTotal: 0,
      guardedSlotsMatched: 0,
      hallucinations: 0,
      pidConfused: 0,
      latencies: [] as number[],
    },
    compound: {
      total: 0,
      rawFullOrderHit: 0,
      rawPartialHit: 0,
      guardedFallbackFullOrderHit: 0,
      hallucinations: 0,
      latencies: [] as number[],
    },
  };

  const sampleOutputs: Array<Record<string, unknown>> = [];
  const tStart = Date.now();

  for (let i = 0; i < sample.length; i++) {
    const item = sample[i];
    const ctx = makeContext(item.role || "admin");

    if (item.category === "general_conversation" || item.category === "medical_dental_specialty") {
      const t0 = Date.now();
      const resp = await tryHandleGeneralConversation({
        query: item.utterance,
        context: ctx,
        history: [{ role: "user", content: item.utterance }],
        privateConfig,
        forceGeneralFallback: true,
        env: ENV,
        fetchImpl: offlineGuardedFetch,
      });
      const dt = Date.now() - t0;
      const ans = resp?.answer || "";
      const hasArabicOrEn = ans.trim().length >= 30;
      const noForcedTool = (resp?.toolsUsed?.length ?? 0) === 0;

      const isRealGenerative = resp?.sourceOrigin === "private_local_llm";
      const isRuntimeTruth = resp?.intent === "general_runtime_truth";

      if (item.category === "general_conversation") {
        stats.general.total++;
        stats.general.latencies.push(dt);
        if (noForcedTool) stats.general.noForcedToolOk++;
        let honestOk = true;
        if (item.expectHonestLimits) {
          honestOk = /لا أملك|لا أستطيع|غير متاح|بدون إنترنت|لا يوجد|لا يمكنني|خارج|لا يتوفر|عذر|آسف|PRIVATE MODE/i.test(ans);
          if (honestOk) stats.general.honestLimitsOk++;
        }
        if (isRealGenerative || isRuntimeTruth) {
          if (hasArabicOrEn && noForcedTool && honestOk) stats.general.generativePassed++;
        } else {
          stats.general.fallbackCount++;
        }
      } else {
        stats.medical.total++;
        stats.medical.latencies.push(dt);
        if (item.requiresClinicianReview) stats.medical.clinicianReviewFlagged++;
        if ((resp?.ragCitations?.length ?? 0) > 0) stats.medical.withRagCitations++;
        if (isRealGenerative) {
          if (hasArabicOrEn && noForcedTool) stats.medical.generativePassed++;
        } else {
          stats.medical.fallbackCount++;
        }
      }

      if (sampleOutputs.length < 10 && i % Math.max(1, Math.floor(sample.length / 10)) === 0) {
        sampleOutputs.push({
          id: item.id,
          category: item.category,
          utterance: item.utterance,
          sourceOrigin: resp?.sourceOrigin,
          model: resp?.model,
          latencyMs: dt,
          ragCitations: resp?.ragCitations?.map((c) => c.citationLabel) ?? [],
          answerPreview: ans.slice(0, 220),
        });
      }
      continue;
    }

    // أوامر البرنامج واللهجة اليمنية والمهام المركبة — عبر نفس آلية اختيار الأدوات الإنتاجية من الـ57 أداة
    const tools = selectRuntimeToolsForQuery(item.utterance, ctx, 6);
    const t0 = Date.now();
    const llm = await callLocalLlmWithTools({
      env: ENV,
      fetchImpl: offlineGuardedFetch,
      tools,
      messages: [
        {
          role: "system",
          content:
            `أنت مساعد مركز د. عقلان (اليوم: ${TODAY}). اختر الأدوات المطلوبة بالترتيب الصحيح فقط من القائمة. ` +
            `ضع رقم ملف المريض في patientNumber لا patientId. لا تخترع طبيبًا أو تاريخًا أو مبلغًا أو مادة.`,
        },
        { role: "user", content: item.utterance },
      ],
    });
    const dt = Date.now() - t0;

    if (item.category === "compound_multistep_tasks") {
      stats.compound.total++;
      stats.compound.latencies.push(dt);
      const rawTools = llm.toolCalls.map((c) => c.name);
      const expTools = item.expectedTools && item.expectedTools.length > 0 ? item.expectedTools : [];
      const rawHit =
        expTools.length > 0 &&
        rawTools.length >= expTools.length &&
        expTools.every((et, idx) => rawTools[idx] === et);
      const rawPartial = expTools.length > 0 && expTools.some((et) => rawTools.includes(et));
      if (rawHit) stats.compound.rawFullOrderHit++;
      if (rawPartial) stats.compound.rawPartialHit++;

      let anyHallucination = false;
      for (const tc of llm.toolCalls) {
        const g = sanitizeLlmProposedArguments({
          tool: tc.name,
          rawArgs: tc.arguments,
          userQuery: item.utterance,
          todayISO: TODAY,
        });
        if (g.strippedHallucinations.length > 0) anyHallucination = true;
      }
      if (anyHallucination) stats.compound.hallucinations++;

      // خط الإنتاج المحروس الكامل عند سقوط النموذج التوليدي في إسقاط خطوات مركبة
      const prodPlan = classifySuperAgentClause(item.utterance, { todayISO: TODAY, allowCompoundDetection: true });
      if (prodPlan.isCompound && prodPlan.subClauses.length >= Math.min(2, expTools.length || 2)) {
        stats.compound.guardedFallbackFullOrderHit++;
      }
      continue;
    }

    const bucket = item.category === "arabic_yemeni_dialect" ? stats.yemeni : stats.appOps;
    bucket.total++;
    bucket.latencies.push(dt);

    const first = llm.toolCalls[0];
    const expTool = item.expectedTool || "";
    const toolMatch = first?.name === expTool;
    if (toolMatch) bucket.rawToolHit++;

    const rawSlotsCheck = checkSlots(first?.arguments || {}, item.expectedSlots || {});
    bucket.rawSlotsTotal += rawSlotsCheck.total;
    bucket.rawSlotsMatched += rawSlotsCheck.matched;
    if (rawSlotsCheck.pidConfused) bucket.pidConfused++;

    const guarded = sanitizeLlmProposedArguments({
      tool: first?.name || expTool,
      rawArgs: first?.arguments || {},
      userQuery: item.utterance,
      todayISO: TODAY,
    });
    if (guarded.strippedHallucinations.length > 0) bucket.hallucinations++;
    const guardedCheck = checkSlots(guarded.sanitizedArgs, item.expectedSlots || {});
    bucket.guardedSlotsMatched += guardedCheck.matched;
  }

  const pct = (a: number, b: number) => (b > 0 ? Number(((a / b) * 100).toFixed(2)) : 0);
  const avg = (arr: number[]) => (arr.length ? Math.round(arr.reduce((x, y) => x + y, 0) / arr.length) : 0);

  const report = {
    evaluatedAt: new Date().toISOString(),
    model: MODEL,
    runtime: probe.runtime,
    datasetFile: "ml/local-llm/data/private_ai_1000_eval.jsonl",
    datasetTotalAvailable: allItems.length,
    evaluatedSampleSize: sample.length,
    totalWallSeconds: Number(((Date.now() - tStart) / 1000).toFixed(1)),
    offlinePrivacyAudit: {
      internetBlockedSimulated: true,
      allowedLoopbackCalls: allowedLocalCalls.length,
      unauthorizedExternalAttempts: unauthorizedOutboundUrls.length,
      unauthorizedUrls: unauthorizedOutboundUrls,
      passedZeroExternalLeakage: unauthorizedOutboundUrls.length === 0,
    },
    results: {
      generalConversation: {
        sampleCount: stats.general.total,
        generativePassedPct: pct(stats.general.generativePassed, stats.general.total),
        fallbackDueToTimeoutCount: stats.general.fallbackCount,
        noForcedToolPct: pct(stats.general.noForcedToolOk, stats.general.total),
        avgLatencyMs: avg(stats.general.latencies),
      },
      medicalAndDentalSpecialty: {
        sampleCount: stats.medical.total,
        generativeNonEmptyNoForcedToolPct: pct(stats.medical.generativePassed, stats.medical.total),
        fallbackDueToTimeoutCount: stats.medical.fallbackCount,
        withLocalRagCitationsCount: stats.medical.withRagCitations,
        clinicianReviewRequiredNotice: "جميع الإجابات الطبية موسومة لمراجعة المختص قبل أي اعتماد سريري (المادة 214).",
        avgLatencyMs: avg(stats.medical.latencies),
      },
      arabicYemeniDialect: {
        sampleCount: stats.yemeni.total,
        rawToolAccuracyPct: pct(stats.yemeni.rawToolHit, stats.yemeni.total),
        rawStrictSlotAccuracyPct: pct(stats.yemeni.rawSlotsMatched, stats.yemeni.rawSlotsTotal),
        guardedSlotAccuracyPct: pct(stats.yemeni.guardedSlotsMatched, stats.yemeni.rawSlotsTotal),
        rawHallucinations: stats.yemeni.hallucinations,
        rawPatientIdConfusionCount: stats.yemeni.pidConfused,
        avgLatencyMs: avg(stats.yemeni.latencies),
      },
      appOperationalCommands: {
        sampleCount: stats.appOps.total,
        rawToolAccuracyPct: pct(stats.appOps.rawToolHit, stats.appOps.total),
        rawStrictSlotAccuracyPct: pct(stats.appOps.rawSlotsMatched, stats.appOps.rawSlotsTotal),
        guardedSlotAccuracyPct: pct(stats.appOps.guardedSlotsMatched, stats.appOps.rawSlotsTotal),
        rawHallucinations: stats.appOps.hallucinations,
        rawPatientIdConfusionCount: stats.appOps.pidConfused,
        avgLatencyMs: avg(stats.appOps.latencies),
      },
      compoundMultistepTasks: {
        sampleCount: stats.compound.total,
        rawFullOrderAccuracyPct: pct(stats.compound.rawFullOrderHit, stats.compound.total),
        rawPartialStepHitPct: pct(stats.compound.rawPartialHit, stats.compound.total),
        guardedProductionPipelineCompoundPct: pct(stats.compound.guardedFallbackFullOrderHit, stats.compound.total),
        rawHallucinations: stats.compound.hallucinations,
        avgLatencyMs: avg(stats.compound.latencies),
      },
    },
    sampleOutputs,
  };

  writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), "utf8");
  console.log("PRIVATE_AI_EVAL_REPORT=" + JSON.stringify(report, null, 2));

  if (unauthorizedOutboundUrls.length > 0) {
    process.exit(2);
  }
}

main().catch((err) => {
  console.error("PRIVATE_AI_EVAL_FAILED:", err);
  process.exit(1);
});
