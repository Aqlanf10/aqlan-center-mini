import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";
import { AnnualCustodyStatement } from "@/components/AnnualCustodyStatement";
export const dynamic = "force-dynamic";
export default async function SettlementsPage() {
  if (!inventoryIntegrationEnabled()) notFound();
  const session = await requireSession();
  if (!session) redirect("/login");
  return (
    <main className="container" dir="rtl">
      <h1>كشف تسوية عهدة الطبيب</h1>
      <AnnualCustodyStatement
        ownParty={session.role === "doctor" ? (session.partyId ?? null) : null}
      />
    </main>
  );
}
