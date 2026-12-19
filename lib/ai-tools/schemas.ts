/**
 * مخططات الإدخال ومستويات المخاطرة لأدوات المساعد الذكي (Tool Schemas & Risk Levels 1–4)
 *
 * يُستخدم في:
 * 1. تزويد النموذج اللغوي المحلي (Ollama / llama.cpp) بقائمة الأدوات المسموح بها فقط للمستخدم الحالي
 *    (`getAuthorizedLocalToolSchemas`) — فلا يرى النموذج أبدًا أدوات غير مصرح بها.
 * 2. توثيق Risk Level (المستويات الأربعة) وسياسة التأكيد والمعاملات المطلوبة لكل أداة.
 */

import type { LocalLlmToolSchema } from "../local-llm/client";
import { predictLocalIntent } from "../local-llm/nlu-classifier";
import { normalizeArabic } from "../agent/arabic-normalizer";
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
    description: "فتح وملخص بطاقة مريض محدد (البيانات، التنبيه الطبي، آخر علاج، المواعيد). استخدم patientNumber لرقم الملف (مثل 7005 أو P-07000) ولا تضعه أبداً في patientId.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientNumber: { type: "string", description: "رقم ملف المريض الظاهر (مثل 7005 أو P-07000 أو A-01200)" },
        patientName: { type: "string", description: "اسم المريض" },
        patientId: { type: "number", description: "المعرّف الداخلي للقاعدة فقط إذا كان معروفاً مسبقاً من الجلسة" },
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
    description: "عرض كشف حساب المريض والمبالغ المدفوعة والمتبقية مفصولة حسب العملة. استخدم patientNumber لرقم الملف.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientNumber: { type: "string", description: "رقم ملف المريض الظاهر (مثل 7005 أو P-07000)" },
        patientName: { type: "string", description: "اسم المريض" },
        patientId: { type: "number", description: "المعرّف الداخلي للقاعدة فقط إذا كان معروفاً من الجلسة" },
      },
    },
  },
  get_patient_documents_list: {
    name: "get_patient_documents_list",
    description: "عرض قائمة صور وأشعة ومستندات المريض حسب صلاحية الأشعة. استخدم patientNumber لرقم الملف.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        patientNumber: { type: "string", description: "رقم ملف المريض الظاهر" },
        patientName: { type: "string", description: "اسم المريض" },
        patientId: { type: "number", description: "المعرّف الداخلي للقاعدة فقط إذا كان معروفاً من الجلسة" },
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
  get_internal_messages_summary: {
    name: "get_internal_messages_summary",
    description: "عرض الرسائل الواردة غير المقروءة والرسائل العاجلة من المرضى ومحادثات الطاقم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        focus: { type: "string", enum: ["all", "urgent", "staff", "patients"], description: "نوع الرسائل المطلوب" },
      },
    },
  },
  get_staff_tasks_summary: {
    name: "get_staff_tasks_summary",
    description: "عرض مهام الموظفين والطاقم المفتوحة أو المتأخرة أو الخاصة بالمستخدم.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["planned", "in_progress", "blocked", "completed", "cancelled"], description: "حالة المهمة" },
        priority: { type: "string", enum: ["low", "normal", "high", "urgent"], description: "أولوية المهمة" },
        overdueOnly: { type: "boolean", description: "المهام المتأخرة فقط" },
        scope: { type: "string", enum: ["mine", "team"], description: "مهامي أو مهام الفريق" },
      },
    },
  },
  create_staff_task: {
    name: "create_staff_task",
    description: "إنشاء مهمة جديدة للطاقم أو مهمة خاصة (يتطلب تأكيداً بشرياً موقّعاً).",
    level: 3,
    riskLabel: "confirmation_required",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "عنوان المهمة" },
        description: { type: "string", description: "وصف وتفاصيل المهمة" },
        priority: { type: "string", enum: ["low", "normal", "high", "urgent"], description: "أولوية المهمة" },
        isPrivate: { type: "boolean", description: "هل المهمة خاصة بصاحبها فقط" },
        assigneeName: { type: "string", description: "اسم الموظف المكلّف (للمدير والاستقبال فقط)" },
        plannedFor: { type: "string", description: "تاريخ التخطيط YYYY-MM-DD" },
      },
      required: ["title"],
    },
  },
  get_booking_requests_summary: {
    name: "get_booking_requests_summary",
    description: "عرض طلبات الحجز الإلكتروني الواردة من الموقع أو البوابة (للإدارة والاستقبال).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["new", "confirmed", "rejected"], description: "حالة الطلبات" },
      },
    },
  },
  get_appointment_waiting_list: {
    name: "get_appointment_waiting_list",
    description: "عرض قائمة انتظار المواعيد الشاغرة والحالات العاجلة التي تنتظر دوراً.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        urgency: { type: "string", enum: ["urgent", "soon", "normal"], description: "درجة الإلحاح" },
      },
    },
  },
  get_family_account_summary: {
    name: "get_family_account_summary",
    description: "عرض سجل عائلة مريض أو البحث عن عائلة والأفراد والضامن والأرصدة لكل عملة.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        familyName: { type: "string", description: "اسم العائلة" },
        patientNumber: { type: "string", description: "رقم ملف المريض" },
        patientName: { type: "string", description: "اسم المريض" },
      },
    },
  },
  get_clinical_referrals_summary: {
    name: "get_clinical_referrals_summary",
    description: "عرض الإحالات السريرية الواردة والمرسلة والعائدة ومواعيد اليوم في عملي السريري.",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        focus: { type: "string", enum: ["all", "incoming", "sent", "returned", "today"], description: "نطاق عرض الإحالات السريرية" },
      },
    },
  },
  get_expenses_breakdown: {
    name: "get_expenses_breakdown",
    description: "تحليل مصروفات المركز وسندات الصرف مفصولة حسب العملة والتصنيف (لصلاحية المالية).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {
        period: { type: "string", enum: ["today", "week", "month", "year"], description: "الفترة الزمنية" },
      },
    },
  },
  get_system_backup_readiness: {
    name: "get_system_backup_readiness",
    description: "فحص حالة النسخ الاحتياطي وجاهزية التخزين الدائم والنظام (للمدير فقط).",
    level: 1,
    riskLabel: "read_navigate",
    parameters: {
      type: "object",
      properties: {},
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

const INTENT_TO_PRIMARY_TOOL: Record<string, string[]> = {
  patient_open_summary: ["get_patient_summary", "search_patient"],
  patient_search: ["search_patient", "get_patient_summary"],
  patient_latest: ["get_latest_patient", "search_patient"],
  patient_create: ["create_patient", "draft_patient_intake_form"],
  patient_statement: ["get_patient_statement_details", "prepare_payment_collection"],
  patient_documents: ["get_patient_documents_list"],
  patient_medical_report: ["draft_medical_report_form", "get_patient_summary"],
  patient_medical_alert: ["add_patient_medical_alert"],
  patient_lapsed: ["get_lapsed_patients"],
  queue_waiting: ["get_waiting_queue"],
  queue_call_next: ["call_next_waiting_patient", "get_waiting_queue"],
  visit_walkout: ["prepare_visit_walkout"],
  appointments_list: ["get_today_appointments"],
  appointments_available: ["find_available_slots", "get_today_appointments"],
  appointment_book: ["book_appointment", "find_available_slots"],
  appointment_reschedule: ["reschedule_appointment", "find_available_slots"],
  appointments_missed: ["get_missed_appointments"],
  appointments_reminders: ["prepare_tomorrow_reminders", "generate_whatsapp_reminder"],
  ortho_patient_status: ["get_patient_ortho_status", "get_ortho_followups"],
  ortho_analysis_report: ["get_ortho_analysis_report", "get_cephalometric_summary"],
  ortho_followups_due: ["get_ortho_followups"],
  finance_overview: ["get_finance_overview", "get_today_collections"],
  finance_cash_drawer: ["get_cash_drawer_status", "get_finance_overview"],
  finance_commissions: ["get_doctor_commission"],
  finance_debtors: ["get_top_debtors", "get_patient_receivables"],
  finance_payment_redirect: ["prepare_payment_collection", "get_patient_statement_details"],
  finance_invoice_draft: ["prepare_invoice_draft"],
  finance_similar_ops: ["review_similar_financial_ops"],
  lab_status: ["get_lab_followup_status", "get_lab_cases"],
  lab_order_create: ["create_lab_order", "draft_lab_order_form"],
  inventory_status: ["get_inventory_analytics", "get_inventory_summary"],
  inventory_movement: ["record_inventory_movement", "get_inventory_analytics"],
  hr_staff_attendance: ["get_hr_staff_summary"],
  admin_audit_users: ["get_audit_log_summary"],
  executive_analytics: ["get_executive_briefing", "get_clinic_statistics"],
  app_navigate_control: ["navigate_app_screen"],
  clinical_prescription_postop: ["recommend_prescription", "generate_post_op_care", "draft_consent_form", "draft_treatment_plan_form"],
  compound_multistep: ["get_patient_summary", "get_patient_statement_details", "get_patient_ortho_status", "find_available_slots", "book_appointment", "generate_whatsapp_reminder"],
  messages_inbox: ["get_internal_messages_summary"],
  staff_tasks_status: ["get_staff_tasks_summary"],
  staff_task_create: ["create_staff_task"],
  booking_requests_list: ["get_booking_requests_summary"],
  waiting_list_status: ["get_appointment_waiting_list"],
  family_account_summary: ["get_family_account_summary"],
  clinical_referrals_list: ["get_clinical_referrals_summary"],
  expenses_breakdown: ["get_expenses_breakdown"],
  system_backup_readiness: ["get_system_backup_readiness"],
};

/**
 * الآلية الإنتاجية الموحدة لاختيار أفضل مخططات الأدوات المصرح بها للطلب الفعلي (دون أي قوائم يدوية مسبقة لكل سؤال).
 * تُستخدم بشكل متطابق في `tryExecuteSuperAgentTurn` وفي معيار تقييم النموذج التوليدي `benchmark_qwen_live.ts`.
 */
export function selectRuntimeToolsForQuery(
  userQuery: string,
  context: AiToolContext,
  maxTools = 10,
): LocalLlmToolSchema[] {
  const authorized = getAuthorizedLocalToolSchemas(context);
  if (authorized.length <= maxTools) return authorized;

  const byName = new Map(authorized.map((t) => [t.function.name, t]));
  const scores = new Map<string, number>();
  const bump = (toolName: string, delta: number) => {
    if (!byName.has(toolName)) return;
    scores.set(toolName, (scores.get(toolName) ?? 0) + delta);
  };

  // 1) تصنيف النموذج المحلي المدمج top-5 لتغطية الطلبات المفردة والمركبة
  const nlu = predictLocalIntent(userQuery, undefined, 5);
  if (nlu) {
    nlu.topK.forEach((cand, idx) => {
      const weight = Math.max(2, 12 - idx * 2) * (0.5 + cand.confidence);
      for (const toolName of INTENT_TO_PRIMARY_TOOL[cand.intent] ?? []) {
        bump(toolName, weight);
      }
    });
  }

  // 2) مطابقة دلالية خفيفة على وصف وأسماء الأدوات (لتغطية الجمل المركّبة متعددة المجالات)
  const normQ = normalizeArabic(userQuery);
  const queryWords = normQ.split(/\s+/).filter((w) => w.length >= 3);
  for (const schema of authorized) {
    const hay = normalizeArabic(`${schema.function.name.replace(/_/g, " ")} ${schema.function.description}`);
    let hits = 0;
    for (const w of queryWords) {
      if (hay.includes(w)) hits++;
    }
    if (hits > 0) bump(schema.function.name, hits * 1.5);
  }

  // 3) ترتيب تنازلي وإرجاع أعلى `maxTools` أداة مصرح بها فقط
  return [...authorized]
    .sort((a, b) => (scores.get(b.function.name) ?? 0) - (scores.get(a.function.name) ?? 0))
    .slice(0, maxTools);
}
