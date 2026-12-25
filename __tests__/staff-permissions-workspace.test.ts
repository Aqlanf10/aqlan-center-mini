import { describe, expect, it } from "vitest";
import { CLASSIC_PERMISSION_SECTIONS, classicPermissionSections, canOpenStaffPermissionsWorkspace } from "../lib/staff-permissions-workspace";
import { RECEPTION_PERMISSION_SPECS } from "../lib/reception-permissions-catalog";
import { ROLE_PERMISSION_SPECS } from "../lib/staff-role-permissions-catalog";

describe("Classic staff permissions workspace presentation", () => {
  it("presents the eleven sections, in order, with every existing Mini grant shown once", () => {
    const expected = ["patients", "appointments", "visits", "clinical", "lab", "finance", "reports", "inventory", "hr", "messages", "settings"];
    expect(CLASSIC_PERMISSION_SECTIONS.map(([id]) => id)).toEqual(expected);
    for (const list of [RECEPTION_PERMISSION_SPECS, ...Object.values(ROLE_PERMISSION_SPECS)]) {
      const sections = classicPermissionSections<{ moduleId: string; key: string }>(list);
      expect(sections.map(section => section.id)).toEqual(expected);
      expect(sections.flatMap(section => section.entries.map(x => x.key)).sort()).toEqual(list.map(x => x.key).sort());
    }
  });

  it("never routes the owner, an inactive account, or a non-owner administrator into the privileged workspace", () => {
    const desk = { id: 3, role: "reception", isActive: true };
    expect(canOpenStaffPermissionsWorkspace(true, 1, desk)).toBe(true);
    expect(canOpenStaffPermissionsWorkspace(true, 1, { ...desk, role: "assistant" })).toBe(true);
    expect(canOpenStaffPermissionsWorkspace(true, 1, { ...desk, role: "admin" })).toBe(true);
    expect(canOpenStaffPermissionsWorkspace(false, 1, desk)).toBe(false);
    expect(canOpenStaffPermissionsWorkspace(true, null, desk)).toBe(false);
    expect(canOpenStaffPermissionsWorkspace(true, 3, desk)).toBe(false);
    expect(canOpenStaffPermissionsWorkspace(true, 1, { ...desk, isActive: false })).toBe(false);
    expect(canOpenStaffPermissionsWorkspace(true, 1, { ...desk, isBoundOwner: true })).toBe(false);
  });
});
