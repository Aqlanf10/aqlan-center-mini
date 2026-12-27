/** Shared pure procurement primitives: money/ratio helpers, strict canonical
 * payload identity, idempotency inspection, FX valuation snapshots, and exact
 * largest-remainder allocation. No database, ledger, payment, or permission writer.
 */
import { CLINIC_BASE_CURRENCY, MINOR_UNITS, requireCurrency, type Currency } from "../../money";
import { decimalRatio, invariant, quantityAtoms } from "../quantities";

export interface MoneyAmount { readonly currency: Currency; readonly amountMinor: number }
export type UnitPrice =
  | { readonly state: "missing"; readonly currency: Currency; readonly reason: string }
  | { readonly state: "known" | "estimated"; readonly currency: Currency; readonly unitPriceMinor: number; readonly reason: string };

export interface PriorInspectedQuantity {
  readonly orderLineId: string; readonly acceptedBaseQuantity: string;
  readonly quarantinedBaseQuantity: string; readonly rejectedBaseQuantity: string;
  readonly disposedBaseQuantity?: string;
  readonly disposedExcessBaseQuantity?: string;
}

export const NO_FINANCIAL_EFFECT = Object.freeze({ inventoryMovements: 0, payables: 0, expenses: 0 });

export function minorAmount(value: unknown): number {
  invariant(typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
    "invalid_money", "Money must be nonnegative safe integer minor units");
  return value;
}

export function safeMinor(value: bigint): number {
  invariant(value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER), "money_overflow", "Amount exceeds safe minor units");
  return Number(value);
}

export function roundRatio(numerator: bigint, denominator: bigint): bigint {
  invariant(numerator >= 0n && denominator > 0n, "invalid_ratio", "Expected a nonnegative exact ratio");
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function identifier(value: unknown, name: string): asserts value is string {
  invariant(typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 120,
    "invalid_identifier", `${name} is required and must be bounded text`);
}

export function reason(value: unknown): asserts value is string {
  invariant(typeof value === "string" && value.trim().length > 0 && value.length <= 2_000,
    "reason_required", "A bounded explicit reason is required");
}

export function dateOnly(value: unknown): asserts value is string {
  invariant(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value), "invalid_date", "Use an ISO calendar date");
  const time = Date.parse(`${value}T00:00:00.000Z`);
  invariant(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value,
    "invalid_date", "Invalid calendar date");
}

export function timestamp(value: string): void {
  invariant(typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value),
    "invalid_timestamp", "A UTC timestamp is required");
  dateOnly(value.slice(0, 10));
  const time = Date.parse(value);
  invariant(Number.isFinite(time) && new Date(time).toISOString() === (value.includes(".") ? value : value.replace("Z", ".000Z")),
    "invalid_timestamp", "Invalid UTC timestamp");
}

export function unique<T>(values: readonly T[], key: (value: T) => string, name: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of values) {
    const id = key(value);
    identifier(id, name);
    invariant(!result.has(id), "duplicate_source", `Duplicate ${name}: ${id}`);
    result.set(id, value);
  }
  return result;
}

export function freeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Canonical strict JSON, deliberately not a lossy JS stringify/replacer. The
 * persistence adapter may hash this text but must version the algorithm. Numbers
 * are safe integers; quantities/rates must already be normalized decimal text.
 */
export function payloadIdentity(value: unknown): string {
  const parents = new Set<object>();
  function canonical(input: unknown, depth: number): string {
    invariant(depth <= 32, "invalid_payload", "Payload is too deeply nested");
    if (input === null || typeof input === "boolean" || typeof input === "string") return JSON.stringify(input);
    if (typeof input === "number") {
      invariant(Number.isSafeInteger(input) && !Object.is(input, -0), "invalid_payload", "Payload numbers must be safe integers");
      return String(input);
    }
    invariant(typeof input === "object" && input !== null, "invalid_payload", "Payload contains a non-JSON value");
    invariant(!parents.has(input), "invalid_payload", "Payload is cyclic");
    parents.add(input);
    let result: string;
    if (Array.isArray(input)) {
      invariant(Object.keys(input).length === input.length, "invalid_payload", "Sparse arrays or array properties are not accepted");
      result = `[${input.map((entry) => canonical(entry, depth + 1)).join(",")}]`;
    } else {
      invariant(Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null,
        "invalid_payload", "Payload must contain plain JSON objects");
      invariant(Object.getOwnPropertySymbols(input).length === 0, "invalid_payload", "Symbol properties are not accepted");
      result = `{${Object.keys(input).sort().map((key) => `${JSON.stringify(key)}:${canonical((input as Record<string, unknown>)[key], depth + 1)}`).join(",")}}`;
    }
    parents.delete(input);
    return result;
  }
  const identity = `inventory-json-v1:${canonical(value, 0)}`;
  invariant(identity.length <= 1_000_000, "invalid_payload", "Payload is too large");
  return identity;
}

export interface OperationRecord {
  readonly scope: string; readonly key: string; readonly identity: string; readonly resultId: string;
}

