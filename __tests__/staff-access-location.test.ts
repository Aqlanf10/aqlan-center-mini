import { describe, expect, it } from "vitest";
import { parseStaffAccessEmployee, staffAccessLocation } from "@/lib/staff-access-location";

describe("Claude/Codex employee link", () => {
  it("uses a canonical, positive, exactly representable employee id", () => {
    expect(parseStaffAccessEmployee("4")).toBe(4);
    expect(staffAccessLocation("12")).toBe("/settings/staff-access?employee=12");
    expect(parseStaffAccessEmployee("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
  });
  it.each([null, undefined, "", "0", "01", "-1", "9007199254740992", "1e3", " 1",
    "../settings", "3&access=all", "//example.invalid/", ["1", "2"]])("rejects noncanonical selection %s", (input) => {
    expect(parseStaffAccessEmployee(input)).toBeNull();
    expect(staffAccessLocation(input)).toBe("/settings/staff-access");
  });
});
