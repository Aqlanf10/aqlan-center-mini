/** A link selects only an employee already returned by the protected directory. */
export function parseStaffAccessEmployee(value: string | string[] | null | undefined): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function staffAccessLocation(employee: string | string[] | null | undefined): string {
  const id = parseStaffAccessEmployee(employee);
  return id === null ? "/settings/staff-access" : `/settings/staff-access?employee=${id}`;
}
