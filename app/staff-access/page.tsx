import type { Metadata } from "next";
import { StaffAccessWorkspace } from "@/components/staff-access/StaffAccessWorkspace";

export const metadata: Metadata = { title: "الطاقم والصلاحيات" };

export default async function StaffAccessPage({
  searchParams,
}: {
  searchParams: Promise<{ employee?: string | string[] }>;
}) {
  const { employee } = await searchParams;
  const id = typeof employee === "string" && /^\d+$/.test(employee) ? Number(employee) : 0;
  return <StaffAccessWorkspace initialEmployee={id > 0 && Number.isSafeInteger(id) ? id : null} />;
}
