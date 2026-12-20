import { OperationalReceivingPanel } from "@/components/inventory/OperationalReceivingPanel";
import { InventoryIntegrationDisabled } from "@/components/inventory/InventoryIntegrationDisabled";
import { inventoryIntegrationEnabled } from "@/lib/inventory-domain/rollout";

export const dynamic = "force-dynamic";

export default function Page() {
  return inventoryIntegrationEnabled() ? (
    <OperationalReceivingPanel />
  ) : (
    <InventoryIntegrationDisabled />
  );
}
