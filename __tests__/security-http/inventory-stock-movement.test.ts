import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll,beforeAll } from "vitest";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { stockMovementScenarios } from "../stock-movement-scenarios";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";
import { INVENTORY_STOCK_SQL } from "../../lib/inventory-domain/stock-schema-proposal";
import { staffAccessFixture } from "./_staff-access-server";

let f:Awaited<ReturnType<typeof staffAccessFixture>>,browser:Browser,owner:BrowserContext,operator:BrowserContext;
let doctorParty:number;
const store="movement-store";
beforeAll(async()=>{
  const old=process.env.INVENTORY_INTEGRATION_ENABLED;
  process.env.INVENTORY_INTEGRATION_ENABLED="true";
  try{f=await staffAccessFixture();}finally{if(old===undefined)delete process.env.INVENTORY_INTEGRATION_ENABLED;else process.env.INVENTORY_INTEGRATION_ENABLED=old;}
  await f.db.query(INVENTORY_PROCUREMENT_SQL);
  await f.db.query(INVENTORY_CUSTODY_SQL);
  await f.db.query(INVENTORY_STOCK_SQL);
  await f.db.query(INVENTORY_SUPPLIER_FINANCE_SQL);
  await f.db.query("INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES($1,'clinic',$1,'store')",[store]);
  doctorParty=(await f.db.query("INSERT INTO parties(name,kind) VALUES('Movement doctor','doctor') RETURNING id")).rows[0].id;
  const user=await f.addStaff("reception","operator","مسؤول صرف تجريبي");
  browser=await chromium.launch({headless:true,executablePath:process.env.INVENTORY_CHROMIUM_EXECUTABLE||undefined});
  owner=await f.signIn(browser,f.owner.username);operator=await f.signIn(browser,user.username);
});
afterAll(async()=>{await browser?.close();await f?.close();});
stockMovementScenarios(()=>({db:f.db,username:f.owner.username,ownerId:f.owner.id,origin:f.origin,owner,operator,doctorParty}));