export function inspectIdempotency(scope: string, key: string, payload: unknown, previous: OperationRecord | null):
  { readonly kind: "new"; readonly identity: string } |
  { readonly kind: "replay"; readonly identity: string; readonly resultId: string } {
  identifier(scope, "operation scope");
  identifier(key, "idempotency key");
  const identity = payloadIdentity(payload);
  if (!previous) return Object.freeze({ kind: "new", identity });
  invariant(previous.scope === scope && previous.key === key, "operation_scope_mismatch", "Operation lookup has the wrong scope/key");
  invariant(previous.identity === identity, "idempotency_conflict", "The same operation key cannot identify changed content");
  identifier(previous.resultId, "operation result");
  return Object.freeze({ kind: "replay", identity, resultId: previous.resultId });
}

export interface ValuationSnapshot extends MoneyAmount {
  readonly purpose: "approval_estimate" | "invoice_valuation";
  readonly baseCurrency: Currency;
  /** Existing money convention: YER major units for one foreign major unit. */
  readonly rateToBase: string;
  readonly baseAmountMinor: number;
  readonly capturedAt: string;
  readonly sourceRef: string;
}

export function valuationSnapshot(input: Omit<ValuationSnapshot, "baseCurrency" | "baseAmountMinor">): ValuationSnapshot {
  const currency = requireCurrency(input.currency, "procurement valuation", input.sourceRef);
  minorAmount(input.amountMinor);
  invariant(input.purpose === "approval_estimate" || input.purpose === "invoice_valuation", "invalid_valuation_purpose", "Valuation purpose is required");
  timestamp(input.capturedAt);
  identifier(input.sourceRef, "valuation source");
  const rate = decimalRatio(input.rateToBase);
  invariant(rate.numerator > 0n, "invalid_rate", "The valuation rate must be positive");
  invariant(currency !== CLINIC_BASE_CURRENCY || rate.numerator === rate.denominator,
    "invalid_rate", "The clinic base currency rate must equal one");
  const baseAmountMinor = safeMinor(roundRatio(BigInt(input.amountMinor) * rate.numerator * BigInt(MINOR_UNITS[CLINIC_BASE_CURRENCY]),
    rate.denominator * BigInt(MINOR_UNITS[currency])));
  return Object.freeze({ purpose: input.purpose, currency, amountMinor: input.amountMinor,
    baseCurrency: CLINIC_BASE_CURRENCY, baseAmountMinor, rateToBase: rate.canonical,
    capturedAt: input.capturedAt, sourceRef: input.sourceRef });
}

export function validateValuation(snapshot: ValuationSnapshot): void {
  const calculated = valuationSnapshot(snapshot);
  invariant(snapshot.baseCurrency === calculated.baseCurrency && snapshot.baseAmountMinor === calculated.baseAmountMinor,
    "valuation_mismatch", "Valuation snapshot does not match its exact original amount and rate");
}

/** Largest remainder, stable ties by source id; all calculations use bigint.
 * Use the same function separately for shipping and discount and save its policy.
 */
export function allocateMinor(totalMinor: number, weights: readonly { readonly id: string; readonly weight: string }[]):
  ReadonlyArray<{ readonly id: string; readonly amountMinor: number }> {
  minorAmount(totalMinor);
  unique(weights, (row) => row.id, "allocation id");
  invariant(weights.length > 0, "empty_allocation", "An allocation needs destinations");
  const parsed = weights.map((row) => {
    invariant(typeof row.weight === "string" && /^\d{1,40}$/.test(row.weight), "invalid_weight", "Weights must be bounded nonnegative integer text");
    return { id: row.id, weight: BigInt(row.weight) };
  });
  const sum = parsed.reduce((total, row) => total + row.weight, 0n);
  invariant(sum > 0n || totalMinor === 0, "zero_weight", "A nonzero amount cannot be allocated to zero weights");
  if (sum === 0n) return freeze(parsed.map((row) => ({ id: row.id, amountMinor: 0 })));
  const rows = parsed.map((row) => ({ id: row.id, minor: BigInt(totalMinor) * row.weight / sum,
    remainder: BigInt(totalMinor) * row.weight % sum }));
  let left = BigInt(totalMinor) - rows.reduce((total, row) => total + row.minor, 0n);
  const ranked = [...rows].sort((a, b) => a.remainder === b.remainder ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    : a.remainder > b.remainder ? -1 : 1);
  for (const row of ranked) { if (left === 0n) break; row.minor += 1n; left -= 1n; }
  return freeze(rows.map((row) => ({ id: row.id, amountMinor: safeMinor(row.minor) })));
}

export function priceTotal(price: UnitPrice, quantity: string, currency: Currency): number | null {
  requireCurrency(price.currency, "unit price", "procurement");
  invariant(price.currency === currency, "currency_mismatch", "Unit price and document currency differ");
  invariant(["known", "estimated", "missing"].includes(price.state), "invalid_price_state", "Explicit cost state is required");
  if (price.state === "missing") { reason(price.reason); return null; }
  minorAmount(price.unitPriceMinor);
  if (price.unitPriceMinor === 0 || price.state === "estimated") reason(price.reason);
  return safeMinor(roundRatio(BigInt(price.unitPriceMinor) * quantityAtoms(quantity), 1_000n));
}
