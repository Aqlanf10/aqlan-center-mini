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
