import {
  inventoryAlerts,
  listInventoryItems,
  listInventoryMovements,
  listLabOrders,
  partyBalances,
} from "../../db";
import { formatMoney } from "../../money";
import { clinicTodayFallbackISO, normalizeArabic } from "../../agent/arabic-normalizer";
import type { AiToolContext, ToolExecutionResult } from "../types";
import { doctorScopeId, effectiveRole } from "./helpers";

// ─── 6. المعامل ─────────────────────────────────────────────────────────────────

export async function getLabFollowupStatusTool(
  params: { focus?: "all" | "delayed" | "received_not_installed" | "balance" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const scopeId = doctorScopeId(context);
  const orders = await listLabOrders(scopeId ? { scopeDoctorPartyId: scopeId } : undefined).catch(() => []);

  const delayed = orders.filter((o) => o.dueDate && o.dueDate < todayISO && o.status !== "delivered" && o.status !== "cancelled");
  const receivedNotInstalled = orders.filter((o) => o.status === "received");
  const inProgress = orders.filter((o) => o.status === "sent" || o.status === "in_progress" || o.status === "remake");

  const lines = [
    `🔬 **تقرير معامل الأسنان والتركيبات:**`,
    `• **إجمالي الحالات النشطة بالمعمل:** ${inProgress.length}`,
    `• **حالات تجاوزت موعد التسليم (متأخرة):** ${delayed.length}`,
    `• **تركيبات مستلمة بالعيادة ولم تُركّب بعد (للمراجعة والتواصل):** ${receivedNotInstalled.length}`,
  ];

  let labBalances: Awaited<ReturnType<typeof partyBalances>> = [];
  if (context.canViewClinicFinance || effectiveRole(context) === "admin") {
    labBalances = (await partyBalances().catch(() => [])).filter((b) => b.kind === "lab");
    if (labBalances.length > 0) {
      const labBalSummary = labBalances
        .slice(0, 5)
        .map((b) => `${b.partyName}: ${formatMoney(b.dueMinor || 0, "YER")}`)
        .join(" | ");
      lines.push(`• **أرصدة المعامل المسجّلة:** ${labBalSummary}`);
    }
  }

  let tableHeaders = ["المريض", "المعمل", "العمل", "موعد التسليم", "الحالة"];
  let rows: (string | number | null)[][] = [];
  if (params.focus === "balance" && labBalances.length > 0) {
    tableHeaders = ["المعمل", "المستحق", "المدفوع", "الرصيد المتبقي"];
    rows = labBalances.slice(0, 15).map((b) => [
      b.partyName,
      formatMoney(b.owedMinor || 0, "YER"),
      formatMoney(b.paidMinor || 0, "YER"),
      formatMoney(b.dueMinor || 0, "YER"),
    ]);
  } else {
    const targetList =
      params.focus === "delayed"
        ? delayed
        : params.focus === "received_not_installed"
          ? receivedNotInstalled
          : [...delayed, ...inProgress, ...receivedNotInstalled];

    rows = targetList.slice(0, 15).map((o) => [
      o.patientName || `#${o.patientId}`,
      o.labName || "—",
      o.workType || "—",
      o.dueDate || "—",
      o.status,
    ]);
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "قيد التصنيع", value: String(inProgress.length), tone: "info" },
      { title: "تجاوزت موعد التسليم", value: String(delayed.length), tone: delayed.length > 0 ? "bad" : "good" },
      { title: "مستلمة ولم تُركّب", value: String(receivedNotInstalled.length), tone: receivedNotInstalled.length > 0 ? "warn" : "calm" },
    ],
    table: rows.length > 0 ? { headers: tableHeaders, rows } : null,
    actions: [
      { label: "لوحة معمل الأسنان", href: "/lab", actionType: "navigate" },
      ...(effectiveRole(context) === "admin" ? [{ label: "حسابات وتسوية المعامل", href: "/finance/lab-accounting", actionType: "navigate" as const }] : []),
    ],
    data: { inProgress: inProgress.length, delayed: delayed.length, receivedNotInstalled: receivedNotInstalled.length },
  };
}

// ─── 7. المخزون ─────────────────────────────────────────────────────────────────

