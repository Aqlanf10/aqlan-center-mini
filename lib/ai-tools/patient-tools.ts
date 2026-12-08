import { assistantBalanceText } from "./balance-text";
/**
 * أدوات استعلام المرضى والملفات السريرية (Patient AI Tools)
 *
 * تنفذ عزل الأطباء الصارم (§39): لا يستطيع الطبيب الوصول لأي مريض لا يملكه.
 */

import {
  getPatientFile,
  findUserByUsername,
  findPatientsByExactFileNumber,
  findPatientsByExactPhone,
  searchPatients,
  patientLedger,
  openingMinorsOf,
  listPatientPlans,
  type PatientSummary,
} from "../db";
import { canAccessPatient } from "../patient-access";
import type { SessionPayload } from "../auth";
import {
  activeBalanceCurrencies,
  patientBalancesByCurrency,
  toCurrencyPaymentLikes,
  formatMoney,
  CLINIC_BASE_CURRENCY,
} from "../money";
import { classifyStaffPatientTerm } from "../patient-visible-id";
import type { AiToolContext, ToolExecutionResult, KpiCard, ActionButton } from "./types";
import { toWhatsAppNumber } from "../reminders";

/**
 * أداة البحث عن مريض بالاسم أو الهاتف أو رقم الملف
 */
export async function searchPatient(
  params: { term: string },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const term = params.term.trim();
  if (!term) {
    return { success: false, textSummary: "يرجى كتابة اسم المريض أو رقم هاتفه أو رقم ملفه." };
  }

  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة؛ البحث عن المرضى غير متاح الآن." };
  }

  try {
    const role = context.role ?? context.userRole;
    const { userId, username } = context;
    if (!role || (context.role && context.userRole && context.role !== context.userRole) ||
        typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
        typeof username !== "string" || !username.trim()) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const user = await findUserByUsername(username).catch(() => null);
    if (!user || !user.isActive || user.id !== userId || user.role !== role) {
      return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
    }
    const session: SessionPayload = {
      userId, username, role, expiresAt: Date.now() + 3600_000,
      partyId: user.partyId ?? undefined,
    };
    // Never use stale caller grants or a null (unrestricted) doctor scope.
    const doctorScopeId = role === "doctor" && user.permissions?.canViewAllPatients !== true
      ? user.partyId : null;
    if (role === "doctor" && user.permissions?.canViewAllPatients !== true &&
        (typeof doctorScopeId !== "number" || !Number.isSafeInteger(doctorScopeId) || doctorScopeId <= 0)) {
      return { success: false, textSummary: "تعذر التحقق من نطاق مرضى الطبيب." };
    }
    const allowed = (id: number) => canAccessPatient(session, id).catch(() => false);
    const classified = classifyStaffPatientTerm(term);
    let matches: PatientSummary[] = [];

    // فصل تام بين رقم الملف الظاهر الذي يكتبه الموظف (`patients.patient_number`)
    // والمعرّف الداخلي للتطبيق (`patients.id`): لا يُستعلم أبداً بـ `getPatientFile(Number(term))`
    // من مدخل نصي للموظف، ولا يُعتمد على بحث تقريبي محدود لرقم الملف أو الهاتف المشترك.
    if (
      classified.kind === "prefixed_file_number" ||
      classified.kind === "short_paper_file_number"
    ) {
      const exactRows = await findPatientsByExactFileNumber(classified.fileNumber);
      // عند وجود تضارب في الهويات المؤرشفة (مثل اختلاف حالة الأحرف لمريضين مختلفين)
      // يُرفض الاختيار بالتخمين بنفس الرد غير الكاشف.
      if (new Set(exactRows.map((m) => m.id)).size <= 1) {
        matches = exactRows;
      }
    } else if (classified.kind === "phone_or_file_number") {
      matches = await findPatientsByExactPhone(
        classified.rawTerm,
        classified.normalizedPhone,
        doctorScopeId ?? null,
      );
    } else {
      matches = await searchPatients(classified.term, 8, doctorScopeId ?? null);
    }

    // Enforce patient-level access even if a search implementation returns extra rows.
    const checks = await Promise.all(matches.map(m => allowed(m.id)));
    matches = matches.filter((_m, i) => checks[i]);

    if (matches.length === 0) {
      return {
        success: false,
        // Use one non-enumerating response for absent and inaccessible patients.
        // Never echo the supplied identifier or consult stale caller grants here.
        textSummary: "🔍 **استعلام عن مريض:** لم أجد أي مريض مطابق ضمن نطاق وصولك، أو ليس لديك صلاحية للوصول إليه.\n- تأكد من الاسم أو رقم الهاتف أو رقم الملف.",
      };
    }

    // عند الالتباس (مثل أفراد أسرة يشتركون في هاتف واحد أو تشابه الأسماء) لا يُختار ملف بالتخمين أبداً.
    if (matches.length > 1) {
      const identities = matches.map(({ id, patientNumber, fullName, phone }) => ({ id, patientNumber, fullName, phone }));
      const listText = identities
        .map((m, idx) => `${idx + 1}. **${m.fullName}** (ملف: \`${m.patientNumber}\` | هاتف: \`${m.phone || "غير مسجل"}\`)`)
        .join("\n");
      return {
        success: true,
        textSummary: `🔍 **وجدت (${identities.length}) نتائج تطابق «${term}» — لم يتم اختيار ملف بالتخمين:**\n\n${listText}\n\nيرجى تحديد رقم الملف المطلوب بدقة.`,
        data: identities,
      };
    }
    return getPatientSummary({ patientId: matches[0].id }, context);
  } catch {
    return { success: false, textSummary: "تعذر البحث عن المريض. أعد المحاولة لاحقًا." };
  }
}

