import { requireSession } from "@/lib/session";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import InventoryOverview from "@/components/inventory/InventoryOverview";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";

export const dynamic = "force-dynamic";
export default async function InventoryPage() {
  const session = await requireSession();
  if (!session || !await staffActionAllowed(session, "inventory.references.view", clinicOperationsRole(session.role))) {
    return <p role="alert">لا تملك صلاحية عرض دليل المخزون.</p>;
  }
  return <InventoryOverview integrationEnabled={inventoryIntegrationEnabled()} />;
}
