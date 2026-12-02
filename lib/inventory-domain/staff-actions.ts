import { supplierDocumentActions, supplierDocumentPermissions } from "./supplier-document-actions";
import type { StaffAccessAction } from "../staff-access-types";

const procurement = "/inventory/procurement";
const custody = "/inventory/custody";
const clinic = (role: string) => ["admin", "doctor", "reception"].includes(role);
const clinician = (role: string) => role === "admin" || role === "doctor";
const manager = (role: string) => role === "admin";

function action(key: string, label: string, scope: string, page: string, legacy: (role: string) => boolean,
  dependencies: readonly string[] = []): StaffAccessAction {
  return { key, label, scope, page, legacy, dependencies, module: "المخزون والمشتريات", allowDelegation: false };
}

const settlement = "/inventory/settlements";
const explicitlyGranted = () => false;
const settlementPrerequisites = ["inventory.custody.view", "inventory.costs.view"];
export const inventoryOperationActions: readonly StaffAccessAction[] = [
  ...supplierDocumentActions,
  action("inventory.custody.settlement.configure", "تعريف فترة ومصادر تسوية عهدة", "تهيئة الفترة ومصادر الخصم وسعر الصرف المثبت بأدلة مستقلة", settlement, explicitlyGranted, settlementPrerequisites),
  action("inventory.custody.settlement.approve", "اعتماد تسوية عهدة", "مراجعة اقتراح موظف آخر في الفترة المحددة واعتماد مقداره ومصدره", settlement, explicitlyGranted, settlementPrerequisites),
  action("inventory.custody.settlement.post", "ترحيل تسوية عهدة معتمدة", "قيد مستقل غير نقدي بعد الاعتماد المالي، مع ربط الأثر بمستنده", settlement, explicitlyGranted, settlementPrerequisites),
  action("inventory.units.revise", "تعريف عبوة وتحويل وحدة", "إصدار جديد للتحويل مع ثبات وحدة الأساس ودقتها", procurement + "/setup", manager, ["inventory.references.view"]),
  action("inventory.locations.create", "إنشاء موقع مخزون", "مخزن أو قيد النقل أو عهدة مرتبطة بطبيب نشط", procurement + "/setup", manager, ["inventory.references.view"]),
  action("inventory.approval-policy.manage", "تعديل حدود الاعتماد", "حد اعتماد مسبب أو هدف كمية للعهدة دون تفعيل اعتماد الطلب الذاتي", procurement + "/setup", manager, ["inventory.references.view"]),
  action("inventory.supplier-invoices.cancel", "إلغاء فاتورة مورد", "فاتورة محددة وفق أهلية عكس القيد وروابط المدفوعات", procurement + "/operations", manager, ["inventory.supplier-invoices.record"]),
  action("inventory.requests.view", "عرض طلبات الشراء", "طلبات الحساب، وللمعتمد الطلبات المرسلة للمراجعة", procurement, clinic),
  action("inventory.requests.create", "تقديم طلب شراء وتعديله", "طلب باسم الحساب؛ تعديله داخل نطاق الطلبات المصرح بها", procurement, clinic, ["inventory.requests.view", "inventory.references.view"]),
  action("inventory.requests.approve", "اعتماد طلب شراء", "ضمن حدود الاعتماد وقاعدة الاستقلال وسبب الاستثناء حسب السياسة", procurement + "/review", manager, ["inventory.requests.view"]),
  action("inventory.orders.view", "عرض أوامر الشراء والاستلام", "تتطلب لوحة الأوامر المسعرة صلاحية عرض التكلفة", procurement + "/operations", manager),
  action("inventory.orders.manage", "إصدار وتعديل أوامر الشراء", "الكميات المعتمدة والحدود المالية ونسخة الأمر الحالية", procurement + "/operations", manager, ["inventory.orders.view", "inventory.requests.view"]),
  action("inventory.receipts.post", "استلام البضاعة وفحصها", "الاستلام على إصدار أمر الشراء وكمياته المتبقية", procurement + "/operations", manager, ["inventory.orders.view"]),
  action("inventory.quarantine.resolve", "البت في المواد المحجورة", "إطلاق أو إعادة كمية محجورة من استلام محدد", procurement + "/operations", manager, ["inventory.orders.view"]),
  action("inventory.supplier-invoices.record", "مطابقة فاتورة المورد", "مطابقة الاستلامات بأمر المورد؛ لا يمنح دفعاً", procurement + "/operations", manager, ["inventory.orders.view", "finance.suppliers.view"]),
  action("inventory.custody.view", "عرض عهدة الأطباء", "العهدة المرتبطة بالطبيب أو العهد تحت إشراف مسؤول الصرف", custody, clinician),
  action("inventory.custody.dispatch", "تسليم عهدة والإشراف عليها", "مواقع ومواد العهد وتحويل الكميات المتاحة بينها", custody, manager, ["inventory.custody.view"]),
  action("inventory.custody.acknowledge", "تأكيد استلام العهدة", "بالكميات المرسلة للطبيب أو لمسؤول الصرف", custody, clinician, ["inventory.custody.view"]),
  action("inventory.custody.use", "استهلاك مواد العهدة أو إرجاعها", "داخل العهدة المصرح بها، والتالف يحتاج اعتماداً مستقلاً", custody, clinician, ["inventory.custody.view"]),
  action("inventory.custody.review-variance", "اعتماد سبب فرق العهدة وإعادة فتحه", "مراجعة مستقلة لسبب موثق دون تعديل الرصيد أو إنشاء مديونية", custody, manager, ["inventory.custody.view"]),
  action("inventory.custody.stocktake", "جرد العهدة وإغلاق العبوات", "تسجيل الجرد والأدلة والفروقات دون استقطاع مالي", custody, clinician, ["inventory.custody.view"]),
  action("inventory.custody.approve-waste", "اعتماد التالف", "موافقة مستقلة لموقع ودفعة وكمية محددة", custody, manager, ["inventory.custody.view"]),
  action("inventory.custody.settlement.propose", "اقتراح تسوية العهدة", "مقترح موثق دون تنفيذ خصم أو قيد مالي", custody, manager, ["inventory.custody.view"]),
  action("inventory.custody.settlement.object", "الاعتراض على تسوية العهدة", "التسوية الخاصة بالطبيب أو المشرف المخول", custody, clinician, ["inventory.custody.view"]),
  action("inventory.reconcile", "تسوية تتبع حركات المخزون", "تخصيص الحركة التاريخية دون إنشاء رصيد جديد", custody, manager, ["inventory.references.view"]),
  action("inventory.stock.issue", "صرف مادة متتبعة", "صرف فعلي بدفعات صالحة وفي نطاق المريض عند الارتباط به", "/inventory", role => clinic(role) || role === "assistant"),
  action("inventory.stock.branches.manage","تسجيل فروع المخزون وتفويض الموظفين","تحديد المواقع الفعلية وتفويض حساب معين في فرع مسجل","/inventory",manager),
  action("inventory.stock.transfer","نقل المخزون بين الفروع","الإرسال أو الاستلام داخل الفرع المصرح به للحساب","/inventory",clinic),
  action("inventory.stock.aggregate","تجميع أرصدة الفروع","عرض رصيد المواقع وحركة التحويل المصرح بتجميعها","/inventory",manager),
  action("inventory.stock.decompose","تفكيك طقم","رصيد وقيمة الطقم الأصلي ومكوناته المثبتة","/inventory",manager,["inventory.costs.view"]),
  action("inventory.stock.count", "جرد دفعة في المخزن", "تسجيل العد وتسوية فرق الدفعة بعد التحقق من حركة المخزن", "/inventory", manager),
  action("inventory.stock.recall", "استدعاء دفعة", "وقف الدفعة وإظهار أثر الحركات المثبتة", "/inventory", manager),
  action("inventory.costs.view", "عرض تكلفة المواد والمخزون", "التكلفة والتقييم وبيانات الشراء المالية؛ يبقى كشف تكلفة المريض ضمن نطاق ملفه", "/inventory/review", manager),
];

