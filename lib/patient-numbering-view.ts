import type { PatientNumberingSnapshot } from "@/lib/patient-numbering";

export type PatientNumberingView =
  | { kind: "loading" }
  | { kind: "locked" | "forbidden" | "error"; message: string }
  | { kind: "ready"; snapshot: PatientNumberingSnapshot };

export function readPatientNumberingView(status: number, payload: unknown): PatientNumberingView {
  if (status === 401 || status === 403) {
    return { kind: "forbidden", message: "إعداد سلسلة الترقيم متاح لحساب المالك الموثّق فقط." };
  }
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (status === 503 && body.locked === true &&
    body.canConfigure === false && typeof body.message === "string") {
    return { kind: "locked", message: body.message };
  }
  if (status === 200 && body.locked === false && body.canConfigure === true &&
    typeof body.prefix === "string" && /^[A-Z]{1,6}$/.test(body.prefix) &&
    typeof body.nextNumber === "string" && /^[1-9]\d{0,18}$/.test(body.nextNumber)) {
    return { kind: "ready", snapshot: {
      prefix: body.prefix,
      nextNumber: body.nextNumber,
      ...(body.perPrefix === true && { perPrefix: true }),
    } };
  }
  return { kind: "error", message: "تعذّر التأكد من حالة الترقيم. لم يُغيَّر أي إعداد." };
}
