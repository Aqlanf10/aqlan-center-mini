import { westernDigits } from "./patient-import";

/** Source-only planning policy. NOT authorization, persistence, or an allocator.
 * No production caller until trusted owner binding and transactional integration
 * are reviewed. Every snapshot must be read under the future allocator lock.
 */
// Portal file numbers include both the prefix and the hyphen in the 20-character limit.
const MAX_FILE_NUMBER_LENGTH = 20;
export const PATIENT_PREFIX_PATTERN = /^[A-Z]{1,6}$/;
export const PATIENT_NUMBER_MAX = 999999999999999999n;

export function maxNumberForPatientPrefix(prefix: string): bigint {
  return BigInt("9".repeat(MAX_FILE_NUMBER_LENGTH - prefix.length - 1));
}
export interface NumberingRequest { prefix: string; next: string }
export interface PrefixSnapshot {
  prefix: string;
  /** Durable high-water, including retired/deleted/rolled-back allocations. */
  allocatedThrough: bigint;
  /** An explicitly reserved next value, including legacy is_called=false. */
  pendingNext: bigint | null;
  /** Maximum canonical historical number for THIS prefix only. */
  historicalThrough: bigint;
  /** False until canonical and ambiguous legacy identifiers were reconciled. */
  historyComplete: boolean;
  revision: string;
}
export type NumberingPlan =
  | { ok: false; reason: string }
  | { ok: true; prefix: string; next: string; preview: string; expectedRevision: string };

export function parseNumberingRequest(rawPrefix: unknown, rawNext: unknown): NumberingRequest | null {
  if (typeof rawPrefix !== "string" || typeof rawNext !== "string") return null;
  const trimmedPrefix = rawPrefix.trim();
  // Check ASCII before case conversion: dotless i and long s fold to I/S.
  if (!/^[A-Za-z]{1,6}$/.test(trimmedPrefix)) return null;
  const prefix = trimmedPrefix.toUpperCase();
  const next = westernDigits(rawNext.trim());
  // No scientific notation, signs, fractions, Unicode lookalikes or JS rounding.
  if (!/^[1-9][0-9]*$/.test(next) || prefix.length + 1 + next.length > MAX_FILE_NUMBER_LENGTH) return null;
  return { prefix, next };
}

/** Only call with a stored canonical identifier, NEVER an import note/phone. */
export function parseCanonicalPatientNumber(stored: unknown): { prefix: string; number: bigint } | null {
  if (typeof stored !== "string" || stored.length > MAX_FILE_NUMBER_LENGTH) return null;
  const match = /^([A-Z]{1,6})-([0-9]{5,18})$/.exec(stored);
  if (!match) return null;
  const number = BigInt(match[2]);
  if (number < 1n || number > PATIENT_NUMBER_MAX) return null;
  // Reject noncanonical extra zeroes rather than silently treating history as fresh.
  if (number.toString().padStart(5, "0") !== match[2]) return null;
  return { prefix: match[1], number };
}

export function planPatientNumbering(
  request: NumberingRequest, snapshot: PrefixSnapshot, expectedRevision: string,
): NumberingPlan {
  if (!request || typeof request !== "object") return { ok: false, reason: "invalid-input" };
  const parsed = parseNumberingRequest(request.prefix, request.next);
  if (!parsed) return { ok: false, reason: "invalid-input" };
  if (!snapshot || typeof snapshot !== "object") return { ok: false, reason: "invalid-snapshot" };
  const max = maxNumberForPatientPrefix(parsed.prefix);
  // Runtime callers can cross a serialization boundary; never coerce an
  // unverified watermark into a valid allocation floor.
  if (snapshot.prefix !== parsed.prefix
    || typeof snapshot.allocatedThrough !== "bigint" || typeof snapshot.historicalThrough !== "bigint"
    || (snapshot.pendingNext !== null && typeof snapshot.pendingNext !== "bigint")
    || snapshot.allocatedThrough < 0n || snapshot.historicalThrough < 0n
    || snapshot.allocatedThrough > max || snapshot.historicalThrough > max
    || (snapshot.pendingNext !== null && (snapshot.pendingNext < 1n || snapshot.pendingNext > max))) {
    return { ok: false, reason: "invalid-snapshot" };
  }
  if (snapshot.historyComplete !== true) return { ok: false, reason: "history-unverified" };
  if (typeof snapshot.revision !== "string" || snapshot.revision.trim().length === 0
    || snapshot.revision !== expectedRevision) return { ok: false, reason: "stale-preview" };
  const high = snapshot.allocatedThrough > snapshot.historicalThrough ? snapshot.allocatedThrough : snapshot.historicalThrough;
  const next = BigInt(parsed.next);
  if (next <= high || (snapshot.pendingNext !== null && next < snapshot.pendingNext)) {
    return { ok: false, reason: "would-reuse-or-rewind" };
  }
  return { ok: true, prefix: parsed.prefix, next: parsed.next,
    preview: `${parsed.prefix}-${parsed.next.padStart(5, "0")}`, expectedRevision };
}
