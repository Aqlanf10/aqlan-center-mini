import { expenseAction } from "./staff-expense-policy";
import { financeLeafRouteActions } from "./staff-access-finance-leaves";
import { clinicalFullRouteActions } from "./staff-access-clinical-full";
import { operationsRouteActions } from "./staff-access-operations";
import { shiftAction } from "./staff-shift-policy";
import { historyRouteActions } from "./staff-history-access-routes";
import { taskRouteActions } from "./staff-access-tasks";
import { inventoryOperationRouteActions } from "./inventory-domain/staff-actions";
import { sectionActions as clinicSections } from "./staff-access-clinic";
import { labOrderGrants, labPrintGrant } from "./staff-access-lab";
import type { StaffAccessOverrides } from "./staff-access-types";

const receipt = ["finance.receipts.print-own", "finance.receipts.print-others"];
const reads: Record<string, readonly string[]> = {
  "/inventory/suppliers": ["finance.suppliers.view"],
  "/api/inventory/supplier-commands": ["finance.suppliers.view"],
  "/finance/accounting": ["finance.journal.post", "reports.financial.view"],
  "/api/accounting": ["reports.financial.view"],
  "/staff/expenses": Object.values(expenseAction),
  "/api/expenses": [expenseAction.view],
  "/api/expenses/[id]/attachments": [expenseAction.view],
  "/api/expense-attachments/[id]": [expenseAction.view],
  "/print/voucher/[id]": [expenseAction.print],
  "/staff/shifts": [shiftAction.operate, shiftAction.view],
  "/api/shifts": [shiftAction.operate, shiftAction.view],
  "/print/shift/[id]": [shiftAction.print],
  "/lab": [...Object.values(labOrderGrants), labPrintGrant],
  "/print/lab/[id]": [labPrintGrant],
  "/staff-clinic": Object.values(clinicSections),
  "/staff/referrals": ["appointments.referrals.view"],
  "/api/staff/referrals": ["appointments.referrals.view"],
  "/staff/intake": ["patients.create", "appointments.create", "appointments.reschedule", "appointments.cancel"],
  "/staff/history": ["patients.history.view", "finance.legacy.record", "finance.legacy.void", "patients.history.record", "patients.history.correct"],
  "/staff/finance": ["finance.invoices.view", "finance.invoices.print", "finance.payments.view","finance.invoices.correct", "finance.invoices.mark-paid", "finance.invoices.cancel", "finance.invoices.create", "finance.payments.collect", ...receipt, "finance.patient-ledger.view", "finance.lab-price-list.view"],
  "/finance/reports": ["finance.clinic-revenue-summary.view"],
  "/api/finance/report": ["finance.clinic-revenue-summary.view"],
  "/api/invoices": ["finance.invoices.view"],
  "/api/invoices/[id]": ["finance.invoices.view"],
  "/print/invoice/[id]": ["finance.invoices.print"],
  "/api/payments": ["finance.payments.view"],
  "/api/lab/pricing": ["finance.lab-price-list.view"],
  "/settings/lab-pricing": ["finance.lab-prices.edit"],
  "/print/receipt/[id]": receipt,
  "/print/prescription/[id]": ["clinical.prescriptions.print"],
  "/api/patients/[id]/balance": ["finance.patient-ledger.view"],
  "/api/invoices/[id]/correct": ["finance.invoices.correct"],
  "/api/patients/[id]/tags": ["patients.tags.edit"],
  "/api/patients/[id]/vitals": ["clinical.vitals.view"],
  "/api/patients/[id]/medical-history": ["clinical.medical-history.view"],
  "/api/patients/[id]/chart": ["clinical.chart.view"],
  "/api/patients/[id]/documents": ["clinical.documents.view"],
  "/api/documents/[id]": ["clinical.documents.view"],
  "/api/patients/[id]/prescriptions": ["clinical.prescriptions.view"],
  "/inventory": ["inventory.references.view"],
  "/api/inventory": ["inventory.references.view"],
  "/api/inventory/purchase-receipts": ["inventory.purchase-receipts.view"],
  "/hr/directory": ["hr.directory.view"],
  "/api/hr/directory": ["hr.directory.view"],
  "/hr/leaves": ["hr.leaves.view"],
  "/api/hr/leaves": ["hr.leaves.view"],
  "/api/hr/leaves/balances": ["hr.leaves.view"],
  "/api/hr/leaves/[id]": ["hr.leaves.view"],
  "/settings/appointment-services": ["settings.appointment-services.view"],
  "/api/settings/appointment-services": ["settings.appointment-services.view"],
};
const posts: Record<string, readonly string[]> = {
  "/api/inventory/supplier-commands": ["inventory.supplier-invoices.record", "inventory.supplier-invoices.cancel"],
  "/api/expenses": [expenseAction.create],
  "/api/expenses/quote": [expenseAction.create],
  "/api/expenses/[id]/attachments": [expenseAction.create],
  "/api/shifts": [shiftAction.operate],
  "/api/accounting": ["finance.journal.post"],
  "/api/lab/pricing": ["finance.lab-prices.edit"],
  "/api/referrals/[id]/transition": ["appointments.referrals.schedule"],
  "/api/invoices": ["finance.invoices.create"],
  "/api/invoices/[id]/correct": ["finance.invoices.correct"],
  "/api/payments/attempts/retire": ["finance.payments.collect"],
  "/api/patients": ["patients.create"],
  "/api/patients/[id]/vitals": ["clinical.vitals.record"],
  "/api/patients/[id]/medical-history": ["clinical.medical-history.record"],
  "/api/appointments": ["appointments.create"],
  "/api/waiting-list": ["waiting.entries.create"],
  "/api/inventory/[id]/movements": ["inventory.purchases.record"],
  "/api/payments": ["finance.payments.collect"],
  "/api/print-log": [expenseAction.print, "finance.invoices.print", ...receipt, "clinical.prescriptions.print"],
  "/api/staff-clinic/patient": ["appointments.arrive"],
  "/api/patients/[id]/documents": ["clinical.documents.upload"],
  "/api/inventory": ["inventory.items.create"],
  "/api/hr/leaves": ["hr.leaves.request"],
  "/api/settings/appointment-services": ["settings.appointment-services.create"],
};

