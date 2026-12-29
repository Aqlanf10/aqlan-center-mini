import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import * as db from "../lib/db";
import * as services from "../lib/db-domains/service-pricing";
import * as rates from "../lib/db-domains/material-rates";

describe("service pricing and material rate domain compatibility", () => {
  it("keeps the original public database facade exports identical", () => {
    for (const key of ["listServices", "getService", "createService", "updateService", "servicePricingStats", "priceServiceBatch", "fillProvisionalServicePrices"] as const) {
      expect(db[key]).toBe(services[key]);
    }
    for (const key of ["listMaterialRates", "materialRatesMap", "materialRatesMapAsOf", "setMaterialRate", "materialRateTimeline", "materialRateAsOf"] as const) {
      expect(db[key]).toBe(rates[key]);
    }
  });

  it("supports native Node/tsx ESM named imports used by operational scripts", () => {
    const names = ["listServices", "getService", "createService", "updateService", "servicePricingStats", "priceServiceBatch", "fillProvisionalServicePrices", "listMaterialRates", "materialRatesMap", "materialRatesMapAsOf", "setMaterialRate", "materialRateTimeline", "materialRateAsOf"];
    const imports = names.join(", ");
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import { ${imports} } from "./lib/db"; if (![${imports}].every(value => typeof value === "function")) process.exit(1);`,
    ], { cwd: process.cwd(), env: { ...process.env, USE_LOCAL_DB: "true", DATABASE_URL: "", RAILWAY_PROJECT_ID: "", NODE_ENV: "test" }, encoding: "utf8", timeout: 20_000 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }, 25_000);

  it("exposes every historical facade runtime export to native ESM", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { listLapsedPatients, listDisplayAnnouncements, createInventoryItem } from "./lib/db";
      import * as facade from "./lib/db";
      const cjs = facade.default;
      if (!cjs || ![listLapsedPatients, listDisplayAnnouncements, createInventoryItem].every(value => typeof value === "function")) process.exit(1);
      const missing = Object.keys(cjs).filter(key => !Object.hasOwn(facade, key) || facade[key] !== cjs[key]);
      if (missing.length) { console.error("Missing or different ESM exports:", missing); process.exit(1); }
    `], { cwd: process.cwd(), env: { ...process.env, USE_LOCAL_DB: "true", DATABASE_URL: "", RAILWAY_PROJECT_ID: "", NODE_ENV: "test" }, encoding: "utf8", timeout: 20_000 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  }, 25_000);

  it("retains event-time material rate resolution including equal timestamps and explicit zero", () => {
    const at = Date.parse("2026-01-01T10:00:00Z");
    const timeline = new Map([["ortho", [
      { effectiveFrom: at, rateBp: 1500 },
      { effectiveFrom: at, rateBp: 2000 },
      { effectiveFrom: at + 1000, rateBp: 0 },
    ]]]);
    expect(db.materialRateAsOf(timeline, "ortho", new Date(at - 1).toISOString())).toBeNull();
    expect(db.materialRateAsOf(timeline, "ortho", new Date(at).toISOString())).toBe(2000);
    expect(db.materialRateAsOf(timeline, "ortho", new Date(at + 1000).toISOString())).toBe(0);
    expect(db.materialRateAsOf(timeline, "other", new Date(at + 1000).toISOString())).toBeNull();
  });
});
