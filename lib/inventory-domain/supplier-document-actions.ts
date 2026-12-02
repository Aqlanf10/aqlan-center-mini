import type {StaffAccessAction} from "../staff-access-types";

export const supplierDocumentPermissions = {
  "supplier.advance.apply":"finance.supplier-advances.allocate",
  "supplier.return.stock":"inventory.supplier-returns.release",
  "supplier.return.credit":"finance.supplier-returns.credit",
  "supplier.payment.reverse":"finance.supplier-payments.reverse",
} as const;
export type SupplierDocumentKind = keyof typeof supplierDocumentPermissions;
const descriptor=(kind:SupplierDocumentKind,label:string,scope:string,dependencies:readonly string[]):StaffAccessAction=>({
  key:supplierDocumentPermissions[kind], label, scope, dependencies, legacy:()=>false,
  module:"الموردون والمشتريات",page:"/inventory/suppliers",allowDelegation:false,
});
export const supplierDocumentActions:readonly StaffAccessAction[]=[
  descriptor("supplier.advance.apply","تخصيص مقدمة مورد","تخصيص جزء من سند مقدمة معتمد من نفس المورد لفاتورة مرحلة",["finance.suppliers.view"]),
  descriptor("supplier.return.stock","إرجاع كمية مستلمة إلى المورد","كمية متاحة من دفعة واستلام مخصصين للفاتورة؛ حركة مخزون مستقلة",["finance.suppliers.view","inventory.orders.view"]),
  descriptor("supplier.return.credit","إثبات إشعار دائن لمرتجع المورد","تخفيض المتبقي من فاتورة المورد بقيمة المرتجع الموثق",["finance.suppliers.view"]),
  descriptor("supplier.payment.reverse","عكس دفعة فاتورة مورد","عكس سند الصرف الأصلي الكامل عبر الصندوق المخول مع السبب",["finance.suppliers.view"]),
];
