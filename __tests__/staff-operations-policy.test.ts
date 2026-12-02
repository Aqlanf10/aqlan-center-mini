import { dailyClinicAllowed, scopeReportFilters, unifiedReportAllowed } from "../lib/staff-unified-report-policy";
import { describe, expect, it } from "vitest";
import { hrReportRights, messageRights, operationsRouteActions } from "../lib/staff-access-operations";
import { mayViewSettings, settingRights } from "../lib/staff-settings-key-policy";

describe("staff operations preserve independent decisions", () => {
  const cashier = { role: "cashier" };
  it("limits an individually granted inbox to the employee's own direct threads", () => {
    const reader = { ...cashier, staffAccessOverrides: { "communications.messages.view": true } };
    expect(messageRights(reader)).toMatchObject({ view: true, clinical: false, send: false, edit: false, remove: false, external: false });
    expect(messageRights({ ...reader, staffAccessOverrides: { ...reader.staffAccessOverrides, "communications.messages.send": true } }).send).toBe(true);
    expect(messageRights({ role: "admin", staffAccessOverrides: { "communications.messages.view": false } })).toMatchObject({ view: false, send: false, edit: false, remove: false, external: true });
    expect(operationsRouteActions("/api/messages","DELETE")).toEqual(["communications.messages.delete-own"]);
  });
  it("keeps staff headcount separate from named contracts, payroll and prints", () => {
    expect(hrReportRights({ ...cashier, staffAccessOverrides: { "hr.reports.workforce": true } })).toMatchObject({ workforce: true, contracts: false, payroll: false, printStaff: false });
    expect(hrReportRights({ role: "admin", staffAccessOverrides: { "hr.reports.payroll": false, "hr.contracts.print": false } })).toMatchObject({ workforce: true, contracts: true, payroll: false, printContracts: false });
  });
  it("makes a safe aggregate available independently of clinic-wide detail, printing and downloads", () => {
    const view = { "reports.unified.view":true };
    const reader = { ...cashier, staffAccessOverrides:view };
    expect(unifiedReportAllowed(reader, "chair-utilization", "view")).toBe(true);
    expect(unifiedReportAllowed(reader, "chair-utilization", "print")).toBe(false);
    expect(unifiedReportAllowed(reader, "chair-utilization", "export")).toBe(false);
    expect(unifiedReportAllowed(reader, "options", "view")).toBe(false);
    const candidate = new URLSearchParams({report:"chair-utilization",preset:"today",doctorId:"42",patientId:"77",receivedBy:"synthetic"});
    expect(scopeReportFilters(reader,"chair-utilization",candidate).toString()).toBe("report=chair-utilization&preset=today");
    expect(scopeReportFilters({role:"admin"},"chair-utilization",candidate)).toBe(candidate);
    expect(unifiedReportAllowed({...cashier,staffAccessOverrides:{...view,"reports.unified.export":true}}, "chair-utilization", "export")).toBe(true);
    expect(unifiedReportAllowed({...cashier,staffAccessOverrides:{...view,"reports.unified.export":true}}, "daily", "export")).toBe(false);
    expect(dailyClinicAllowed({...cashier,staffAccessOverrides:{"reports.daily-clinic.view":true}}, "print")).toBe(false);
    expect(dailyClinicAllowed({...cashier,staffAccessOverrides:{"reports.daily-clinic.view":true,"reports.daily-clinic.print":true}}, "print")).toBe(true);
    expect(messageRights({...cashier,staffAccessOverrides:{"communications.outbound.view":true,"communications.outbound.send":true}})).toMatchObject({external:true,externalSend:true,view:false});
  });
  it("keeps an operational setting grant out of finance and verified-owner keys", () => {
    const granted = { ...cashier, staffAccessOverrides: { "settings.view": true, "settings.operational.edit": true } };
    expect(mayViewSettings(cashier)).toBe(false);
    expect(settingRights(granted, "clinic.address", false)).toEqual({ read: true, write: true });
    expect(settingRights(granted, "finance.rate.USD", false)).toEqual({ read: false, write: false });
    expect(settingRights(granted, "workflow.doctor_financial_view", false)).toEqual({ read: false, write: false });
    expect(settingRights({ role: "admin" }, "workflow.doctor_financial_view", false).write).toBe(false);
    expect(settingRights({ role: "admin" }, "workflow.doctor_financial_view", true).write).toBe(true);
    expect(settingRights({ role: "admin", staffAccessOverrides: { "settings.view": false } }, "clinic.address", true)).toEqual({ read: false, write: false });
  });
});
