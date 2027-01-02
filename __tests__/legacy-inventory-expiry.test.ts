import { describe, expect, it } from "vitest";
import { batchRemaining, planLegacyIssue, projectLegacyStock, type BatchLike } from "../lib/inventory";

const today = "2027-01-02";
const dated = (id: number, qty: number, expiryDate: string | null, createdAt = "2026-10-01T12:00:00Z"): BatchLike =>
  ({ id, kind: "in", qty, expiryDate, createdAt });
const oldOut = (id: number, qty: number, createdAt = "2027-01-02T12:00:00Z"): BatchLike =>
  ({ id, kind: "out", qty, expiryDate: null, createdAt });

describe("forward legacy expiry issue evidence", () => {
  it("rejects expired-only and retains exactly 0.001 as visible expired stock", () => {
    const history = [dated(1, 0.001, "2026-10-02")];
    expect(planLegacyIssue(history, today, "0.001")).toEqual({ ok: false, available: 0 });
    expect(projectLegacyStock(history, today)).toMatchObject({ total: 0.001, availability: { usable: 0, expired: 0.001 }});
  });
  it("debits only eligible sources and keeps the issued date when replaying tomorrow", () => {
    const history = [dated(1, 10, "2026-10-02"), dated(2, 4, today, "2027-01-02T20:00:00Z")];
    const issue = planLegacyIssue(history, today, "2");
    expect(issue).toEqual({ ok: true, allocation: { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 2, quantity: "2" }] } });
    if (!issue.ok) throw Error("expected issue");
    // A transaction that waited on the lock can have an earlier created_at
    // than an observed source. Source IDs and recorded clinic day are durable.
    const movement = { ...oldOut(3, 2, "2027-01-02T12:00:00Z"), legacyIssueAllocation: issue.allocation };
    const mixed = projectLegacyStock([...history, movement], today);
    expect(mixed).toMatchObject({ total: 12, availability: { usable: 2, expired: 10 } });
    expect(mixed.batches.find(b => b.id === 1)?.remaining).toBe(10);
    expect(mixed.batches.find(b => b.id === 2)?.remaining).toBe(2);
    expect(projectLegacyStock([...history, movement], "2027-01-03")).toMatchObject({ total: 12, availability: { usable: 0, expired: 12 } });
    expect(batchRemaining([...history, oldOut(3, 2, "2027-01-02T22:00:00Z")])).toMatchObject({ batches: [{ id: 1, remaining: 8 }, { id: 2, remaining: 4 }] });
  });
  it("keeps residual adjustment stock but never substitutes undated material on dated-history items", () => {
    const undated = dated(1, 2.001, null);
    const adj: BatchLike = { ...oldOut(2, 0.001), kind: "adjust" };
    const issue = planLegacyIssue([undated, adj], today, "2.002");
    expect(issue).toMatchObject({ ok: true, allocation: { sources: [{ movementId: 1, quantity: "2.001" }, { movementId: 2, quantity: "0.001" }] } });
    expect(planLegacyIssue([undated, adj], today, "0.001", undefined, "Asia/Aden", true)).toEqual({ok:false,available:0});
    const withDated = [undated, adj, dated(3, 4, "2026-10-02")];
    expect(planLegacyIssue(withDated, today, "0.001")).toEqual({ ok: false, available: 0 });
    expect(projectLegacyStock(withDated, today).availability).toMatchObject({ expired: 4, undated: 2.002, unavailableUndated: 2.002, usable: 0 });
  });
  it("historical debt is unverified rather than usable; negative stocktake can legitimately remove expired", () => {
    expect(projectLegacyStock([oldOut(1, 2), dated(2, 4, "2099-01-01", "2027-01-03T12:00:00Z")], today).availability).toMatchObject({ usable: null, state: "unverified" });
    const disposed: BatchLike = { ...oldOut(3, -10), kind: "adjust" };
    expect(projectLegacyStock([dated(1, 10, "2026-10-02"), dated(2, 4, "2099-01-01"), disposed], today)).toMatchObject({ total: 4, availability: { expired: 0, usable: 4 } });
  });
  it("binds the recorded expiry check to the actual issue instant and clinic midnight", () => {
    const source = dated(1, 2, "2027-01-01", "2026-12-31T12:00:00Z");
    const checked = planLegacyIssue([source], "2027-01-01", "1");
    if (!checked.ok) throw Error("expiry date itself must be eligible");
    const beforeMidnight = { ...oldOut(2, 1, "2027-01-01T20:59:59Z"), legacyIssueAllocation: checked.allocation };
    expect(projectLegacyStock([source, beforeMidnight], today).availability).toMatchObject({expired:1,usable:0});
    expect(planLegacyIssue([source], today, "1")).toEqual({ok:false,available:0});
    const forged = { ...beforeMidnight, createdAt: "2027-01-01T21:00:00Z" };
    expect(() => projectLegacyStock([source,forged],today)).toThrow();
    expect(() => projectLegacyStock([source,{...beforeMidnight,legacyIssueAllocation:{...checked.allocation,clinicZone:"Invalid/Zone"}}],today)).toThrow();
  });
  it("refuses forged, incomplete, duplicate and wrong-date allocation evidence", () => {
    const history = [dated(1, 10, "2026-10-02"), dated(2, 4, "2099-01-01")];
    for (const witness of [
      {},
      { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 1, quantity: "2" }] },
      { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 3, quantity: "2" }] },
      { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 2, quantity: "1" }] },
      { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 2, quantity: "1" }, { movementId: 2, quantity: "1" }] },
      { version: 1, issuedOn: today, clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 2, quantity: "2.0001" }] },
      { version: 1, issuedOn: "2027-02-30", clinicZone: "Asia/Aden", requiresExpiry: true, sources: [{ movementId: 2, quantity: "2" }] },
    ]) {
      expect(() => projectLegacyStock([...history, { ...oldOut(3, 2), legacyIssueAllocation: witness }], today)).toThrow();
    }
  });
});
