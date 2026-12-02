import { NextResponse } from "next/server";
import { chairCount } from "@/lib/settings";
import {
  CLINIC_TIME_ZONE,
  getSettings,
  listAppointmentsByDate,
  labCounts,
  listVisitsByDate,
  todayPlannedVisits,
} from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { friendlyDateNamed } from "@/lib/reminders";
import { recapRights } from "@/lib/staff-unified-report-policy";
import { dayReport, tomorrowLoad, reportText } from "@/lib/report";
import { addDays, clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const query = new URL(request.url).searchParams;
  const output = query.get("output") ?? "view";
  if (query.getAll("output").length > 1 || !["view","print","share"].includes(output)) {
    return NextResponse.json({message:"نوع الإخراج غير صالح."},{status:400});
  }
  const rights = recapRights(session);
  const allowed = (value: typeof rights) => output === "share" ? value.share : output === "print" ? value.print : value.view;
  const headers = {"Cache-Control":"private, no-store","Vary":"Cookie, Authorization"};
  if (!allowed(rights)) return NextResponse.json({message:"لا تملك صلاحية هذا التقرير."},{status:403,headers});
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const requested = query.get("date") ?? today;
  const date = DATE_PATTERN.test(requested) ? requested : today;
  const next = addDays(date, 1);

  try {
    const settings = await getSettings();
    const chairs = chairCount(settings);
    const [visits, appointments, nextDay, lab, plannedToday] = await Promise.all([
      listVisitsByDate(date),
      listAppointmentsByDate(date),
      listAppointmentsByDate(next),
      labCounts({ mode: "workflow", today }),
      /*
       * لوحة اليوم (§٢٦): ما المخطَّط لهذا اليوم — زيارات مخطَّطة مجدولة، وبنود
       * «مخطَّط لليوم» من الخطط النشطة. مدخلٌ واحد يفتح منه الطبيب عمل يومه.
       * والطبيب المربوط يرى لوحته هو (§٣٩).
       */
      rights.planned && output !== "share" ? todayPlannedVisits(
        date,
        session.role === "doctor" && typeof session.partyId === "number" && session.partyId > 0
          ? session.partyId
          : null,
      ) : [],
    ]);

    const scopedPlanned = session.role !== "doctor" ? plannedToday : (await Promise.all(plannedToday.map(async item =>
      await canAccessPatient(session,item.patientId) ? item : null))).filter(item=>item !== null);
    const payload = {
      date,
      nextDate: next,
      report: dayReport(visits, appointments, new Date()),
      /* الحمل يُقاس بساعات المركز المُهيَّأة — لا بيومٍ مفترض. */
      tomorrow: tomorrowLoad(
        nextDay, next, chairs,
        settings["clinic.day_start"], settings["clinic.day_end"],
      ),
      lab,
      chairs,
      plannedToday:scopedPlanned,
    };
    if (output !== "view") {
      const latest = await requireSession();
      if (!latest || latest.userId !== session.userId || !allowed(recapRights(latest))) {
        return NextResponse.json({message:"تغيّرت صلاحية هذا التقرير."},{status:403,headers});
      }
    }
    if (output === "share") {
      const target = new URL("https://wa.me/");
      target.searchParams.set("text",reportText({clinicName:settings["clinic.name"],dateText:friendlyDateNamed(date),
        report:payload.report,tomorrowPercent:payload.tomorrow.percent,lateLabOrders:lab.late}));
      return new Response(null,{status:302,headers:{...headers,Location:target.toString()}});
    }
    return NextResponse.json(payload,{headers});
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل التقرير." }, { status: 500 });
  }
}
