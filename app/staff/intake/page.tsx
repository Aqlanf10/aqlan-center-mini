"use client";

import { useRef, useState, type FormEvent } from "react";
import { createRegistrationKey } from "@/lib/patient-create-warning";
import { StaffAppointmentChangeForm } from "@/components/StaffAppointmentChangeForm";
import { PageHeader } from "@/components/PageHeader";
import { useNearbyBooking } from "@/components/useNearbyBooking";
import { useSession } from "@/components/SessionProvider";
import { staffActionVisible } from "@/lib/staff-access-types";

const panel = "space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs";
const field = "mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const primary = "rounded-xl bg-navy-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50";

export default function StaffIntake() {
  const session = useSession();
  if (!session) return null;
  const usual = ["admin", "reception", "doctor"].includes(session.role);
  const registration = staffActionVisible(
    session,
    "patients.create",
    usual && (session.role !== "doctor" || session.permissions?.canAddPatient !== false),
  );
  const booking = staffActionVisible(session, "appointments.create", usual);
  const reschedule = staffActionVisible(session, "appointments.reschedule", usual);
  const cancel = staffActionVisible(session, "appointments.cancel", usual);
  return (
    <main className="mx-auto max-w-4xl p-4" dir="rtl">
      <PageHeader title="تسجيل المرضى وحجز المواعيد" />
      {(registration || booking || (!reschedule && !cancel)) && <IntakeForms
        key={`${session.username}:${registration}:${booking}`}
        registration={registration}
        booking={booking}
      />}
      {(reschedule || cancel) && <StaffAppointmentChangeForm key={session.username + ":" + reschedule + ":" + cancel} reschedule={reschedule} cancel={cancel} />}
    </main>
  );
}

function IntakeForms({ registration, booking }: { registration: boolean; booking: boolean }) {
  const [number, setNumber] = useState("");
  const [review, setReview] = useState<string | null>(null);
  const [registrationMessage, setRegistrationMessage] = useState("");
  const [bookingMessage, setBookingMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const { bookingFetch, nearbyBookingDialog } = useNearbyBooking(number);
  const fieldVersion = useRef(0);
  const registrationKey = useRef(createRegistrationKey());
  async function submit(event: FormEvent<HTMLFormElement>, action: "register" | "book") {
    event.preventDefault();
    if (sending.current) return;
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const snapshot = JSON.stringify(data);
    const version = fieldVersion.current;
    const isRegistration = action === "register";
    const message = isRegistration ? setRegistrationMessage : setBookingMessage;
    sending.current = true;
    setBusy(true);
    message("");
    try {
      const send = isRegistration ? fetch : (url: string, init: RequestInit) => bookingFetch(url, init, () => form.isConnected && snapshot === JSON.stringify(Object.fromEntries(new FormData(form))));
      const result = await send(isRegistration ? "/api/patients" : "/api/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json",
          ...(isRegistration ? { "Idempotency-Key": registrationKey.current.forBody(snapshot) } : {}) },
        body: JSON.stringify(isRegistration ? { ...data, confirmDuplicate: review === snapshot } : data),
      });
      const value = await result.json();
      if (!result.ok) {
        if (
          isRegistration &&
          result.status === 409 &&
          (value.code === "duplicate-review" || Array.isArray(value.duplicates))
        ) {
          if (version === fieldVersion.current) setReview(snapshot);
        }
        message(value.message || "تعذّر إكمال العملية.");
        return;
      }
      if (isRegistration) {
        if (!Number.isSafeInteger(value?.id) || value.id <= 0 || !value.patientNumber)
          throw new Error("Missing registration acknowledgment");
        registrationKey.current.acknowledged();
        setReview(null);
        form.reset();
        setNumber(value.patientNumber);
        message(`سُجّل المريض. رقم الملف ${value.patientNumber}`);
      } else {
        message(`حُجز الموعد ليوم ${data.date} الساعة ${data.time}`);
      }
    } catch {
      message("تعذّر تأكيد النتيجة. راجع السجل قبل إعادة المحاولة.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="grid items-start gap-5 md:grid-cols-2">
      {nearbyBookingDialog}
      {registration && (
        <form
          className={panel}
          onSubmit={(event) => void submit(event, "register")}
          onChange={() => {
            fieldVersion.current++;
            setReview(null);
            setRegistrationMessage("");
          }}
        >
          <h2 className="text-lg font-bold">تسجيل مريض</h2>
          <label className="block">
            اسم المريض
            <input name="fullName" required minLength={2} maxLength={120} className={field} />
          </label>
          <label className="block">
            رقم الجوال
            <input name="phone" type="tel" dir="ltr" className={field} />
          </label>
          <button disabled={busy} className={primary}>
            {review ? "تأكيد إنشاء ملف مستقل" : "تسجيل المريض"}
          </button>
          {registrationMessage && (
            <p role="status" className="text-sm">
              {registrationMessage}
            </p>
          )}
        </form>
      )}
      {booking && (
        <form className={panel} onSubmit={(event) => void submit(event, "book")}>
          <h2 className="text-lg font-bold">حجز موعد</h2>
          <label className="block">
            رقم ملف المريض
            <input
              name="patientNumber"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              required
              maxLength={64}
              dir="ltr"
              className={field}
            />
          </label>
          <label className="block">
            التاريخ
            <input name="date" type="date" required className={field} />
          </label>
          <label className="block">
            الوقت
            <input name="time" type="time" required className={field} />
          </label>
          <button disabled={busy} className={primary}>
            حجز الموعد
          </button>
          {bookingMessage && (
            <p role="status" className="text-sm">
              {bookingMessage}
            </p>
          )}
        </form>
      )}
      {!registration && !booking && <p>لا تتوفر صلاحية تسجيل مريض أو حجز موعد لهذا الحساب.</p>}
    </div>
  );
}
