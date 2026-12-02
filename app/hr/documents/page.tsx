import Link from "next/link";
import { notFound } from "next/navigation";
import { getPool } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { hrReportRights } from "@/lib/staff-access-operations";

export const dynamic = "force-dynamic";
export default async function EmployeeDocuments() {
  const session = await requireSession();
  const rights = hrReportRights(session);
  if (!session || (!rights.printContracts && !rights.printPayroll && !rights.printStaff)) notFound();
  const [contracts, payroll] = await Promise.all([
    rights.printContracts ? getPool().query<{id:number;name:string}>(`SELECT c.id,c.contract_number AS name
      FROM hr_contracts c JOIN hr_staff s ON s.id=c.staff_id WHERE s.user_id=$1 AND (c.status IN ('active','approved','expired') OR (c.status='terminated' AND c.approved_at IS NOT NULL))
      ORDER BY c.id DESC`,[session.userId]) : {rows:[]},
    rights.printPayroll ? getPool().query<{id:number;name:string}>(`SELECT r.id,p.name AS name FROM hr_payroll_runs r
      JOIN hr_payroll_periods p ON p.id=r.period_id JOIN hr_payroll_items i ON i.run_id=r.id JOIN hr_staff s ON s.id=i.staff_id
      WHERE s.user_id=$1 AND (r.status='approved' OR (r.status='closed' AND r.approved_at IS NOT NULL)) ORDER BY p.period_key DESC,r.id DESC`,[session.userId]) : {rows:[]},
  ]);
  return <main className="mx-auto max-w-3xl space-y-4 p-4"><h1 className="text-xl font-bold">مستنداتي الوظيفية</h1>
    {!rights.printStaff && !contracts.rows.length && !payroll.rows.length && <p>لا توجد مستندات معتمدة متاحة لهذا الحساب.</p>}
    <ul className="divide-y rounded-xl bg-white">
      {rights.printStaff && <li className="p-3"><Link href="/print/hr/staff">طباعة كشف شروط العمل والأجر</Link></li>}
      {contracts.rows.map(row=><li className="p-3" key={"c"+row.id}><Link href={`/print/hr/contracts/${row.id}`}>طباعة العقد {row.name}</Link></li>)}
      {payroll.rows.map(row=><li className="p-3" key={"p"+row.id}><Link href={`/print/hr/payroll/${row.id}`}>طباعة مستحقاتي · {row.name}</Link></li>)}
    </ul>
  </main>;
}
