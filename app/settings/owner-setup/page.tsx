import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { OwnerIdentityCard } from "@/components/settings/OwnerIdentityCard";
import { OwnerSelfClinicianBindingCard } from "@/components/settings/OwnerSelfClinicianBindingCard";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Mini equivalent of the Classic Owner Setup & Self-Clinician Binding journey.
 * Keeps Mini's independent owner-proof endpoint as the sole owner authority;
 * never infers ownership from being admitted to this page or duplicates the
 * source token writer.
 */
export default async function OwnerSetupPage() {
  const session = await requireSession();
  if (!session) redirect("/login?next=%2Fsettings%2Fowner-setup");
  if (session.role !== "admin" && session.role !== "doctor") notFound();

  return (
    <main className="mx-auto max-w-3xl space-y-5 p-4 pb-16" dir="rtl" data-testid="owner-setup-page">
      <PageHeader
        title="إعداد حساب المالك"
        subtitle="اربط الحساب الحالي بإثبات الملكية المستقل لهذه البيئة ثم اربط حسابك بملفك كطبيب معالج عند الحاجة. الدخول إلى هذه الصفحة لا يمنح صلاحيات المالك."
        links={[{ href: "/settings", label: "الإعدادات المركزية" }]}
      />
      <OwnerIdentityCard />
      <OwnerSelfClinicianBindingCard />
    </main>
  );
}
