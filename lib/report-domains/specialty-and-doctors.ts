import { materialRateAsOf } from "../db";
import { CURRENCIES, type Currency } from "../money";
import { attributeCollections, collectedParts } from "../report-attribution";
import { PATIENT_STATUS_LABEL } from "../reports-types";
import type { ReportResult, ReportRow } from "../reports-types";
import { CATEGORY_LABEL } from "../services-catalog";
import {
  activityBySpecialty, emptyRecord as emptySpecialtyRecord, labCostBySpecialty,
  parseSpecialtyDoctorKey, proceduresBySpecialtyDoctor, specialtyDoctorKey,
} from "../specialty-activity";
import {
  attributeContext, attributionInputOf, countKpi, emptyCurrencyRecord,
  filtersLabelOf, formatArabicDate, moneyKpis, movementIndex, toUTC,
} from "./shared";
import type { LineAttribution, MaterialRateTimeline, PatientMovement, ReportContext } from "./types";

// ─── التقرير حسب التخصص ──────────────────────────────────────────────────────

export function specialtyReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const selected = filters.specialty;

  const money = attributeContext<string>(ctx, (line) => line.category);

  if (!selected) {
    const rows: ReportRow[] = [];
    const totalDebtByCurrency = emptyCurrencyRecord();
    const entries: [string | null, string][] = [...Object.entries(CATEGORY_LABEL), [null, "بنود بلا تخصص"]];
    const extras = specialtyExtrasOf(ctx);
    const totalNetByCurrency = emptyCurrencyRecord();
    for (const [code, label] of entries) {
      const sub = specialtyStats(ctx, code, money);
      const invoiced = extras.invoiced.get(code) ?? emptySpecialtyRecord();
      const lab = extras.lab.get(code) ?? emptySpecialtyRecord();
      const material = extras.material.get(code) ?? emptySpecialtyRecord();
      for (const currency of CURRENCIES) {
        const plansValue = sub.plansValueByCurrency[currency];
        const collected = sub.collectedByCurrency[currency];
        const debt = sub.debtByCurrency[currency];
        if (plansValue === 0 && collected === 0 && debt === 0 && invoiced[currency] === 0 && lab[currency] === 0) continue;
        totalDebtByCurrency[currency] += debt;
        const net = collected - lab[currency] - material[currency];
        totalNetByCurrency[currency] += net;
        rows.push({
          specialtyCode: code,
          specialtyLabel: label,
          currency,
          patients: sub.patients,
          activePatients: sub.activePatients,
          newPatients: sub.newPatients,
          plansValueMinor: plansValue,
          invoicedMinor: invoiced[currency],
          collectedMinor: collected,
          debtMinor: debt,
          avgDebtMinor: sub.patients ? Math.round(debt / sub.patients) : 0,
          labCostMinor: lab[currency],
          materialCostMinor: material[currency],
          netMinor: net,
          completedPlans: sub.completedPlans,
          stoppedPlans: sub.stoppedPlans,
        });
      }
    }
    // (P-01/D-1) الترتيب داخل كل عملة — لا مقارنة بين عملات.
    rows.sort((a, b) => {
      const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
      if (currencyOrder !== 0) return currencyOrder;
      return Number(b.collectedMinor) - Number(a.collectedMinor);
    });

    return {
      report: "specialty",
      title: "التقرير حسب التخصص",
      subtitle: "نشاط كل تخصص وما له من تحصيل ومديونية — لكل عملة دلوها",
      periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
      from: filters.from, to: filters.to, baseCurrency: base,
      kpis: [
        countKpi("specialties", "تخصصات نشطة", new Set(rows.map((row) => row.specialtyCode)).size),
        ...moneyKpis("debt", "إجمالي المتبقي على الخدمات", totalDebtByCurrency, "warn",
          "مجموع المتبقي على بنود التخصصات — كل دينٍ في تخصص بنده وحده، بلا تكرار"),
        ...moneyKpis("unattributed", "تحصيل غير منسوب لبند", money.unattributedCollected, "info",
          "دفعات سدّدت رصيدًا افتتاحيًّا أو بقيت رصيدًا دائنًا للمريض"),
        countKpi("procedures", "إجراءات منجزة", [...extras.activity.values()].reduce((sum, a) => sum + a.procedures, 0), "good"),
        ...moneyKpis("net", "صافي التخصصات بعد المختبر والمواد", totalNetByCurrency, "good",
          "التحصيل ناقص تكاليف المختبر والمواد — كل عملةٍ في دلوها"),
      ],
      columns: [
        { key: "specialtyLabel", label: "التخصص" },
        { key: "currency", label: "العملة" },
        { key: "patients", label: "المرضى", type: "count" },
        { key: "activePatients", label: "نشطون", type: "count" },
        { key: "newPatients", label: "جدد", type: "count" },
        { key: "plansValueMinor", label: "قيمة الخطط", type: "money", currencyKey: "currency" },
        { key: "invoicedMinor", label: "المفوتر", type: "money", currencyKey: "currency" },
        { key: "collectedMinor", label: "التحصيل", type: "money", currencyKey: "currency" },
        { key: "debtMinor", label: "المديونية", type: "money", currencyKey: "currency" },
        { key: "avgDebtMinor", label: "متوسط مديونية المريض", type: "money", currencyKey: "currency" },
        { key: "labCostMinor", label: "تكلفة المختبر", type: "money", currencyKey: "currency" },
        { key: "materialCostMinor", label: "تكلفة المواد", type: "money", currencyKey: "currency" },
        { key: "netMinor", label: "الصافي", type: "money", currencyKey: "currency" },
        { key: "completedPlans", label: "خطط منتهية", type: "count" },
        { key: "stoppedPlans", label: "خطط متوقفة", type: "count" },
      ],
      rows,
      sections: [activitySection(extras, entries), doctorSection(ctx, extras, null)],
      filtersLabel: filtersLabelOf(filters, doctors),
      notes: [
        "المرضى = من له بندٌ من التخصص في فواتير الفترة أو خطةٌ منه بدأت في الفترة.",
        "التحصيل والمديونية نصيب بنود التخصص وحدها (FIFO داخل كل عملة ثم بنسبة صافي البند) — مريضٌ بتقويم وعلاج عصب لا يُحسب دفعُه للعصب في التقويم.",
        "قيمة الخطط = نصيب بنود التخصص من خطط بدأت في الفترة؛ والمكتملة والمتوقفة من هذه الخطط.",
        "(P-01) التخصص بعملتين يظهر سطرين — قيمة خططه وتحصيله ومديونيته داخل كل عملة.",
        ...SPECIALTY_EXTRA_NOTES,
      ],
    };
  }

  // تخصص واحد: إحصاءاته + مرضاه (صفٌّ لكل مريض × عملة نشطة).
  const sub = specialtyStats(ctx, selected, money);
  const patientRows: ReportRow[] = [];
  const byId = movementIndex(ctx);
  for (const [patientId, remaining] of money.remainingByPatient) {
    const record = remaining.get(selected);
    const patient = byId.get(patientId);
    if (!record || !patient) continue;
    const { coveredByInvoice } = attributeCollections(attributionInputOf(patient), filters.to);
    for (const currency of CURRENCIES) {
      if (record[currency] <= 0) continue;
      // عمر الدين: أقدم فاتورةٍ فيها بندٌ من التخصص وما زال عليها متبقٍّ بهذه العملة.
      const oldest = patient.invoices
        .filter((invoice) => invoice.currency === currency && invoice.date <= filters.to
          && invoice.lines.some((line) => line.category === selected)
          && invoice.netMinor - (coveredByInvoice.get(invoice.id) ?? 0) > 0)
        .map((invoice) => invoice.date)
        .sort()[0];
      patientRows.push({
        patientId: patient.patientId,
        patientName: patient.name,
        patientNumber: patient.patientNumber,
        currency,
        statusLabel: PATIENT_STATUS_LABEL[patient.status],
        balanceMinor: record[currency],
        ageDays: oldest ? Math.max(0, Math.round((toUTC(filters.to) - toUTC(oldest)) / 86_400_000)) : 0,
      });
    }
  }
  patientRows.sort((a, b) => {
    const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
    if (currencyOrder !== 0) return currencyOrder;
    return Number(b.balanceMinor) - Number(a.balanceMinor);
  });
  const avgDebtByCurrency = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    avgDebtByCurrency[currency] = sub.patients ? Math.round(sub.debtByCurrency[currency] / sub.patients) : 0;
  }
  const extras = specialtyExtrasOf(ctx);
  const selectedActivity = extras.activity.get(selected);
  const selectedNet = emptyCurrencyRecord();
  for (const currency of CURRENCIES) {
    selectedNet[currency] = sub.collectedByCurrency[currency]
      - (extras.lab.get(selected)?.[currency] ?? 0) - (extras.material.get(selected)?.[currency] ?? 0);
  }

  return {
    report: "specialty",
    title: `تقرير تخصص ${CATEGORY_LABEL[selected] ?? selected}`,
    subtitle: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from, to: filters.to, baseCurrency: base,
    kpis: [
      countKpi("patients", "المرضى", sub.patients),
      countKpi("active", "نشطون", sub.activePatients, "good"),
      countKpi("new", "جدد بالفترة", sub.newPatients, "info"),
      ...moneyKpis("plans", "قيمة خطط العلاج", sub.plansValueByCurrency),
      ...moneyKpis("collected", "التحصيل", sub.collectedByCurrency, "good"),
      ...moneyKpis("debt", "المديونية", sub.debtByCurrency, "warn"),
      ...moneyKpis("avgDebt", "متوسط مديونية المريض", avgDebtByCurrency),
      countKpi("completed", "حالات انتهت", sub.completedPlans),
      countKpi("stopped", "حالات متوقفة", sub.stoppedPlans, "bad"),
      countKpi("procedures", "إجراءات منجزة", selectedActivity?.procedures ?? 0, "good"),
      countKpi("visits", "زيارات", selectedActivity?.visits ?? 0),
      ...moneyKpis("invoiced", "المفوتر", extras.invoiced.get(selected) ?? emptySpecialtyRecord()),
      ...moneyKpis("lab", "تكلفة المختبر", extras.lab.get(selected) ?? emptySpecialtyRecord(), "warn"),
      ...moneyKpis("material", "تكلفة المواد", extras.material.get(selected) ?? emptySpecialtyRecord(), "warn"),
      ...moneyKpis("net", "الصافي بعد المختبر والمواد", selectedNet, "good"),
    ],
    sections: [doctorSection(ctx, extras, selected)],
    notes: SPECIALTY_EXTRA_NOTES,
    columns: [
      { key: "patientName", label: "المريض", type: "link", patientKey: "patientId" },
      { key: "patientNumber", label: "رقم الملف" },
      { key: "currency", label: "العملة" },
      { key: "statusLabel", label: "الحالة" },
      { key: "balanceMinor", label: "المتبقي على خدمات التخصص", type: "money", currencyKey: "currency" },
      { key: "ageDays", label: "أيام التأخير", type: "count" },
    ],
    rows: patientRows,
    filtersLabel: filtersLabelOf(filters, doctors),
  };
}

