import { redirect } from "next/navigation";
import { staffAccessLocation } from "@/lib/staff-access-location";

/** Compatibility with the Claude/Codex link; the canonical directory still verifies the owner. */
export default async function StaffAccessAlias({
  searchParams,
}: { searchParams: Promise<{ employee?: string | string[] }> }) {
  redirect(staffAccessLocation((await searchParams).employee));
}
