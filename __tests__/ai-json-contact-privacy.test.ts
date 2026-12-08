import { describe, expect, it } from "vitest";
import { deIdentifyClinicalContext } from "../lib/ai-tools/privacy";

describe("JSON contact field privacy (synthetic fixtures only)", () => {
  it.each(["", "\n", "\r\n"])("masks contact values and preserves adjacent clinical fields (%j)", (sep) => {
    const notes = [
      { patientPhone: "synthetic extension 1234", fdi: 42 },
      { mobile: 1234, dose: "25 mg" },
      { patient_email: 'synthetic "alias"', measurement: "12 mm" },
      { "رقم الهاتف": "٠١٢٣", fdi: 14 },
      { "البريد الإلكتروني": "synthetic@example.invalid", fdi: 24 },
      { phone: null, fdi: 44 },
    ];
    const input = JSON.stringify(notes).replace(/":/g, '"' + sep + ':' + sep);
    expect(JSON.parse(deIdentifyClinicalContext(input))).toEqual([
      { patientPhone: "[بيانات اتصال محمية]", fdi: 42 },
      { mobile: "[بيانات اتصال محمية]", dose: "25 mg" },
      { patient_email: "[بيانات اتصال محمية]", measurement: "12 mm" },
      { "رقم الهاتف": "[بيانات اتصال محمية]", fdi: 14 },
      { "البريد الإلكتروني": "[بيانات اتصال محمية]", fdi: 24 },
      { phone: null, fdi: 44 },
    ]);
  });
});
