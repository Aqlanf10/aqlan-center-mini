// The source product format is retained for future workforce integration.
export const OWNER_HR_TRASH_SETTING_KEY = "owner_hr_trash_bin_v1";
export const OWNER_HR_TRASH_RETENTION_DAYS = 30;
export function sqlExcludeTrashedHrContract(qualifiedContractId: string) {
  if (!/^[a-z_][a-z0-9_]*\.id$/.test(qualifiedContractId)) throw new Error("Invalid contract SQL alias");
  return `NOT EXISTS (
    SELECT 1 FROM hr_settings hst,
      jsonb_array_elements(COALESCE(hst.value->'items', '[]'::jsonb)) item
    WHERE hst.key = '${OWNER_HR_TRASH_SETTING_KEY}'
      AND item->>'entityKind' = 'hr_contract'
      AND item->>'restoredAt' IS NULL
      AND item->>'entityId' = ${qualifiedContractId}::text
  )`;
}
