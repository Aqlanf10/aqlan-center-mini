import {notFound} from "next/navigation";
import {requireSession} from "@/lib/session";
import {inventoryIntegrationEnabled} from "@/lib/inventory-domain/rollout";
import {staffActionAllowed} from "@/lib/staff-action-access";
import {SupplierWorkspace} from "@/components/inventory/SupplierWorkspace";
export const dynamic="force-dynamic";
export default async function Page() {
  const session=await requireSession();
  if(!session || !inventoryIntegrationEnabled() || process.env.INVENTORY_TARGET_REHEARSAL!=="local-synthetic"
    || !await staffActionAllowed(session,"finance.suppliers.view",session.role==="admin")) notFound();
  return <SupplierWorkspace/>;
}
