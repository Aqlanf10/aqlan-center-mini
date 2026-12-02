import { readExpensePayees } from "@/lib/staff-expense-report-access";
import { scopeReportFilters, unifiedReportAllowed } from "@/lib/staff-unified-report-policy";
import { StaffAccessError } from "@/lib/staff-access-error";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { notFound } from "next/navigation";
import { TaskPrintControl } from "@/app/print/hr/tasks/TaskPrintControl";
import { PrintableReportDocument } from "@/components/reports/PrintableReportDocument";
import { projectReportForRole, isDisbursementReport } from "@/lib/report-access";
import { buildReport, dbTodayISO, parseFilters, ReportInputError, validateCustomReportRange } from "@/lib/reports";
import { CLINIC_TIME_ZONE, getSettingsSafe } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { parseReportView } from "@/lib/report-view";

export const dynamic = "force-dynamic";

type SearchValue = string | string[] | undefined;

function toParams(source: Record<string, SearchValue>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") params.set(key, value);
    else if (Array.isArray(value) && value.length > 0) params.set(key, value[0]);
  }
  return params;
}

export default async function OfficialReportPrintPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchValue>>;
}) {
  const session = await requireSession();
  if (!session) notFound();

  const search = await searchParams;
  const params = toParams(search);
  const report = params.get("report") ?? "daily";
  if ((report === "patient-statement" && !await staffActionAllowed(session, "finance.patient-ledger.view", true)) || !unifiedReportAllowed(session, report, "print") || report === "options") notFound();

  let settings: Awaited<ReturnType<typeof getSettingsSafe>>;
  let result: Awaited<ReturnType<typeof buildReport>>;
  try {
    if (isDisbursementReport(report)) {
      for (const key of ["report", "currency", "preset", "from", "to", "expenseRecipient", "expenseCategory"]) {
        const values = search[key];
        if (Array.isArray(values) && values.length > 1) notFound();
      }
    }
    if (report === "debt" || isDisbursementReport(report)) validateCustomReportRange(params);
    settings = await getSettingsSafe();
    result = report === "expense-payees" ? await readExpensePayees(session, params, "print")
      : projectReportForRole(await buildReport(report, parseFilters(scopeReportFilters(session, report, params), await dbTodayISO()), session.role), session.role);
  } catch (error) {
    if (error instanceof ReportInputError || error instanceof StaffAccessError) notFound();
    throw error;
  }

  // (Reports R3) عرض المستخدم نفسه (الأعمدة وترتيبها، الترتيب، التجميع) — طبقة عرضٍ لا حساب.
  const view = parseReportView(params);

  const generatedAt = new Intl.DateTimeFormat("ar-YE", {
    timeZone: CLINIC_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date());

  return (
    <>
      <TaskPrintControl printNow={params.get("print") === "1"} />
      <PrintableReportDocument
        result={result}
        settings={settings}
        generatedAt={generatedAt}
        generatedBy={session.username}
        view={view}
      />
    </>
  );
}