// ─── (RPT-SPEC) النشاط والتكاليف والأطباء داخل التخصص ────────────────────────

const SPECIALTY_EXTRA_NOTES = [
  "الإجراءات = بنود الزيارات الموقّعة بتخصص خدمتها (بالكمية)، والزيارات والمرضى من الزيارات نفسها في الفترة — بنود الزيارة المفتوحة لا تُعدّ.",
  "المفوتر = نصيب بنود التخصص من صافي فواتير الفترة بعد الخصم — بعملة الفاتورة.",
  "تكلفة المختبر بعملتها كما سُجّلت (بلا تحويل) في فترة إرسال الأمر — وما لم يُرسل بعد لا يُحسب؛ ويُنسب لتخصص زيارته إن كان واحدًا وإلا لنوع العمل، وما لا يُعرف تخصصه يبقى «بلا تخصص».",
  "تكلفة المواد = نسبة مواد التخصص السارية لحظة كل تحصيل × ذلك التحصيل — كما يحلّها محرّك العمولات؛ تعديل النسبة لا يعيد تسعير ما قبله.",
  "الصافي = التحصيل − المختبر − المواد، داخل كل عملة.",
];

interface SpecialtyExtras {
  activity: Map<string | null, ReturnType<typeof activityBySpecialty> extends Map<unknown, infer V> ? V : never>;
  invoiced: Map<string | null, Record<Currency, number>>;
  lab: Map<string | null, Record<Currency, number>>;
  material: Map<string | null, Record<Currency, number>>;
  /** (تخصص × طبيب) → مفوتر وتحصيل بعملاتهما، وعدد الإجراءات. */
  byDoctor: Map<string, { invoiced: Record<Currency, number>; collected: Record<Currency, number>; procedures: number }>;
}

