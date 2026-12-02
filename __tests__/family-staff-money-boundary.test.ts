import { expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { PatientFamilyRecord } from "../lib/db";
const { readBalances, readMoney, inScope } = vi.hoisted(() => ({ readBalances: vi.fn(), readMoney: vi.fn(), inScope: vi.fn() }));
vi.mock("../lib/db", () => ({ familyMemberBalances: readBalances }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: inScope, canViewPatientMoney: readMoney }));
import { familyViewOf } from "../lib/family-view";

const family = {
  id: 123, name: "Synthetic household", note: null, createdBy: "fixture", createdAt: "2030-01-01",
  guarantor: { kind: "external", patientId: null, patientNumber: null, name: "Synthetic guarantor", phone: "0000000" },
  members: [31, 32].map(id => ({ id, patientNumber: String(id), fullName: "Synthetic member", phone: null, role: null })),
} satisfies PatientFamilyRecord;

it.each(["reception", "cashier", "accountant", "admin"] as const)("honors a member money denial in a %s household aggregate", async role => {
  readBalances.mockClear();
  readMoney.mockImplementation(async (_session, id) => id === 31);
  const session = { role, username: "synthetic", userId: 1 } as SessionPayload;
  const result = await familyViewOf(session, family);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("Expected a permitted administrative family view");
  expect(result.view.canSeeMoney).toBe(false);
  expect(result.view).not.toHaveProperty("totals");
  expect(result.view.guarantor.phone).toBeNull();
  expect(result.view.members.every(member => !Object.hasOwn(member, "balances"))).toBe(true);
  expect(readBalances).not.toHaveBeenCalled();
});


it.each([family, { ...family, members: [] }])("acknowledges a family mutation without a ledger lookup", async record => {
  readMoney.mockClear();
  readBalances.mockClear();
  const session = { role: "admin", username: "synthetic", userId: 1 } as SessionPayload;
  const result = await familyViewOf(session, record, "write");
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("Expected a family acknowledgment");
  expect(result.view.canSeeMoney).toBe(false);
  expect(result.view.guarantor.phone).toBeNull();
  expect(result.view).not.toHaveProperty("totals");
  expect(result.view.members.every(member => !Object.hasOwn(member, "balances"))).toBe(true);
  expect(readMoney).not.toHaveBeenCalled();
  expect(readBalances).not.toHaveBeenCalled();
});

it("discloses only in-scope members and conceals an out-of-scope guarantor", async () => {
  const session = { role: "doctor", username: "synthetic", userId: 1 } as SessionPayload;
  const scopedFamily = { ...family, guarantor: {
    kind: "patient" as const, patientId: 32, patientNumber: "32", name: "Synthetic hidden guarantor", phone: "0000000",
  } };
  inScope.mockImplementation(async (_session, id) => id === 31);
  readMoney.mockResolvedValue(true);
  readBalances.mockResolvedValue(new Map([[31, [{ currency: "SAR", balanceMinor: 143 }]]]));
  const result = await familyViewOf(session, scopedFamily);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("Expected the visible household member");
  expect(result.view.members.map(member => member.id)).toEqual([31]);
  expect(result.view.guarantor).toEqual({ kind: "patient", patientId: null, patientNumber: null, name: null, phone: null, hidden: true });
  expect(result.view.totals).toEqual([{ currency: "SAR", balanceMinor: 143 }]);
  expect(readBalances).toHaveBeenLastCalledWith([31]);

  inScope.mockResolvedValue(false);
  readBalances.mockClear();
  expect(await familyViewOf(session, scopedFamily)).toEqual({ ok: false, reason: "not_found" });
  expect(readBalances).not.toHaveBeenCalled();
});
