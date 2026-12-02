import { isPlainCapabilityRecord, STAFF_PERMISSION_ENVELOPE_FIELDS } from "./staff-permission-envelope";

/** Legacy forms cannot set individual policy, authority or binding fields. */
export function invalidLegacyAccessFields(source: Record<string, unknown>): boolean {
  const reserved = ["staff_access", "staffAccess", "staffAccessPolicy", "delegable", "overrides", "isOwner", "ownerUserId"];
  if (reserved.some((key) => Object.hasOwn(source, key))) return true;
  if (source.permissions === undefined || source.permissions === null) return false;
  return (
    !isPlainCapabilityRecord(source.permissions) ||
    [...STAFF_PERMISSION_ENVELOPE_FIELDS, ...reserved].some((key) => Object.hasOwn(source.permissions as object, key))
  );
}
