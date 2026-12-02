import "server-only";
import { InventoryDomainError } from "./quantities";

import { inventoryIntegrationEnabled } from "./rollout-flag";
export { inventoryIntegrationEnabled } from "./rollout-flag";

export const INVENTORY_DISABLED_MESSAGE = "المشتريات وعهد المواد غير مفعّلة حاليًا. يمكنك متابعة استخدام المخزون الحالي.";

export function requireInventoryIntegration(): void {
  if (!inventoryIntegrationEnabled()) {
    throw new InventoryDomainError("inventory_integration_disabled", INVENTORY_DISABLED_MESSAGE);
  }
}
