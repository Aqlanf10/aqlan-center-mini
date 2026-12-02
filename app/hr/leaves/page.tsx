import { PageHeader } from "@/components/PageHeader";
import { HrLeavesPanel } from "@/components/hr/LeavesPanel";
import { requireSession } from "@/lib/session";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import { staffActionAllowed } from "@/lib/staff-action-access";

export const dynamic = "force-dynamic";

export default async function StaffLeavesPage() {
  const session = await requireSession();
  if (!session || !await staffActionAllowed(session, "hr.leaves.view", clinicOperationsRole(session.role))) {
    return <p role="alert">لا تملك صلاحية عرض طلبات الإجازات.</p>;
  }
  return <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
    <PageHeader title="الإجازات والأرصدة" />
    <HrLeavesPanel isAdmin={session.role === "admin"} />
  </main>;
}
