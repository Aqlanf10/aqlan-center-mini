interface ClinicianAccount {
  role: string;
  partyId?: number | null;
  isActive: boolean;
  specialty?: string | null;
}

/** Exact directory identity only; do not guess from a doctor's display name. */
export function linkedDoctorSpecialties(accounts: readonly ClinicianAccount[]): ReadonlyMap<number, string> {
  const values = new Map<number, Set<string>>();
  for (const account of accounts) {
    const title = account.specialty?.trim();
    if (account.role !== "doctor" || !account.isActive || !title ||
      typeof account.partyId !== "number" || !Number.isSafeInteger(account.partyId) || account.partyId <= 0) continue;
    const titles = values.get(account.partyId) ?? new Set<string>();
    titles.add(title);
    values.set(account.partyId, titles);
  }
  const result = new Map<number, string>();
  for (const [partyId, titles] of values) {
    const first = titles.values().next().value;
    if (titles.size === 1 && first) result.set(partyId, first);
  }
  return result;
}
