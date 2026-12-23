import { FinanceNavigation } from "@/components/FinanceNavigation";
import { InsuranceSettingsWorkspace } from "@/components/finance/InsuranceSettingsWorkspace";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

function InsuranceSettingsUnavailable() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-6 sm:px-6" dir="rtl">
      <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        هذه الشاشة تحتاج صلاحية إدارة إعدادات التأمين.
      </p>
    </section>
  );
}

export default async function InsuranceSettingsPage() {
  const session = await requireSession();
  if (
    !session
    || !isAdmin(session.role)
    || !(await hasLiveStaffRolePermission(session, "canEditFinanceSettings").catch(() => false))
  ) {
    return <InsuranceSettingsUnavailable />;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6" dir="rtl">
      <FinanceNavigation currentHref="/finance/insurance/settings" />
      <InsuranceSettingsWorkspace isAdmin />
    </div>
  );
}