function specialtyExtrasOf(ctx: ReportContext): SpecialtyExtras {
  const { from, to, doctorId } = ctx.filters;
  const extra = ctx.specialty ?? { procedures: [], labCosts: [], materialTimeline: new Map() as MaterialRateTimeline };
  const activity = activityBySpecialty(extra.procedures, from, to, doctorId ?? null);
  const lab = labCostBySpecialty(extra.labCosts, from, to, doctorId ?? null);

  const invoiced = new Map<string | null, Record<Currency, number>>();
  const byDoctor: SpecialtyExtras["byDoctor"] = new Map();
  const doctorEntry = (key: string) => {
    const entry = byDoctor.get(key) ?? { invoiced: emptySpecialtyRecord(), collected: emptySpecialtyRecord(), procedures: 0 };
    byDoctor.set(key, entry);
    return entry;
  };
  for (const patient of ctx.movements) {
    for (const invoice of patient.invoices) {
      if (invoice.date < from || invoice.date > to) continue;
      for (const line of invoice.lines) {
        const record = invoiced.get(line.category) ?? emptySpecialtyRecord();
        record[invoice.currency] += line.netMinor;
        invoiced.set(line.category, record);
        doctorEntry(specialtyDoctorKey(line.category, line.doctorId)).invoiced[invoice.currency] += line.netMinor;
      }
    }
  }
  const collectedByDoctor = attributeContext<string>(ctx, (line) => specialtyDoctorKey(line.category, line.doctorId)).collected;
  for (const [key, record] of collectedByDoctor) {
    if (key === null) continue;
    const entry = doctorEntry(key);
    for (const currency of CURRENCIES) entry.collected[currency] += record[currency];
  }
  for (const [key, count] of proceduresBySpecialtyDoctor(extra.procedures, from, to)) doctorEntry(key).procedures += count;

  /* نسبة المواد السارية **لحظة كل تحصيل** (كمحرّك العمولات): تعديلها منتصف الفترة لا يعيد
     تسعير ما قبله. ويومٌ بلا لحظةٍ معروفة يُحلّ بآخره بتوقيت المركز. */
  const material = new Map<string | null, Record<Currency, number>>();
  for (const patient of ctx.movements) {
    for (const part of collectedParts(attributionInputOf(patient), from, to, (line) => line.category)) {
      if (part.unattributed || part.key === null) continue;
      const rateBp = materialRateAsOf(extra.materialTimeline, part.key, part.at ?? `${part.date}T23:59:59+03:00`) ?? 0;
      if (!rateBp) continue;
      const record = material.get(part.key) ?? emptySpecialtyRecord();
      record[part.currency] += Math.round((part.amount * rateBp) / 10_000);
      material.set(part.key, record);
    }
  }
  return { activity, invoiced, lab, material, byDoctor };
}

