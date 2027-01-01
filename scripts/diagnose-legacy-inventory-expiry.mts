/**
 * Standalone characterization of the legacy pre-fix stock/expiry primitives.
 * No database, network, patient or actual clinic records. NOT acceptance for a fix.
 * Expected witness on the reviewed baseline is a software defect. Do not register
 * this as a green release gate. Replace with actual writer tests in the repair.
 */
import { batchRemaining, deriveBalance, expiryState, validateMovement, type BatchLike } from "../lib/inventory";

const today = "2027-01-02";
const expired: BatchLike = { id: 1, kind: "in", qty: 10, expiryDate: "2026-10-02", createdAt: "2026-09-01T12:00:00Z" };
const valid: BatchLike = { id: 2, kind: "in", qty: 4, expiryDate: "2027-12-31", createdAt: "2027-01-01T12:00:00Z" };
const issue: BatchLike = { id: 3, kind: "out", qty: 2, expiryDate: null, createdAt: "2027-01-02T12:00:00Z" };
const expiredOnly = validateMovement("out", 1, null, deriveBalance([expired]));
const mixed = validateMovement("out", 2, null, deriveBalance([expired, valid]));
const after = batchRemaining([expired, valid, issue]);
const observations = {
  expiredOnly,
  mixed,
  expiryOfFirst: expiryState(expired.expiryDate!, today),
  totalAfter: deriveBalance([expired, valid, issue]),
  expiredAfter: after.batches.find(batch => batch.id === 1)?.remaining,
  validAfter: after.batches.find(batch => batch.id === 2)?.remaining,
};
console.log(JSON.stringify(observations));
if (!expiredOnly.ok || !mixed.ok || observations.expiredAfter !== 8 || observations.validAfter !== 4) {
  throw new Error("Baseline behavior changed; re-review the characterization");
}
console.log("RED desired contract: expired-only must refuse; baseline accepts");
console.log("RED desired contract: mixed issue should preserve expired=10 and debit valid to 2; baseline does opposite");
