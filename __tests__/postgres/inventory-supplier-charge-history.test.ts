import {randomUUID as key} from "node:crypto";
import {afterAll,beforeAll,expect,it,vi} from "vitest";
import {openBackupTimestampFixture} from "./_backup-timestamp-fixture";
import {prepareSyntheticSupplierCatalog} from "./_supplier-domain-fixture";
import * as db from "../../lib/db";
import * as store from "../../lib/inventory-domain/procurement-store";
import {INVENTORY_PROCUREMENT_SQL} from "../../lib/inventory-domain/schema-proposal";
import {INVENTORY_SUPPLIER_FINANCE_SQL} from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import {valuationSnapshot,type PurchaseOrder,type SupplierInvoiceRevision} from "../../lib/inventory-domain/procurement";
vi.mock("server-only",()=>({}));
let databases:Awaited<ReturnType<typeof openBackupTimestampFixture>>;
beforeAll(async()=>{
  databases=await openBackupTimestampFixture(process.env);
  vi.stubEnv("DATABASE_URL",databases.source.options.connectionString!);vi.stubEnv("SKIP_SEED","true");vi.stubEnv("INVENTORY_INTEGRATION_ENABLED","true");
  await db.ensureSchema();await databases.source.query(INVENTORY_PROCUREMENT_SQL);await databases.source.query(INVENTORY_SUPPLIER_FINANCE_SQL);
});
afterAll(async()=>{await db.resetPoolForTesting();vi.unstubAllEnvs();await databases?.close();});
it("uses frozen matched charges under the same order lock, with exact final residual and unchanged earlier invoices",async()=>{
  const {admin,doctor,itemId,location}=await prepareSyntheticSupplierCatalog();
  const party=(await databases.source.query("INSERT INTO parties(name,kind) VALUES('Synthetic freight supplier','supplier') RETURNING id")).rows[0].id;
  const reason="Synthetic immutable shipping source";
  const conversion={itemId,version:1,baseUnit:"piece",enteredUnit:"piece",baseUnitsPerEnteredUnit:"1",enteredPrecision:0,basePrecision:0};
  const request={id:key(),version:1,branchId:"clinic",requestedBy:doctor.userId,reason,proposedSupplierPartyId:party,value:{currency:"YER" as const,amountMinor:600},lines:[{id:key(),itemId,quantity:"3",conversion}]};
  await store.submitPurchaseRequest(doctor,key(),request);
  const val=(purpose:"approval_estimate"|"invoice_valuation",amountMinor:number)=>valuationSnapshot({currency:"YER",purpose,amountMinor,rateToBase:"1",sourceRef:reason,capturedAt:"2026-10-10T00:00:00Z"});
  await store.approvePurchaseRequest(admin,key(),{requestId:request.id,version:1,decisions:[{lineId:request.lines[0].id,quantity:"3",reason}],valuation:val("approval_estimate",600)});
  const price={state:"known" as const,currency:"YER" as const,unitPriceMinor:100,reason};
  const order:PurchaseOrder={id:key(),version:1,branchId:"clinic",supplierPartyId:party,currency:"YER",shippingMinor:101,discountMinor:7,lines:[
    {id:key(),itemId,kind:"stock",quantity:"3",price,conversion,requiresExpiry:false,minimumShelfLifeDays:0,trackLot:true,sources:[{id:key(),requestId:request.id,requestLineId:request.lines[0].id,baseQuantity:"3"}]}]};
  await store.issuePurchaseOrder(admin,key(),order);
  const received=key();
  await store.postInspectedReceipt(admin,key(),{id:key(),version:1,orderId:order.id,orderVersion:1,supplierPartyId:party,branchId:"clinic",actualArrivalDate:"2026-10-14",
   lines:[{orderLineId:order.lines[0].id,arrivedQuantity:"3",portions:[{id:received,quantity:"3",disposition:"accepted",lotCode:"SYN-FREIGHT",expiryDate:null,locationId:location,damaged:false,reason}]}]});
  async function bill(q:number,shippingMinor:number,discountMinor:number){
    const id=key(),lineId=key();
    const invoice:SupplierInvoiceRevision={id,version:1,orderId:order.id,orderVersion:1,branchId:"clinic",supplierPartyId:party,currency:"YER",invoiceNumber:id,invoiceDate:"2026-10-14",missingNumberReason:null,
      shippingMinor,discountMinor,valuation:val("invoice_valuation",q*100+shippingMinor-discountMinor),lines:[{id:lineId,quantity:String(q),orderLineId:order.lines[0].id,price,
        receiptAllocations:[{id:key(),invoiceLineId:lineId,receiptLineId:received,baseQuantity:String(q)}]}]};
    await store.recordSupplierInvoiceMatch(admin,key(),invoice);
    return (await databases.source.query("SELECT match_plan FROM supplier_invoices WHERE id=$1",[id])).rows[0].match_plan;
  }
  const a=await bill(2,67,5);
  expect(a).toMatchObject({status:"matched",total:{amountMinor:262}});
  for(const [shipping,discount] of [[35,2],[34,3],[33,2]])expect((await bill(1,shipping,discount)).issues).toContain("header_charge_review");
  const b=await bill(1,34,2);
  expect(b).toMatchObject({status:"matched",total:{amountMinor:132}});
  expect((await store.readInvoiceChargeTotals(db.getPool(),order.id,key()))).toEqual({shippingMinor:101,discountMinor:7});
});


it("holds ambiguous historical header evidence before computing the approved residual",async()=>{
  const client=await databases.source.connect(),orderId=key();
  try{
    await client.query("BEGIN");
    await client.query("CREATE TEMP TABLE inventory_effective_supplier_invoices(id uuid,order_id uuid,document jsonb,match_plan jsonb)");
    for(const value of ["malformed",null,-2,0.5]){
      await client.query("TRUNCATE pg_temp.inventory_effective_supplier_invoices");
      // Two fractional entries sum to an integer; each individual header still has to be valid.
      await client.query("INSERT INTO pg_temp.inventory_effective_supplier_invoices SELECT gen_random_uuid(),$1,$2::jsonb,$3::jsonb FROM generate_series(1,2)",
        [orderId,JSON.stringify({shippingMinor:value,discountMinor:0}),JSON.stringify({status:"matched"})]);
      expect(await store.readInvoiceChargeTotals(client,orderId,key())).toBeUndefined();
    }
  }finally{await client.query("ROLLBACK");client.release();}
});
