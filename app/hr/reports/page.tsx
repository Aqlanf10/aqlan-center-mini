import { notFound } from "next/navigation";
import { HrReportsPanel } from "@/components/hr/ReportsPanel";
import { requireSession } from "@/lib/session";
import { hrReportRights } from "@/lib/staff-access-operations";

export const dynamic = "force-dynamic";
export default async function StaffWorkforceReport() {
  if (!hrReportRights(await requireSession()).workforce) notFound();
  return <main className="mx-auto max-w-5xl px-4 py-6"><HrReportsPanel /></main>;
}