export async function getInventoryAnalyticsTool(
  params: { itemQuery?: string; focus?: "low" | "expiring" | "movements" | "purchase_draft" | "all" },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة." };
  }
  const todayISO = context.todayISO || clinicTodayFallbackISO();
  const [items, alerts] = await Promise.all([
    listInventoryItems().catch(() => []),
    inventoryAlerts(todayISO).catch(() => ({ lowItems: [], expired: [], soon: [] })),
  ]);

  const active = items.filter((i) => i.isActive);
  const q = normalizeArabic(params.itemQuery || "");
  const matchedItems = q
    ? active.filter((i) => normalizeArabic(i.name).includes(q) || normalizeArabic(i.category || "").includes(q))
    : [];

  const lines = [
    `📦 **تحليل المخزون والمستلزمات الطبية (${active.length} صنف نشط):**`,
    `• **المواد الناقصة (عند/تحت حد الطلب):** ${alerts.lowItems.length}`,
    `• **دفعات قربت تنتهي صلاحيتها:** ${alerts.soon.length} | **منتهية:** ${alerts.expired.length}`,
  ];

  if (matchedItems.length > 0) {
    lines.push(
      `• **نتيجة البحث عن «${params.itemQuery}»:**`,
      ...matchedItems.slice(0, 5).map((i) => `  - ${i.name}: الرصيد الحالي **${i.balance}** ${i.unit} (حد الطلب: ${i.minLevel})`),
    );
  }

  let tableHeaders = ["الصنف", "الرصيد", "حد الطلب", "الحالة"];
  let rows: (string | number | null)[][] = [];

  if (params.focus === "movements" && active[0]) {
    const movs = await listInventoryMovements(matchedItems[0]?.id ?? active[0].id, 10).catch(() => []);
    tableHeaders = ["التاريخ", "الحركة", "الكمية", "السبب"];
    rows = movs.map((m) => [String(m.createdAt || "").slice(0, 10), m.kind, String(m.qty), m.reason || "—"]);
  } else if (params.focus === "expiring") {
    const batches = [...alerts.expired.map((b) => ({ ...b, tag: "منتهية" })), ...alerts.soon.map((b) => ({ ...b, tag: "قربت تنتهي" }))];
    tableHeaders = ["الصنف", "رقم الدفعة", "تاريخ الانتهاء", "المتبقي", "الحالة"];
    rows = batches.slice(0, 15).map((b) => [b.itemName, `#${b.batchId}`, b.expiryDate, String(b.remaining), b.tag]);
  } else if (params.focus === "purchase_draft") {
    const activeById = new Map(active.map((i) => [i.id, i]));
    tableHeaders = ["الصنف", "الرصيد الحالي", "حد الطلب", "الكمية المقترحة للشراء"];
    rows = alerts.lowItems.slice(0, 15).map((low) => {
      const full = activeById.get(low.id);
      const suggestedQty = Math.max(1, low.minLevel * 2 - low.balance);
      return [low.name, `${low.balance} ${full?.unit || ""}`.trim(), String(low.minLevel), `${suggestedQty} ${full?.unit || ""}`.trim()];
    });
    if (rows.length > 0) {
      lines.push(`• **مسودة طلب شراء جاهزة للمراجعة:** ${rows.length} أصناف ناقصة مقترح توريدها عبر شاشة المشتريات (بدون اعتماد تلقائي).`);
    }
  } else {
    rows = (matchedItems.length > 0 ? matchedItems : alerts.lowItems.length > 0 ? alerts.lowItems : active)
      .slice(0, 15)
      .map((item) => [
        item.name,
        String(item.balance),
        String(item.minLevel),
        item.balance <= item.minLevel ? "تحتاج شراء" : "متوفر",
      ]);
  }

  return {
    success: true,
    textSummary: lines.join("\n"),
    cards: [
      { title: "مواد ناقصة", value: String(alerts.lowItems.length), tone: alerts.lowItems.length > 0 ? "bad" : "good" },
      { title: "قربت تنتهي", value: String(alerts.soon.length), tone: alerts.soon.length > 0 ? "warn" : "good" },
      { title: "إجمالي الأصناف", value: String(active.length), tone: "info" },
    ],
    table: rows.length > 0 ? { headers: tableHeaders, rows } : null,
    actions: [
      { label: "فتح شاشة المخزون", href: "/inventory", actionType: "navigate" },
      { label: "تجهيز طلب شراء للمواد الناقصة", href: "/inventory/procurement", actionType: "navigate" },
    ],
    data: { total: active.length, lowCount: alerts.lowItems.length, soonCount: alerts.soon.length },
  };
}
