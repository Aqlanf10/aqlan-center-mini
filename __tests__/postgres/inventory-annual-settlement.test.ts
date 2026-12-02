import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createIsolatedDatabase,
  assertRealPostgresUrl,
  stubPostgresEnv,
} from "./_setup";
import { bindTestStaffOwner } from "./_staff-owner-proof";
import {
  prepareSyntheticSupplierCatalog,
  createSyntheticSupplierInvoice,
} from "./_supplier-domain-fixture";
import { sessionCredentialVersion } from "../../lib/auth";
import type { DbClient } from "../../lib/db";
import { withTransaction } from "../../lib/transactions";
import {
  createAnnualSettlementService,
  deductionJournalDescription,
  type SettlementCommand,
} from "../../lib/inventory-domain/annual-settlement";
import {
  type SettlementPeriod,
  type SettlementAgreement,
} from "../../lib/inventory-domain/settlement-period";
import { ANNUAL_SETTLEMENT_SQL } from "../../lib/inventory-domain/settlement-schema-proposal";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import {
  createSupplierInvoiceFinanceService,
  supplierInvoiceDigest,
} from "../../lib/inventory-domain/supplier-finance";
import {
  dispatchCustodyTransfer,
  acknowledgeCustodyTransfer,
  recordCustodyUsage,
  recordCustodyStocktake,
} from "../../lib/inventory-domain/custody-store";
import type { InventoryActor } from "../../lib/inventory-domain/procurement-store";
vi.mock("server-only", () => ({}));
assertRealPostgresUrl();
stubPostgresEnv();
const db = await import("../../lib/db");
const tx = <T>(fn: (c: DbClient) => Promise<T>) =>
  withTransaction(db.getPool(), fn);
const key = randomUUID;
let catalog: Awaited<ReturnType<typeof prepareSyntheticSupplierCatalog>>;
let configurator: InventoryActor,
  approver: InventoryActor,
  finance: InventoryActor,
  other: InventoryActor;
let period: SettlementPeriod,
  agreement: SettlementAgreement,
  location: string,
  lotId: string,
  owner: InventoryActor;
const realmId = "synthetic-native-settlement";
let generation = "generation-1";
const binding = (a: InventoryActor) => ({
  realmId,
  subjectId: `synthetic:${a.userId}`,
  generation,
});
const service = createAnnualSettlementService(async (c, a) => {
  await c.query("SELECT 1");
  return binding(a);
});
function cmd(a: InventoryActor, action: Record<string, unknown>, p = period) {
  return {
    nonce: key(),
    authority: binding(a),
    ...p,
    reason: "Synthetic signed reason",
    ...action,
  } as SettlementCommand;
}
const write = (a: InventoryActor, x: SettlementCommand) =>
  tx((c) => service.command(c, a, x));
const read = (a: InventoryActor, p = period) =>
  tx((c) => service.read(c, a, p));
