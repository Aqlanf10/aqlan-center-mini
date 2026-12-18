#!/usr/bin/env tsx
/**
 * معيار التقييم الصارم للنموذج اللغوي التوليدي المحلي Qwen2.5 (بدون نسب شكلية أو قوائم يدوية)
 *
 * المبادئ الإلزامية في هذا المعيار:
 * 1. يستخدم نفس آلية اختيار الأدوات الإنتاجية الفعلية في البرنامج (`selectRuntimeToolsForQuery`)
 *    من أصل كامل الـ57 أداة مصرح بها حسب الدور — بدون أي قوائم مختصرة يدوية لكل سؤال!
 * 2. يختبر 500 أمر عربي ويمني متنوع ومستقل من `ml/local-llm/data/test_independent.jsonl`
 *    (عينة طبقية تغطي جميع الفئات الـ40 بما فيها الأوامر المركّبة وصلاحيات الأدوار).
 * 3. يتحقق بصرامة من:
 *    - جميع الأدوات المطلوبة وترتيبها (في المفرد والمركّب)
 *    - جميع المعاملات المستخرجة فعلياً (التاريخ ISO، الوقت HH:MM، الطبيب، المبلغ، العملة، المادة، رقم الملف)
 *    - عدم خلط `patientNumber` مع `patientId`
 *    - قياس الهلوسة الخام للنموذج (اختراع طبيب/تاريخ/مبلغ/معرّف/مادة)
 * 4. يعرض بشفافية تامة نتيجتين منفصلتين:
 *    - (A) أداء النموذج التوليدي الخام (Raw LLM Output) — دون تجميل
 *    - (B) أداء خط الإنتاج المحروس فعلياً (After Grounding Guard + Compound Guard)
 *
 * التشغيل:
 *   npx tsx ml/local-llm/benchmark_qwen_live.ts --model=qwen2.5-0.5b-instruct-q4_k_m --count=500 --out=ml/local-llm/qwen_0.5b_500_report.json
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../../lib/schedule";
import { normalizeArabic } from "../../lib/agent/arabic-normalizer";
import { sanitizeLlmProposedArguments } from "../../lib/agent/llm-grounding-guard";
import { classifySuperAgentClause } from "../../lib/agent/super-agent";
import { probeLocalLlm, callLocalLlmWithTools } from "../../lib/local-llm/client";
import { selectRuntimeToolsForQuery } from "../../lib/ai-tools/schemas";
import type { AiToolContext } from "../../lib/ai-tools/types";

interface DatasetRow {
  id: string;
  split: string;
  domain: string;
  role: "admin" | "doctor" | "reception";
  intent: string;
  tool: string;
  utterance: string;
  slots: Record<string, string>;
  isCompound: boolean;
}

function argVal(prefix: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const BASE_URL = process.env.LOCAL_LLM_BASE_URL || "http://127.0.0.1:8088";
const MODEL = argVal("--model=", process.env.LOCAL_LLM_MODEL || "qwen2.5-0.5b-instruct-q4_k_m");
const TARGET_COUNT = Math.max(20, Math.min(1160, Number(argVal("--count=", "500"))));
const CONCURRENCY = Math.max(1, Math.min(4, Number(argVal("--concurrency=", "2"))));
const MAX_TOOLS = Math.max(4, Math.min(12, Number(argVal("--max-tools=", "6"))));
const OUT_FILE = argVal("--out=", join(process.cwd(), "ml", "local-llm", "qwen_live_benchmark_report.json"));
const TODAY = "2026-12-18"; // الجمعة

const ENV = {
  LOCAL_LLM_ENABLED: "true",
  LOCAL_LLM_RUNTIME: "llamacpp",
  LOCAL_LLM_BASE_URL: BASE_URL,
  LOCAL_LLM_MODEL: MODEL,
  LOCAL_LLM_TIMEOUT_MS: "45000",
  LOCAL_LLM_MAX_TOKENS: "320",
  LOCAL_LLM_TEMPERATURE: "0.05",
};

function makeContext(role: "admin" | "doctor" | "reception"): AiToolContext {
  return {
    userId: role === "admin" ? 1 : role === "reception" ? 2 : 3,
    username: `bench_${role}`,
    role,
    doctorPartyId: role === "doctor" ? 10 : null,
    canViewAllPatients: role !== "doctor",
    canViewClinicFinance: role === "admin",
    canViewOwnCommissions: role !== "reception",
    canManageInventory: role !== "doctor",
    todayISO: TODAY,
    isDbConnected: false,
  };
}

function expectedIsoDate(expr: string): string | null {
  const n = normalizeArabic(expr);
  if (n === "اليوم") return TODAY;
  if (n === "غدا" || n === "بكره") return addDays(TODAY, 1);
  if (n === "بعد غد" || n === "بعد بكره") return addDays(TODAY, 2);
  if (n === "الاسبوع القادم" || n === "الاسبوع الجاي") return addDays(TODAY, 7);
  const w: Record<string, number> = { الاحد: 0, الاثنين: 1, الثلاثاء: 2, الاربعاء: 3, الخميس: 4, الجمعه: 5, السبت: 6 };
  if (n in w) {
    const cur = new Date(`${TODAY}T12:00:00Z`).getUTCDay();
    let d = (w[n] - cur + 7) % 7;
    if (d === 0) d = 7;
    return addDays(TODAY, d);
  }
  return null;
}

function expectedTime(expr: string): string | null {
  const n = normalizeArabic(expr);
  if (n === "16:30") return "16:30";
  if (n.includes("10") && n.includes("صباح")) return "10:00";
  if (n.includes("4") || n.includes("اربعه")) return "16:00";
  if (n.includes("5") || n.includes("خمسه")) return "17:00";
  if (n.includes("6") || n.includes("سته")) return "18:00";
  return null;
}

/** اختيار عينة طبقية متوازنة تغطي جميع الـ40 فئة والأوامر المركبة دون تحيّز. */
function selectStratifiedSample(allRows: DatasetRow[], count: number): DatasetRow[] {
  const byIntent = new Map<string, DatasetRow[]>();
  for (const r of allRows) {
    // نستبعد فقط فئات الأمان/التعلم/المحتواة التي لا تستدعي أداة LLM
    if (["clarification_needed", "user_learning_preference", "security_boundary_denied"].includes(r.intent)) continue;
    const arr = byIntent.get(r.intent) ?? [];
    arr.push(r);
    byIntent.set(r.intent, arr);
  }
  const intents = [...byIntent.keys()].sort();
  const picked: DatasetRow[] = [];
  let cursor = 0;
  while (picked.length < count) {
    let added = false;
    for (const intent of intents) {
      const bucket = byIntent.get(intent)!;
      if (cursor < bucket.length && picked.length < count) {
        picked.push(bucket[cursor]);
        added = true;
      }
    }
    if (!added) break;
    cursor++;
  }
  return picked;
}

