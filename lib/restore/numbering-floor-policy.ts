import { maxNumberForPatientPrefix, PATIENT_PREFIX_PATTERN, planPatientNumbering, type PrefixSnapshot, type NumberingPlan } from "../patient-numbering-policy";

/**
 * Pure recovery planning only. NOT an allocation fence or an authorization
 * decision. The future adapter must obtain fresh evidence from an independent
 * durable store while excluding every old writer generation. Neither the
 * witness nor the expected binding may come from the restored archive or HTTP.
 * A successful plan does not permit cutover, setval or issuance.
 */
export interface RestoreNumberingBinding {
  lineage: string;
  generation: string;
}
export interface IndependentNumberingWatermark extends RestoreNumberingBinding {
  prefix: string;
  /** Includes all previously reserved numbers, even unused or rolled back. */
  reservedThrough: bigint;
}
const identifier = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(v);
const bounded = (v: unknown, max: bigint): v is bigint =>
  typeof v === "bigint" && v >= 0n && v <= max;

export function planRestoredNumberingFloor(
  archive: PrefixSnapshot,
  expected: RestoreNumberingBinding,
  witness: IndependentNumberingWatermark | null,
): NumberingPlan {
  if (!witness) return { ok: false, reason: "independent-watermark-unavailable" };
  // Untrusted decoded recovery evidence can be absent or primitive at runtime.
  // Keep the planner's typed denial contract instead of throwing on field access.
  if (!archive || typeof archive !== "object") {
    return { ok: false, reason: "invalid-snapshot" };
  }
  if (!expected || typeof expected !== "object" || typeof witness !== "object") {
    return { ok: false, reason: "watermark-binding-mismatch" };
  }
  if (!identifier(expected.lineage) || !identifier(expected.generation)
    || witness.lineage !== expected.lineage || witness.generation !== expected.generation
    || witness.prefix !== archive.prefix || typeof archive.prefix !== "string" || !PATIENT_PREFIX_PATTERN.test(archive.prefix)) {
    return { ok: false, reason: "watermark-binding-mismatch" };
  }
  // A longer prefix has a smaller numeric range. Reject corrupt evidence
  // rather than treating it as an ordinary exhausted counter or a stale plan.
  const max = maxNumberForPatientPrefix(archive.prefix);
  if (!bounded(witness.reservedThrough, max) || !bounded(archive.allocatedThrough, max)
    || !bounded(archive.historicalThrough, max)
    || (archive.pendingNext !== null && (!bounded(archive.pendingNext, max) || archive.pendingNext === 0n))) {
    return { ok: false, reason: "invalid-snapshot" };
  }
  // Runtime evidence can cross a database/serialization boundary. A truthy
  // string such as "false" is not proof that historical reconciliation ran.
  if (archive.historyComplete !== true) {
    return { ok: false, reason: "history-unverified" };
  }
  if (typeof archive.revision !== "string" || archive.revision.trim().length === 0) {
    return { ok: false, reason: "invalid-snapshot" };
  }
  // A supposedly authoritative external record must cover every consumed
  // archive number. Do not conceal stale evidence by merely taking max().
  if (witness.reservedThrough < archive.allocatedThrough
    || witness.reservedThrough < archive.historicalThrough) {
    return { ok: false, reason: "watermark-behind-archive" };
  }
  if (witness.reservedThrough === max) {
    return { ok: false, reason: "numbering-exhausted" };
  }
  let next = witness.reservedThrough + 1n;
  if (archive.pendingNext !== null && archive.pendingNext > next) next = archive.pendingNext;
  // Reuse the canonical format, history completeness and bounds policy.
  return planPatientNumbering({ prefix: archive.prefix, next: next.toString() },
    { ...archive, allocatedThrough: witness.reservedThrough }, archive.revision);
}