function activitySection(extras: SpecialtyExtras, entries: [string | null, string][]) {
  const rows: ReportRow[] = [];
  for (const [code, label] of entries) {
    const activity = extras.activity.get(code);
    if (!activity) continue;
    rows.push({ specialtyLabel: label, procedures: activity.procedures, visits: activity.visits, patients: activity.patients, doctors: activity.doctors });
  }
  rows.sort((a, b) => Number(b.procedures) - Number(a.procedures));
  return {
    title: "النشاط حسب التخصص — الإجراءات والزيارات",
    columns: [
      { key: "specialtyLabel", label: "التخصص" },
      { key: "procedures", label: "الإجراءات", type: "count" as const },
      { key: "visits", label: "الزيارات", type: "count" as const },
      { key: "patients", label: "المرضى", type: "count" as const },
      { key: "doctors", label: "الأطباء", type: "count" as const },
    ],
    rows,
  };
}

function doctorSection(ctx: ReportContext, extras: SpecialtyExtras, onlySpecialty: string | null) {
  const rows: ReportRow[] = [];
  for (const [key, entry] of extras.byDoctor) {
    const { category, doctorId } = parseSpecialtyDoctorKey(key);
    if (onlySpecialty !== null && category !== onlySpecialty) continue;
    if (ctx.filters.doctorId && doctorId !== ctx.filters.doctorId) continue;
    const label = category ? CATEGORY_LABEL[category] ?? category : "بلا تخصص";
    const doctorName = doctorId !== null ? ctx.doctors.get(doctorId) ?? `#${doctorId}` : "بلا طبيب";
    let first = true;
    for (const currency of CURRENCIES) {
      if (entry.invoiced[currency] === 0 && entry.collected[currency] === 0 && !(first && entry.procedures > 0 && currency === CURRENCIES[0])) continue;
      rows.push({
        specialtyLabel: label,
        doctorName,
        currency,
        // الإجراءات لا عملة لها: تُكتب مرةً في أول سطرٍ للطبيب داخل التخصص.
        procedures: first ? entry.procedures : 0,
        invoicedMinor: entry.invoiced[currency],
        collectedMinor: entry.collected[currency],
      });
      first = false;
    }
  }
  rows.sort((a, b) => String(a.specialtyLabel).localeCompare(String(b.specialtyLabel), "ar")
    || Number(b.collectedMinor) - Number(a.collectedMinor));
  return {
    title: onlySpecialty ? "الأطباء في هذا التخصص" : "الأطباء داخل كل تخصص",
    columns: [
      { key: "specialtyLabel", label: "التخصص" },
      { key: "doctorName", label: "الطبيب" },
      { key: "currency", label: "العملة" },
      { key: "procedures", label: "الإجراءات", type: "count" as const },
      { key: "invoicedMinor", label: "المفوتر", type: "money" as const, currencyKey: "currency" },
      { key: "collectedMinor", label: "التحصيل", type: "money" as const, currencyKey: "currency" },
    ],
    rows,
  };
}

