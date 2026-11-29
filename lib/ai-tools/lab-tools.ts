/**
 * أدوات المعامل والتركيبات السنية (Lab AI Tools)
 */

import { listLabOrders, findUserByUsername } from "../db";
import type { LabOrder } from "../lab";
import type { AiToolContext, ToolExecutionResult, KpiCard, StructuredTable } from "./types";

/**
 * أداة جلب أوامر وحالات معمل الأسنان المعلقة وقيد الإنجاز
 */
export async function getLabCases(
  params: { status?: string; doctorId?: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "تعذر التحقق من أعمال المختبر: قاعدة البيانات غير متصلة." };
  }

  try {
    const role = context.role ?? context.userRole;
    const { userId, username } = context;
    if ((role !== "admin" && role !== "doctor" && role !== "reception") ||
        (context.role && context.userRole && context.role !== context.userRole) ||
        typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof username !== "string" || !username.trim()) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const user = await findUserByUsername(username).catch(() => null);
    if (!user || !user.isActive || user.id !== userId || user.role !== role) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const restricted = role === "doctor" && user.permissions?.canViewAllPatients !== true;
    const partyId = user.partyId;
    if (restricted && (typeof partyId !== "number" || !Number.isSafeInteger(partyId) || partyId <= 0)) {
      return { success: false, textSummary: "تعذر التحقق من نطاق الطبيب." };
    }
    const orders: LabOrder[] = await listLabOrders({
      status: params.status || "active",
      doctorId: params.doctorId,
      ...(restricted && typeof partyId === "number" ? { scopeDoctorPartyId: partyId } : {}),
      limit: 30,
    });

    // Operational summary only: never forward raw financial or clinical records
    // to the assistant, even for an admin. Detailed records stay in the lab UI.
    const desk = role === "reception";
    const statusMap: Record<string, string> = {
      needed: "مطلوبة 📝",
      sent: "أُرسلت للمعمل 🚚",
      in_progress: "قيد التصنيع ⚙️",
      received: "وصلت العيادة 📦",
      delivered: "رُكِّبت للمريض ✅",
      remake: "إعادة تصنيع 🔄",
      cancelled: "ملغية ❌",
    };

    const inProgressCount = orders.filter((o) => o.status === "in_progress" || o.status === "sent").length;
    const receivedCount = orders.filter((o) => o.status === "received").length;
    const neededCount = orders.filter((o) => o.status === "needed").length;

    const cards: KpiCard[] = [
      { title: "إجمالي أوامر المعمل", value: String(orders.length), tone: "info" },
      { title: "قيد التصنيع بالمعمل", value: String(inProgressCount), tone: inProgressCount > 0 ? "warn" : "calm" },
      { title: "وصلت وجاهزة للتركيب", value: String(receivedCount), tone: receivedCount > 0 ? "good" : "calm" },
      { title: "بانتظار الإرسال", value: String(neededCount), tone: neededCount > 0 ? "warn" : "calm" },
    ];

    if (orders.length === 0) {
      return {
        success: true,
        textSummary: `🦷 **أعمال وطلبات المعمل:**\nلا توجد أي طلبات معملية مفتوحة أو معلقة حالياً${
          role === "doctor" ? " في عيادتك" : " في المركز"
        }.`,
        cards,
        actions: [{ label: "طلب معمل جديد", href: "/lab", actionType: "navigate" }],
      };
    }

    const headers = desk ? ["المريض", "المعمل", "تاريخ التسليم", "الحالة"] : ["المريض", "العمل / التركيبة", "المعمل", "اللون (Shade)", "تاريخ التسليم", "الحالة"];
    const rows = orders.slice(0, 10).map((o) => desk ? [o.patientName, o.labName || "معمل المركز", o.dueDate || "—", statusMap[o.status] || o.status] : [
      o.patientName,
      o.serviceName || o.workType,
      o.labName || "معمل المركز",
      o.shade || "غير محدد",
      o.dueDate || "—",
      statusMap[o.status] || o.status,
    ]);

    const table: StructuredTable = {
      headers,
      rows,
      caption: `أوامر المعمل المفتوحة (${orders.length} طلب)`,
    };

    const itemsText = orders.slice(0, 6).map(
      (o, idx) => `${idx + 1}. **${o.patientName}** — ${desk ? "" : `${o.serviceName || o.workType} — `}(معمل: ${o.labName || "عام"})${
        !desk && o.shade ? ` [لون: ${o.shade}]` : ""
      } — تسليم: ${o.dueDate || "غير محدد"} [${statusMap[o.status] || o.status}]`,
    ).join("\n");

    const textSummary = `🦷 **تقرير أوامر معمل الأسنان والتركيبات:**
• إجمالي الطلبات المفتوحة: **${orders.length} طلب**
• قيد التصنيع والمتابعة: **${inProgressCount} حالة**
• وصلت للعيادة وجاهزة للتركيب: **${receivedCount} حالة**

${itemsText}${orders.length > 6 ? `\n... و (${orders.length - 6}) طلبات أخرى.` : ""}`;

    return {
      success: true,
      textSummary,
      cards,
      table,
      actions: [{ label: "شاشة المعمل الكاملة", href: "/lab", actionType: "navigate" }],
      data: orders.slice(0, 10).map((o) => ({
        patientName: o.patientName, labName: o.labName, dueDate: o.dueDate, status: o.status,
        ...(!desk ? { work: o.serviceName || o.workType, shade: o.shade } : {}),
      })),
    };
  } catch {
    return {
      success: false,
      textSummary: "تعذر جلب أوامر المعمل. أعد المحاولة لاحقًا.",
    };
  }
}
