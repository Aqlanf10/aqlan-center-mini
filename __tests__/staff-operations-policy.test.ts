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