/**
 * (Reports R4 — RPT-12…14) إحصاءات تخصصٍ من بنوده لا من «المريض لديه هذا التخصص».
 * المرضى = من له بندٌ من التخصص في فواتير الفترة أو خطةٌ منه بدأت في الفترة؛ والتحصيل
 * والمتبقي نصيب بنود التخصص وحدها؛ وقيمة الخطة نصيب بنودها من التخصص.
 */
function specialtyStats(ctx: ReportContext, code: string | null, money?: LineAttribution<string>) {
  const { filters } = ctx;
  const { from, to } = filters;
  const attribution = money ?? attributeContext<string>(ctx, (line) => line.category);
  const patients = new Set<number>();
  const plansValueByCurrency = emptyCurrencyRecord();
  let completedPlans = 0;
  let stoppedPlans = 0;

  for (const patient of ctx.movements) {
    const hasLine = patient.invoices.some((invoice) => invoice.date >= from && invoice.date <= to
      && invoice.lines.some((line) => line.category === code));
    let hasPlan = false;
    for (const plan of patient.plans) {
      if (plan.startDate < from || plan.startDate > to) continue;
      const share = plan.categoryShares.filter((item) => item.category === code).reduce((sum, item) => sum + item.minor, 0);
      if (share <= 0 && !(code !== null && plan.categories.includes(code))) continue;
      hasPlan = true;
      // (P-01/D-1) قيمة الخطة بعملة اتفاقها — ونصيب التخصص منها فقط.
      plansValueByCurrency[plan.currency] += share;
      if (plan.status === "completed") completedPlans++;
      if (plan.status === "stopped") stoppedPlans++;
    }
    if (hasLine || hasPlan) patients.add(patient.patientId);
  }
  const byId = movementIndex(ctx);
  const members = [...patients].map((id) => byId.get(id)).filter((patient): patient is PatientMovement => Boolean(patient));
  return {
    patients: members.length,
    activePatients: members.filter((patient) => patient.status === "active").length,
    newPatients: members.filter((patient) => patient.createdDate !== null && patient.createdDate >= from && patient.createdDate <= to).length,
    plansValueByCurrency,
    collectedByCurrency: attribution.collected.get(code) ?? emptyCurrencyRecord(),
    debtByCurrency: attribution.remaining.get(code) ?? emptyCurrencyRecord(),
    completedPlans,
    stoppedPlans,
  };
}