async function account(action: string) {
  const name = `SYN-${action}-${key()}`;
  const staff = {
    revision: 1,
    overrides: { [`inventory.custody.settlement.${action}`]: true },
    delegable: [],
  };
  const {
    rows: [u],
  } = await db
    .getPool()
    .query(
      "INSERT INTO users(username,password_hash,display_name,role,staff_access) VALUES($1,'synthetic-test',$1,'admin',$2) RETURNING id",
      [name, staff],
    );
  return { userId: u.id, role: "admin", username: name };
}
async function nativeDeduction(
  applied: number,
  kind: "deduction" | "refund",
  basis: number,
  available: number,
  originalId?: string,
) {
  const doc = {
    id: key(),
    documentRef: "synthetic evidence " + key(),
    serviceDate: "2024-11-30",
    basisMinor: basis,
    availableCommissionMinor: available,
    ...(originalId ? { originalId } : {}),
  };
  const journalId = await db.createManualEntry({
    date: kind === "deduction" ? "2025-01-05" : "2026-02-10",
    description: deductionJournalDescription(
      period.doctorId,
      agreement.id,
      doc,
    ),
    createdBy: owner.username,
    lines: [
      {
        accountCode: "2106",
        currency: period.currency,
        amountMinor: applied,
        side: kind === "deduction" ? "debit" : "credit",
      },
      {
        accountCode: "5201",
        currency: period.currency,
        amountMinor: applied,
        side: kind === "deduction" ? "credit" : "debit",
      },
    ],
  });
  return { agreementId: agreement.id, source: { ...doc, journalId } };
}
async function approve(reviewId: string) {
  const saved = (await read(approver)).reviews.find((r) => r.id === reviewId)!;
  return write(
    approver,
    cmd(approver, {
      kind: "approve",
      reviewId,
      expectedDigest: saved.digest,
      reconciledRegisterRef: "SYN full register and stocktake",
    }),
  );
}
beforeAll(async () => {
  vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
  const isolated = await createIsolatedDatabase(
    "aqlan_annual_settlement_synthetic_test",
  );
  vi.stubEnv("DATABASE_URL", isolated);
  await db.ensureSchema();
  for (const sql of [
    INVENTORY_PROCUREMENT_SQL,
    INVENTORY_SUPPLIER_FINANCE_SQL,
    INVENTORY_CUSTODY_SQL,
    ANNUAL_SETTLEMENT_SQL,
  ])
    await db.getPool().query(sql);
  catalog = await prepareSyntheticSupplierCatalog();
  owner = catalog.admin;
  bindTestStaffOwner(
    owner.userId,
    sessionCredentialVersion("synthetic-disabled"),
  );
  configurator = await account("configure");
  approver = await account("approve");
  finance = await account("post");
  const party = (
    await db
      .getPool()
      .query(
        "INSERT INTO parties(name,kind) VALUES('Synthetic year-end doctor','doctor') RETURNING id",
      )
  ).rows[0].id;
  const otherParty = (
    await db
      .getPool()
      .query(
        "INSERT INTO parties(name,kind) VALUES('Synthetic other doctor','doctor') RETURNING id",
      )
  ).rows[0].id;
  const otherName = "SYN-other-" + key();
  other = {
    username: otherName,
    role: "doctor",
    userId: (
      await db
        .getPool()
        .query(
          "INSERT INTO users(username,password_hash,display_name,role,party_id) VALUES($1,'syn',$1,'doctor',$2) RETURNING id",
          [otherName, otherParty],
        )
    ).rows[0].id,
  };
  await db
    .getPool()
    .query("UPDATE users SET party_id=$1 WHERE id=$2", [
      party,
      catalog.doctor.userId,
    ]);
  period = { doctorId: party, year: 2025, currency: "SAR" };
  location = "SYN-custody-" + key();
  const transit = "SYN-transit-" + key();
  await db
    .getPool()
    .query(
      "INSERT INTO inventory_locations(id,branch_key,label,kind,doctor_party_id) VALUES($1,'clinic','Synthetic custody','custody',$2),($3,'clinic','Synthetic transit','transit',NULL)",
      [location, party, transit],
    );
  // Historical synthetic clock only inside this suite's private database. Every document still uses its native writer.
  for (const t of [
    "inventory_movements",
    "goods_receipts",
    "inventory_transfers",
    "inventory_transfer_acknowledgements",
    "custody_usage_events",
  ]) {
    await db
      .getPool()
      .query(
        `ALTER TABLE ${t} ALTER COLUMN created_at SET DEFAULT '2025-12-01'::timestamptz`,
      );
  }
  await db
    .getPool()
    .query(
      "ALTER TABLE custody_stocktakes ALTER COLUMN created_at SET DEFAULT '2025-12-31'::timestamptz",
    );
  const invoice = await createSyntheticSupplierInvoice(
    catalog,
    "SAR",
    false,
    false,
    3,
  );
  const supplier = createSupplierInvoiceFinanceService({
    resolvePrincipal: async (a) => ({
      ...binding(a),
      actorUserId: a.userId,
      username: a.username,
    }),
  });
  await tx((c) =>
    supplier.post(c, owner, key(), {
      invoiceId: invoice.id,
      expectedVersion: 1,
      expectedDigest: supplierInvoiceDigest(invoice),
      reason: "Synthetic native invoice approval",
    }),
  );
  lotId = (
    await db
      .getPool()
      .query("SELECT id FROM stock_lots WHERE item_id=$1", [catalog.itemId])
  ).rows[0].id;
  const transferId = key(),
    lineId = key();
  await dispatchCustodyTransfer(owner, key(), {
    id: transferId,
    fromLocationId: catalog.location,
    toLocationId: location,
    transitLocationId: transit,
    lines: [{ id: lineId, lotId, quantity: "3" }],
    reason: "Synthetic dispatch of three units",
  });
  await acknowledgeCustodyTransfer(catalog.doctor, key(), {
    id: key(),
    transferId,
    lines: [{ lineId, acceptedQuantity: "3", returnedQuantity: "0" }],
    reason: "Synthetic count on receipt",
  });
  const {
    rows: [patient],
  } = await db
    .getPool()
    .query(
      "INSERT INTO patients(patient_number,full_name,primary_doctor_id) VALUES('SYN-ANNUAL-'||nextval('patient_number_seq'),'Synthetic stock case',$1) RETURNING id",
      [party],
    );
  const {
    rows: [plan],
  } = await db
    .getPool()
    .query(
      "INSERT INTO treatment_plans(patient_id,title,total_minor,primary_doctor_id) VALUES($1,'Synthetic stock case',10000,$2) RETURNING id",
      [patient.id, party],
    );
  await recordCustodyUsage(catalog.doctor, key(), {
    id: key(),
    locationId: location,
    lotId,
    kind: "consumed",
    quantity: "1",
    patientId: String(patient.id),
    caseId: String(plan.id),
    reason: "Synthetic single confirmed usage",
  });
  await recordCustodyUsage(catalog.doctor, key(), {
    id: key(),
    locationId: location,
    storeLocationId: catalog.location,
    lotId,
    kind: "returned_to_store",
    quantity: "1",
    reason: "Synthetic unused sealed unit returned to store",
  });
  const physical = (
    await db
      .getPool()
      .query(
        "SELECT SUM(CASE WHEN kind='out' THEN -qty ELSE qty END)::text qty FROM inventory_movements WHERE item_id=$1",
        [catalog.itemId],
      )
  ).rows[0].qty;
  expect(Number(physical)).toBe(2);
  agreement = {
    id: key(),
    starts: "2025-01-01",
    ends: "2026-01-01",
    locationIds: [location],
    itemIds: [catalog.itemId],
    shareBp: 10000,
    basis: "collections",
    rateBp: 1000,
    coveredWaste: false,
    counterAccount: "5201",
    documentRef: "SYN signed independent agreement",
  };
  await write(
    configurator,
    cmd(configurator, { kind: "agreement", agreement }),
  );
});
afterAll(async () => {
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
});
describe.sequential(
  "annual custody through native source, financial and physical ledgers",
  () => {
    it("keeps absent count provisional and refuses unrelated doctors or an unverified target", async () => {
      const data = await read(owner);
      expect(data.snapshot.pending).toContain(`count:${location}:${lotId}`);
      expect(data.snapshot.knownAttributableMinor).toBe(10000);
      expect(data.snapshot.result.supplementalMinor).toBe(null);
      await expect(read(other)).rejects.toMatchObject({
        code: "operation_forbidden",
      });
      await expect(
        tx((c) =>
          createAnnualSettlementService(async () => null).read(
            c,
            owner,
            period,
          ),
        ),
      ).rejects.toMatchObject({ code: "settlement_target_unavailable" });
      await read(catalog.doctor);
      await recordCustodyStocktake(catalog.doctor, key(), {
        id: key(),
        locationId: location,
        lotId,
        countedQuantity: "1",
        reason: "Synthetic end of year independent count",
      });
    });
    it("freezes D from existing journals, requires independent approval, posts once and carries only remaining stock", async () => {
      const original = await nativeDeduction(12000, "deduction", 120000, 12000);
      const freeze = cmd(configurator, { kind: "deduction", ...original });
      expect((await read(owner)).snapshot.pending).toContain(
        `unlinked_deduction_journal:${original.source.journalId}`,
      );
      await expect(
        write(configurator, {
          ...freeze,
          source: { ...original.source, basisMinor: 999999 },
        } as SettlementCommand),
      ).rejects.toMatchObject({ code: "journal_source_mismatch" });
      await write(configurator, freeze);
      expect(await write(configurator, freeze)).toMatchObject({
        replayed: true,
        appliedMinor: 12000,
      });
      const snap = (await read(owner)).snapshot;
      expect(snap).toMatchObject({
        knownAttributableMinor: 10000,
        pending: [],
        result: { supplementalMinor: 2000, direction: "due_to_doctor" },
      });
      const proposal = cmd(owner, { kind: "propose", counterAccount: "5201" });
      await write(owner, proposal);
      await expect(
        write(
          finance,
          cmd(finance, { kind: "post", reviewId: proposal.nonce }),
        ),
      ).rejects.toMatchObject({ code: "approval_required" });
      const appeal = cmd(catalog.doctor, {
        kind: "appeal",
        reviewId: proposal.nonce,
      });
      await write(catalog.doctor, appeal);
      await expect(approve(proposal.nonce)).rejects.toMatchObject({
        code: "review_on_hold",
      });
      await write(
        approver,
        cmd(approver, {
          kind: "resolve",
          reviewId: proposal.nonce,
          appealId: appeal.nonce,
        }),
      );
      await approve(proposal.nonce);
      const post = cmd(finance, { kind: "post", reviewId: proposal.nonce });
      const concurrent = await Promise.all([
        write(finance, post),
        write(finance, post),
      ]);
      expect(concurrent.map((x) => x.replayed).sort()).toEqual([false, true]);
      expect(concurrent[0]).toMatchObject({ signedMinor: 2000 });
      const statement = await read(owner);
      expect(statement.snapshot.result).toMatchObject({
        priorAdjustmentMinor: 2000,
        supplementalMinor: 0,
      });
      const j = statement.reviews.find((r) => r.id === proposal.nonce)!.posting
        .entryId;
      const { rows: lines } = await db
        .getPool()
        .query(
          "SELECT account_code,side,amount_minor::int,currency FROM journal_manual_lines WHERE entry_id=$1 ORDER BY account_code",
          [j],
        );
      expect(lines).toEqual([
        {
          account_code: "2106",
          side: "credit",
          amount_minor: 2000,
          currency: "SAR",
        },
        {
          account_code: "5201",
          side: "debit",
          amount_minor: 2000,
          currency: "SAR",
        },
      ]);
      expect(
        (await read(owner, { ...period, year: 2026 })).opening,
      ).toMatchObject([{ lot_id: lotId, qty: "1.000" }]);
      expect(
        await write(
          catalog.doctor,
          cmd(catalog.doctor, { kind: "appeal", reviewId: proposal.nonce }),
        ),
      ).toMatchObject({ decision: "appeal" });
      expect((await read(owner)).snapshot.result.priorAdjustmentMinor).toBe(
        2000,
      );
      generation = "generation-2";
      await expect(write(finance, post)).rejects.toMatchObject({
        code: "settlement_target_mismatch",
      });
      generation = "generation-1";
      const refund = await nativeDeduction(
        4000,
        "refund",
        120000,
        12000,
        original.source.id,
      );
      await write(
        configurator,
        cmd(configurator, { kind: "deduction", ...refund }),
      );
      expect((await read(owner)).snapshot.result).toMatchObject({
        targetDifferenceMinor: -2000,
        priorAdjustmentMinor: 2000,
        supplementalMinor: -4000,
      });
      const supplement = cmd(owner, {
        kind: "propose",
        counterAccount: "5201",
      });
      await write(owner, supplement);
      await approve(supplement.nonce);
      const post2 = cmd(finance, { kind: "post", reviewId: supplement.nonce });
      expect(await write(finance, post2)).toMatchObject({ signedMinor: -4000 });
      const reverse = cmd(owner, {
        kind: "propose",
        counterAccount: "5201",
        reversePost: post2.nonce,
      });
      await write(owner, reverse);
      await approve(reverse.nonce);
      expect(
        await write(
          finance,
          cmd(finance, { kind: "post", reviewId: reverse.nonce }),
        ),
      ).toMatchObject({ signedMinor: 4000 });
      await expect(
        write(
          owner,
          cmd(owner, {
            kind: "propose",
            counterAccount: "5201",
            reversePost: post2.nonce,
          }),
        ),
      ).rejects.toMatchObject({ code: "reversal_unavailable" });
      expect((await read(owner)).snapshot.result.priorAdjustmentMinor).toBe(
        2000,
      );
      expect(
        (
          await db
            .getPool()
            .query("SELECT COUNT(*)::int n FROM custody_finance_rollovers")
        ).rows[0].n,
      ).toBe(1);
    });
  },
);
