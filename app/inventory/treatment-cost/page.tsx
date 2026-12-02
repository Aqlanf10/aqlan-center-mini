import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";
import { TreatmentCostReview } from "@/components/TreatmentCostReview";
export const dynamic = "force-dynamic";
export default async function TreatmentCostPage() {
  if (!inventoryIntegrationEnabled()) notFound();
  if (!(await requireSession())) redirect("/login");
  return (
    <main className="container" dir="rtl">
      <h1>تحليل تكلفة العلاج والتسعير</h1>
      <TreatmentCostReview />
    </main>
  );
}
