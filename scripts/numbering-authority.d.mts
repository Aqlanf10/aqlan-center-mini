export function isValidPgRoleIdentifier(value: unknown): value is string;
export function quotePgIdent(identifier: string): string;
export function buildDblinkBridgeSql(options: {
  host: string;
  port: string | number;
  database: string;
  lineage: string;
  generation: string;
}): string;
