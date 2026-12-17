/**
 * مخططات الإدخال ومستويات المخاطرة لأدوات المساعد الذكي (Tool Schemas & Risk Levels 1–4)
 *
 * يُستخدم في:
 * 1. تزويد النموذج اللغوي المحلي (Ollama / llama.cpp) بقائمة الأدوات المسموح بها فقط للمستخدم الحالي
 *    (`getAuthorizedLocalToolSchemas`) — فلا يرى النموذج أبدًا أدوات غير مصرح بها.
 * 2. توثيق Risk Level (المستويات الأربعة) وسياسة التأكيد والمعاملات المطلوبة لكل أداة.
 */

import type { LocalLlmToolSchema } from "../local-llm/client";
import { AI_TOOL_POLICIES, authorizeToolPolicy } from "./policy";
import { isContainedAssistantTool } from "./contained-tools";
import type { AiToolContext } from "./types";

export type AssistantExecutionLevel = 1 | 2 | 3 | 4;

export interface ToolMetadataSpec {
  name: string;
  description: string;
  level: AssistantExecutionLevel;
  riskLabel: "read_navigate" | "draft_only" | "confirmation_required" | "restricted_sensitive";
  parameters: LocalLlmToolSchema["function"]["parameters"];
}

export const AI_TOOL_SCHEMAS: Record<string, ToolMetadataSpec> = {
  search_patient: {
    name: "search_patient",
    description: "البحث عن مريض بالاسم أو الهاتف أو رقم الملف ضمن صلاحية المستخدم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "الاسم أو رقم الملف أو الهاتف" } },
      required: ["query"],
    },
  },
  get_patient_summary: {
    name: "get_patient_summary",
    description: "فتح وملخص بطاقة مريض محدد (البيانات، التنبيه الطبي، آخر علاج، المواعيد).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم أو رقم المريض" },
      },
    },
  },
  get_latest_patient: {
    name: "get_latest_patient",
    description: "عرض أحدث المرضى المسجلين في المركز.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { limit: { type: "number", description: "عدد النتائج (1-10)" } },
    },
  },
  get_patient_statement_details: {
    name: "get_patient_statement_details",
    description: "عرض كشف حساب المريض والمبالغ المدفوعة والمتبقية مفصولة حسب العملة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم أو رقم المريض" },
      },
    },
  },
  get_patient_documents_list: {
    name: "get_patient_documents_list",
    description: "عرض قائمة صور وأشعة ومستندات المريض حسب صلاحية الأشعة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم أو رقم المريض" },
      },
    },
  },
  get_lapsed_patients: {
    name: "get_lapsed_patients",
    description: "قائمة المرضى الذين لم يراجعوا المركز منذ عدد محدد من الأشهر.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { months: { type: "number", description: "عدد الأشهر (الافتراضي 6)" } },
    },
  },
  get_waiting_queue: {
    name: "get_waiting_queue",
    description: "عرض صالة الانتظار اليوم: العدد، المريض التالي، المتأخرون، والذين لم يدخلوا للطبيب.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { focus: { type: "string", description: "نطاق العرض", enum: ["all", "next", "late", "not_seated"] } },
    },
  },
  call_next_waiting_patient: {
    name: "call_next_waiting_patient",
    description: "استدعاء المريض التالي من الانتظار إلى الكرسي (يتطلب تأكيداً صريحاً).",
    level: 3,
    riskLabel: "confirmation_required",
    parameters: {
      type: "object",
      properties: {
        visitId: { type: "number", description: "رقم الزيارة" },
        chair: { type: "number", description: "رقم الكرسي (1-8)" },
      },
    },
  },
  prepare_visit_walkout: {
    name: "prepare_visit_walkout",
    description: "تجهيز ملخص وإجراءات خروج المريض للطباعة والتسليم.",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: { patientId: { type: "number", description: "معرّف المريض" } },
    },
  },
  get_today_appointments: {
    name: "get_today_appointments",
    description: "عرض جدول المواعيد ليوم محدد أو غداً أو حالات التقويم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { date: { type: "string", description: "التاريخ بصيغة YYYY-MM-DD" } },
    },
  },
  find_available_slots: {
    name: "find_available_slots",
    description: "البحث عن أقرب موعد فاضي وفحص المواعيد المتعارضة وترتيب الجدول.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        date: { type: "string", description: "تاريخ البداية YYYY-MM-DD" },
        doctorName: { type: "string", description: "اسم الطبيب إن حُدد" },
        daysAhead: { type: "number", description: "عدد الأيام للفحص (1-7)" },
      },
    },
  },
  book_appointment: {
    name: "book_appointment",
    description: "حجز موعد جديد لمريض (يتطلب تأكيداً بشرياً موقّعاً قبل الحفظ).",
    level: 3,
    riskLabel: "confirmation_required",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم أو رقم المريض" },
        date: { type: "string", description: "التاريخ YYYY-MM-DD" },
        time: { type: "string", description: "الوقت HH:MM" },
        doctorName: { type: "string", description: "اسم الطبيب" },
      },
      required: ["date", "time"],
    },
  },
  reschedule_appointment: {
    name: "reschedule_appointment",
    description: "تجهيز مسودة تعديل موعد قائم وفحص التوافر دون كتابة مباشرة (الحفظ عبر المسار الرسمي للجدولة).",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: {
        appointmentId: { type: "number", description: "رقم الموعد" },
        patientId: { type: "number", description: "معرّف المريض" },
        date: { type: "string", description: "التاريخ الجديد YYYY-MM-DD" },
        time: { type: "string", description: "الوقت الجديد HH:MM" },
      },
      required: ["date"],
    },
  },
  get_missed_appointments: {
    name: "get_missed_appointments",
    description: "عرض قائمة المرضى المتغيبين عن مواعيدهم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: { type: "object", properties: {} },
  },
  prepare_tomorrow_reminders: {
    name: "prepare_tomorrow_reminders",
    description: "تجهيز مسودات رسائل تذكير واتساب لمرضى الغد دون إرسال تلقائي.",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: { date: { type: "string", description: "تاريخ المواعيد YYYY-MM-DD" } },
    },
  },
  get_patient_ortho_status: {
    name: "get_patient_ortho_status",
    description: "عرض حالة تقويم المريض: آخر شدة، عدد الجلسات، الأسلاك، والمتبقي من التقويم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم أو رقم المريض" },
      },
    },
  },
  get_ortho_analysis_report: {
    name: "get_ortho_analysis_report",
    description: "استعراض تحليلات التقويم المحفوظة (Steiner, Tweed, Bolton, Ashley Howe, Pont, Nance) وعرض الحالة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        analysisType: { type: "string", description: "اسم التحليل المطلوب" },
      },
    },
  },
  get_ortho_followups: {
    name: "get_ortho_followups",
    description: "قائمة مرضى التقويم المتأخرين عن الشدّات والحالات التي تحتاج متابعة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: { type: "object", properties: {} },
  },
  get_finance_overview: {
    name: "get_finance_overview",
    description: "إيرادات ومصروفات وصافي دخل المركز مفصولة بالعملات والمقارنة بالشهر الماضي.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        period: { type: "string", description: "الفترة", enum: ["today", "this_week", "this_month", "prev_month", "this_year"] },
        comparePrevious: { type: "boolean", description: "مقارنة بالشهر الماضي" },
      },
    },
  },
  get_cash_drawer_status: {
    name: "get_cash_drawer_status",
    description: "حركة الصندوق والوردية المفتوحة مفصولة بالعملات.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: { type: "object", properties: {} },
  },
  get_top_debtors: {
    name: "get_top_debtors",
    description: "عرض أعلى المديونيات على المرضى مفصولة بالعملة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { limit: { type: "number", description: "عدد النتائج (الافتراضي 10)" } },
    },
  },
  review_similar_financial_ops: {
    name: "review_similar_financial_ops",
    description: "مراجعة العمليات والسندات المالية المتشابهة أو المكررة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { date: { type: "string", description: "التاريخ YYYY-MM-DD" } },
    },
  },
  prepare_invoice_draft: {
    name: "prepare_invoice_draft",
    description: "تجهيز مسودة فاتورة بالخدمات المسجلة للمريض دون حفظ نهائي.",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        serviceQuery: { type: "string", description: "اسم الخدمة" },
      },
    },
  },
  prepare_payment_collection: {
    name: "prepare_payment_collection",
    description: "توجيه آمن إلى شاشة التحصيل المعتمدة (/finance) مع عرض البيانات المسموح بها (بدون تسجيل دفع تلقائي).",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        amount: { type: "number", description: "المبلغ المقترح" },
      },
    },
  },
  get_lab_followup_status: {
    name: "get_lab_followup_status",
    description: "أشغال المعمل، الحالات المتأخرة، المستلمة غير المركّبة، وكشف حساب المعمل.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { focus: { type: "string", description: "التركيز", enum: ["all", "delayed", "received_not_installed", "balance"] } },
    },
  },
  get_inventory_analytics: {
    name: "get_inventory_analytics",
    description: "النواقص، المواد القريبة من الانتهاء، رصيد صنف محدد، حركة المخزون، وتجهيز طلب شراء.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        itemQuery: { type: "string", description: "اسم المادة (مثل براكت تقويم)" },
        focus: { type: "string", description: "التركيز", enum: ["all", "low", "expiring", "movements", "purchase_draft"] },
      },
    },
  },
  get_hr_staff_summary: {
    name: "get_hr_staff_summary",
    description: "قائمة الموظفين وحضور اليوم والغياب وتقرير المستحقات (للمدير فقط).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { focus: { type: "string", description: "التركيز", enum: ["all", "staff", "attendance", "payroll"] } },
    },
  },
  get_audit_log_summary: {
    name: "get_audit_log_summary",
    description: "سجل التدقيق، من نفذ العملية، وقائمة المستخدمين وصلاحيات الاستقبال (للمدير فقط).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { focus: { type: "string", description: "التركيز", enum: ["audit", "users", "reception_permissions"] } },
    },
  },
  get_executive_briefing: {
    name: "get_executive_briefing",
    description: "ملخص أعمال المركز اليوم/الأسبوع، أسباب التغير، الإنتاجية، الغياب، والتوصيات المفصولة عن الحقائق.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { period: { type: "string", description: "الفترة", enum: ["today", "this_week", "this_month"] } },
    },
  },
  navigate_app_screen: {
    name: "navigate_app_screen",
    description: "فتح أي شاشة أو تبويب أو طباعة PDF أو تصدير Excel مصرح بها للمستخدم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "اسم الشاشة أو التبويب أو التصدير المطلوب" } },
      required: ["query"],
    },
  },
  create_patient: {
    name: "create_patient",
    description: "تسجيل مريض جديد (يتطلب تأكيداً بشرياً موقّعاً).",
    level: 3,
    riskLabel: "confirmation_required",
    parameters: {
      type: "object",
      properties: {
        fullName: { type: "string", description: "الاسم الكامل للمريض" },
        phone: { type: "string", description: "رقم الهاتف" },
      },
      required: ["fullName"],
    },
  },
  create_lab_order: {
    name: "create_lab_order",
    description: "إنشاء طلب معمل تركيبات جديد (يتطلب تأكيداً بشرياً موقّعاً).",
    level: 3,
    riskLabel: "confirmation_required",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        serviceName: { type: "string", description: "نوع التركيبة" },
        shade: { type: "string", description: "لون VITA" },
      },
    },
  },
  generate_whatsapp_reminder: {
    name: "generate_whatsapp_reminder",
    description: "تجهيز مسودة رسالة تذكير واتساب ورابط إرسال للمريض دون إرسال تلقائي.",
    level: 2,
    riskLabel: "draft_only",
    parameters: {
      type: "object",
      properties: {
        patientId: { type: "number", description: "معرّف المريض" },
        patientName: { type: "string", description: "اسم المريض" },
      },
    },
  },
};

/**
 * يبني قائمة مخططات الأدوات المصرح بها فقط للمستخدم الحالي لتمريرها للنموذج المحلي.
 * لا يرى النموذج أبدًا الأدوات المحظورة على دور المستخدم أو الأدوات المحتواة (`record_patient_payment`).
 */
export function getAuthorizedLocalToolSchemas(context: AiToolContext): LocalLlmToolSchema[] {
  const schemas: LocalLlmToolSchema[] = [];
  for (const [name, spec] of Object.entries(AI_TOOL_SCHEMAS)) {
    if (isContainedAssistantTool(name)) continue;
    const policy = AI_TOOL_POLICIES[name];
    if (!policy) continue;
    const decision = authorizeToolPolicy(policy, context);
    if (!decision.allowed) continue;
    schemas.push({
      type: "function",
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    });
  }
  return schemas;
}
