import type { SessionPayload } from "./auth";
import { CLINIC_TIME_ZONE, ensureSchema, getPool } from "./db";
import { loadDisbursementReport } from "./report-disbursements";
import { reportCsv, reportExcel } from "./report-export";
import { applyReportView, parseReportView } from "./report-view";
import { dbTodayISO, parseFilters, ReportInputError, validateDisbursementDays } from "./reports";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess } from "./staff-access-error";
import { expenseReportAllowed, type ExpenseReportOperation } from "./staff-expense-report-policy";
import { withTransaction } from "./transactions";

export async function readExpensePayees(session: SessionPayload, params: URLSearchParams, operation: ExpenseReportOperation) {
  if (!expenseReportAllowed(session, operation)) refuseStaffAccess("forbidden");
  await ensureSchema();
  return withTransaction(getPool(), async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const fresh = await revalidateSessionInTransaction(session, client, "snapshot");
    if (!fresh) refuseStaffAccess("session-expired");
    if (!expenseReportAllowed(fresh, operation)) refuseStaffAccess("forbidden");
    if (params.get("report") !== "expense-payees") throw new ReportInputError("اختر تقرير المصروفات حسب المستفيد والبند.");
    const filters = parseFilters(params, await dbTodayISO(client));
    validateDisbursementDays("expense-payees", filters.from, filters.to);
    return loadDisbursementReport("expense-payees", filters, CLINIC_TIME_ZONE, client);
  });
}

export function unifiedReportFile(report: Awaited<ReturnType<typeof readExpensePayees>>, params: URLSearchParams, format: "csv" | "xls") {
  const view = applyReportView(report.columns ?? [], report.rows ?? [], parseReportView(params), report.baseCurrency);
  const body = format === "csv" ? reportCsv(view.columns, view.rows, report.baseCurrency) : reportExcel(view.columns, view.rows, report.baseCurrency);
  return new Response(body, {headers:{
    "Content-Type": format === "csv" ? "text/csv;charset=utf-8" : "application/vnd.ms-excel;charset=utf-8",
    "Content-Disposition": `attachment; filename="${report.report}.${format}"`,
    "Cache-Control": "private, no-store, max-age=0", "Vary":"Cookie, Authorization",
  }});
}
