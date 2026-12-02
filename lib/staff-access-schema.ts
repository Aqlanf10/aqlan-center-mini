// Runtime and numbered migrations register identical SQL.
export const STAFF_ACCESS_SQL = `-- A null profile preserves the existing account's effective role and permissions.
ALTER TABLE public.users ADD COLUMN staff_access jsonb;
`;
