import { describe, expect, it } from "vitest";
import { linkedDoctorSpecialties } from "../lib/clinician-specialty-display";

describe("doctor link specialty labels", () => {
  it("uses the recorded specialty of a matching active doctor, never another party or role", () => {
    const titles = linkedDoctorSpecialties([
      { role: "doctor", partyId: 4, isActive: true, specialty: "  أخصائي تقويم الأسنان والفكين " },
      { role: "admin", partyId: 4, isActive: true, specialty: "يجب ألا يطغى على عنوان الطبيب" },
      { role: "doctor", partyId: 7, isActive: false, specialty: "أخصائي عصب" },
      { role: "doctor", partyId: 1, isActive: true, specialty: " " },
    ]);
    expect([...titles]).toEqual([[4, "أخصائي تقويم الأسنان والفكين"]]);
  });

  it("does not guess if two active accounts disagree, but accepts the same shared title", () => {
    const doctor = { role: "doctor", isActive: true, partyId: 4 };
    expect(linkedDoctorSpecialties([
      { ...doctor, specialty: "أخصائي عصب" }, { ...doctor, specialty: "أخصائي تقويم" },
    ]).has(4)).toBe(false);
    expect(linkedDoctorSpecialties([
      { ...doctor, specialty: "أخصائي عصب" }, { ...doctor, specialty: " أخصائي عصب " },
    ]).get(4)).toBe("أخصائي عصب");
  });
});
