import type { Dispatch, SetStateAction } from "react";
import { isFinanceStaff, type EditUserFormState, type StaffAccount } from "./types";

export interface StaffRolePermissionsTabProps {
  editingUser: StaffAccount;
  editForm: EditUserFormState;
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>;
  viewerIsOwner: boolean;
  onOpenPermissionsWorkspace: (user: StaffAccount) => void;
}

export function renderStaffRolePermissionsTab({
  editingUser,
  editForm,
  setEditForm,
  viewerIsOwner,
  onOpenPermissionsWorkspace,
}: StaffRolePermissionsTabProps) {
  if (isFinanceStaff(editForm.role)) {
    return (
      <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-blue-900">
        <p>تُحفظ بيانات الحساب من هنا، ويضبط المالك الموثّق أذونات أمين الصندوق والمحاسب من لوحة الصلاحيات. دور المحاسب للقراءة فقط.</p>
        {viewerIsOwner && (
          <a
            href="#staff-permissions"
            onClick={(event) => {
              event.preventDefault();
              onOpenPermissionsWorkspace(editingUser);
            }}
            className="font-bold underline"
          >
            انتقل إلى قسم صلاحيات الموظفين
          </a>
        )}
      </div>
    );
  }

  if (editForm.role === "reception") {
    return (
      <div className="space-y-4">
        <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
          <legend className="px-1 font-bold">صلاحيات موظف الاستقبال</legend>
          {(
            [
              ["canCollectPayments", "تحصيل مدفوعات المرضى"],
              ["canPrintOwnReceipts", "طباعة سندات القبض التي أصدرها"],
              ["canUseAiChat", "استخدام المساعد الذكي"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={editForm.permissions[key] === true}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setEditForm((current) => ({
                    ...current,
                    permissions: { ...current.permissions, [key]: checked },
                  }));
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>

        <fieldset className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/40 p-4">
          <legend className="px-1 font-bold text-rose-900">
            إذن سيادي يمنحه المالك المرتبط ويسحبه من الإعدادات
          </legend>
          <label className="flex items-start justify-between gap-3">
            <span className="flex items-start gap-2.5">
              <input
                type="checkbox"
                data-testid="perm-cancel-mistaken-invoices"
                disabled={!viewerIsOwner}
                checked={editForm.permissions.canCancelMistakenInvoices === true}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setEditForm((current) => ({
                    ...current,
                    permissions: {
                      ...current.permissions,
                      canCancelMistakenInvoices: checked,
                    },
                  }));
                }}
              />
              <span>
                <span className="block font-black text-navy-900">
                  إلغاء فاتورة صادرة بالخطأ
                </span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-600">
                  يسري المنح والسحب فورًا في جلسة الموظف المفتوحة، مع سبب إلزامي وسجل تدقيق دون حذف أصل الفاتورة أو السندات أو القيود، وترفض الفواتير المدفوعة أو المرتبطة أو المقفلة.
                </span>
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                viewerIsOwner
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {viewerIsOwner ? "متاح للمالك" : "للمالك المرتبط فقط"}
            </span>
          </label>
        </fieldset>
      </div>
    );
  }

  if (editForm.role === "admin") {
    return (
      <div className="space-y-4">
        <fieldset className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/40 p-4">
          <legend className="px-1 font-bold text-rose-900">
            إذن مستقل يمنحه المالك المرتبط ويسحبه من الإعدادات
          </legend>
          <label className="flex items-start justify-between gap-3">
            <span className="flex items-start gap-2.5">
              <input
                type="checkbox"
                data-testid="perm-cancel-mistaken-invoices"
                disabled={!viewerIsOwner}
                checked={editForm.permissions.canCancelMistakenInvoices === true}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setEditForm((current) => ({
                    ...current,
                    permissions: {
                      ...current.permissions,
                      canCancelMistakenInvoices: checked,
                    },
                  }));
                }}
              />
              <span>
                <span className="block font-black text-navy-900">
                  إلغاء فاتورة صادرة بالخطأ
                </span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-600">
                  لا يُمنح تلقائيًا لدور الإدارة؛ يفعّله المالك المرتبط صراحةً ويسحبه فورًا مع سبب إلزامي وسجل تدقيق ومنع كامل لإلغاء الفواتير المدفوعة أو المرتبطة أو المقفلة.
                </span>
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                viewerIsOwner
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {viewerIsOwner ? "متاح للمالك" : "للمالك المرتبط فقط"}
            </span>
          </label>
        </fieldset>
      </div>
    );
  }

  return null;
}
