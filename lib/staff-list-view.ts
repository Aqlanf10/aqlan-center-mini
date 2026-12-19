export type StaffStatusFilter = "all" | "active" | "inactive";
type StaffRow = { role: string; isActive: boolean; displayName: string; username: string; specialty?: string | null };

/** Only filters rows already returned to this viewer; preserves their server order. */
export function filterStaffRows<T extends StaffRow>(rows: readonly T[], role: string, status: StaffStatusFilter, query: string): T[] {
  const search = query.trim().toLowerCase();
  return rows.filter(row => (role === "all" || row.role === role)
    && (status === "all" || row.isActive === (status === "active"))
    && (!search || [row.displayName, row.username, row.specialty ?? ""].some(value => value.toLowerCase().includes(search))));
}

export function staffListPage<T>(rows: readonly T[], page: number, size: "all" | 20) {
  const pages = size === "all" ? 1 : Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(pages, Math.max(1, Number.isInteger(page) ? page : 1));
  const offset = size === "all" ? 0 : (current - 1) * size;
  const visible = size === "all" ? rows.slice() : rows.slice(offset, offset + size);
  return { rows: visible, page: current, pages, total: rows.length,
    start: rows.length ? offset + 1 : 0, end: offset + visible.length };
}
