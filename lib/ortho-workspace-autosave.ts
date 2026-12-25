import type { OrthoWorkspaceRecord } from "./ortho-workspace-types";

type JsonObject = Record<string, unknown>;
const own = (obj: JsonObject, key: string) => Object.hasOwn(obj, key) ? obj[key] : undefined;
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (obj: JsonObject) => Object.keys(obj).filter(key => obj[key] !== undefined);

/** Compare JSON values, independent of PostgreSQL JSONB key order or omitted undefined fields. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => same(value, b[index]));
  }
  if (isObject(a) && isObject(b)) {
    const aKeys = keys(a), bKeys = keys(b);
    return aKeys.length === bKeys.length && aKeys.every(key => same(own(a, key), own(b, key)));
  }
  return false;
}

const conflict = Symbol("workspace save conflict");

/** Three-way merge the post-request edit, not the earlier submitted values.
 *  Preserve server-normalized fields, including approval identities. Treat
 *  conflicting arrays or leaves as a conflict instead of guessing at order.
 */
function merge(sent: unknown, queued: unknown, confirmed: unknown): unknown {
  if (same(sent, queued)) return confirmed;
  if (same(sent, confirmed) || same(queued, confirmed)) return queued;
  if (isObject(sent) && isObject(queued) && isObject(confirmed)) {
    const result = { ...confirmed };
    for (const key of new Set([...keys(sent), ...keys(queued)])) {
      const next = merge(own(sent, key), own(queued, key), own(confirmed, key));
      if (next === conflict) return conflict;
      if (next === undefined) delete result[key];
      else Object.defineProperty(result, key, { value: next, enumerable: true, writable: true, configurable: true });
    }
    return result;
  }
  return conflict;
}

/** Called only after the exact submitted revision has been acknowledged by PUT.
 *  Never use this to resolve a server 409 or to change the patient/case scope.
 */
export function rebaseQueuedOrthoWorkspace(
  sent: OrthoWorkspaceRecord,
  queued: OrthoWorkspaceRecord,
  confirmed: OrthoWorkspaceRecord,
): OrthoWorkspaceRecord | null {
  if (sent.patientId !== queued.patientId || sent.patientId !== confirmed.patientId ||
      sent.orthoCaseId !== queued.orthoCaseId || sent.orthoCaseId !== confirmed.orthoCaseId ||
      sent.revision !== queued.revision || confirmed.revision !== sent.revision + 1) return null;
  const merged = merge(sent, queued, confirmed);
  return merged === conflict ? null : same(merged, confirmed) ? confirmed : merged as OrthoWorkspaceRecord;
}
