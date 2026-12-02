"use client";

import { useRef, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/PageHeader";
import { useSession } from "@/components/SessionProvider";
import { referralActions, referralDeskRole, type DeskReferral } from "@/lib/staff-access-referrals";
import { staffActionVisible } from "@/lib/staff-access-types";
import {
  REFERRAL_STATUS_LABEL,
  WORKFLOW_STATE_LABEL,
  type ReferralStatus,
  type WorkflowState,
} from "@/lib/referrals";

const field = "min-h-11 rounded-lg border border-slate-300 px-3 py-2";
const button = "min-h-11 rounded-lg bg-navy-800 px-4 py-2 font-bold text-white disabled:opacity-50";
export default function ReferralDeskPage() {
  const session = useSession();
  if (!session) return null;
  const native = referralDeskRole(session.role);
  if (!staffActionVisible(session, referralActions.desk, native))
    return <p className="p-4">لا تملك صلاحية متابعة الإحالات.</p>;
  const schedule = staffActionVisible(session, referralActions.schedule, native);
  const close = staffActionVisible(session, referralActions.close, native);
  return <Desk key={JSON.stringify([session.username, schedule, close])} schedule={schedule} close={close} />;
}
function Desk({ schedule, close }: { schedule: boolean; close: boolean }) {
  const [number, setNumber] = useState("");
  const [rows, setRows] = useState<DeskReferral[] | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function read() {
    const r = await fetch("/api/staff/referrals?patientNumber=" + encodeURIComponent(number.trim()), {
      cache: "no-store",
    });
    const data = await r.json();
    if (!r.ok || !Array.isArray(data.referrals)) throw Error(data.message || "تعذّر فتح الإحالات.");
    setRows(data.referrals);
  }
  async function submit(event: FormEvent<HTMLFormElement>, referral?: DeskReferral) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (referral) {
        const internal = referral.kind === "internal";
        const expected = {
          status: referral.status,
          workflowState: referral.workflowState,
          appointmentId: referral.appointmentId,
        };
        const payload = internal
          ? { action: "schedule", appointmentId: Number(data.get("appointment")), expected }
          : { action: data.get("action"), note: data.get("note"), expected };
        const result = await fetch(`/api/referrals/${referral.id}${internal ? "/transition" : ""}`, {
          method: internal ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const response = await result.json();
        if (!result.ok) throw Error(response.message || "تعذّر حفظ خطوة الإحالة.");
        if (response.id !== referral.id) throw Error("تعذّر تأكيد حفظ خطوة الإحالة.");
        setNotice("حُفظت خطوة الإحالة.");
      }
      await read();
    } catch (e) {
      setRows(null);
      setNotice(e instanceof Error ? e.message : "تعذّر التحقق من الإحالة. حدّث الملف.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <main dir="rtl" className="mx-auto max-w-3xl space-y-4 p-4">
      <PageHeader title="متابعة الإحالات" />
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void submit(e)}>
        <label className="grid gap-1">
          رقم ملف المريض
          <input
            className={field}
            dir="ltr"
            required
            maxLength={64}
            value={number}
            disabled={busy}
            onChange={(e) => {
              setNumber(e.target.value);
              setRows(null);
              setNotice("");
            }}
          />
        </label>
        <button className={button} disabled={busy}>
          عرض إحالات الملف
        </button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {rows?.length === 0 && <p>لا توجد إحالات لهذا الملف.</p>}
      {rows?.map((r) => (
        <section key={r.id} className="space-y-3 rounded-xl border bg-white p-4">
          <h2 className="font-bold">
            إحالة {r.kind === "internal" ? "داخلية" : "خارجية"} رقم {r.id}
          </h2>
          <p>
            {r.workflowState
              ? WORKFLOW_STATE_LABEL[r.workflowState as WorkflowState]
              : REFERRAL_STATUS_LABEL[r.status as ReferralStatus]}
          </p>
          {r.appointmentId && <p>الموعد المرتبط رقم {r.appointmentId}</p>}
          {schedule && r.appointments.length > 0 && (
            <form onSubmit={(e) => void submit(e, r)} className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">
                الموعد المحجوز لدى الطبيب المستقبِل
                <select disabled={busy} className={field} name="appointment" required defaultValue="">
                  <option value="" disabled>
                    اختر الموعد
                  </option>
                  {r.appointments.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.date} · {a.time}
                    </option>
                  ))}
                </select>
              </label>
              <button className={button} disabled={busy}>
                ربط الموعد بالإحالة
              </button>
            </form>
          )}
          {close && r.kind === "external" && r.status === "sent" && (
            <form onSubmit={(e) => void submit(e, r)} className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">
                تحديث الخطاب
                <select disabled={busy} className={field} name="action" required defaultValue="">
                  <option value="" disabled>
                    اختر الحالة
                  </option>
                  <option value="complete">عادت النتيجة</option>
                  <option value="cancel">إلغاء الإحالة</option>
                </select>
              </label>
              <label className="grid gap-1">
                ملاحظة أو سبب الإلغاء
                <input disabled={busy} name="note" maxLength={1000} className={field} />
              </label>
              <button className={button} disabled={busy}>
                حفظ الحالة
              </button>
            </form>
          )}
        </section>
      ))}
    </main>
  );
}