/**
 * أداة جلب الملف الشامل للمريض (Patient 360° Profile)
 */
export async function getPatientSummary(
  params: { patientId: number },
  context: AiToolContext,
): Promise<ToolExecutionResult> {
  const patientId = Number(params.patientId);
  if (!Number.isSafeInteger(patientId) || patientId <= 0) {
    return { success: false, textSummary: "رقم المريض غير صالح." };
  }

  if (!context.isDbConnected) {
    return { success: false, textSummary: "قاعدة البيانات غير متصلة؛ ملف المريض غير متاح الآن." };
  }

  const role = context.role ?? context.userRole;
  const { userId, username } = context;
  if (!role || (context.role && context.userRole && context.role !== context.userRole) ||
      typeof userId !== "number" || !Number.isSafeInteger(userId) || userId <= 0 ||
      typeof username !== "string" || !username.trim()) {
    return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
  }
  const user = await findUserByUsername(username).catch(() => null);
  if (!user || !user.isActive || user.id !== userId || user.role !== role) {
    return { success: false, textSummary: "تعذر التحقق من هوية المستخدم." };
  }
  const session: SessionPayload = {
    userId, username, role, expiresAt: Date.now() + 3600_000,
    partyId: user.partyId ?? undefined,
  };
  const allowed = await canAccessPatient(session, patientId).catch(() => false);
  if (!allowed) {
    return {
      success: false,
      textSummary: "🔒 **تنبيه أمني:** ليس لديك صلاحية للوصول إلى ملف هذا المريض (عزل الكادر السريري §39).",
      warnings: ["محاولة وصول لملف مريض غير مسند للطبيب"],
    };
  }

  /* الرصيد والمدفوعات بياناتٌ مالية: تظهر فقط لمن يملك رؤية مدفوعات المرضى —
     فالمسار الرسمي (كشف الحساب) يفرضها، فلا يُتسرب عبر المساعد أضعف مما في
     النظام (canViewPatientPayments: المدير والاستقبال نعم، الطبيب لا افتراضيًا). */
  const canSeeMoney = role === "admin" || role === "reception" ||
    (role === "doctor" && await canAccessPatient(session, patientId, "canViewPatientPayments").catch(() => false));
  const canSeeClinical = role === "admin" || role === "doctor";
  const canSeePlans = role === "admin" ||
    (role === "doctor" && await canAccessPatient(session, patientId, "canViewPlans").catch(() => false));

  try {
    // Bind the loaded file to the authorized identity before reading finances
    // or returning any patient fields, even if the data layer returns a wrong row.
    const file = await getPatientFile(patientId).catch(() => null);
    if (!file || file.patient?.id !== patientId) {
      return { success: false, textSummary: "تعذر تحميل ملف المريض. أعد المحاولة لاحقًا." };
    }

    const [ledger, plans] = await Promise.all([
      canSeeMoney ? patientLedger(patientId) : Promise.resolve(null),
      canSeeMoney || canSeePlans ? listPatientPlans(patientId, context.todayISO || new Date().toISOString().slice(0, 10)) : Promise.resolve([]),
    ]);
    const p = file.patient;
    /* (TD-05) المساعد يرى ما يراه التطبيق نفسه: أرصدةً بعملاتها المستقلة —
       لا يفترض كل حسابٍ بالأساس ولا يمزج العملات في رقمٍ واحد. */
    const balances = ledger ? patientBalancesByCurrency(
      ledger.invoices.map((i) => ({
        totalMinor: i.totalMinor,
        discountMinor: i.discountMinor,
        status: i.status,
        baseCurrency: i.baseCurrency,
      })),
      toCurrencyPaymentLikes(
        patientId,
        ledger.payments.map((payment) => ({
          settlementAllocation: payment.settlementAllocation,
        amountMinor: payment.amountMinor,
          currency: payment.currency,
          exchangeRate: payment.exchangeRate,
          baseAmountMinor: payment.baseAmountMinor,
          kind: payment.kind,
          invoiceId: payment.invoiceId,
        planId: payment.planId,
        openingCurrency: payment.openingCurrency,
        })),
        // (المراجعة النهائية للمال ٢) المرجع يحمل مالكه — ومراجع هذا المسار من
        // مستندات المريض نفسه فالملكية تُطابَق حكمًا وتُمنح صريحةً للمسار القانوني.
        new Map(ledger.invoices.map((invoice) => [invoice.id, { patientId, currency: invoice.baseCurrency }])),
        // (TD-05 owner review) دفعات الخطط (المقدَّمة قبل الفوترة) تسوّي دلو عملتها.
        new Map(plans.map((plan) => [plan.id, { patientId, currency: plan.baseCurrency }])),
      ),
      openingMinorsOf(ledger.openings),
    ) : null;
    const balance = balances?.[CLINIC_BASE_CURRENCY];
    const balText = balances ? assistantBalanceText(balances) : null;

    // بطاقات الأداء السريعة للمريض
    const cards: KpiCard[] = [
      ...(balance && balText !== null
        ? [{
            title: "الحساب الحالي",
            value: balText,
            // A debt in SAR or USD must not look settled merely because YER is zero.
            tone: Object.values(balances ?? {}).some(bucket => bucket.dueMinor > 0) ? ("warn" as const) : ("good" as const),
          }]
        : []),
      {
        title: "رقم الملف السكني",
        value: p.patientNumber,
        tone: "info",
      },
      ...(canSeeClinical ? [{
        title: "التنبيه الطبي",
        value: p.medicalAlert
          ? `⚠️ ${p.medicalAlert}`
          : "لا يوجد تنبيه مسجل — تحقق سريرياً",
        tone: p.medicalAlert ? ("bad" as const) : ("calm" as const),
      }] : []),
      ...(canSeePlans ? [{
        title: "خطط العلاج",
        value: plans.length > 0 ? `${plans.length} خطط مسجلة` : "لا توجد خطط نشطة",
        tone: "calm" as const,
      }] : []),
    ];

    // أزرار التنقل السريعة
    const actions: ActionButton[] = [
      { label: "فتح ملف المريض", href: `/patients/${p.id}`, actionType: "navigate" },
      ...(canSeeMoney && role !== "reception" ? [{ label: "كشف الحساب المالي", href: `/print/statement/${p.id}`, actionType: "print" as const }] : []),
    ];

    if (p.phone) {
      const wa = toWhatsAppNumber(p.phone);
      if (wa) {
        actions.push({
          label: "مراسلة واتساب",
          href: `https://wa.me/${wa}`,
          actionType: "whatsapp",
        });
      }
    }

    const activeCurrencies = balances ? activeBalanceCurrencies(balances, CLINIC_BASE_CURRENCY) : [];
    const billedSummary = balances
      ? activeCurrencies.map((cur) => formatMoney(balances[cur].billedMinor, cur)).join(" · ")
      : "";
    const collectedSummary = balances
      ? activeCurrencies.map((cur) => formatMoney(balances[cur].collectedMinor, cur)).join(" · ")
      : "";
    const moneyLine = balance && balText !== null
      ? role === "reception"
        ? `• **رصيد المريض:** **${balText}**`
        : `• **الحالة المالية:** **${balText}** (المفوتر: ${billedSummary} | المسدد: ${collectedSummary})`
      : `• **الحالة المالية:** محجوبة — عرض أرصدة المرضى يتطلب صلاحية مالية.`;
    const fullSummary = `👤 **بطاقة المريض: ${p.fullName}**
• **رقم الملف:** \`${p.patientNumber}\` | **الهاتف:** \`${p.phone || "غير مسجل"}\`
• **العنوان:** ${p.address || "غير مسجل"} | **الجنس:** ${p.gender === "female" ? "أنثى" : "ذكر"}
${moneyLine}
${canSeeClinical ? `• **التنبيه الطبي:** ${p.medicalAlert ? `🚨 **${p.medicalAlert}**` : "لا يوجد تنبيه أو مانع مسجل في الملف — يجب التحقق سريرياً"}\n• **الزيارات والمواعيد:** إجمالي الزيارات المسجلة: ${file.visits?.length || 0} زيارة.` : ""}`;

    return {
      success: true,
      textSummary: fullSummary,
      cards,
      actions,
      patientIdAccessed: p.id,
      // Explicit projection: never serialize raw patient or unauthorized money.
      data: {
        patient: { id: p.id, patientNumber: p.patientNumber, fullName: p.fullName, phone: p.phone },
        ...(balance && balText !== null
          ? (role === "reception"
              ? { balanceText: balText }
              : { balance, balances, balanceText: balText })
          : {}),
        ...(canSeePlans ? { plansCount: plans.length } : {}),
      },
    };
  } catch {
    return { success: false, textSummary: "تعذر جلب ملف المريض. أعد المحاولة لاحقًا." };
  }
}
