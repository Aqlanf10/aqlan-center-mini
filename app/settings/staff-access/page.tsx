import { redirect } from "next/navigation";

/** Keep existing bookmarks on the single users-and-permissions destination. */
export default function StaffAccessPage() {
  redirect("/settings/users#staff-permissions");
}
