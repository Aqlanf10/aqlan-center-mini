import type { IdentityPreview } from "./hr-identity-preview-shared";

/** Build a descriptive report from the existing read-only identity projection.
 * Historical evidence is disclosed as a reference, not as a new active link,
 * proof of employment, or permission to mutate anything.
 */
export function hrIdentityGapReport({ sources, candidates }: IdentityPreview) {
  const accountLinks = new Map<number, Set<number>>();
  const partyEvidence = new Map<number, Set<string>>();
  const linkedAccounts = new Set<number>();
  const referencedParties = new Set<number>();
  const accounts = new Map(sources.accounts.map(account => [account.id, account] as const));
  const people = new Set(sources.staff.map(staff => staff.id));
  const internalParties = new Set(sources.parties.filter(p => p.kind === "doctor" || p.kind === "employee").map(p => p.id));

  const addAccount = (staffId: number, userId: number) => {
    if (!people.has(staffId) || !accounts.has(userId)) return;
    const ids = accountLinks.get(staffId) ?? new Set<number>();
    ids.add(userId);
    accountLinks.set(staffId, ids);
    linkedAccounts.add(userId);
  };
  const addParty = (staffId: number, partyId: number | null, description: string) => {
    if (!people.has(staffId) || partyId === null || !internalParties.has(partyId)) return;
    const evidence = partyEvidence.get(staffId) ?? new Set<string>();
    evidence.add(`${description} ← جهة #${partyId}`);
    partyEvidence.set(staffId, evidence);
    referencedParties.add(partyId);
  };
  for (const s of sources.staff) if (s.userId !== null) addAccount(s.id, s.userId);
  for (const l of sources.accountLinks ?? []) if (!l.closed) addAccount(l.staffId, l.userId);
  for (const l of sources.partyLinks ?? []) if (!l.closed) addParty(l.staffId, l.partyId, "رابط هوية محفوظ");
  for (const c of sources.contracts) addParty(c.staffId, c.partyId, `مرجع العقد #${c.id}`);
  for (const p of sources.payrollLinks) addParty(p.staffId, p.partyId, "مرجع مسير تاريخي");
  for (const [staffId, ids] of accountLinks) {
    for (const id of ids) addParty(staffId, accounts.get(id)?.partyId ?? null, `مرجع الحساب #${id}`);
  }

  return {
    accountsWithoutStaff: sources.accounts.filter(a => !linkedAccounts.has(a.id)),
    partiesWithoutStaff: sources.parties.filter(p => internalParties.has(p.id) && !referencedParties.has(p.id)),
    staffMissingLinks: sources.staff.flatMap(staff => {
      const ids = accountLinks.get(staff.id);
      const partySources = [...(partyEvidence.get(staff.id) ?? [])];
      const missingAccount = !ids?.size;
      const missingParty = !partySources.length;
      if (!missingAccount && !missingParty) return [];
      return [{
        staff, missingAccount, missingParty, partySources,
        accountSources: [...(ids ?? [])].map(id => `رابط محفوظ ← حساب #${id}`),
      }];
    }),
    conflicts: candidates.filter(c => c.action === "conflict"),
  };
}
