import { PageHeader } from "@/components/PageHeader";
import { canAssignTasks, HR_DEPARTMENT_LABEL, listStaffDirectory } from "@/lib/hr";
import { requireSession } from "@/lib/session";
import { staffActionAllowed } from "@/lib/staff-action-access";

export const dynamic = "force-dynamic";

export default async function StaffDirectoryPage() {
  const session = await requireSession();
  if (!session || !await staffActionAllowed(session, "hr.directory.view", canAssignTasks(session.role))) {
    return <p role="alert">لا تملك صلاحية عرض دليل الموظفين.</p>;
  }
  const people = await listStaffDirectory();
  return <main className="mx-auto max-w-4xl space-y-4 px-4 py-6">
    <PageHeader title="دليل الموظفين" />
    {people.length === 0 && <p>لا يوجد موظفون نشطون في الدليل.</p>}
    <ul className="divide-y rounded-xl bg-white">
      {people.map(person => <li key={person.id} className="space-y-1 p-4">
        <strong>{person.fullName}</strong>
        <p>{[person.jobTitle, HR_DEPARTMENT_LABEL[person.department]].filter(Boolean).join(" · ")}</p>
      </li>)}
    </ul>
  </main>;
}
