import { expect, it } from "vitest";
import { filterStaffRows, staffListPage } from "../lib/staff-list-view";

const rows = Array.from({ length: 45 }, (_, id) => ({ id, role: id % 2 ? "doctor" : "reception",
  isActive: id % 3 !== 0, displayName: `Synthetic ${id}`, username: `staff.${id}`, specialty: id === 44 ? "Dental" : null }));
it("defaults to all existing active/inactive accounts in unchanged order", () => {
  const before = JSON.stringify(rows);
  expect(filterStaffRows(rows, "all", "all", "")).toEqual(rows);
  expect(staffListPage(rows, 1, "all").rows).toEqual(rows);
  expect(JSON.stringify(rows)).toBe(before);
});
it("combines the existing role/name/username/specialty search with real active status", () => {
  expect(filterStaffRows(rows, "doctor", "inactive", "").map(row => row.id)).toEqual([3, 9, 15, 21, 27, 33, 39]);
  expect(filterStaffRows(rows, "all", "all", " DENTAL ").map(row => row.id)).toEqual([44]);
  expect(filterStaffRows(rows, "all", "active", "staff.44").map(row => row.id)).toEqual([44]);
});
it("keeps pages stable and complete without duplicates or dropped rows", () => {
  const pages = [1, 2, 3].map(page => staffListPage(rows, page, 20));
  expect(pages.flatMap(page => page.rows)).toEqual(rows);
  expect(pages.map(({ start, end, total }) => [start, end, total])).toEqual([[1,20,45],[21,40,45],[41,45,45]]);
});
it("clamps a stale page after a smaller or empty result, with honest zero counts", () => {
  expect(staffListPage(rows.slice(0, 2), 3, 20)).toMatchObject({ page: 1, pages: 1, start: 1, end: 2, total: 2 });
  expect(staffListPage([], 3, 20)).toMatchObject({ page: 1, pages: 1, start: 0, end: 0, total: 0, rows: [] });
});
