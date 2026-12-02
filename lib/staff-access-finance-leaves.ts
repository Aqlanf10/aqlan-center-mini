import type {DoctorPermissions} from "./doctor-permissions";
import {canDoctorViewClinicRevenue} from "./doctor-permissions";
import {financeAccessFor} from "./finance-permissions";
import type {StaffAccessAction} from "./staff-access-types";

const admin=(role:string)=>role==="admin";
const suppliers=(r:string,p:DoctorPermissions)=>admin(r)||r==="accountant"&&financeAccessFor(r,p.financeAccess).viewSuppliers;
const own=(r:string,p:DoctorPermissions)=>r==="doctor"&&p.canViewOwnCommissions===true;
function action(key:string,label:string,scope:string,page:string,legacy:StaffAccessAction["legacy"],dependencies:readonly string[]=[]):StaffAccessAction {
  return {key,label,scope,page,legacy,dependencies,allowDelegation:false,module:"المالية والصندوق"};
}
export const financeLeafActions=[
  action("finance.suppliers.view","عرض دليل الموردين","أسماء الموردين والبيانات اللازمة لاختيار طرف مسجل","/finance/parties",suppliers),
  action("finance.payables.view","عرض أرصدة وكشوف الجهات","أرصدة الجهات بكل عملة وتاريخ مستحقاتها ومدفوعاتها","/finance/parties",suppliers,["finance.suppliers.view"]),
  action("finance.payables.record","تسجيل مستحق جهة","تسجيل التزام تشغيلي لجهة مسجلة وفق العملة والسعر المعتمد","/finance/parties",admin),
  action("finance.parties.manage","إدارة الجهات","الأسماء وبيانات الاتصال والتفعيل؛ نسب العمولات ودليل المختبر لهما صلاحيات مستقلة","/finance/parties",admin),
  action("finance.service-prices.view","عرض دليل أسعار الخدمات","الأسعار المسجلة والمحولة لكل عملة","/finance/services",(r,p)=>r==="admin"||r==="reception"||r==="accountant"||r==="doctor"&&p.canViewServicePrices===true),
  action("finance.service-prices.edit","تعديل دليل أسعار الخدمات","إنشاء خدمة وتعديلها أو تسعير دفعة أو إدخال سعر تخميني موسوم","/finance/services",admin,["finance.service-prices.view"]),
  action("finance.commissions.view-own","عرض عمولة الطبيب نفسه","كشف الطبيب المرتبط بالحساب النشط وبعملات المستندات الأصلية","/finance/commissions",own),
  action("finance.commissions.view-all","عرض عمولات جميع الأطباء","تقرير جميع الأطباء وتفاصيل الاحتساب للفترة المحددة","/finance/commissions",(r,p)=>admin(r)||r==="accountant"&&financeAccessFor(r,p.financeAccess).viewCommissions||own(r,p)&&(canDoctorViewClinicRevenue(p,r)||p.canViewOtherDoctorsAccounts===true)),
  action("finance.commissions.manage-rates","إدارة نسب العمولات","النسبة العامة للطبيب أو الاستثناء المستقبلي المسبب لحالة محددة","/finance/commissions",admin),
  action("finance.reconciliation.view","عرض المطابقة المالية ومراكز العملات","ملخص الشفتات السابقة ومراكز العملات بالعملة الأصلية","/finance/reconciliation",(r,p)=>admin(r)||r==="accountant"&&financeAccessFor(r,p.financeAccess).viewReconciliation),
  action("finance.fx.manage","طلب مراجعة إعادة تقييم العملة","فحص القفل وقرار الدفتر ذي العملات الأصلية","/finance/fx",admin,["finance.reconciliation.view"]),
] as const;
const view=["finance.commissions.view-own","finance.commissions.view-all"];
const reads:Record<string,readonly string[]>={
  "/finance/parties":["finance.suppliers.view","finance.payables.view","finance.parties.manage","finance.payables.record"],
  "/finance/parties/[id]":["finance.payables.view","finance.payables.record"], "/print/party/[id]":["finance.payables.view"],"/api/payables":["finance.payables.view"],
  "/api/parties":["finance.payables.record","finance.suppliers.view","finance.payments.view","inventory.references.view","finance.parties.manage"],
  "/api/services":["finance.service-prices.view"],"/finance/services":["finance.service-prices.view"],
  "/finance/commissions":[...view,"finance.commissions.manage-rates"],"/api/finance/commissions":view,
  "/api/finance/commission-overrides":["finance.commissions.manage-rates"],
  "/finance/fx":["finance.reconciliation.view"],"/api/finance/fx":["finance.reconciliation.view"],
  "/finance/reconciliation":["finance.reconciliation.view"],"/api/finance/reconciliation":["finance.reconciliation.view"],
};
const writes:Record<string,string>={
  "POST /api/parties":"finance.parties.manage","PATCH /api/parties/[id]":"finance.parties.manage","POST /api/payables":"finance.payables.record",
  "POST /api/services":"finance.service-prices.edit","PATCH /api/services/[id]":"finance.service-prices.edit",
  "POST /api/services/prices":"finance.service-prices.edit","POST /api/services/provisional":"finance.service-prices.edit",
  "POST /api/finance/commission-overrides":"finance.commissions.manage-rates","POST /api/finance/fx":"finance.fx.manage",
};
export function financeLeafRouteActions(path:string,method:string):readonly string[]{
  if(method==="GET"||method==="HEAD")return reads[path]??[];
  const key=writes[method+" "+path];return key?[key]:[];
}
