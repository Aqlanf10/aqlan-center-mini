import { AsyncLocalStorage } from "node:async_hooks";
import { Client } from "pg";
import { afterAll, beforeAll, vi } from "vitest";
import type { SessionPayload } from "../../lib/auth";
import { purchaseTestSession } from "./_inventory-purchase-session";
import { assertRealPostgresUrl, createIsolatedDatabase, stubPostgresEnv } from "./_setup";
import { stockMovementScenarios, type StockAccount } from "../stock-movement-scenarios";
import { INVENTORY_PROCUREMENT_SQL } from "../../lib/inventory-domain/schema-proposal";
import { INVENTORY_CUSTODY_SQL } from "../../lib/inventory-domain/custody-schema-proposal";
import { INVENTORY_STOCK_SQL } from "../../lib/inventory-domain/stock-schema-proposal";
import { INVENTORY_SUPPLIER_FINANCE_SQL } from "../../lib/inventory-domain/supplier-finance-schema-proposal";

vi.mock("server-only", () => ({}));
const transport = new AsyncLocalStorage<SessionPayload>();
vi.mock("../../lib/session", async (original) => ({
  ...(await original<typeof import("../../lib/session")>()),
  requireSession: async () => transport.getStore() ?? null,
}));
assertRealPostgresUrl();
stubPostgresEnv();
const url = await createIsolatedDatabase("aqlan_stock_movement_p1");
vi.stubEnv("DATABASE_URL", url);
vi.stubEnv("TEST_DATABASE_URL", url);
vi.stubEnv("INVENTORY_INTEGRATION_ENABLED", "true");
const db = await import("../../lib/db");
const list = await import("../../app/api/inventory/route");
const detail = await import("../../app/api/inventory/[id]/route");
const stock = await import("../../app/api/inventory/[id]/stock/route");
const movements = await import("../../app/api/inventory/[id]/movements/route");
const clinical = await import("../../app/api/visits/[id]/clinical/route");
const procurement = await import("../../app/api/inventory/procurement/route");
const pg = new Client({ connectionString: url, ssl: false });
let owner: SessionPayload, operator: SessionPayload, doctorParty: number;
const origin = "http://stock-test.invalid";

beforeAll(async () => {
  await db.ensureSchema();
  await pg.connect();
  for (const sql of [
    INVENTORY_PROCUREMENT_SQL,
    INVENTORY_CUSTODY_SQL,
    INVENTORY_STOCK_SQL,
    INVENTORY_SUPPLIER_FINANCE_SQL,
  ])
    await pg.query(sql);
  owner = await purchaseTestSession("stock-synthetic-owner", "admin");
  operator = await purchaseTestSession("stock-synthetic-operator", "reception");
  await pg.query(
    "INSERT INTO inventory_locations(id,branch_key,label,kind) VALUES('movement-store','clinic','Warehouse','store')",
  );
  doctorParty = (await pg.query("INSERT INTO parties(name,kind) VALUES('Movement doctor','doctor') RETURNING id"))
    .rows[0].id;
});
afterAll(async () => {
  await pg.end();
  await db.resetPoolForTesting();
  vi.unstubAllEnvs();
});
function asAccount(session: SessionPayload): StockAccount {
  async function run(path: string, method: string, data?: unknown) {
    return transport.run(session, async () => {
      const request = new Request(origin + path, {
        method,
        headers: { "Content-Type": "application/json", Origin: origin },
        body: data ? JSON.stringify(data) : undefined,
      });
      const id = path.match(/\/(\d+)(?:\/|$)/)?.[1] ?? "";
      const ctx = { params: Promise.resolve({ id }) };
      const result =
        path === "/api/inventory"
          ? await list.GET()
          : /^\/api\/inventory\/\d+$/.test(path)
            ? await detail.GET(request, ctx)
            : path.includes("/clinical")
              ? await clinical.POST(request, ctx)
              : path.includes("/movements")
                ? await movements.POST(request, ctx)
                : path.endsWith("/procurement")
                  ? await procurement.POST(request)
                  : await stock[method === "GET" ? "GET" : "POST"](request, ctx);
      if (!result) throw new Error("Route did not return a result");
      return {
        status: () => result.status,
        ok: () => result.ok,
        text: () => result.clone().text(),
        json: () => result.clone().json(),
      };
    });
  }
  return {
    request: { get: (path) => run(path, "GET"), post: (path, options) => run(path, "POST", options.data) },
  };
}
stockMovementScenarios(() => ({
  db: pg,
  username: owner.username,
  ownerId: owner.userId,
  origin,
  owner: asAccount(owner),
  operator: asAccount(operator),
  doctorParty,
}));
