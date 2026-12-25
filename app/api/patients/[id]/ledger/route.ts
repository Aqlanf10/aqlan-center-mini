import { readReceptionPatientAccount } from "@/lib/reception-patient-account";
import { NextResponse } from "next/server";
import {
  findUserByUsername, getPool, getSettings, listPatientPlans, patientLedger, patientReceiptRemainders, patientReversedInstallmentRecoveries,
} from "@/lib/db";
import { readAvailableAdvancesForPatient } from "@/lib/invoice-advance-allocation";
import { openingBalanceAccess } from "@/lib/opening-access";
import { planLedgerSummary } from "@/lib/plans";
import {
  CLINIC_BASE_CURRENCY, patientBalancesByCurrency, toCurrencyPaymentLikes,
} from "@/lib/money";
import { canViewMoney } from "@/lib/roles";
import { financeAccessFor } from "@/lib/finance-permissions";
import { CLINIC_TIME_ZONE, openingMinorsOf } from "@/lib/db";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { canAccessPatient } from "@/lib/patient-access";
import { listLegacyBalanceArrangements, listLegacyOpeningPositions } from "@/lib/legacy-balance-arrangements-db";
import { readReceiptProvenance } from "@/lib/receipt-provenance-db";
import { readPatientInsuranceSummary } from "@/lib/insurance-db";

export const dynamic = "force-dynamic";