export const referenceActions = {
  "item.create": "inventory.items.create", "unit.revise": "inventory.units.revise",
  "location.create": "inventory.locations.create", "policy.revise": "inventory.approval-policy.manage",
} as const;

export const procurementCommands = {
  "custody.variance.investigate": "inventory.custody.stocktake", "custody.variance.approve": "inventory.custody.review-variance",
  "custody.variance.reopen": "inventory.custody.review-variance",
  "custody.target.set": "inventory.approval-policy.manage",
  "request.submit": "inventory.requests.create", "request.revise": "inventory.requests.create",
  "request.approve": "inventory.requests.approve", "order.issue": "inventory.orders.manage",
  "order.amend": "inventory.orders.manage", "receipt.post": "inventory.receipts.post",
  "opening.preview": "inventory.reconcile", "opening.apply": "inventory.reconcile",
  "receipt.replacement.approve": "inventory.quarantine.resolve",
  "quarantine.resolve": "inventory.quarantine.resolve", "invoice.match": "inventory.supplier-invoices.record",
  "custody.dispatch": "inventory.custody.dispatch", "custody.acknowledge": "inventory.custody.acknowledge",
  "custody.consume": "inventory.custody.use", "custody.return_to_store": "inventory.custody.use",
  "custody.stocktake": "inventory.custody.stocktake", "custody.close_package": "inventory.custody.stocktake",
  "custody.approve_waste": "inventory.custody.approve-waste", "custody.propose_settlement": "inventory.custody.settlement.propose",
  "custody.object_settlement": "inventory.custody.settlement.object", "legacy.reconcile": "inventory.reconcile",
} as const;

