export type PermissionOriginState = "inherited" | "explicit_grant" | "explicit_deny";

/** Origin is about persisted intent, not equality with today's role default. */
export function storedPermissionOrigins<K extends string>(
  keys: readonly K[],
  raw: Readonly<Record<string, unknown>> | null,
): Record<K, PermissionOriginState> {
  return Object.fromEntries(keys.map((key) => {
    const value = raw && Object.hasOwn(raw, key) ? raw[key] : undefined;
    return [key, value === true ? "explicit_grant" : value === false ? "explicit_deny" : "inherited"];
  })) as Record<K, PermissionOriginState>;
}

export const PERMISSION_ORIGIN_LABEL_AR: Record<PermissionOriginState, string> = {
  inherited: "موروث من الدور",
  explicit_grant: "منح فردي",
  explicit_deny: "منع فردي",
};