/** حساب المريض: فواتيره ودفعاته ورصيده — الرقم الذي يُسأل عنه على الباب. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  }

  /* صلاحيات الوكيل المساعد + «المالية المخفية»: مدفوعات مريضٍ أمرٌ مالي يُدار
     بصراحة — الطبيب يراها فقط إن منحه المدير ذلك، ومعها عزل مرضاه. V2 أبقى
     الباب مفتوحًا للإدارة والاستقبال كما هو. */
  if (session.role === "doctor") {
    const allowed = await canAccessPatient(session, id, "canViewPatientPayments");
    if (!allowed) {
      return NextResponse.json(
        { message: "غير مصرّح لك بالاطلاع على حساب هذا المريض." },
        { status: 403 },
      );
    }
  } else if (!canViewMoney(session.role)) {
    return NextResponse.json({ message: "الصندوق والفواتير للإدارة والاستقبال." }, { status: 403 });
  }
  if (
    (session.role === "cashier" || session.role === "accountant") &&
    !financeAccessFor(session.role, session.financeAccess).viewPatientLedger
  ) {
    return NextResponse.json(
      { message: "غير مصرّح لك بالاطلاع على كشف حساب المريض." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (session.role === "reception" && !(await hasLiveReceptionPermission(session, "canViewPatientPayments"))) {
    return receptionPermissionDenied("canViewPatientPayments");
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatientPayments"))) {
    return staffRolePermissionDenied(session.role, "canViewPatientPayments");
  }

  try {
    if (session.role === "reception") {
      const expanded = new URL(_request.url).searchParams.get("view") === "account";
      const [account, settings, installmentRecovery, arrangements, insurance] = await Promise.all([
        readReceptionPatientAccount(id, session.username, expanded), getSettings(), patientReversedInstallmentRecoveries(id),
        listLegacyBalanceArrangements(id, clinicDateString(new Date(), CLINIC_TIME_ZONE)),
        readPatientInsuranceSummary(id),
      ]);
      const openingAccess = openingBalanceAccess(session.role, settings["finance.reception_adds_opening_balance"] === "true");
      const legacy = {
        canCollect: account.canCollect,
        canPrintOwnReceipts: account.canPrintOwnReceipts,
        canCancelMistakenInvoices: account.canCancelMistakenInvoices,
        legacyBalanceArrangements: arrangements.map(({ id, currency, cadence, installmentMinor, startingDueMinor, firstDueDate, progress }) =>
          ({ id, currency, cadence, installmentMinor, startingDueMinor, firstDueDate, progress, note: null })),
        legacyOpeningPositions: account.legacyOpeningPositions,
        legacyArrangementAccess: { manage: true },
      };
      if (expanded && account.invoiceWorkspace) {
        const ledger = account.invoiceWorkspace;
        const enrichedInvoices = ledger.invoices.map((invoice) => {
          const approved = insurance.byInvoice[invoice.id]?.insuranceApprovedMinor ?? 0;
          return approved > 0 ? { ...invoice, insuranceApprovedMinor: approved } : invoice;
        });
        const [receiptProvenance, availableAdvances] = await Promise.all([
          readReceiptProvenance(ledger.payments.map(payment => payment.id)),
          (async () => {
            const client = await getPool().connect();
            try { return await readAvailableAdvancesForPatient(client, id); }
            finally { client.release(); }
          })(),
        ]);
        return NextResponse.json({ ...ledger, invoices: enrichedInvoices, receiptProvenance, availableAdvances, ...legacy, insurance, openingAccess, clinicTimeZone: CLINIC_TIME_ZONE, installmentRecovery,
          opening: ledger.openings.find(row => row.currency === CLINIC_BASE_CURRENCY) ?? null,
        }, { headers: { "Cache-Control": "private, no-store" } });
      }
      const selectable = new Set(account.targets.invoices.map(item => item.id));
      return NextResponse.json({
        ...legacy, insurance, clinicTimeZone: CLINIC_TIME_ZONE, installmentRecovery, openingAccess, openings: account.openings,
        opening: account.openings.find(row => row.currency === CLINIC_BASE_CURRENCY) ?? null,
        invoices: account.invoices.filter(item => selectable.has(item.id)).map(item => ({
          id: item.id, invoiceNumber: item.number, totalMinor: item.netMinor, discountMinor: 0,
          baseCurrency: item.currency, status: item.status,
          ...(insurance.byInvoice[item.id]?.insuranceApprovedMinor > 0
            ? { insuranceApprovedMinor: insurance.byInvoice[item.id].insuranceApprovedMinor }
            : {}),
        })),
        plans: account.targets.plans.map(item => ({
          id: item.id, title: "اتفاق #" + item.id, baseCurrency: item.currency, status: "active",
        })),
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const [
      { invoices, payments, openings }, plans, settings, receiptRemaining,
      legacyBalanceArrangements, legacyOpeningPositions, installmentRecovery, liveStaff, insurance,
    ] = await Promise.all([
      patientLedger(id),
      listPatientPlans(id, today),
      getSettings().catch(() => null),
      // (RC-1) المتبقي غير المعكوس من كل سند — للمدير وحده (زرّ «تصحيح السند» له وحده).
      session.role === "admin" ? patientReceiptRemainders(id) : Promise.resolve(undefined),
      listLegacyBalanceArrangements(id, today),
      listLegacyOpeningPositions(id),
      patientReversedInstallmentRecoveries(id),
      findUserByUsername(session.username).catch(() => null),
      readPatientInsuranceSummary(id),
    ]);
    /* (TD-05) أرصدة بعملاتها المستقلة: كل عملة اتفاقٍ بدلوها، والدفعات تسوّي
       دلو فاتورتها إن رُبطت به، ودلو خطتها إن قُيّدت عليها (المقدَّمة قبل
       الفوترة)، وإلا دلو الأساس — لا رقمٌ واحد يمزج العملات. */
    const balances = patientBalancesByCurrency(
      invoices.map((invoice) => ({
        totalMinor: invoice.totalMinor,
        discountMinor: invoice.discountMinor,
        status: invoice.status,
        baseCurrency: invoice.baseCurrency,
      })),
      toCurrencyPaymentLikes(
        id,
        payments.map((payment) => ({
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
        // (المراجعة النهائية للمال ٢) المرجع يحمل مالكه — ومستندات هذا الحساب من
        // المريض نفسه فالملكية تُطابَق حكمًا وتُمنح صريحةً للمسار القانوني.
        new Map(invoices.map((invoice) => [invoice.id, { patientId: id, currency: invoice.baseCurrency }])),
        new Map(plans.map((plan) => [plan.id, { patientId: id, currency: plan.baseCurrency }])),
      ),
      openingMinorsOf(openings),
    );
    // النظرة المفردة القديمة (دلو الأساس) بقيت للتوافق مع من يقرأ حقلًا واحدًا.
    const balance = balances[CLINIC_BASE_CURRENCY];
    // Display metadata only, after patient authorization and the canonical read.
    const [receiptProvenance, availableAdvances] = await Promise.all([
      readReceiptProvenance(payments.map((payment) => payment.id)),
      (async () => {
        const client = await getPool().connect();
        try { return await readAvailableAdvancesForPatient(client, id); }
        finally { client.release(); }
      })(),
    ]);
    const canViewInvoices =
      session.role === "cashier" || session.role === "accountant" || session.role === "admin"
        ? await hasLiveStaffRolePermission(session, "canViewInvoices")
        : true;
    const enrichedInvoices = canViewInvoices
      ? invoices.map((invoice) => {
          const approved = insurance.byInvoice[invoice.id]?.insuranceApprovedMinor ?? 0;
          return approved > 0 ? { ...invoice, insuranceApprovedMinor: approved } : invoice;
        })
      : [];
    return NextResponse.json({
      clinicTimeZone: CLINIC_TIME_ZONE,
      // (P1-5ب) opening: الرصيد اليمني للتوافق مع القرّاء القدامى؛ openings: كل العملات.
      invoices: enrichedInvoices,
      ...(canViewInvoices ? {} : { invoicesRedacted: true }),
      payments, opening: openings.find((row) => row.currency === CLINIC_BASE_CURRENCY) ?? null, openings, balance, balances, baseCurrency: CLINIC_BASE_CURRENCY,
      availableAdvances,
      // قصص الخطط: الخطة اتفاق لا دَين، لكن الحساب الذي يصمت عن اتفاقٍ قائم
      // يبدو ملفًّا مفكّكًا — وهذا هو الجسر.
      plans: plans.map(planLedgerSummary),
      // (DAY1) من يضيف/يعدّل الرصيد السابق — الشاشة تُظهر ما يُسمح به فقط، والخادم يفرضه.
      ...(receiptRemaining ? { receiptRemaining } : {}),
      receiptProvenance,
      openingAccess: openingBalanceAccess(session.role, settings?.["finance.reception_adds_opening_balance"] === "true"),
      legacyBalanceArrangements,
      legacyOpeningPositions,
      installmentRecovery,
      insurance,
      canCancelMistakenInvoices:
        (session.role === "admin" || session.role === "reception") &&
        liveStaff?.permissions?.canCancelMistakenInvoices === true,
      legacyArrangementAccess: { manage: session.role === "admin" || session.role === "reception" },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل حساب المريض." }, { status: 500 });
  }
}