const participantCommands = new Set(["request.submit", "custody.variance.investigate", "custody.acknowledge", "custody.consume", "custody.return_to_store",
  "custody.stocktake", "custody.close_package", "custody.object_settlement"]);

export function legacyProcurementCommandAllowed(command: string, role: string) {
  return Object.hasOwn(procurementCommands, command) && (participantCommands.has(command) ? clinic(role) : manager(role));
}

export function procurementCommandAction(command: string) {
  return Object.hasOwn(procurementCommands, command) ? procurementCommands[command as keyof typeof procurementCommands] : undefined;
}

export function procurementViewAction(view: string | null) {
  switch (view) {
    case "replenishment-review": return "inventory.requests.approve";
    case "custody": return "inventory.custody.view";
    case "receipt-result": return "inventory.receipts.post";
    case "workbench": return "inventory.orders.view";
    case "catalog": return "inventory.references.view";
    default: return "inventory.requests.view";
  }
}

export function inventoryOperationRouteActions(path: string, method: string, query = new URLSearchParams()): readonly string[] {
  if (path === "/inventory/treatment-cost" && method === "GET") return ["inventory.costs.view"];
  if (path === "/api/inventory/treatment-cost" && ["GET", "POST"].includes(method)) return ["inventory.costs.view"];
  if ((path === settlement || path === "/api/inventory/settlements") && ["GET","HEAD","POST"].includes(method)) {
    return ["inventory.custody.settlement.propose", "inventory.custody.settlement.object", "inventory.custody.settlement.configure",
      "inventory.custody.settlement.approve", "inventory.custody.settlement.post", "inventory.costs.view"];
  }
  if (path === "/api/inventory/supplier-commands" && method === "POST") {
    return ["inventory.supplier-invoices.record", "inventory.supplier-invoices.cancel", ...Object.values(supplierDocumentPermissions)];
  }
  if (path==="/api/inventory/[id]/stock" || /^\/api\/inventory\/[0-9]+\/stock$/.test(path)) return ["inventory.stock.branches.manage","inventory.stock.transfer","inventory.stock.aggregate","inventory.stock.decompose","inventory.stock.issue","inventory.stock.count","inventory.stock.recall","inventory.custody.approve-waste"];
  if (method === "POST" && path === "/api/inventory/procurement") return [...Object.values(procurementCommands), ...Object.values(referenceActions)];
  if ((method === "GET" || method === "HEAD") && path === "/api/inventory/procurement" && ["reference-setup", "first-use-readiness"].includes(query.get("view") ?? "")) return ["inventory.references.view"];
  if (method !== "GET" && method !== "HEAD") return [];
  if (path === "/api/inventory/procurement") return [procurementViewAction(query.get("view"))];
  if (path === procurement) return ["inventory.requests.view"];
  if (path === procurement + "/setup") return ["inventory.references.view"];
  if (path === procurement + "/review") return ["inventory.requests.approve", "inventory.requests.create"];
  if (path === procurement + "/operations") return ["inventory.orders.view"];
  if (path === custody) return ["inventory.custody.view"];
  if (path === "/inventory/review" || path === "/api/inventory/value") return ["inventory.costs.view"];
  return [];
}

export const inventoryIntegrationActions: ReadonlySet<string> = new Set(
  inventoryOperationActions.map(action => action.key).filter(key => key !== "inventory.costs.view"),
);
