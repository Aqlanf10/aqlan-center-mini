import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { findUserByUsername } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { clinicStaffActions, sectionActions, type ClinicSection } from "@/lib/staff-access-clinic";
import { patientTagStaffActions } from "@/lib/staff-access-patient-tags";
import { staffActionVisible } from "@/lib/staff-access-types";
import { PatientWork } from "./PatientWork";

export const dynamic = "force-dynamic";

export default async function StaffClinicPage() {
  const session = await requireSession();
  if (!session) notFound();
  const user = await findUserByUsername(session.username);
  if (!user?.isActive || user.id !== session.userId || user.role !== session.role || !user.permissions) notFound();
  const options = Object.entries(sectionActions).flatMap(([section, key]) => {
    const action = [...clinicStaffActions, ...patientTagStaffActions].find(item => item.key === key);
    if (!action || !staffActionVisible(session, key, action.legacy(user.role, user.permissions!))) return [];
    return [{ section: section as ClinicSection, label: action.label }];
  });
  if (!options.length) notFound();
  return <main className="mx-auto max-w-3xl space-y-4 p-4" dir="rtl">
    <PageHeader title="عمليات ملف المريض" />
    <PatientWork options={options} />
  </main>;
}
