/**
 * أدوات استعلام المرضى والملفات السريرية (Patient AI Tools)
 *
 * تنفذ عزل الأطباء الصارم (§39): لا يستطيع الطبيب الوصول لأي مريض لا يملكه.
 */

import {
  getPatientFile,
  findUserByUsername,
  searchPatients,
  patientLedger,
  openingMinorsOf,
  listPatientPlans,
  listAppointmentsByDate,
  type PatientSummary,
} from "../db";
import { canAccessPatient } from "../patient-access";
import type { SessionPayload } from "../auth";
import { patientBalancesByCurrency, toCurrencyPaymentLikes, balancesText, formatMoney, CLINIC_BASE_CURRENCY } from "../money";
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
    let matches: PatientSummary[] = [];

    // Legacy short numeric identifiers denote internal patient IDs, not fuzzy
    // search terms. Never substitute another patient's card if an exact ID
    // is absent or denied (e.g. an unrelated phone/file contains its digits).
    if (/^\d+$/.test(term) && Number(term) > 0 && Number(term) < 100000) {
      if (await allowed(Number(term))) {
        const file = await getPatientFile(Number(term)).catch(() => null);
        if (file && file.patient.id === Number(term)) {
          matches = [{
            id: file.patient.id,
            patientNumber: file.patient.patientNumber,
            fullName: file.patient.fullName,
            phone: file.patient.phone,
            medicalAlert: file.patient.medicalAlert,
          }];
        }
      }
    } else {
      matches = await searchPatients(term, 8, doctorScopeId ?? null);
      // A full archive file number is an exact identity, never a fuzzy hint.
      // Match case-insensitively for ASCII prefixes, but retain the stored digits.
      if (/^[A-Za-z]{1,6}-[0-9]{5,18}$/.test(term) && term.length <= 20) {
        matches = matches.filter(m => m.patientNumber.toUpperCase() === term.toUpperCase());
        // Legacy imports may contain case-variant archive identifiers. Do not
        // silently choose the exact-cased row or another scoped row when the
        // lookup itself returns conflicting patient identities.
        if (new Set(matches.map(m => m.id)).size > 1) {
          // Use the same non-enumerating denial as missing/denied lookups.
          matches = [];
        }
      }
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

    // Only identity fields belong in a list of possible matches.
    const exact = matches.filter(m => m.fullName.trim() === term || m.patientNumber === term);
    if (matches.length > 1 && exact.length !== 1) {
      const identities = matches.map(({ id, patientNumber, fullName, phone }) => ({ id, patientNumber, fullName, phone }));
      const listText = identities
        .map((m, idx) => `${idx + 1}. **${m.fullName}** (ملف: \`${m.patientNumber}\` | هاتف: \`${m.phone || "غير مسجل"}\`)`)
        .join("\n");
      return {
        success: true,
        textSummary: `🔍 **وجدت (${identities.length}) نتائج تطابق «${term}»:**\n\n${listText}\n\nيرجى تحديد الاسم الكامل أو رقم الملف.`,
        data: identities,
      };
    }
    return getPatientSummary({ patientId: (exact.length === 1 ? exact[0] : matches[0]).id }, context);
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
    const balText = balances ? balancesText(balances) : null;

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

    const moneyLine = balance && balText !== null
      ? role === "reception"
        ? `• **رصيد المريض:** **${balText}**`
        : `• **الحالة المالية:** **${balText}** (المفوتر: ${formatMoney(balance.billedMinor, CLINIC_BASE_CURRENCY)} | المسدد: ${formatMoney(balance.collectedMinor, CLINIC_BASE_CURRENCY)})`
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
        ...(balance && balText !== null ? (role === "reception" ? { balanceText: balText } : { balance }) : {}),
        ...(canSeePlans ? { plansCount: plans.length } : {}),
      },
    };
  } catch {
    return { success: false, textSummary: "تعذر جلب ملف المريض. أعد المحاولة لاحقًا." };
  }
}
