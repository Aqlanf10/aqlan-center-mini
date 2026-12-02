const patient = "/api/patients/[id]/";
const ledger = "finance.patient-ledger.view";
const treatment = "finance.legacy.record";
const historical = "patients.history.record";
const voidAgreement = "finance.legacy.void";
const view = "patients.history.view";
const methods: Record<string, Record<string, readonly string[]>> = {
  legacy: { GET: [view, ledger] },
  "legacy-treatments": { GET: [view], POST: [treatment] },
  "legacy-treatments/preview": { POST: [treatment] },
  "legacy-treatments/[id]/void": { GET: [voidAgreement], POST: [voidAgreement] },
  "historical-documents": { GET: [view, historical, "patients.history.correct"], POST: [historical] },
  "historical-documents/preview": { POST: [historical] },
  "historical-documents/[id]/correct": { POST: ["patients.history.correct"] },
  "legacy-onboarding": { GET: [view] },
  "legacy-balance-arrangement": { GET: [ledger], POST: [treatment], PATCH: [treatment] },
};

export function historyRouteActions(path: string, method: string): readonly string[] {
  if (!path.startsWith(patient)) return [];
  const key = path.slice(patient.length);
  return Object.hasOwn(methods, key) ? methods[key][method === "HEAD" ? "GET" : method] ?? [] : [];
}
