/** Empty catalog and default lock timeout for suites that isolate every database call with a SQL fake. */
export async function syntheticLegacyBootstrap(sql: string) {
  if (sql === "SHOW lock_timeout") return { rows: [{ lock_timeout: "0" }] };
  if (sql.includes("AS held")) return { rows: [{ held: false }] };
  if (sql.includes("AS present")) return { rows: [{ present: false }] };
  return { rows: [] };
}
