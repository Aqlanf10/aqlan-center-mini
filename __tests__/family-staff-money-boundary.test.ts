import { expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { PatientFamilyRecord } from "../lib/db";
const { readBalances, readMoney } = vi.hoisted(() => ({ readBalances: vi.fn(), readMoney: vi.fn() }));
vi.mock("../lib/db", () => ({ familyMemberBalances: readBalances }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: vi.fn(), canViewPatientMoney: readMoney }));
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
