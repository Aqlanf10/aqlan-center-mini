/** Role-level gate only. The print route must still authorize the specific patient. */
export function isLabDispatchPrintRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "doctor";
}
