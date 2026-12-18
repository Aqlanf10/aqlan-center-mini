import { describe, expect, it } from "vitest";
import {
  getDefaultPrivateAiConfig,
  resolvePrivateAiConfigFromMap,
  PRIVATE_AI_CONFIG_KEY,
} from "../lib/ai-private-config";
import {
  classifyGeneralConversationCategory,
  tryHandleGeneralConversation,
} from "../lib/agent/general-conversational-ai";
import {
  BUILTIN_CLINICAL_REFERENCES,
  searchClinicalReferenceLibrary,
  splitReferenceIntoPages,
} from "../lib/local-llm/clinical-rag";
import { tryExecuteSuperAgentTurn } from "../lib/agent/super-agent";
import type { AiToolContext } from "../lib/ai-tools/types";

const adminCtx: AiToolContext = {
  userId: 1,
  username: "owner",
  role: "admin",
  canViewAllPatients: true,
  canViewClinicFinance: true,
  canViewOwnCommissions: true,
  canManageInventory: true,
  todayISO: "2026-12-18",
  isDbConnected: false,
};

describe("AQLAN PRIVATE AI — Server-Enforced Privacy, Controls, General AI & Clinical RAG", () => {
  it("enforces owner default PRIVATE MODE flags strictly", () => {
    const def = getDefaultPrivateAiConfig();
    expect(def.aiAssistantEnabled).toBe(true);
    expect(def.privateAiEnabled).toBe(true);
    expect(def.externalAiEnabled).toBe(false);
    expect(def.externalAiFallback).toBe(false);
    expect(def.externalPatientDataSharing).toBe(false);
    expect(def.localMemoryEnabled).toBe(true);
    expect(def.supervisedLearningEnabled).toBe(true);
    expect(def.aiActionsEnabled).toBe(true);
    expect(def.requireConfirmationForWrites).toBe(true);
  });

  it("hard-locks externalPatientDataSharing=false and requireConfirmationForWrites=true even if DB JSON tampers", () => {
    const cfg = resolvePrivateAiConfigFromMap({
      [PRIVATE_AI_CONFIG_KEY]: JSON.stringify({
        externalAiEnabled: true,
        externalPatientDataSharing: true,
        requireConfirmationForWrites: false,
        aiActionsEnabled: false,
      }),
    });
    expect(cfg.externalAiEnabled).toBe(true);
    expect(cfg.externalPatientDataSharing).toBe(false);
    expect(cfg.requireConfirmationForWrites).toBe(true);
    expect(cfg.aiActionsEnabled).toBe(false);
  });

  it("routes general open-ended questions directly without forcing clinic tools, while keeping clinic ops separate", () => {
    expect(classifyGeneralConversationCategory("هل تعمل بدون إنترنت؟")).toBe("runtime_self_awareness");
    expect(classifyGeneralConversationCategory("اشرح لي الذكاء الاصطناعي")).toBe("education_and_research");
    expect(classifyGeneralConversationCategory("اكتب لي رسالة إلى موظف")).toBe("writing_and_translation");
    expect(classifyGeneralConversationCategory("اقترح خطة لتطوير المركز")).toBe("management_and_strategy");
    expect(classifyGeneralConversationCategory("افتح ملف المريض رقم 7005 وشوف كم باقي عليه")).toBeNull();
    expect(classifyGeneralConversationCategory("كم دخل المركز اليوم؟")).toBeNull();
  });

  it("answers offline/internet status strictly from real server runtime truth with zero outbound requests", async () => {
    let outboundCalls = 0;
    const blockingFetch: typeof fetch = async () => {
      outboundCalls++;
      throw new Error("NO_NETWORK_ALLOWED");
    };

    const res = await tryHandleGeneralConversation({
      query: "هل تعمل بدون إنترنت؟",
      context: adminCtx,
      history: [{ role: "user", content: "هل تعمل بدون إنترنت؟" }],
      privateConfig: getDefaultPrivateAiConfig(),
      env: { LOCAL_LLM_ENABLED: "false" },
      fetchImpl: blockingFetch,
    });

    expect(outboundCalls).toBe(0);
    expect(res).not.toBeNull();
    expect(res!.intent).toBe("general_runtime_truth");
    expect(res!.answer).toContain("PRIVATE MODE");
    expect(res!.answer).toContain("EXTERNAL_AI_ENABLED=false");
    expect(res!.answer).toContain("لا يستخدم المساعد أي مزوّد ذكاء خارجي");

    // التحقق الصريح من التفرقة عند الاستضافة على Railway: لا يستخدم مزودًا خارجيًا، لكن الوصول للبرنامج يحتاج إنترنت
    const railwayRes = await tryHandleGeneralConversation({
      query: "هل تعمل بدون إنترنت؟",
      context: adminCtx,
      history: [{ role: "user", content: "هل تعمل بدون إنترنت؟" }],
      privateConfig: getDefaultPrivateAiConfig(),
      env: { LOCAL_LLM_ENABLED: "false", RAILWAY_PROJECT_ID: "proj_test" },
      fetchImpl: blockingFetch,
    });
    expect(outboundCalls).toBe(0);
    expect(railwayRes!.answer).toContain("Railway");
    expect(railwayRes!.answer).toContain("ما زال يحتاج اتصال إنترنت");
    expect(railwayRes!.answer).toContain("دون استخدام أي مزوّد ذكاء خارجي");
  });

  it("uses connected Private Local LLM for free-form general conversation without forcing any tool call", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "qwen2.5-7b-instruct-q4_k_m" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          model: "qwen2.5-7b-instruct-q4_k_m",
          choices: [
            {
              message: {
                content:
                  "الذكاء الاصطناعي هو فرع من علوم الحاسوب يمكّن الأنظمة من التعلم والاستنتاج والمساعدة في حل المشكلات.",
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const res = await tryHandleGeneralConversation({
      query: "اشرح لي الذكاء الاصطناعي باختصار",
      context: adminCtx,
      history: [{ role: "user", content: "اشرح لي الذكاء الاصطناعي باختصار" }],
      privateConfig: getDefaultPrivateAiConfig(),
      env: {
        LOCAL_LLM_ENABLED: "true",
        LOCAL_LLM_RUNTIME: "llamacpp",
        LOCAL_LLM_BASE_URL: "http://127.0.0.1:8088",
        LOCAL_LLM_MODEL: "qwen2.5-7b-instruct-q4_k_m",
      },
      fetchImpl: mockFetch,
    });

    expect(res).not.toBeNull();
    expect(res!.sourceOrigin).toBe("private_local_llm");
    expect(res!.toolsUsed).toEqual([]);
    expect(res!.answer).toContain("الذكاء الاصطناعي");
  });

  it("retrieves page-numbered citations from Local Clinical Reference RAG and splits ---PAGE N--- markers", async () => {
    const pages = splitReferenceIntoPages(
      "---PAGE 14---\nفي تحليل Steiner زاوية ANB المرجعية 2 درجة.\n---PAGE 15---\nمثلث Tweed يربط FMA وFMIA وIMPA.",
    );
    expect(pages).toHaveLength(2);
    expect(pages[0].pageNumber).toBe(14);
    expect(pages[1].pageNumber).toBe(15);

    const hits = await searchClinicalReferenceLibrary(
      "ما هي قيم تحليل Steiner وزاوية SNA وANB؟",
      2,
      BUILTIN_CLINICAL_REFERENCES,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].pageNumber).toBe(1);
    expect(hits[0].citationLabel).toContain("صفحة 1");
  });

  it("enforces AI_ACTIONS_ENABLED=false and SUPERVISED_LEARNING_ENABLED=false on server", async () => {
    const noActionsCfg = { ...getDefaultPrivateAiConfig(), aiActionsEnabled: false };
    const blockedAction = await tryExecuteSuperAgentTurn({
      query: "كم دخل المركز اليوم؟",
      context: adminCtx,
      history: [],
      privateConfig: noActionsCfg,
    });
    expect(blockedAction?.intent).toBe("ai_actions_disabled");
    expect(blockedAction?.toolsUsed).toEqual([]);

    const noLearnCfg = { ...getDefaultPrivateAiConfig(), supervisedLearningEnabled: false };
    const blockedLearn = await tryExecuteSuperAgentTurn({
      query: "لما أقول لك الشدات أقصد جلسات متابعة التقويم",
      context: adminCtx,
      history: [],
      privateConfig: noLearnCfg,
    });
    expect(blockedLearn?.intent).toBe("user_learning_disabled");
  });
});
