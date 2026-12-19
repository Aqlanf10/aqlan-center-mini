/**
 * مُسجِّل الوحدات القابلة للتوسع في المساعد الذكي (Extensible AI Module Pack Registrar)
 *
 * عند تطوير أي وحدة جديدة في برنامج AQLAN Center Mini مستقبلاً (مثل وحدة التأمين،
 * الأشعة السحابية، أو إدارة الفروع)، يكفي تسجيل حزمة `AiModulePack` واحدة هنا ليتم:
 * 1. ربط سياسات الصلاحيات والمخاطرة تلقائياً داخل `AI_TOOL_POLICIES` و`AI_TOOL_ALIAS_TO_CANONICAL`.
 * 2. تسجيل مخططات الإدخال تلقائياً داخل `AI_TOOL_SCHEMAS` (لتظهر للنموذج التوليدي وفق الصلاحيات).
 * 3. تسجيل منفّذ الأداة تلقائياً داخل `AI_TOOL_DEFINITIONS` (ليمر دائماً عبر `executeAiTool` + BOLA + HMAC).
 * 4. إضافة شاشات الوحدة إلى قاعدة معرفة التنقل `APP_SCREENS_KNOWLEDGE` في RAG.
 *
 * الضمان الأمني: يُمنع تسجيل أي أداة تتجاوز سياسة التأكيد لأدوات `stateChanging` أو تعدّل أداة محتواة.
 */

import { AI_TOOL_ALIAS_TO_CANONICAL, AI_TOOL_POLICIES, type AiToolPolicy } from "./policy";
import { AI_TOOL_SCHEMAS, type ToolMetadataSpec } from "./schemas";
import { AI_TOOL_DEFINITIONS } from "./registry";
import type { AiToolDefinition } from "./types";
import { isContainedAssistantTool } from "./contained-tools";
import { getTotalRagScreenCount, registerRagScreen, type KnowledgeScreenEntry } from "../local-llm/rag";

export interface AiModuleToolRegistration {
  policy: AiToolPolicy;
  schema: ToolMetadataSpec;
  definition: AiToolDefinition;
}

export interface AiModulePack {
  moduleId: string;
  titleAr: string;
  version: string;
  screens?: KnowledgeScreenEntry[];
  tools: AiModuleToolRegistration[];
}

const registeredModules = new Map<string, { moduleId: string; titleAr: string; version: string; toolNames: string[]; screenCount: number }>();

export function registerAiModulePack(pack: AiModulePack): { registeredTools: string[]; registeredScreens: number } {
  if (!pack.moduleId || !/^[a-z0-9_-]{2,48}$/i.test(pack.moduleId)) {
    throw new Error(`معرّف حزمة الوحدة غير صالح: ${pack.moduleId}`);
  }
  const registeredTools: string[] = [];

  for (const item of pack.tools) {
    const name = item.policy.canonicalName;
    if (isContainedAssistantTool(name)) {
      throw new Error(`يُمنع إعادة تسجيل الأداة المحتواة أمنياً: ${name}`);
    }
    if (item.policy.access === "stateChanging" && !item.policy.requiresConfirmation) {
      throw new Error(`الأداة ${name} تغيّر الحالة ويجب أن تشترط requiresConfirmation: true`);
    }
    if (item.schema.name !== name || item.definition.name !== name) {
      throw new Error(`تعارض اسم الأداة بين السياسة والمخطط والتعريف: ${name}`);
    }

    AI_TOOL_POLICIES[name] = item.policy;
    AI_TOOL_ALIAS_TO_CANONICAL[name] = name;
    for (const alias of item.policy.aliases) {
      AI_TOOL_ALIAS_TO_CANONICAL[alias] = name;
      AI_TOOL_DEFINITIONS[alias] = item.definition;
    }
    AI_TOOL_SCHEMAS[name] = item.schema;
    AI_TOOL_DEFINITIONS[name] = item.definition;
    registeredTools.push(name);
  }

  let registeredScreens = 0;
  for (const screen of pack.screens ?? []) {
    if (registerRagScreen(screen)) {
      registeredScreens++;
    }
  }

  registeredModules.set(pack.moduleId, {
    moduleId: pack.moduleId,
    titleAr: pack.titleAr,
    version: pack.version,
    toolNames: registeredTools,
    screenCount: registeredScreens,
  });

  return { registeredTools, registeredScreens };
}

export function listRegisteredAiModules() {
  return [
    {
      moduleId: "core_clinic_suite",
      titleAr: "الوحدات الأساسية (المرضى، الاستقبال، المواعيد، التقويم، المالية، المعامل، المخزون، الموارد البشرية، التدقيق)",
      version: "2.0.0",
      toolNames: Object.keys(AI_TOOL_POLICIES),
      screenCount: getTotalRagScreenCount(),
    },
    ...registeredModules.values(),
  ];
}
