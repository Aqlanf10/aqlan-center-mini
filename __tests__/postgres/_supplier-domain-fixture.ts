import { randomUUID } from "node:crypto";
import * as db from "../../lib/db";
import * as store from "../../lib/inventory-domain/procurement-store";
import type { InventoryActor } from "../../lib/inventory-domain/procurement-store";
import { valuationSnapshot, type PurchaseOrder, type RequestRevision, type SupplierInvoiceRevision } from "../../lib/inventory-domain/procurement";
import type { Currency } from "../../lib/money";

const key = () => randomUUID();
interface SupplierCatalog { admin: InventoryActor; doctor: InventoryActor; itemId: number; location: string }

export async function prepareSyntheticSupplierCatalog(): Promise<SupplierCatalog> {
  async function account(role: string): Promise<InventoryActor> {
    const username = `SYN-SFIN-${key()}`;
    const { rows: [user] } = await db.getPool().query(
      "INSERT INTO users(username,display_name,password_hash,role) VALUES($1,$1,'synthetic-disabled',$2) RETURNING id",
      [username,role],
    );
    return { userId:user.id, username, role };
  }
  const admin = await account("admin");
  const doctor = await account("doctor");
  const itemId = (
    await db.createInventoryItem({
      name: `SYN-SFIN-${key()}`,
      category: "other",
      unit: "piece",
      minLevel: 0,
      note: null,
      createdBy: admin.username,
    })
  ).id;
  await db
    .getPool()
    .query(
      "INSERT INTO inventory_item_unit_versions(item_id,version,entered_unit,base_unit,factor,entered_precision,base_precision) VALUES($1,1,'piece','piece',1,0,0)",
      [itemId],
    );
  const location = `SYN-${key()}`;
  await db
    .getPool()
    .query(
      "INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES($1,'clinic','Synthetic store','store')",
      [location],
    );
  await db
    .getPool()
    .query(
      "INSERT INTO inventory_approval_policies(id,branch_key,version,currency,limit_minor,allow_self_approval,created_by) SELECT $1,'clinic',COALESCE(MAX(version),0)+1,'YER',1000000000,FALSE,$2 FROM inventory_approval_policies WHERE branch_key='clinic'",
      [key(), admin.userId],
    );
  await db.openShift({
    openedBy: admin.username,
    opening: { YER: 0, SAR: 0, USD: 0 },
  });
  return {admin, doctor, itemId, location};
}

export async function createSyntheticSupplierInvoice({admin, doctor, itemId, location}: SupplierCatalog, currency: Currency = "SAR", missingValuation = false, missingNumber = false, purchasedUnits = 2) {
  const quantity = String(purchasedUnits);
  const purchaseMinor = purchasedUnits * 10000;
  const supplierId = (
    await db
      .getPool()
      .query(
        "INSERT INTO parties(name,kind) VALUES($1,'supplier') RETURNING id",
        [`SYN-SFIN-${key()}`],
      )
  ).rows[0].id;
  const rate = currency === "YER" ? "1" : "123.456789",
    conversion = {
      itemId,
      version: 1,
      baseUnit: "piece",
      enteredUnit: "piece",
      baseUnitsPerEnteredUnit: "1",
      enteredPrecision: 0,
      basePrecision: 0,
    };
  const r: RequestRevision = {
    id: key(),
    version: 1,
    branchId: "clinic",
    requestedBy: doctor.userId,
    reason: "Synthetic needed supplies",
    proposedSupplierPartyId: supplierId,
    value: { currency, amountMinor: purchaseMinor },
    lines: [{ id: key(), itemId, quantity, conversion }],
  };
  await store.submitPurchaseRequest(doctor, key(), r);
  await store.approvePurchaseRequest(admin, key(), {
    requestId: r.id,
    version: 1,
    decisions: [
      { lineId: r.lines[0].id, quantity, reason: "Synthetic approval" },
    ],
    valuation: valuationSnapshot({
      purpose: "approval_estimate",
      currency,
      amountMinor: purchaseMinor,
      rateToBase: rate,
      capturedAt: "2026-10-26T01:00:00Z",
      sourceRef: "synthetic frozen quote",
    }),
  });
  const o: PurchaseOrder = {
    id: key(),
    version: 1,
    branchId: "clinic",
    supplierPartyId: supplierId,
    currency,
    shippingMinor: 0,
    discountMinor: 0,
    lines: [
      {
        id: key(),
        itemId,
        kind: "stock",
        quantity,
        conversion,
        price: {
          state: "known",
          currency,
          unitPriceMinor: 10000,
          reason: "Synthetic quote",
        },
        trackLot: true,
        requiresExpiry: false,
        minimumShelfLifeDays: 0,
        sources: [
          {
            id: key(),
            requestId: r.id,
            requestLineId: r.lines[0].id,
            baseQuantity: quantity,
          },
        ],
      },
    ],
  };
  await store.issuePurchaseOrder(admin, key(), o);
  const receiptLine = key();
  await store.postInspectedReceipt(admin, key(), {
    id: key(),
    version: 1,
    orderId: o.id,
    orderVersion: 1,
    branchId: "clinic",
    supplierPartyId: supplierId,
    actualArrivalDate: "2026-10-26",
    lines: [
      {
        orderLineId: o.lines[0].id,
        arrivedQuantity: quantity,
        portions: [
          {
            id: receiptLine,
            quantity,
            disposition: "accepted",
            lotCode: "SYN-SFIN",
            expiryDate: null,
            locationId: location,
            damaged: false,
            reason: "Synthetic inspection",
          },
        ],
      },
    ],
  });
  const lineId = key();
  const invoice: SupplierInvoiceRevision = {
    id: key(),
    version: 1,
    orderId: o.id,
    orderVersion: 1,
    branchId: "clinic",
    supplierPartyId: supplierId,
    currency,
    invoiceNumber: missingNumber ? null : `SYN-${key()}`,
    invoiceDate: "2026-10-26",
    missingNumberReason: missingNumber ? "Synthetic number awaiting review" : null,
    shippingMinor: 0,
    discountMinor: 0,
    valuation: missingValuation
      ? null
      : valuationSnapshot({
          purpose: "invoice_valuation",
          currency,
          amountMinor: purchaseMinor,
          rateToBase: rate,
          capturedAt: "2026-10-26T01:00:00Z",
          sourceRef: "Synthetic invoice FX",
        }),
    lines: [
      {
        id: lineId,
        orderLineId: o.lines[0].id,
        quantity,
        price: o.lines[0].price,
        receiptAllocations: [
          {
            id: key(),
            invoiceLineId: lineId,
            receiptLineId: receiptLine,
            baseQuantity: quantity,
          },
        ],
      },
    ],
  };
  await store.recordSupplierInvoiceMatch(admin, key(), invoice);
  return invoice;
}
