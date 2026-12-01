/**
 * أدوات الإدارة والخدمات والعيادة (Management AI Tools)
 */

import { listParties, getPool, CLINIC_TIME_ZONE, findUserByUsername } from "../db";
import { formatMoney, CLINIC_BASE_CURRENCY } from "../money";
import { CATEGORY_LABEL } from "../services-catalog";
import { displayBasePrice, loadAiPriceList, STARTER_CATALOG_NOTE } from "./price-list";
import type { AiToolContext, ToolExecutionResult, KpiCard, StructuredTable, ActionButton } from "./types";

/**
 * أداة جلب قائمة الأطباء في المركز
 */
export async function getDoctors(context: AiToolContext): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة؛ دليل الأطباء غير متاح الآن." };
  }

  try {
    // The staff directory exposes names, not raw party records or contact data.
    const doctors = (await listParties("doctor")).map(({ name }) => ({ name }));
    const cards: KpiCard[] = [
      { title: "إجمالي الأطباء المعتمدين", value: String(doctors.length), tone: "info" },
    ];
    const listText = doctors.map((d, idx) => `${idx + 1}. **د. ${d.name}**`).join("\n");
    return {
      success: true,
      textSummary: `👨‍⚕️ **الكادر الطبي المعتمد في مركز د. عقلان لطب وتقويم الأسنان:**\nإجمالي الأطباء: **${doctors.length} أطباء**\n\n${listText}`,
      cards,
      data: doctors,
    };
  } catch {
    return { success: false, textSummary: "تعذر جلب قائمة الأطباء. أعد المحاولة لاحقًا." };
  }
}

/**
 * أداة جلب دليل وأسعار الخدمات السنية
 */
