import { notFound } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { CLINIC_TIME_ZONE, ensureSchema, getPool } from "@/lib/db";
import { isCurrency } from "@/lib/money";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";
import { staffActionVisible } from "@/lib/staff-access-types";
import { historyStaffActions } from "@/lib/staff-history-access-actions";
import { StaffAccessError } from "@/lib/staff-access-error";
import { requireHistory, withPatientHistory } from "@/lib/staff-history-access";
import { listLegacyBalanceArrangements, listLegacyOpeningPositions } from "@/lib/legacy-balance-arrangements-db";
import { StaffHistoryPanel } from "./StaffHistoryPanel";

export const dynamic = "force-dynamic";

export default async function StaffHistoryPage({ searchParams }: {
  searchParams: Promise<{ file?: string; patientId?: string }>;
}) {
  const session = await requireSession();
  if (!session) notFound();
  const role = session.role;
  if (!historyStaffActions.some(action => staffActionVisible(session, action.key,
    role === "admin" || (action.key === "patients.history.view" && ["reception", "doctor"].includes(role))))) notFound();
  const query = await searchParams;
  const file = typeof query.file === "string" ? query.file.trim() : "";
  async function selectedPatient() {
    if (!file && !query.patientId) return null;
    let id = Number(query.patientId);
    if (file && file.length <= 100) {
      await ensureSchema();
      const match = await getPool().query<{id: number}>("SELECT id FROM patients WHERE patient_number=$1", [file]);
      id = match.rows[0]?.id ?? 0;
    }
    const missing = <p role="alert">تعذّر فتح سجل المريض ضمن صلاحيات هذا الحساب.</p>;
    if (!Number.isSafeInteger(id) || id < 1 || file.length > 100) return missing;
    try {
      const props = await withPatientHistory(session!, id, false, async (client, access) => {
        requireHistory(access.view || access.canRecord || access.document || access.correct || access.arrange || access.void);
        const {rows: [patient]} = await client.query<{full_name: string; patient_number: string}>(
          "SELECT full_name,patient_number FROM patients WHERE id=$1", [id]);
        const services = access.canRecord || access.document ? (await client.query<{
          id: number; name: string; category: string | null; priceMinor: number;
        }>('SELECT id,name,category,price_minor::int AS "priceMinor" FROM services WHERE is_active ORDER BY sort_order,name')).rows : [];
        const currency = (await client.query("SELECT value FROM settings WHERE key='finance.base_currency'")).rows[0]?.value;
        const positions = access.ledger ? await listLegacyOpeningPositions(id, client) : [];
        const arrangements = access.arrange ? await listLegacyBalanceArrangements(id,
          clinicDateString(new Date(), CLINIC_TIME_ZONE), false, client) : [];
        return { patientId: id, patientName: patient.full_name, fileNumber: patient.patient_number,
          view: access.view, ledger: access.ledger, record: access.canRecord, arrange: access.arrange,
          document: access.document, correct: access.correct, canVoid: access.void, actor: session!.username,
          services, positions, arrangements, base: isCurrency(currency) ? currency : "YER" as const };
      });
      return <StaffHistoryPanel key={JSON.stringify([props.actor, id, props.view, props.ledger, props.record,
        props.document, props.correct, props.arrange, props.canVoid])} {...props} />;
    } catch (error) {
      if (error instanceof StaffAccessError) return missing;
      throw error;
    }
  }
  return <main dir="rtl" className="mx-auto max-w-4xl space-y-5 px-4 py-6">
    <PageHeader title="السجل السابق للمريض" />
    <form action="/staff/history" className="flex flex-wrap items-end gap-3">
      <label className="min-w-48 flex-1 font-bold">رقم ملف المريض
        <input name="file" required maxLength={100} dir="auto" defaultValue={file} className="mt-1 block min-h-11 w-full rounded-xl border bg-white px-3" />
      </label>
      <button className="min-h-11 rounded-xl bg-slate-900 px-5 font-bold text-white">فتح السجل</button>
    </form>
    {await selectedPatient()}
  </main>;
}
