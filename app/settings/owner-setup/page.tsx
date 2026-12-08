import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { OwnerIdentityCard } from "@/components/settings/OwnerIdentityCard";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Mini equivalent of the source Owner Setup navigation. Keep Mini's independent
 * owner-proof endpoint as the only binding authority; never infer ownership
 * from being admitted to this page or duplicate the source token writer.
 */
export default async function OwnerSetupPage() {
  const session = await requireSession();
  if (!session) redirect("/login?next=%2Fsettings%2Fowner-setup");
  if (session.role !== "admin" && session.role !== "doctor") notFound();

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-4 pb-16" dir="rtl" data-testid="owner-setup-page">
      <PageHeader title="إعداد حساب المالك"
        subtitle="اربط الحساب الحالي بإثبات الملكية المستقل لهذه البيئة. الدخول إلى هذه الصفحة لا يمنح صلاحيات المالك."
        links={[{ href: "/settings", label: "الإعدادات المركزية" }]} />
      <OwnerIdentityCard />
    </main>
  );
}