export async function getServicePrices(
  params: { keyword?: string; category?: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  // (TD-06) دليل المركز وحده؛ تعذّر قراءته يُقال — لا يُستبدل بالدليل الابتدائي بصمت.
  const priceList = await loadAiPriceList(context.isDbConnected);
  if (!priceList.ok) {
    return { success: false, textSummary: `⚠️ ${priceList.message}`, cards: [{ title: "دليل الأسعار", value: "غير متاح الآن", tone: "bad" }] };
  }
  const services = priceList.services;

  let filtered = services;
  const kw = params.keyword?.toLowerCase().trim();
  if (kw) {
    filtered = filtered.filter(
      (s) => s.name.toLowerCase().includes(kw) || (s.category && s.category.toLowerCase().includes(kw)),
    );
  }
  if (params.category) {
    filtered = filtered.filter((s) => s.category === params.category);
  }

  if (filtered.length === 0) {
    return {
      success: true,
      textSummary: `لا توجد خدمات مطابقة للبحث في دليل الأسعار.${priceList.source === "starter" ? "\n\n" + STARTER_CATALOG_NOTE : ""}`,
      cards: [{ title: "الخدمات المطابقة", value: "0", tone: "calm" }],
      table: { headers: ["الخدمة", "التصنيف", "السعر المعتمد"], rows: [], caption: "لا توجد نتائج مطابقة" },
      data: [],
    };
  }

  const items = filtered.slice(0, 15).map((s) => {
    const cat = s.category ? CATEGORY_LABEL[s.category] || s.category : "عام";
    return `• **${s.name}** (${cat}): **${displayBasePrice(s)}**`;
  });

  const cards: KpiCard[] = [
    { title: "العملة المعتمدة", value: CLINIC_BASE_CURRENCY, tone: "info" },
    { title: "الخدمات المعروضة", value: String(filtered.length), tone: "calm" },
  ];

  const headers = ["الخدمة", "التصنيف", "السعر المعتمد"];
  const rows = filtered.slice(0, 10).map((s) => [
    s.name,
    s.category ? CATEGORY_LABEL[s.category] || s.category : "عام",
    displayBasePrice(s),
  ]);

  const table: StructuredTable = {
    headers,
    rows,
    caption: kw ? `نتائج البحث عن «${kw}»` : "أبرز خدمات المركز",
  };

  const textSummary = `🦷 **دليل أسعار الخدمات في مركز د. عقلان:**
${kw ? `نتائج البحث عن «${kw}»:` : "أبرز الخدمات المعتمدة في دليل المركز:"}

${items.join("\n")}

*(ملاحظة: الأسعار قابلة للتعديل وتطبيق الخصومات وفق اعتماد الطبيب وإدارة المركز).*${priceList.source === "starter" ? `\n\n${STARTER_CATALOG_NOTE}` : ""}`;

  return {
    success: true,
    textSummary,
    cards,
    table,
    actions: [{ label: "شاشة دليل الخدمات", href: "/settings/services", actionType: "navigate" }],
    data: filtered,
  };
}

/**
 * أداة إحصائيات المركز العامة (المرضى، الزيارات، المواعيد)
 */
export async function getClinicStatistics(context: AiToolContext): Promise<ToolExecutionResult> {
  if (!context.isDbConnected) {
    // Live totals are unavailable; static clinic metadata is not evidence of
    // a successful statistics query.
    return { success: false, textSummary: "قاعدة البيانات غير متصلة؛ إحصائيات المركز الحية غير متاحة الآن." };
  }

  try {
    // Re-read the persisted identity and grants. Missing doctor linkage must
    // never be interpreted as the unrestricted clinic-wide scope.
    const role = context.role ?? context.userRole;
    const { userId, username } = context;
    if ((role !== "admin" && role !== "doctor" && role !== "reception") ||
        (context.role && context.userRole && context.role !== context.userRole) ||
        typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof username !== "string" || !username.trim()) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const user = await findUserByUsername(username);
    if (!user || !user.isActive || user.id !== userId || user.role !== role) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const restricted = role === "doctor" && user.permissions?.canViewAllPatients !== true;
    const partyId = user.partyId;
    if (restricted && (typeof partyId !== "number" || !Number.isSafeInteger(partyId) || partyId <= 0)) {
      return { success: false, textSummary: "تعذر التحقق من نطاق الطبيب." };
    }
    const doctorScope = restricted ? partyId : null;
    const pool = getPool();

    const scopedFrom = doctorScope
      ? `FROM patients WHERE EXISTS (
           SELECT 1 FROM treatment_plans t WHERE t.patient_id = patients.id AND t.primary_doctor_id = $1 AND t.status = 'active'
           UNION ALL
           SELECT 1 FROM visits v WHERE v.patient_id = patients.id AND v.doctor_id = $1
           UNION ALL
           SELECT 1 FROM planned_visits pv WHERE pv.patient_id = patients.id AND pv.doctor_id = $1
           UNION ALL
           SELECT 1 FROM patients pd WHERE pd.id = patients.id AND pd.primary_doctor_id = $1
           UNION ALL
           SELECT 1 FROM appointments a WHERE a.patient_id = patients.id AND a.doctor_id = $1
         )`
      : "FROM patients";
    const params = doctorScope ? [doctorScope] : [];
    const [patientCountRes, aptCountRes, visitCountRes] = await Promise.all([
      pool.query<{ count: string }>(`SELECT COUNT(*)::int as count ${scopedFrom}`, params),
      pool.query<{ count: string }>(
        doctorScope
          ? `SELECT COUNT(*)::int as count FROM appointments WHERE patient_id IN (SELECT id ${scopedFrom})`
          : "SELECT COUNT(*)::int as count FROM appointments",
        params,
      ),
      pool.query<{ count: string }>(
        doctorScope
          ? `SELECT COUNT(*)::int as count FROM visits WHERE patient_id IN (SELECT id ${scopedFrom})`
          : "SELECT COUNT(*)::int as count FROM visits",
        params,
      ),
    ]);

    // COUNT(*) returns exactly one non-negative integer, including for an empty table.
    // An absent or malformed result is not proof that the clinic has zero records.
    const readCount = (rows: { count: unknown }[]): number => {
      if (rows.length !== 1) throw new Error("Invalid statistics count result");
      const value = rows[0]?.count;
      if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value))) {
        throw new Error("Invalid statistics count value");
      }
      const count = Number(value);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid statistics count value");
      return count;
    };
    const totalPatients = readCount(patientCountRes.rows);
    const totalAppointments = readCount(aptCountRes.rows);
    const totalVisits = readCount(visitCountRes.rows);

    const cards: KpiCard[] = [
      { title: "إجمالي المرضى", value: totalPatients.toLocaleString(), tone: "good" },
      { title: "إجمالي الزيارات", value: totalVisits.toLocaleString(), tone: "info" },
      { title: "إجمالي المواعيد", value: totalAppointments.toLocaleString(), tone: "calm" },
      { title: "العملة الأساسية", value: CLINIC_BASE_CURRENCY, tone: "info" },
    ];

    const textSummary = `📊 **إحصائيات مركز د. عقلان لطب وتقويم الأسنان:**
• **إجمالي المرضى المسجلين:** **${totalPatients.toLocaleString()} مريض**
• **إجمالي الزيارات المنفذة:** **${totalVisits.toLocaleString()} زيارة سريرية**
• **إجمالي المواعيد المحجوزة:** **${totalAppointments.toLocaleString()} موعد**
• **المنطقة الزمنية المعتمدة:** \`${CLINIC_TIME_ZONE}\`
• **العملة الأساسية:** \`${CLINIC_BASE_CURRENCY}\` (ريال يمني)`;

    return {
      success: true,
      textSummary,
      cards,
      data: { totalPatients, totalAppointments, totalVisits },
    };
  } catch {
    return {
      success: false,
      textSummary: "تعذر جلب إحصائيات المركز. أعد المحاولة لاحقًا.",
    };
  }
}