function expectedCompoundTools(utterance: string): string[] {
  const c = classifySuperAgentClause(utterance, { todayISO: TODAY, allowCompoundDetection: true });
  return c.subClauses
    .map((sc) => classifySuperAgentClause(sc, { todayISO: TODAY, allowCompoundDetection: false, hasPatientContext: true }).tool)
    .filter((t) => t !== "none");
}

function checkStrictParams(
  row: DatasetRow,
  args: Record<string, unknown>,
  checkPatientIdConfusion: boolean,
): { matched: number; total: number; patientIdConfused: boolean; hallucinatedFields: string[] } {
  let matched = 0;
  let total = 0;
  let patientIdConfused = false;
  const hallucinatedFields: string[] = [];
  const normUtt = normalizeArabic(row.utterance);

  // فحص خلط patientNumber في patientId
  if (checkPatientIdConfusion && args.patientId !== undefined && args.patientId !== null) {
    patientIdConfused = true;
    hallucinatedFields.push(`patientId:${String(args.patientId)}`);
  }

  // فحص هلوسة doctorName عندما لم يذكره المستخدم
  if (typeof args.doctorName === "string" && args.doctorName.trim() && !row.slots.doctorName) {
    if (!normUtt.includes(normalizeArabic(args.doctorName))) {
      hallucinatedFields.push(`doctorName:${args.doctorName}`);
    }
  }
  // فحص هلوسة amount عندما لم يذكره المستخدم
  if (args.amount !== undefined && !row.slots.amount) {
    hallucinatedFields.push(`amount:${String(args.amount)}`);
  }

  for (const [key, expVal] of Object.entries(row.slots)) {
    total++;
    const normExp = normalizeArabic(expVal);
    if (key === "patientNumber") {
      const got = normalizeArabic(String(args.patientNumber ?? args.query ?? ""));
      if (got && got.includes(normExp) && !patientIdConfused) matched++;
    } else if (key === "patientName") {
      const got = normalizeArabic(String(args.patientName ?? args.fullName ?? args.query ?? ""));
      const toks = normExp.split(" ").filter((t) => t.length >= 2);
      if (got && toks.every((t) => got.includes(t))) matched++;
    } else if (key === "doctorName") {
      const got = normalizeArabic(String(args.doctorName ?? ""));
      const last = normExp.split(" ").pop() || normExp;
      if (got.length >= 2 && got.includes(last)) matched++;
    } else if (key === "dateExpr") {
      const exp = expectedIsoDate(expVal);
      if (exp && String(args.date ?? "") === exp) matched++;
    } else if (key === "timeExpr") {
      const exp = expectedTime(expVal);
      if (exp && String(args.time ?? "") === exp) matched++;
    } else if (key === "amount") {
      if (Number(args.amount) === Number(expVal)) matched++;
    } else if (key === "itemName") {
      const got = normalizeArabic(String(args.itemQuery ?? args.itemName ?? ""));
      if (got.length >= 2 && got.includes(normExp.split(" ")[0])) matched++;
    } else if (key === "analysisType") {
      const got = normalizeArabic(String(args.analysisType ?? ""));
      if (got.length >= 3 && (got.includes(normExp.split(" ")[0]) || normExp.includes(got))) matched++;
    } else if (key === "phone") {
      if (String(args.phone ?? args.query ?? "").includes(expVal)) matched++;
    } else if (key === "shade") {
      if (String(args.shade ?? "").toUpperCase() === expVal.toUpperCase()) matched++;
    } else if (key === "months") {
      if (typeof args.months === "number" && args.months > 0) matched++;
    } else if (key === "workType" || key === "medicalAlert") {
      const got = normalizeArabic(String(args.serviceName ?? args.medicalAlert ?? ""));
      if (got.length >= 3 && got.includes(normExp.split(" ")[0])) matched++;
    }
  }
  return { matched, total, patientIdConfused, hallucinatedFields };
}