/** Only routes whose handler also verifies the current action and resource.
 * Never admit sibling actions or a prefix of an existing workspace. */
export function staffRouteActions(pathname: string, method: string, query = new URLSearchParams()): readonly string[] {
  const path = pathname.replace(/\/$/, "").replace(/\/\d+(?=\/|$)/g, "/[id]");
  const verb = method === "HEAD" ? "GET" : method;
  return [...new Set([
    ...financeLeafRouteActions(path, verb), ...clinicalFullRouteActions(path, verb), ...operationsRouteActions(path, verb, query),
    ...existingRouteActions(path, verb, query),
  ])];
}
function existingRouteActions(path: string, method: string, query: URLSearchParams): readonly string[] {
  const historyActions = historyRouteActions(path, method);
  if (historyActions.length) return historyActions;
  const taskActions = taskRouteActions(path, method);
  if (taskActions.length) return taskActions;
  const inventoryActions = inventoryOperationRouteActions(path, method, query);
  if (inventoryActions.length) return inventoryActions;
  if (method === "GET" || method === "HEAD") {
    if (query.getAll("report").length === 1 && query.get("report") === "expense-payees") {
      if (path === "/print/report") return ["finance.expense-payees.print"];
      if (path === "/reports") return ["finance.expense-payees.view"];
      if (path === "/api/reports") return [query.has("format") ? "finance.expense-payees.export" : "finance.expense-payees.view"];
    }
    if (path === "/api/lab" && query.get("view") === "order-cost") return [labOrderGrants.cost];
    if (path === "/api/invoices/[id]" && query.get("view") === "manual-settlement") return ["finance.invoices.mark-paid"];
    if (path === "/api/invoices/[id]" && query.get("view") === "cancellation") return ["finance.invoices.cancel"];
    if (path === "/api/patients/[id]/balance" && query.get("view") === "identity") return ["finance.invoices.create", "finance.payments.collect"];
    if (path === "/api/staff-clinic/patient") {
      const view = query.get("view") ?? "";
      return Object.hasOwn(clinicSections, view) ? [clinicSections[view as keyof typeof clinicSections]] : [];
    }
    return Object.hasOwn(reads, path) ? reads[path] : [];
  }
  if (query.get("view") === "operations") {
    if (method === "POST" && path === "/api/lab") return [labOrderGrants.create];
    if (method === "PATCH" && path === "/api/lab/[id]") return [labOrderGrants.track, labOrderGrants.pending, labOrderGrants.dispatched];
  }
  if ((method === "PUT" || method === "DELETE") && path === "/api/lab/pricing/[id]") return ["finance.lab-prices.edit"];
  if (method === "DELETE" && path === "/api/expenses") return [expenseAction.void];
  if (method === "POST") return Object.hasOwn(posts, path) ? posts[path] : [];
  if (method === "PATCH" && path === "/api/shifts") return [shiftAction.operate];
  if (method === "PATCH" && path === "/api/appointments/[id]" && query.get("view") === "scheduling") return ["appointments.reschedule", "appointments.cancel"];
  if (method === "PATCH" && path === "/api/referrals/[id]") return ["appointments.referrals.close"];
  if (method === "PATCH" && path === "/api/patients/[id]/tags") return ["patients.tags.edit"];
  if (method === "PATCH" && path === "/api/invoices/[id]") return ["finance.invoices.cancel", "finance.invoices.mark-paid"];
  if (method === "PATCH" && path === "/api/waiting-list/[id]") return ["waiting.entries.edit-preferences", "waiting.entries.close"];
  if (method === "PATCH" && path === "/api/inventory/[id]") return ["inventory.items.edit", "inventory.items.set-active"];
  if (method === "PATCH" && path === "/api/settings/appointment-services/[id]") {
    return ["settings.appointment-services.edit", "settings.appointment-services.set-active"];
  }
  return [];
}

export function hasStaffRouteGrant(overrides: StaffAccessOverrides | undefined, path: string): boolean {
  const [pathname, query] = path.split("?", 2);
  return staffRouteActions(pathname, "GET", new URLSearchParams(query)).some(key => overrides?.[key] === true);
}