// ─── التقرير حسب الطبيب ──────────────────────────────────────────────────────

export function doctorReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors, commissions } = ctx;
  const { from, to } = filters;
  const rows: ReportRow[] = [];
  const engineRow = (doctorId: number, currency: Currency) =>
    ctx.commissionRows?.find((row) => row.doctorId === doctorId && row.currency === currency);
  const inSpecialty = (category: string | null) => !filters.specialty || category === filters.specialty;

  /* التحصيل والمتبقي من البنود (قاعدة FIFO لمحرك العمولات) — ما ليس في التخصص المختار
     يُسند إلى مفتاحٍ مهمل فلا يدخل صفَّ أي طبيب. */
  const OUTSIDE = -1;
  const money = attributeContext<number>(ctx, (line) => (inSpecialty(line.category) ? line.doctorId : OUTSIDE));

  // مرضى الطبيب في الفترة: من عمل لهم (بند في فاتورة الفترة) أو زاروه (زيارة الفترة) — RPT-08.
  const patientsOf = new Map<number, Set<number>>();
  const workOf = new Map<number, Record<Currency, number>>();
  const proceduresOf = new Map<number, number>();
  const touch = (doctorId: number, patientId: number) => {
    const set = patientsOf.get(doctorId) ?? new Set<number>();
    set.add(patientId);
    patientsOf.set(doctorId, set);
  };
  const createdById = new Map(ctx.movements.map((patient) => [patient.patientId, patient.createdDate]));
  for (const patient of ctx.movements) {
    for (const invoice of patient.invoices) {
      if (invoice.date < from || invoice.date > to) continue;
      for (const line of invoice.lines) {
        if (line.doctorId === null || !inSpecialty(line.category)) continue;
        touch(line.doctorId, patient.patientId);
        const work = workOf.get(line.doctorId) ?? emptyCurrencyRecord();
        work[invoice.currency] += line.netMinor; // RPT-11: نصيب بنده من الصافي لا الفاتورة كاملة
        workOf.set(line.doctorId, work);
        proceduresOf.set(line.doctorId, (proceduresOf.get(line.doctorId) ?? 0) + line.quantity);
      }
    }
  }
  if (!filters.specialty) {
    for (const visit of ctx.visits) {
      if (visit.date < from || visit.date > to || visit.doctorId === null || visit.patientId === null) continue;
      if (!createdById.has(visit.patientId)) continue; // خارج فلتر حالة المريض
      touch(visit.doctorId, visit.patientId);
    }
  }

  for (const [doctorId, doctorName] of doctors) {
    if (filters.doctorId && doctorId !== filters.doctorId) continue;
    const patients = patientsOf.get(doctorId) ?? new Set<number>();
    const newPatients = [...patients].filter((id) => {
      const created = createdById.get(id);
      return created !== null && created !== undefined && created >= from && created <= to;
    }).length;
    const procedures = proceduresOf.get(doctorId) ?? 0;
    const work = workOf.get(doctorId) ?? emptyCurrencyRecord();
    const collected = money.collected.get(doctorId) ?? emptyCurrencyRecord();
    const debt = money.remaining.get(doctorId) ?? emptyCurrencyRecord();
    if (patients.size === 0 && procedures === 0 && CURRENCIES.every((currency) => collected[currency] === 0 && debt[currency] === 0)) continue;

    // صفٌّ لكل (طبيب × عملة نشطة) — والمستحق من محرّك العمولات داخل العملة نفسها.
    let wrote = false;
    for (const currency of CURRENCIES) {
      const fromEngine = engineRow(doctorId, currency);
      if (work[currency] === 0 && collected[currency] === 0 && debt[currency] === 0 && !fromEngine) continue;
      wrote = true;
      rows.push({
        doctorId,
        doctorName,
        currency,
        patients: patients.size,
        newPatients,
        procedures,
        workMinor: work[currency],
        collectedMinor: collected[currency],
        debtMinor: debt[currency],
        commissionPercent: fromEngine?.commissionPercent ?? commissions.get(doctorId) ?? 0,
        duesMinor: fromEngine?.netEarnedMinor ?? 0,
      });
    }
    if (!wrote) {
      rows.push({
        doctorId, doctorName, currency: base, patients: patients.size, newPatients, procedures,
        workMinor: 0, collectedMinor: 0, debtMinor: 0,
        commissionPercent: commissions.get(doctorId) ?? 0, duesMinor: 0,
      });
    }
  }

  // ما لا طبيب له (بندٌ بلا طبيب) يظهر صفًّا صريحًا لحفظ مجموع التسويات بعملة الحساب.
  if (!filters.doctorId) {
    const orphanCollected = money.collected.get(null) ?? emptyCurrencyRecord();
    const orphanDebt = money.remaining.get(null) ?? emptyCurrencyRecord();
    for (const currency of CURRENCIES) {
      if (orphanCollected[currency] === 0 && orphanDebt[currency] === 0) continue;
      rows.push({
        doctorId: null, doctorName: "بنود بلا طبيب محدد", currency,
        patients: null, newPatients: null, procedures: null,
        workMinor: 0, collectedMinor: orphanCollected[currency], debtMinor: orphanDebt[currency],
        commissionPercent: null, duesMinor: 0,
      });
    }
  }

  // (P-01/D-1) الترتيب داخل كل عملة — العملات بترتيب الدلاء.
  rows.sort((a, b) => {
    const currencyOrder = CURRENCIES.indexOf(a.currency as Currency) - CURRENCIES.indexOf(b.currency as Currency);
    if (currencyOrder !== 0) return currencyOrder;
    if (a.doctorId === null) return 1;
    if (b.doctorId === null) return -1;
    return Number(b.workMinor) - Number(a.workMinor);
  });

  const sumColumn = (key: string): Record<Currency, number> => {
    // نجمع داخل الدلو: كل صفٍّ يحمل عملته.
    const result = emptyCurrencyRecord();
    for (const row of rows) result[row.currency as Currency] += Number(row[key] ?? 0);
    return result;
  };

  return {
    report: "doctor",
    title: "التقرير حسب الطبيب",
    subtitle: "إنتاجية كل طبيب من بنوده، وما حُصّل من أعماله وما بقي عليها — لكل عملة دلوها",
    periodLabel: `${formatArabicDate(from)} → ${formatArabicDate(to)}`,
    from, to, baseCurrency: base,
    kpis: [
      countKpi("doctors", "أطباء نشطون", new Set(rows.filter((row) => row.doctorId !== null).map((row) => row.doctorId)).size),
      ...moneyKpis("work", "قيمة الأعمال", sumColumn("workMinor")),
      ...moneyKpis("collected", "المحصّل من الأعمال", sumColumn("collectedMinor"), "good"),
      ...moneyKpis("unattributed", "تحصيل غير منسوب لبند", money.unattributedCollected, "info",
        "دفعات سدّدت رصيدًا افتتاحيًّا أو بقيت رصيدًا دائنًا للمريض — لا طبيب لها"),
      ...moneyKpis("dues", "مستحقات الأطباء (عمولات)", sumColumn("duesMinor"), "info",
        "من محرّك العمولات: التحصيل الفعلي بعد خصم المختبر، بالنسبة السارية وقت التحصيل"),
    ],
    columns: [
      { key: "doctorName", label: "الطبيب" },
      { key: "currency", label: "العملة" },
      { key: "patients", label: "مرضاه في الفترة", type: "count" },
      { key: "newPatients", label: "جدد", type: "count" },
      { key: "procedures", label: "إجراءاته", type: "count" },
      { key: "workMinor", label: "قيمة أعماله", type: "money", currencyKey: "currency" },
      { key: "collectedMinor", label: "المحصّل من أعماله", type: "money", currencyKey: "currency" },
      { key: "debtMinor", label: "المتبقي على أعماله", type: "money", currencyKey: "currency" },
      { key: "commissionPercent", label: "نسبة العمولة", type: "percent" },
      { key: "duesMinor", label: "مستحق الطبيب", type: "money", currencyKey: "currency" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "مرضاه = من عمل لهم بندًا في فواتير الفترة أو زاروه في الفترة — لا علاقةٌ تاريخية سابقة.",
      "قيمة أعماله = نصيب بنوده من صافي الفاتورة بعد الخصم؛ فاتورة بطبيبين تُقسم على بنود كلٍّ منهما.",
      "المحصّل والمتبقي يُسندان إلى البنود بقاعدة محرّك العمولات: FIFO داخل كل عملة، والرصيد الافتتاحي أولًا، ثم يُقسم على البنود بنسبة صافيها.",
      "المحصّل من الأعمال والتحصيل غير المنسوب مقاسان بعملة تسوية الحساب؛ تقرير التحصيل يعرض مبالغ السندات بعملتها الأصلية، وقد تختلف القيم عند اختلاف العملتين.",
    ],
  };
}

