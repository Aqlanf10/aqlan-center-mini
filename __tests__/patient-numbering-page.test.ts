import { describe, expect, it } from "vitest";
import { readPatientNumberingView } from "../lib/patient-numbering-view";

describe("Dedicated patient-numbering settings page", () => {
  const authorized = { locked: false, canConfigure: true, prefix: "A", nextNumber: "7429", perPrefix: true };
  it("renders the editor only for a complete owner-authorized response", () => {
    expect(readPatientNumberingView(200, authorized)).toEqual({
      kind: "ready", snapshot: { prefix: "A", nextNumber: "7429", perPrefix: true },
    });
  });
  it.each([401, 403])("never exposes the editor or series on a %s", (status) => {
    expect(readPatientNumberingView(status, authorized)).toMatchObject({ kind: "forbidden" });
  });
  it("uses the server's locked status without exposing a writable form", () => {
    expect(readPatientNumberingView(503, { locked: true, canConfigure: false, message: "مقفل" })).toEqual({ kind: "locked", message: "مقفل" });
  });
  it.each([
    [500, authorized], [200, { ...authorized, locked: true }],
    [200, { ...authorized, canConfigure: false }], [200, { ...authorized, nextNumber: "1.1" }],
    [200, { ...authorized, prefix: "A-1" }], [200, null],
  ])("fails closed on malformed or inconsistent inputs", (status, payload) => {
    expect(readPatientNumberingView(status, payload)).toMatchObject({ kind: "error" });
  });
});
