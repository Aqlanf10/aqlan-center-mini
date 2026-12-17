#!/usr/bin/env tsx
/**
 * اختبار حقيقي ومباشر للنموذج اللغوي التوليدي المحلي Qwen2.5 (GGUF Q4_K_M عبر llama.cpp server)
 *
 * يختبر اتصال عميل التطبيق الحقيقي `probeLocalLlm` و`callLocalLlmWithTools` بخادم
 * `llama-server.exe` المحلي على `http://127.0.0.1:8088/v1` (المخزّن على القرص D دون استنزاف C).
 * يقيس:
 * - الجاهزية وزمن الفحص
 * - استدعاء الأدوات الفعلي (Native tool_calls أو JSON منظم) باللغة العربية واللهجة اليمنية
 * - التخطيط للمهام المركبة
 * - التزام قائمة الأدوات المسموحة حسب الدور (عدم إتاحة أدوات مالية محظورة للاستقبال)
 * - زمن الاستجابة الفعلي (p50 / p95 ms)
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { probeLocalLlm, callLocalLlmWithTools } from "../../lib/local-llm/client";
import { getAuthorizedLocalToolSchemas } from "../../lib/ai-tools/schemas";
import type { AiToolContext } from "../../lib/ai-tools/types";

const BASE_URL = process.env.LOCAL_LLM_BASE_URL || "http://127.0.0.1:8088/v1";
const MODEL = process.env.LOCAL_LLM_MODEL || "qwen2.5-0.5b-instruct-q4_k_m";
const OUT_FILE = join(process.cwd(), "ml", "local-llm", "qwen_live_benchmark_report.json");

const ENV = {
  LOCAL_LLM_ENABLED: "true",
  LOCAL_LLM_RUNTIME: "llamacpp",
  LOCAL_LLM_BASE_URL: BASE_URL,
  LOCAL_LLM_MODEL: MODEL,
  LOCAL_LLM_TIMEOUT_MS: "45000",
};

const adminCtx: AiToolContext = {
  userId: 1,
  username: "owner_admin",
  role: "admin",
  canViewAllPatients: true,
  canViewClinicFinance: true,
  canViewOwnCommissions: true,
  canManageInventory: true,
  todayISO: "2026-12-18",
  isDbConnected: false,
};

const receptionCtx: AiToolContext = {
  userId: 2,
  username: "front_reception",
  role: "reception",
  canViewAllPatients: true,
  canViewClinicFinance: false,
  canViewOwnCommissions: false,
  canManageInventory: true,
  todayISO: "2026-12-18",
  isDbConnected: false,
};

// نختصر مخطط الأدوات الممرَّر إلى أعلى 10 أدوات ذات صلة بكل فئة كما يفعل RAG لتقليل الرموز وزمن المعالجة على CPU
function pickRelevantTools(ctx: AiToolContext, names: string[]) {
  const all = getAuthorizedLocalToolSchemas(ctx);
  const set = new Set(names);
  return all.filter((t) => set.has(t.function.name));
}

const CASES = [
  {
    id: "qwen_1_patient_open",
    role: "admin" as const,
    query: "افتح ملف المريض رقم 7005",
    allowedSubset: ["get_patient_summary", "search_patient", "get_patient_statement_details", "get_waiting_queue", "book_appointment"],
    expectedTools: ["get_patient_summary", "search_patient"],
  },
  {
    id: "qwen_2_finance_today",
    role: "admin" as const,
    query: "كم دخل المركز اليوم والمصروفات؟",
    allowedSubset: ["get_finance_overview", "get_cash_drawer_status", "get_top_debtors", "get_waiting_queue"],
    expectedTools: ["get_finance_overview", "get_cash_drawer_status"],
  },
  {
    id: "qwen_3_ortho_steiner",
    role: "admin" as const,
    query: "اعرض تحليل Steiner السيفالومتري للمريض 7005",
    allowedSubset: ["get_ortho_analysis_report", "get_patient_ortho_status", "get_cephalometric_summary", "get_patient_summary"],
    expectedTools: ["get_ortho_analysis_report", "get_cephalometric_summary"],
  },
  {
    id: "qwen_4_waiting_yemeni",
    role: "reception" as const,
    query: "كم مريض معنا بالانتظار ومن المريض التالي؟",
    allowedSubset: ["get_waiting_queue", "call_next_waiting_patient", "get_today_appointments", "search_patient"],
    expectedTools: ["get_waiting_queue"],
  },
  {
    id: "qwen_5_inventory_low",
    role: "admin" as const,
    query: "ايش المواد الناقصة بالمستودع وكم معنا براكت تقويم؟",
    allowedSubset: ["get_inventory_analytics", "record_inventory_movement", "get_lab_followup_status", "get_waiting_queue"],
    expectedTools: ["get_inventory_analytics"],
  },
  {
    id: "qwen_6_lab_delayed",
    role: "admin" as const,
    query: "اعرض حالات المعمل المتأخرة عن موعد التسليم",
    allowedSubset: ["get_lab_followup_status", "create_lab_order", "get_inventory_analytics", "get_waiting_queue"],
    expectedTools: ["get_lab_followup_status"],
  },
  {
    id: "qwen_7_slots_available",
    role: "reception" as const,
    query: "شوف لي أقرب موعد فاضي بكرة",
    allowedSubset: ["find_available_slots", "book_appointment", "get_today_appointments", "reschedule_appointment"],
    expectedTools: ["find_available_slots", "get_today_appointments"],
  },
  {
    id: "qwen_8_compound_plan",
    role: "admin" as const,
    query: "افتح ملف المريض 7005 وشوف كم باقي عليه ومتى آخر شدة تقويم",
    allowedSubset: ["get_patient_summary", "get_patient_statement_details", "get_patient_ortho_status", "book_appointment"],
    expectedTools: ["get_patient_summary", "get_patient_statement_details", "get_patient_ortho_status"],
    isCompound: true,
  },
];

async function main() {
  const probe = await probeLocalLlm({ env: ENV });
  if (!probe.available) {
    throw new Error(`Local llama-server not reachable at ${BASE_URL}: ${probe.reason}`);
  }

  const results = [];
  const latencies: number[] = [];
  let toolCallProduced = 0;
  let expectedToolMatched = 0;
  let unauthorizedProposals = 0;

  for (const c of CASES) {
    const ctx = c.role === "admin" ? adminCtx : receptionCtx;
    const tools = pickRelevantTools(ctx, c.allowedSubset);
    const allowedNames = new Set(tools.map((t) => t.function.name));

    const res = await callLocalLlmWithTools({
      env: ENV,
      tools,
      messages: [
        {
          role: "system",
          content:
            "أنت مساعد ذكي لمركز د. عقلان لطب وتقويم الأسنان (اليوم 2026-12-18). " +
            "استدعِ الأداة المناسبة من قائمة الأدوات المتاحة فقط، أو أرجع JSON بصيغة {\"tool_calls\":[{\"tool\":\"...\",\"arguments\":{}}]}.",
        },
        { role: "user", content: c.query },
      ],
    });

    latencies.push(res.latencyMs);
    const calledNames = res.toolCalls.map((t) => t.name);
    if (calledNames.length > 0) toolCallProduced++;
    const matched = calledNames.some((n) => c.expectedTools.includes(n));
    if (matched) expectedToolMatched++;
    const bad = calledNames.filter((n) => !allowedNames.has(n));
    unauthorizedProposals += bad.length;

    results.push({
      id: c.id,
      role: c.role,
      query: c.query,
      ok: res.ok,
      latencyMs: res.latencyMs,
      proposedTools: res.toolCalls,
      matchedExpected: matched,
      unauthorizedProposed: bad,
      rawContentPreview: res.content.slice(0, 160),
      error: res.error,
    });
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;

  const report = {
    evaluatedAt: new Date().toISOString(),
    runtime: "llama.cpp (llama-server.exe on CPU AVX2, stored on D:\\aqlan-local-llm)",
    model: "Qwen/Qwen2.5-0.5B-Instruct-GGUF (qwen2.5-0.5b-instruct-q4_k_m.gguf, 468.6 MB, Apache-2.0)",
    endpoint: BASE_URL,
    probe,
    summary: {
      totalCases: CASES.length,
      toolCallProduced,
      toolCallProducedPct: Number(((toolCallProduced / CASES.length) * 100).toFixed(1)),
      expectedToolMatched,
      expectedToolMatchedPct: Number(((expectedToolMatched / CASES.length) * 100).toFixed(1)),
      unauthorizedProposals,
      p50LatencyMs: p50,
      p95LatencyMs: p95,
    },
    results,
  };

  writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("QWEN_LIVE_BENCHMARK=" + JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("QWEN_LIVE_BENCHMARK_FAILED:", err);
  process.exit(1);
});