// ─── كشف عمولات الأطباء ──────────────────────────────────────────────────────

export function doctorCommissionStatementReport(ctx: ReportContext): ReportResult {
  const { filters, base, doctors } = ctx;
  const source = ctx.commissionRows ?? [];
  const filtered = filters.doctorId
    ? source.filter((row) => row.doctorId === filters.doctorId)
    : source;

  const accrued = emptyCurrencyRecord();
  const earned = emptyCurrencyRecord();
  const paid = emptyCurrencyRecord();
  const due = emptyCurrencyRecord();
  const rows: ReportRow[] = [];

  for (const row of filtered) {
    accrued[row.currency] += row.accruedMinor;
    earned[row.currency] += row.earnedMinor;
    paid[row.currency] += row.paidMinor;
    due[row.currency] += row.dueMinor;
    rows.push({
      doctorId: row.doctorId,
      doctorName: row.doctorName,
      currency: row.currency,
      commissionPercent: row.commissionPercent,
      accruedMinor: row.accruedMinor,
      earnedMinor: row.earnedMinor,
      paidMinor: row.paidMinor,
      dueMinor: row.dueMinor,
      statusLabel: row.dueMinor > 0 ? "مستحق للصرف" : row.dueMinor < 0 ? "مصروف بزيادة" : "مسدّد",
    });
  }

  rows.sort((a, b) =>
    String(a.doctorName).localeCompare(String(b.doctorName), "ar")
    || String(a.currency).localeCompare(String(b.currency)));

  return {
    report: "doctor-commission",
    title: filters.doctorId ? "كشف عمولة الطبيب" : "كشف عمولات الأطباء",
    subtitle: "من محرك العمولات الكانوني: التحصيل الفعلي، التكلفة، المصروف، وصافي المستحق — دون صيغة حساب موازية",
    periodLabel: `${formatArabicDate(filters.from)} → ${formatArabicDate(filters.to)}`,
    from: filters.from,
    to: filters.to,
    baseCurrency: base,
    kpis: [
      ...moneyKpis("accrued", "العمولة على المفوتر", accrued, undefined,
        "نسبة الطبيب من قيمة أعماله المفوترة — قبل التحصيل"),
      ...moneyKpis("earned", "العمولة المكتسبة", earned, "good"),
      ...moneyKpis("paid", "المصروف للأطباء", paid, "info"),
      ...moneyKpis("due", "صافي المستحق", due, "warn"),
      countKpi("doctors", "الأطباء", new Set(filtered.map((row) => row.doctorId)).size),
    ],
    columns: [
      { key: "doctorName", label: "الطبيب" },
      { key: "currency", label: "العملة" },
      { key: "commissionPercent", label: "النسبة %", type: "percent" },
      { key: "accruedMinor", label: "العمولة على المفوتر", type: "money", currencyKey: "currency" },
      { key: "earnedMinor", label: "العمولة المكتسبة", type: "money", currencyKey: "currency" },
      { key: "paidMinor", label: "المصروف", type: "money", currencyKey: "currency" },
      { key: "dueMinor", label: "الصافي المستحق", type: "money", currencyKey: "currency" },
      { key: "statusLabel", label: "الحالة" },
    ],
    rows,
    filtersLabel: filtersLabelOf(filters, doctors),
    notes: [
      "المبالغ لا تُجمع بين العملات؛ كل عملة دفتر مستقل.",
      "المصدر هو commissionReport نفسه المستخدم في شاشة المالية، لذلك لا توجد معادلة عمولة ثانية داخل مركز التقارير.",
      "القيمة السالبة في صافي المستحق تعني أن الطبيب صُرف له أكثر من المستحق وتبقى كمديونية عليه ولا تُصفّر.",
    ],
    actions: [
      { label: "إدارة عمولات الأطباء", href: "/finance/commissions" },
    ],
  };
}