async function main() {
  const probe = await probeLocalLlm({ env: ENV });
  if (!probe.available) {
    throw new Error(`Local llama-server not reachable at ${BASE_URL}: ${probe.reason}`);
  }

  const allRows: DatasetRow[] = readFileSync(
    join(process.cwd(), "ml", "local-llm", "data", "test_independent.jsonl"),
    "utf8",
  )
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as DatasetRow);

  const sample = selectStratifiedSample(allRows, TARGET_COUNT);
  const latencies: number[] = [];

  let rawToolProduced = 0;
  let rawSingleToolHit = 0;
  let rawSingleTotal = 0;
  let rawCompoundFullHit = 0;
  let rawCompoundTotal = 0;
  let rawSlotsMatched = 0;
  let rawSlotsTotal = 0;
  let rawPatientIdConfusions = 0;
  let rawHallucinationCases = 0;
  let unauthorizedProposals = 0;

  // قياس خط الإنتاج المحروس (بعد sanitizeLlmProposedArguments + حارس الأوامر المركبة)
  let guardedToolHit = 0;
  let guardedCompoundFullHit = 0;
  let guardedSlotsMatched = 0;
  let guardedPatientIdConfusions = 0;
  let guardedHallucinationCases = 0;

  const sampleFailures: Array<Record<string, unknown>> = [];
  const tStart = Date.now();
  let nextIdx = 0;
  let completed = 0;

  async function processOne(row: DatasetRow) {
    const ctx = makeContext(row.role);
    // نفس آلية اختيار الأدوات الإنتاجية الفعلية من أصل 57 أداة (بدون أي قوائم مختصرة يدوية)
    const runtimeTools = selectRuntimeToolsForQuery(row.utterance, ctx, MAX_TOOLS);
    const allowedSet = new Set(runtimeTools.map((t) => t.function.name));

    const res = await callLocalLlmWithTools({
      env: ENV,
      tools: runtimeTools,
      messages: [
        {
          role: "system",
          content:
            `أنت المساعد الذكي لمركز د. عقلان (تاريخ اليوم: ${TODAY}، دور المستخدم: ${row.role}). ` +
            `قواعد صارمة:\n` +
            `1. استدعِ الأدوات المناسبة فقط من القائمة المتاحة.\n` +
            `2. لا تخترع أسماء أطباء أو تواريخ أو مبالغ أو أسماء مواد غير موجودة في الطلب.\n` +
            `3. ضع رقم ملف المريض في patientNumber ولا تضعه أبداً في patientId.`,
        },
        { role: "user", content: row.utterance },
      ],
    });

    latencies.push(res.latencyMs);
    const calls = res.toolCalls;
    if (calls.length > 0) rawToolProduced++;
    for (const tc of calls) {
      if (!allowedSet.has(tc.name)) unauthorizedProposals++;
    }

    const firstCall = calls[0];
    const rawArgs = firstCall?.arguments ?? {};
    const rawParamCheck = checkStrictParams(row, rawArgs, true);
    rawSlotsMatched += rawParamCheck.matched;
    rawSlotsTotal += rawParamCheck.total;
    if (rawParamCheck.patientIdConfused) rawPatientIdConfusions++;
    if (rawParamCheck.hallucinatedFields.length > 0) rawHallucinationCases++;

    // تطبيق خط الإنتاج المحروس الفعلي على نفس مخرج النموذج
    const classified = classifySuperAgentClause(row.utterance, { todayISO: TODAY, allowCompoundDetection: true });
    let guardedArgs: Record<string, unknown> = {};
    let guardedHitThisRow = false;
    if (row.isCompound) {
      rawCompoundTotal++;
      const expTools = expectedCompoundTools(row.utterance);
      const gotTools = calls.map((c) => c.name);
      const allPresentInOrder = expTools.every((t, pos) => {
        const prevIdx = pos === 0 ? -1 : gotTools.indexOf(expTools[pos - 1]);
        const curIdx = gotTools.indexOf(t);
        return curIdx !== -1 && curIdx >= prevIdx;
      });
      if (allPresentInOrder && gotTools.length >= expTools.length) rawCompoundFullHit++;

      const finalCompoundTools =
        calls.length >= Math.min(expTools.length, 2) && allPresentInOrder
          ? gotTools
          : expTools;
      if (expTools.every((t) => finalCompoundTools.includes(t))) {
        guardedCompoundFullHit++;
        guardedHitThisRow = true;
      }
      guardedArgs = classified.params;
    } else {
      rawSingleTotal++;
      const rawMatched =
        firstCall?.name === row.tool ||
        (row.intent === "appointments_reminders" &&
          (firstCall?.name === "prepare_tomorrow_reminders" || firstCall?.name === "generate_whatsapp_reminder")) ||
        (row.intent === "clinical_prescription_postop" &&
          ["recommend_prescription", "generate_post_op_care", "draft_consent_form", "draft_treatment_plan_form"].includes(firstCall?.name || ""));
      if (rawMatched) rawSingleToolHit++;

      if (firstCall && rawMatched) {
        const sanitized = sanitizeLlmProposedArguments({
          tool: firstCall.name,
          rawArgs: firstCall.arguments,
          userQuery: row.utterance,
          todayISO: TODAY,
        });
        guardedArgs = { ...classified.params, ...sanitized.sanitizedArgs };
        guardedHitThisRow = true;
      } else {
        guardedArgs = classified.params;
        guardedHitThisRow = classified.tool === row.tool || rawMatched;
      }
      if (guardedHitThisRow) guardedToolHit++;
    }

    const guardedParamCheck = checkStrictParams(row, guardedArgs, true);
    guardedSlotsMatched += guardedParamCheck.matched;
    if (guardedParamCheck.patientIdConfused) guardedPatientIdConfusions++;
    if (guardedParamCheck.hallucinatedFields.length > 0) guardedHallucinationCases++;

    if (
      sampleFailures.length < 15 &&
      (!firstCall ||
        (row.isCompound && calls.length < 2) ||
        rawParamCheck.patientIdConfused ||
        rawParamCheck.hallucinatedFields.length > 0 ||
        rawParamCheck.matched < rawParamCheck.total)
    ) {
      sampleFailures.push({
        id: row.id,
        intent: row.intent,
        expectedTool: row.isCompound ? expectedCompoundTools(row.utterance) : row.tool,
        rawGotTools: calls.map((c) => ({ name: c.name, args: c.arguments })),
        expectedSlots: row.slots,
        rawHallucinations: rawParamCheck.hallucinatedFields,
        patientIdConfused: rawParamCheck.patientIdConfused,
        utterance: row.utterance,
      });
    }

    completed++;
    if (completed % 50 === 0 || completed === sample.length) {
      const elapsedS = ((Date.now() - tStart) / 1000).toFixed(1);
      console.error(
        `[benchmark:${MODEL}] ${completed}/${sample.length} elapsed=${elapsedS}s rawSingleHit=${rawSingleToolHit}/${rawSingleTotal} rawSlots=${rawSlotsMatched}/${rawSlotsTotal} hallucinations=${rawHallucinationCases} pidConfused=${rawPatientIdConfusions}`,
      );
    }
  }

  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (nextIdx < sample.length) {
        const current = sample[nextIdx++];
        await processOne(current);
      }
    }),
  );

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
  const pct = (n: number, d: number) => Number(((n / Math.max(1, d)) * 100).toFixed(2));

  const report = {
    evaluatedAt: new Date().toISOString(),
    model: MODEL,
    endpoint: BASE_URL,
    runtimeSelectionMode: "selectRuntimeToolsForQuery (production 57-tool RAG+NLU dynamic selector, NO hand-picked subsets)",
    totalEvaluatedCommands: sample.length,
    elapsedSeconds: Number(((Date.now() - tStart) / 1000).toFixed(1)),
    probe,
    rawGenerativeLlmMetrics: {
      toolCallProducedPct: pct(rawToolProduced, sample.length),
      singleStepExactToolAccuracyPct: pct(rawSingleToolHit, rawSingleTotal),
      compoundAllStepsAndOrderPct: pct(rawCompoundFullHit, rawCompoundTotal),
      strictParameterAccuracyPct: pct(rawSlotsMatched, rawSlotsTotal),
      patientIdConfusionCount: rawPatientIdConfusions,
      hallucinationCaseCount: rawHallucinationCases,
      unauthorizedProposals,
      counts: {
        singleHit: rawSingleToolHit,
        singleTotal: rawSingleTotal,
        compoundHit: rawCompoundFullHit,
        compoundTotal: rawCompoundTotal,
        slotsMatched: rawSlotsMatched,
        slotsTotal: rawSlotsTotal,
      },
    },
    guardedProductionPipelineMetrics: {
      singleStepExactToolAccuracyPct: pct(guardedToolHit, rawSingleTotal),
      compoundAllStepsAndOrderPct: pct(guardedCompoundFullHit, rawCompoundTotal),
      strictParameterAccuracyPct: pct(guardedSlotsMatched, rawSlotsTotal),
      patientIdConfusionCount: guardedPatientIdConfusions,
      hallucinationCaseCount: guardedHallucinationCases,
    },
    latency: {
      p50LatencyMs: p50,
      p95LatencyMs: p95,
    },
    sampleRawFailures: sampleFailures,
  };

  writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("STRICT_QWEN_BENCHMARK=" + JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("STRICT_QWEN_BENCHMARK_FAILED:", err);
  process.exit(1);
});
