import { readFileSync } from "node:fs";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { SessionPayload } from "../../lib/auth";
import { assertRealPostgresUrl, dropPublicSchema, stubPostgresEnv } from "./_setup";

const auth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock(import("../../lib/session"), async original => ({ ...(await original()), requireSession: async () => auth.session }));
vi.mock("server-only", () => ({}));
assertRealPostgresUrl();
stubPostgresEnv();
process.env.SESSION_SECRET ??= "synthetic-catalog-history-test-fixture-only";

const db = await import("../../lib/db");
const { PATCH } = await import("../../app/api/services/[id]/route");
const { clinicFixture, createInvoice, receipt, pay, report, month, draft, query } = await import("./_material-payroll-fixture");
const activateSql = readFileSync(new URL("../../migrations/proposals/activate-service-material-history.sql", import.meta.url), "utf8");
const now = async () => (await query("SELECT clock_timestamp()::text AS at")).rows[0].at as string;

beforeEach(async () => {
  await db.resetPoolForTesting();
  await dropPublicSchema(process.env.TEST_DATABASE_URL!);
  await db.ensureSchema();
});
afterAll(() => db.resetPoolForTesting());

async function categoryFixture() {
  const f = await clinicFixture(30);
  auth.session = f.session;
  const user = await db.createStaffUser({
    username: "synthetic-category-doctor", displayName: "SYN category doctor",
    role: "doctor", partyId: f.doctor, passwordHash: "synthetic",
  });
  await db.updateUser(user.id, { commissionConfig: {
    calculationMode: "by_category", defaultPercent: 30, categoryRates: { "syn-material": 40, "syn-other": 50 },
    customServiceRates: [], fixedAmountPerVisitMinor: 0, deductLabCost: true, deductMaterialCost: false,
    basis: "collected_cash", effectiveDate: "", rateHistory: [],
  } }, { actor: f.session.username });
  return f;
}

async function editCategory(serviceId: number, category: string) {
  const response = await PATCH(new Request("http://localhost/api/services/" + serviceId, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category }),
  }), { params: Promise.resolve({ id: String(serviceId) }) });
  expect(response.status).toBe(200);
}

it.each([
  { active: false, paid: 2_000 },
  { active: true, paid: 3_200 },
])("preserves a paid commission through a catalog edit with service materials active=$active", async ({ active, paid }) => {
  const f = await categoryFixture();
  if (active) await query(activateSql);
  const at = await now();
  const oldInvoice = await createInvoice(f, "YER", at, [[f.a, 10_000]]);
  await receipt(f, oldInvoice, 10_000, at);
  await pay(f, month(0), paid);

  await editCategory(f.a, "syn-other");
  await editCategory(f.a, "syn-other");
  expect((await query("SELECT previous_category FROM service_category_history WHERE service_id=$1", [f.a])).rows)
    .toEqual([{ previous_category: "syn-material" }]);
  expect(await report(f, month(0), "YER")).toMatchObject({
    accruedMinor: 4_000, earnedMinor: 4_000, netEarnedMinor: paid, paidMinor: paid, dueMinor: 0,
  });
  expect((await draft(f, month(1), "YER")).item?.commissionsMinor ?? 0).toBe(0);

  const afterEdit = month(1) + "-03T09:00:00Z";
  const newInvoice = await createInvoice(f, "YER", afterEdit, [[f.a, 10_000]]);
  await receipt(f, newInvoice, 10_000, afterEdit);
  expect(await report(f, month(1), "YER")).toMatchObject({ earnedMinor: 5_000, netEarnedMinor: 5_000, dueMinor: 5_000 });
  expect((await draft(f, month(1), "YER")).item?.commissionsMinor).toBe(5_000);
});

it("keeps invoice and original receipt categories across same-day edits, partial collections and refunds", async () => {
  const f = await categoryFixture();
  await query(activateSql);
  const issued = await now();
  const invoice = await createInvoice(f, "YER", issued, [[f.a, 10_000]]);
  const first = await receipt(f, invoice, 5_000, issued);
  await editCategory(f.a, "");
  const second = await receipt(f, invoice, 3_000, await now());
  // This direct UPDATE represents an older application writing the same catalog.
  await query("UPDATE services SET category='syn-other' WHERE id=$1", [f.a]);
  await receipt(f, invoice, 2_000, await now());
  const checkedReport = () => report(f, month(0), "YER");
  expect(await checkedReport()).toMatchObject({
    accruedMinor: 4_000, earnedMinor: 3_900, netEarnedMinor: 3_500, materialRateCostMinor: 1_000, dueMinor: 3_500,
  });
  const detail = await db.commissionDetailReport("1970-01-01", "9999-12-31", { doctorId: f.doctor, category: "syn-material" });
  expect(detail.lines).toHaveLength(1);
  expect(detail.lines[0]).toMatchObject({ category: "syn-material", percent: 40, accruedMinor: 4_000, earnedMinor: 3_900 });
  expect(detail.lines[0].earnedParts.map(part => part.percent).sort()).toEqual([30, 40, 50]);

  await receipt(f, invoice, 2_500, await now(), first);
  expect(await checkedReport()).toMatchObject({ earnedMinor: 2_900, netEarnedMinor: 2_700, materialRateCostMinor: 500 });
  await receipt(f, invoice, 1_000, await now(), second);
  expect(await checkedReport()).toMatchObject({ earnedMinor: 2_600, netEarnedMinor: 2_400, materialRateCostMinor: 500 });
  expect((await draft(f, month(0), "YER")).item?.commissionsMinor).toBe(2_400);
});

it("uses the new category at the exact database microsecond of a change", async () => {
  const f = await categoryFixture();
  await query(activateSql);
  await editCategory(f.a, "syn-other");
  const { rows: [change] } = await query(`SELECT effective_from::text AS at,
    (effective_from - interval '1 microsecond')::text AS before FROM service_category_history WHERE service_id=$1`, [f.a]);
  const invoice = await createInvoice(f, "YER", change.before, [[f.a, 10_000]]);
  await receipt(f, invoice, 5_000, change.before);
  await receipt(f, invoice, 5_000, change.at);
  expect(await report(f, month(0), "YER")).toMatchObject({ accruedMinor: 4_000, earnedMinor: 4_500, netEarnedMinor: 4_100 });
  await expect(query("DELETE FROM service_category_history WHERE service_id=$1", [f.a])).rejects.toThrow(/append-only/);
});
