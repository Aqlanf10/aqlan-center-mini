// The source product format is retained for unified owner soft-trash integration.
export const OWNER_HR_TRASH_SETTING_KEY = "owner_hr_trash_bin_v1";
export const OWNER_HR_TRASH_RETENTION_DAYS = 30;

export type OwnerTrashSqlEntityKind =
  | "hr_contract"
  | "hr_staff"
  | "patient"
  | "appointment"
  | "visit"
  | "lab_order"
  | "user";

const ALLOWED_SQL_ENTITY_KINDS: ReadonlySet<string> = new Set<OwnerTrashSqlEntityKind>([
  "hr_contract",
  "hr_staff",
  "patient",
  "appointment",
  "visit",
  "lab_order",
  "user",
]);

export function sqlExcludeTrashedEntity(
  entityKind: OwnerTrashSqlEntityKind,
  entityIdExpr: string,
): string {
  if (!ALLOWED_SQL_ENTITY_KINDS.has(entityKind)) {
    throw new Error(`Invalid owner trash SQL entityKind: ${String(entityKind)}`);
  }
  if (!/^[a-z_][a-z0-9_]*\.id$/.test(entityIdExpr)) {
    throw new Error("Invalid owner trash SQL alias");
  }
  return `NOT EXISTS (
    SELECT 1 FROM hr_settings hst,
      jsonb_array_elements(COALESCE(hst.value->'items', '[]'::jsonb)) item
    WHERE hst.key = '${OWNER_HR_TRASH_SETTING_KEY}'
      AND item->>'entityKind' = '${entityKind}'
      AND item->>'restoredAt' IS NULL
      AND item->>'entityId' = (${entityIdExpr})::text
  )`;
}

export function sqlExcludeTrashedHrContract(qualifiedContractId: string): string {
  return sqlExcludeTrashedEntity("hr_contract", qualifiedContractId);
}

export function sqlExcludeTrashedHrStaff(qualifiedStaffId: string): string {
  return sqlExcludeTrashedEntity("hr_staff", qualifiedStaffId);
}

export function sqlExcludeTrashedPatient(qualifiedPatientId: string): string {
  return sqlExcludeTrashedEntity("patient", qualifiedPatientId);
}

export function sqlExcludeTrashedAppointment(qualifiedAppointmentId: string): string {
  return sqlExcludeTrashedEntity("appointment", qualifiedAppointmentId);
}

export function sqlExcludeTrashedVisit(qualifiedVisitId: string): string {
  return sqlExcludeTrashedEntity("visit", qualifiedVisitId);
}

export function sqlExcludeTrashedLabOrder(qualifiedLabOrderId: string): string {
  return sqlExcludeTrashedEntity("lab_order", qualifiedLabOrderId);
}

export function sqlExcludeTrashedUser(qualifiedUserId: string): string {
  return sqlExcludeTrashedEntity("user", qualifiedUserId);
}
