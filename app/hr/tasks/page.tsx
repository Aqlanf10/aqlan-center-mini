import { PageHeader } from "@/components/PageHeader";
import { requireSession } from "@/lib/session";
import { taskAccess } from "@/lib/staff-access-tasks";
import { CurrentTaskPanel } from "./CurrentTaskPanel";

export const dynamic = "force-dynamic";

export default async function StaffTasksPage() {
  const session = await requireSession();
  if (!taskAccess(session).view) return <p role="alert">لا تملك صلاحية عرض المهام.</p>;
  return <main className="mx-auto max-w-5xl space-y-4 px-4 py-6">
    <PageHeader title="المهام" />
    <CurrentTaskPanel />
  </main>;
}
