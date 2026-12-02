import type { Client } from "pg";
import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import { INVENTORY_BRANCH_STOCK_SQL } from "../lib/inventory-domain/stock-branch-schema";
import { valuationSnapshot } from "../lib/inventory-domain/procurement";

export interface StockResponse {
  status(): number;
  ok(): boolean;
  text(): Promise<string>;
  json(): ReturnType<import("playwright").APIResponse["json"]>;
}
export interface StockAccount {
  request: {
    get(path: string): Promise<StockResponse>;
    post(path: string, options: { headers: Record<string, string>; data: unknown }): Promise<StockResponse>;
  };
}
export function stockMovementScenarios(
  getFixture: () => {
    db: Client;
    username: string;
    ownerId: number;
    origin: string;
    owner: StockAccount;
    operator: StockAccount;
    doctorParty: number;
  },
) {
  const store = "movement-store";
  let f: { db: Client; owner: { username: string; id: number }; origin: string },
    owner: StockAccount,
    operator: StockAccount,
    doctorParty: number;
  beforeAll(() => {
    const fixture = getFixture();
    f = { db: fixture.db, owner: { username: fixture.username, id: fixture.ownerId }, origin: fixture.origin };
    owner = fixture.owner;
    operator = fixture.operator;
    doctorParty = fixture.doctorParty;
  });
  const post = (actor: StockAccount, path: string, data: unknown) =>
    actor.request.post(path, { headers: { Origin: f.origin }, data });
  const issue = (actor: StockAccount, itemId: number, qty: number, extra: object = {}) =>
    post(actor, `/api/inventory/${itemId}/movements`, {
      kind: "out",
      issueId: randomUUID(),
      qty,
      reason: "Recorded synthetic consumption",
      ...extra,
    });
  const control = (actor: StockAccount, itemId: number, lotId: string, data: object) =>
    post(actor, `/api/inventory/${itemId}/stock`, { lotId, locationId: store, ...data });
  async function item(name: string) {
    return (
      await f.db.query(
        "INSERT INTO inventory_items(name,category,unit,min_level,created_by) VALUES($1,'material','piece',0,$2) RETURNING id",
        [name, f.owner.username],
      )
    ).rows[0].id as number;
  }
  // These are preserved opening movements with explicitly reconciled unknown source history.
  async function lot(
    itemId: number,
    code: string,
    qty: number,
    expiry: string,
    status = "accepted",
    unitCost: number | null = null,
  ) {
    const movement = (
      await f.db.query(
        "INSERT INTO inventory_movements(item_id,kind,qty,expiry_date,reason,created_by,unit_cost_minor) VALUES($1,'in',$2,$3,'Preserved opening fixture',$4,$5) RETURNING id",
        [itemId, qty, expiry, f.owner.username, unitCost],
      )
    ).rows[0].id;
    const id = randomUUID();
    const snapshot = {
      source: "legacy_reconciliation",
      requiresExpiry: true,
      conversion: {
        itemId,
        version: 1,
        enteredUnit: "box",
        baseUnit: "piece",
        baseUnitsPerEnteredUnit: "50",
        enteredPrecision: 0,
        basePrecision: 0,
      },
    };
    await f.db.query(
      "INSERT INTO stock_lots(id,item_id,location_id,movement_id,lot_code,expiry_date,status,cost_status,cost_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,'missing',$8)",
      [id, itemId, store, movement, code, expiry, status, snapshot],
    );
    await f.db.query(
      "INSERT INTO inventory_movement_allocations(id,movement_id,lot_id,location_id,qty) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), movement, id, store, qty],
    );
    return id;
  }
  async function visit(itemId: number, quantity: number) {
    const patientId = (
      await f.db.query(
        "INSERT INTO patients(patient_number,full_name) VALUES($1,'Synthetic movement patient') RETURNING id",
        [randomUUID()],
      )
    ).rows[0].id as number;
    const serviceId = (
      await f.db.query(
        "INSERT INTO services(name,category,price_minor,price_configured,is_active) VALUES($1,'filling',10000,TRUE,TRUE) RETURNING id",
        ["Movement " + randomUUID()],
      )
    ).rows[0].id as number;
    await f.db.query(
      "INSERT INTO service_materials(service_id,item_id,qty_per_unit,created_by) VALUES($1,$2,$3,$4)",
      [serviceId, itemId, quantity, f.owner.username],
    );
    const visitId = (
      await f.db.query(
        "INSERT INTO visits(patient_id,patient_name,doctor_id,diagnosis) VALUES($1,'Synthetic movement patient',$2,'Synthetic diagnosis') RETURNING id",
        [patientId, doctorParty],
      )
    ).rows[0].id as number;
    await f.db.query(
      "INSERT INTO visit_procedures(visit_id,service_id,doctor_id,tooth_code,quantity,unit_price_minor) VALUES($1,$2,$3,11,1,10000)",
      [visitId, serviceId, doctorParty],
    );
    return { patientId, visitId, serviceId };
  }
  async function issued(itemId: number) {
    return (
      await f.db.query(
        "SELECT a.lot_id AS lot,a.qty::int AS qty FROM inventory_movement_allocations a JOIN inventory_movements m ON m.id=a.movement_id WHERE m.item_id=$1 AND m.kind='out' ORDER BY m.id,a.qty",
        [itemId],
      )
    ).rows;
  }
  const sign = (visitId: number) => post(owner, `/api/visits/${visitId}/clinical`, { action: "sign" });
  it("P05/P13 manual FEFO issues across exact eligible lots and replays the one stable request", async () => {
    const stock = await item("P05/P13 material");
    const late = await lot(stock, "later", 147, "2099-10-01");
    const early = await lot(stock, "first", 3, "2099-01-01");
    const id = randomUUID();
    const first = await issue(owner, stock, 2, { issueId: id });
    expect(first.status(), await first.text()).toBe(201);
    expect((await first.json()).balance).toBe(148);
    const again = await issue(owner, stock, 2, { issueId: id });
    expect(again.status()).toBe(201);
    expect((await again.json()).movement.id).toBe((await first.json()).movement.id);
    const changed = await issue(owner, stock, 3, { issueId: id });
    expect(changed.status()).toBe(409);
    expect((await issue(operator, stock, 4)).status()).toBe(201);
    expect(await issued(stock)).toEqual([
      { lot: early, qty: 2 },
      { lot: early, qty: 1 },
      { lot: late, qty: 3 },
    ]);
  });
  it("P14 both ordinary issue and signed visit refuse expiry, quarantine and a recalled balance despite clinic total", async () => {
    const stock = await item("P14 blocked lot");
    await lot(stock, "expired", 20, "2020-01-01");
    await lot(stock, "quarantined", 30, "2090-04-02", "quarantined");
    const recalled = await lot(stock, "recall", 50, "2090-01-01");
    const recall = await control(owner, stock, recalled, { command: "recall", reason: "Manufacturer recall" });
    expect(recall.status(), await recall.text()).toBe(201);
    await lot(stock, "valid", 1, "2085-01-01");
    const ref = await visit(stock, 2);
    const manual = await issue(operator, stock, 2);
    expect(manual.status(), await manual.text()).toBe(409);
    expect((await manual.json()).code).toBe("insufficient_valid_stock");
    const signed = await sign(ref.visitId);
    expect(signed.status(), await signed.text()).toBe(409);
    expect((await signed.json()).code).toBe("insufficient_valid_stock");
    expect(await issued(stock)).toEqual([]);
    expect(
      (await f.db.query("SELECT signed_at,invoice_id FROM visits WHERE id=$1", [ref.visitId])).rows[0],
    ).toEqual({ signed_at: null, invoice_id: null });
  });
  it("P25/P42 confirms service use manually, signs the visit and replays without another stock issue", async () => {
    const stock = await item("P25 service confirmation"),
      source = await lot(stock, "service", 8, "2099-01-01"),
      ref = await visit(stock, 3);
    const result = await issue(operator, stock, 3, ref);
    expect(result.status(), await result.text()).toBe(201);
    const signed = await sign(ref.visitId);
    expect(signed.status(), await signed.text()).toBe(200);
    const verified = await issue(owner, stock, 3, ref);
    expect(verified.status(), await verified.text()).toBe(201);
    expect(await issued(stock)).toEqual([{ lot: source, qty: 3 }]);
    expect(
      (
        await f.db.query(
          "SELECT visit_id,service_id,patient_id,doctor_party_id FROM inventory_stock_issues WHERE item_id=$1",
          [stock],
        )
      ).rows[0],
    ).toEqual({
      visit_id: ref.visitId,
      service_id: ref.serviceId,
      patient_id: ref.patientId,
      doctor_party_id: doctorParty,
    });
    const conflicting = await issue(owner, stock, 2, ref);
    expect(conflicting.status()).toBe(409);
  });
  it("P42 signing first records an estimate, two manual confirmations preserve the source and post no second issue", async () => {
    const stock = await item("P42 estimate"),
      source = await lot(stock, "clinical", 8, "2099-01-01"),
      ref = await visit(stock, 3);
    const signed = await sign(ref.visitId);
    expect(signed.status(), await signed.text()).toBe(200);
    const first = (
      await f.db.query("SELECT movement_id,quantity_state FROM inventory_stock_issues WHERE item_id=$1", [stock])
    ).rows[0];
    expect(first.quantity_state).toBe("estimated");
    const confirmed = await Promise.all([issue(operator, stock, 3, ref), issue(owner, stock, 3, ref)]);
    expect(confirmed.map((response) => response.status())).toEqual([201, 201]);
    expect(await issued(stock)).toEqual([{ lot: source, qty: 3 }]);
    expect(
      (
        await f.db.query("SELECT movement_id FROM inventory_stock_confirmations WHERE movement_id=$1", [
          first.movement_id,
        ])
      ).rows,
    ).toEqual([{ movement_id: first.movement_id }]);
    const read = await owner.request.get(`/api/inventory/${stock}/stock?movement=${first.movement_id}`);
    expect((await read.json()).quantityState).toBe("confirmed");
  });
  it("P25 concurrent operators compete for the last quantity and preserve the balance", async () => {
    const stock = await item("P25 concurrent"),
      source = await lot(stock, "race", 3, "2099-01-01"),
      ref = await visit(stock, 2);
    const responses = await Promise.all([issue(operator, stock, 2, ref), sign(ref.visitId)]);
    // A short NOWAIT refusal is retryable and cannot publish partial signing effects.
    expect(responses.some((r) => r.ok())).toBe(true);
    if (!responses[1].ok()) expect((await sign(ref.visitId)).ok()).toBe(true);
    if (!responses[0].ok()) expect((await issue(operator, stock, 2, ref)).ok()).toBe(true);
    const last = await Promise.all([issue(owner, stock, 1), issue(operator, stock, 1)]);
    expect(last.map((r) => r.status()).sort()).toEqual([201, 409]);
    expect(await issued(stock)).toEqual([
      { lot: source, qty: 2 },
      { lot: source, qty: 1 },
    ]);
  });
  it("P27 refuses a stale count, applies a current count to its own lot exactly once", async () => {
    const stock = await item("P27 stocktake"),
      source = await lot(stock, "count", 10, "2099-01-01");
    const id = randomUUID();
    expect((await control(owner, stock, source, { command: "count.open", id })).status()).toBe(201);
    expect((await issue(operator, stock, 2)).status()).toBe(201);
    const count = { command: "count.finish", id, reason: "Physical count", quantity: "7" };
    const stale = await control(owner, stock, source, count);
    expect(stale.status(), await stale.text()).toBe(409);
    expect((await stale.json()).code).toBe("stale_count");
    count.id = randomUUID();
    expect((await control(owner, stock, source, { command: "count.open", id: count.id })).status()).toBe(201);
    const saved = await control(owner, stock, source, count);
    expect(saved.status(), await saved.text()).toBe(201);
    expect((await (await control(owner, stock, source, count)).json()).movementId).toBe(
      (await saved.json()).movementId,
    );
    expect(
      (
        await f.db.query("SELECT qty::int AS qty FROM inventory_movements WHERE item_id=$1 AND kind='adjust'", [
          stock,
        ])
      ).rows,
    ).toEqual([{ qty: -1 }]);
  });
  it("P28/P29 disposes from the explicitly approved lot, blocks recalled material and returns actual trace plus old-history limits", async () => {
    const stock = await item("P28 named waste"),
      early = await lot(stock, "early", 5, "2096-01-01"),
      late = await lot(stock, "late", 12, "2099-01-01");
    const data = { id: randomUUID(), quantity: "3", reason: "Damaged specified package" };
    expect((await control(owner, stock, late, { ...data, command: "waste.approve" })).status()).toBe(201);
    expect((await control(owner, stock, late, { ...data, command: "waste.execute" })).status()).toBe(409);
    expect((await control(operator, stock, early, { ...data, command: "waste.execute" })).status()).toBe(409);
    const waste = await control(operator, stock, late, { ...data, command: "waste.execute" });
    expect(waste.status(), await waste.text()).toBe(201);
    expect(await issued(stock)).toEqual([{ lot: late, qty: 3 }]);
    const ref = await visit(stock, 1);
    const signed = await sign(ref.visitId);
    expect(signed.status(), await signed.text()).toBe(200);
    expect((await control(operator, stock, early, { command: "recall", reason: "Alert" })).status()).toBe(403);
    expect(
      (await control(owner, stock, early, { command: "recall", reason: "Manufacturer alert" })).status(),
    ).toBe(201);
    expect((await issue(operator, stock, 1)).status()).toBe(201);
    const read = await owner.request.get(`/api/inventory/${stock}/stock`);
    expect(read.status()).toBe(200);
    const trace = await read.json();
    expect(trace.historicalTraceIncomplete).toBe(true);
    expect(trace.lots).toContainEqual(expect.objectContaining({ id: early, recalled: true }));
    expect(trace.movements).toContainEqual(
      expect.objectContaining({ lot_id: early, visit_id: ref.visitId, patient_id: ref.patientId }),
    );
    expect(await issued(stock)).toEqual([
      { lot: late, qty: 3 },
      { lot: early, qty: 1 },
      { lot: late, qty: 1 },
    ]);
  });

  it("P40 opens without consumption, then decomposes one kit once into separately traced components conserving its actual WAC", async () => {
    const stock = await item("P40 kit"),
      source = await lot(stock, "kit", 1, "2099-01-01", "accepted", 3000);
    const small = await item("P40 small components"),
      large = await item("P40 large components");
    for (const id of [small, large])
      await f.db.query(
        "INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'piece','piece',1,0,0)",
        [id],
      );
    const data = {
      id: randomUUID(),
      packageRef: "Manufacturer package 14",
      quantity: "1",
      reason: "Open manufacturer kit",
    };
    const opened = await control(operator, stock, source, { ...data, command: "package.open" });
    expect(opened.status(), await opened.text()).toBe(201);
    expect(await issued(stock)).toEqual([]);
    const components = [
      {
        itemId: small,
        unitVersion: 1,
        quantity: "5",
        valueMinor: 1000,
        lotCode: "small",
        expiryDate: "2098-01-01",
      },
      {
        itemId: large,
        unitVersion: 1,
        quantity: "4",
        valueMinor: 2000,
        lotCode: "large",
        expiryDate: "2098-01-01",
      },
    ];
    const split = { ...data, command: "kit.decompose", components };
    expect((await control(operator, stock, source, split)).status()).toBe(403);
    expect(
      (
        await control(owner, stock, source, {
          ...split,
          components: [components[0], { ...components[1], valueMinor: 2500 }],
        })
      ).status(),
    ).toBe(409);
    expect(await issued(stock)).toEqual([]);
    const posted = await control(owner, stock, source, split);
    expect(posted.status(), await posted.text()).toBe(201);
    expect((await posted.json()).outputs).toHaveLength(2);
    expect((await (await control(owner, stock, source, split)).json()).outputs).toEqual(
      (await posted.json()).outputs,
    );
    expect(await issued(stock)).toEqual([{ lot: source, qty: 1 }]);
    expect(
      (
        await f.db.query(
          "SELECT item_id,qty::int AS qty,(qty*unit_cost_minor)::int AS value FROM inventory_movements WHERE item_id=ANY($1::int[]) ORDER BY item_id",
          [[small, large]],
        )
      ).rows,
    ).toEqual([
      { item_id: small, qty: 5, value: 1000 },
      { item_id: large, qty: 4, value: 2000 },
    ]);
    expect((await issue(operator, stock, 1)).status()).toBe(409);
    expect((await issue(operator, small, 2)).status()).toBe(201);
  });

  it("P05/P39 preserves three boxes of fifty and prices real 6/120 cones, 10/200 points, 1/10 wires and a cheap package after extending exact pieces against immutable SAR quotes", async () => {
    const supplier = (
      await f.db.query(
        "INSERT INTO parties(name,kind) VALUES('P39 signed quotation supplier','supplier') RETURNING id",
      )
    ).rows[0].id;
    const requester = (await f.db.query("SELECT id FROM users WHERE username LIKE '%-operator'")).rows[0].id;
    await f.db.query(
      "INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,created_by) VALUES($1,'clinic',1,'YER',1000000,$2)",
      [randomUUID(), f.owner.id],
    );
    const cmd = (a: StockAccount, command: string, fields: object) =>
      post(a, "/api/inventory/procurement", { command, operationKey: randomUUID(), ...fields });
    for (const [name, pieces, quote, used, expected] of [
      ["boxes", 50, 100, 2, 4],
      ["gutta", 120, 6000, 6, 300],
      ["paper", 200, 2000, 10, 100],
      ["wire", 10, 8000, 1, 800],
      ["cheap", 1000, 1, 1000, 1],
    ] as const) {
      const packages = name === "boxes" ? 3 : 1;
      const itemId = await item("P39 " + name);
      const conversion = {
        itemId,
        version: 1,
        enteredUnit: "box",
        baseUnit: "piece",
        baseUnitsPerEnteredUnit: String(pieces),
        enteredPrecision: 0,
        basePrecision: 0,
      };
      await f.db.query(
        "INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'box','piece',$2,0,0)",
        [itemId, pieces],
      );
      const line = { id: randomUUID(), itemId, quantity: String(packages), conversion };
      const req = {
        id: randomUUID(),
        version: 1,
        branchId: "clinic",
        requestedBy: requester,
        reason: "P39 " + name,
        proposedSupplierPartyId: supplier,
        value: { currency: "SAR", amountMinor: quote * packages },
        lines: [line],
      };
      const submitted = await cmd(operator, "request.submit", { document: req });
      expect(submitted.status(), await submitted.text()).toBe(201);
      const approved = await cmd(owner, "request.approve", {
        approval: {
          requestId: req.id,
          version: 1,
          decisions: [{ lineId: line.id, quantity: String(packages), reason: "Approve P39" }],
          valuation: valuationSnapshot({
            purpose: "approval_estimate",
            currency: "SAR",
            amountMinor: quote * packages,
            rateToBase: "100",
            capturedAt: "2026-10-14T00:00:00Z",
            sourceRef: "P39",
          }),
        },
      });
      expect(approved.status(), await approved.text()).toBe(200);
      const orderLine = {
        id: randomUUID(),
        itemId,
        kind: "stock",
        quantity: String(packages),
        conversion,
        price: { state: "known", currency: "SAR", unitPriceMinor: quote, reason: "Supplier quote" },
        trackLot: true,
        requiresExpiry: true,
        minimumShelfLifeDays: 30,
        sources: [
          { id: randomUUID(), requestId: req.id, requestLineId: line.id, baseQuantity: String(pieces * packages) },
        ],
      };
      const order = {
        id: randomUUID(),
        version: 1,
        branchId: "clinic",
        supplierPartyId: supplier,
        currency: "SAR",
        shippingMinor: 0,
        discountMinor: 0,
        lines: [orderLine],
      };
      const ordered = await cmd(owner, "order.issue", { document: order });
      expect(ordered.status(), await ordered.text()).toBe(201);
      if (name === "boxes")
        await f.db.query(
          "INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,2,'box','piece',60,0,0)",
          [itemId],
        );
      const receipt = {
        id: randomUUID(),
        version: 1,
        orderId: order.id,
        orderVersion: 1,
        branchId: "clinic",
        supplierPartyId: supplier,
        actualArrivalDate: "2026-10-14",
        lines: [
          {
            orderLineId: orderLine.id,
            arrivedQuantity: String(packages),
            portions: [
              {
                id: randomUUID(),
                quantity: String(packages),
                disposition: "accepted",
                lotCode: "P39-" + name,
                expiryDate: "2099-01-01",
                locationId: store,
                damaged: false,
                reason: "Inspected",
              },
            ],
          },
        ],
      };
      const received = await cmd(owner, "receipt.post", { document: receipt });
      expect(received.status(), await received.text()).toBe(201);
      const consumed = await issue(operator, itemId, used);
      expect(consumed.status(), await consumed.text()).toBe(201);
      const body = await consumed.json();
      expect(body.balance).toBe(pieces * packages - used);
      const url = `/api/inventory/${itemId}/stock?movement=${body.movement.id}`;
      const prices = await owner.request.get(url);
      expect(prices.status(), await prices.text()).toBe(200);
      expect((await prices.json()).allocations[0].native).toMatchObject({
        state: "estimated",
        currency: "SAR",
        amountMinor: expected,
        sourceAmountMinor: quote,
        pricedQuantityAtoms: pieces * 1000,
      });
      expect((await operator.request.get(url)).status()).toBe(403);
    }
  });

  it("P26 registers two distinct sites, rejects out-of-scope stock, and resolves a partial transfer and recorded discrepancy only once", async () => {
    await f.db.query(INVENTORY_BRANCH_STOCK_SQL);
    const stock = await item("P26 branch material"),
      source = await lot(stock, "branch material", 10, "2094-01-01");
    const namespace = (actor: StockAccount, data: object) =>
      control(actor, stock, source, {
        id: randomUUID(),
        reason: "Approved P26 synthetic branch operation",
        ...data,
      });
    for (const [key, label, warehouse, transit] of [
      ["clinic", "Main clinic", store, "clinic-transit"],
      ["north", "North branch", "north-store", "north-transit"],
    ]) {
      const reply = await namespace(owner, {
        command: "branch.register",
        branchKey: key,
        label,
        storeId: warehouse,
        storeLabel: label + " warehouse",
        transitId: transit,
        transitLabel: label + " transit",
      });
      expect(reply.status(), await reply.text()).toBe(201);
    }
    const operatorId = (await f.db.query("SELECT id FROM users WHERE username LIKE '%-operator'")).rows[0].id;
    const sourceScope = {
      command: "branch.assign",
      branchKey: "clinic",
      userId: f.owner.id,
      canSend: true,
      canReceive: false,
    };
    const destScope = {
      command: "branch.assign",
      branchKey: "north",
      userId: operatorId,
      canSend: true,
      canReceive: true,
    };
    expect((await namespace(operator, sourceScope)).status()).toBe(403);
    expect((await namespace(owner, sourceScope)).status()).toBe(201);
    expect((await namespace(owner, destScope)).status()).toBe(201);
    const dispatch = {
      command: "branch.dispatch",
      id: randomUUID(),
      lotId: source,
      quantity: "6",
      sourceBranch: "clinic",
      destinationBranch: "north",
    };
    expect((await namespace(operator, dispatch)).status()).toBe(403);
    const first = await namespace(owner, dispatch);
    expect(first.status(), await first.text()).toBe(201);
    expect((await (await namespace(owner, dispatch)).json()).inTransit).toBe("6");
    const inbound = {
      command: "branch.receive",
      transferId: dispatch.id,
      id: randomUUID(),
      acceptedQuantity: "3",
      returnedQuantity: "1",
    };
    expect((await namespace(owner, inbound)).status()).toBe(403);
    const received = await namespace(operator, inbound);
    expect(received.status(), await received.text()).toBe(201);
    expect((await received.json()).inTransit).toBe("2");
    expect((await (await namespace(operator, inbound)).json()).inTransit).toBe("2");
    const check = await namespace(operator, { ...inbound, id: randomUUID(), acceptedQuantity: "3" });
    expect(check.status()).toBe(409);
    const transit = await operator.request.get(`/api/inventory/${stock}/stock?view=branches`);
    expect(transit.status(), await transit.text()).toBe(200);
    const view = await transit.json();
    expect(view.sites.map((row: { branch_key: string }) => row.branch_key)).toEqual(["north"]);
    expect(view.positions).toEqual([{ lot_id: source, location_id: "north-store", qty: "3.000" }]);
    expect(view.shipments[0]).toMatchObject({ accepted: "3.000", returned: "1.000", in_transit: "2.000" });
    const saved = await namespace(operator, {
      ...inbound,
      id: randomUUID(),
      acceptedQuantity: "0",
      returnedQuantity: "0",
      reason: "Two units under investigation",
    });
    expect(saved.status(), await saved.text()).toBe(201);
    const last = await namespace(operator, {
      ...inbound,
      id: randomUUID(),
      acceptedQuantity: "2",
      returnedQuantity: "0",
      reason: "Remaining two verified",
    });
    expect(last.status(), await last.text()).toBe(201);
    expect((await last.json()).inTransit).toBe("0");
    const totals = await owner.request.get(`/api/inventory/${stock}/stock?view=branches`);
    const global = await totals.json();
    expect(
      global.positions.map((r: { location_id: string; qty: string }) => [r.location_id, Number(r.qty)]).sort(),
    ).toEqual([
      ["clinic-transit", 0],
      ["movement-store", 5],
      ["north-store", 5],
    ]);
    expect(
      (await f.db.query("SELECT count(*)::int AS count FROM inventory_movements WHERE item_id=$1", [stock]))
        .rows[0].count,
    ).toBe(1);
    const forgedCount = await control(owner, stock, source, {
      command: "count.open",
      id: randomUUID(),
      locationId: "north-store",
    });
    expect(forgedCount.status()).toBe(403);
    const hidden = await issue(operator, stock, 1, { locationId: store });
    expect(hidden.status()).toBe(409);
    const local = await issue(operator, stock, 1, { locationId: "north-store" });
    expect(local.status(), await local.text()).toBe(201);
    expect((await local.json()).balance).toBe(4);
    const overview = await operator.request.get("/api/inventory");
    expect(overview.status(), await overview.text()).toBe(200);
    expect((await overview.json()).items.find((row: { id: number }) => row.id === stock).balance).toBe(4);
    const detail = await operator.request.get(`/api/inventory/${stock}`);
    expect(detail.status(), await detail.text()).toBe(200);
    const preserved = await detail.json();
    expect(preserved.item.balance).toBe(4);
    expect(preserved.movements).toHaveLength(1);
    expect((await namespace(owner, { ...destScope, canSend: false, canReceive: false })).status()).toBe(201);
    expect((await namespace(operator, inbound)).status()).toBe(403);
  });
}
