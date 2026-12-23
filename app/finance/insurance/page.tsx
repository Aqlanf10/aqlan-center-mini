"use client";

import { FinanceNavigation } from "@/components/FinanceNavigation";
import { InsuranceReceivablesWorkspace } from "@/components/finance/InsuranceReceivablesWorkspace";
import { useSession } from "@/components/SessionProvider";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import { isAdmin } from "@/lib/roles";

export default function InsuranceFinancePage() {
  const session = useSession();
  const todayIso = new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_ZONE_FALLBACK }).format(new Date());
  const canManageInsurance = isAdmin(session?.role);

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6" dir="rtl">
      <FinanceNavigation currentHref="/finance/insurance" />
      <InsuranceReceivablesWorkspace isAdmin={canManageInsurance} todayIso={todayIso} />
    </div>
  );
}
