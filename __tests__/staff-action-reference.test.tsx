import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StaffActionReference } from "../components/settings/staff-action-reference";
import { filterStaffActions, STAFF_ACTION_UNITS } from "../lib/staff-action-reference";

describe("staff action reference", () => {
  it("keeps a no-filter entry for each reviewed unit and distinguishes three states", () => {
    const results = filterStaffActions("", "all", "all");
    expect(results.map((group) => group.id)).toEqual(STAFF_ACTION_UNITS.map((group) => group.id));
    expect(new Set(results.flatMap((unit) => unit.actions.map((action) => action.status))))
      .toEqual(new Set(["editable", "fixed", "pending"]));
  });

  it("matches Arabic alefs and diacritics and searches across the action wording", () => {
    const result = filterStaffActions("طِباعَة ارسالِيّة", "all", "all");
    expect(result.map((unit) => unit.id)).toEqual(["lab"]);
    expect(result[0].actions.map((action) => action.status)).toEqual(["fixed"]);
  });

  it("intersects unit and status filters without creating missing permissions", () => {
    expect(filterStaffActions("طباعة", "editable", "lab")).toEqual([]);
    expect(filterStaffActions("", "fixed", "lab")[0].actions.map((action) => action.label))
      .toEqual(["طباعة إرسالية المختبر (A4)"]);
    expect(filterStaffActions("النسخ الاحتياطي", "all", "all")).toEqual([]);
  });

  it("renders search and status controls without edit controls, forms or action links", () => {
    const html = renderToStaticMarkup(<StaffActionReference />);
    for (const text of ["حسب الوحدة والإجراء", "ابحث عن إجراء", "قابل للتخصيص", "قاعدة ثابتة", "غير مربوط بمفتاح"]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('type="search"');
    expect(html).not.toMatch(/<form|type="checkbox"|role="switch"|href=/);
  });
});
