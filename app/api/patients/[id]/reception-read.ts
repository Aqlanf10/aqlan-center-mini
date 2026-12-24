import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import { clinicDateString } from "@/lib/schedule";
import { projectPlannedVisitRebooking } from "@/lib/planned-visit-projection";
import {
  CLINIC_TIME_ZONE,
  findUserByUsername,
  getPool,
  ledgerBalancesByCurrency,
  listPatientPlannedVisits,
  patientStatementSnapshot,
} from "@/lib/db";
import { canAccessPatient, canViewPatientMoney } from "@/lib/patient-access";
import { readReceptionPatientAccount } from "@/lib/reception-patient-account";
import { patientAppointmentId } from "@/lib/patient-appointments-contract";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "@/lib/reception-permissions-server";
import { parseDoctorPermissions } from "@/lib/doctor-permissions";
import { RECEPTION_EDITOR_KEYS, type ReceptionGrants } from "@/lib/reception-permissions-catalog";
import { onClinicDaySql } from "@/lib/clinic-day-sql";
import {
  sqlExcludeTrashedAppointment,
  sqlExcludeTrashedLabOrder,
  sqlExcludeTrashedVisit,
} from "@/lib/owner-hr-trash-sql";
import { CURRENCIES, type Currency } from "@/lib/money";

interface DeskPatient {
  id: number;
  fullName: string;
  patientNumber: string;
  phone: string | null;
}

export interface ReceptionSummaryPatient {
  id: number;
  fullName: string;
  patientNumber: string;
  phone: string | null;
  gender: string;
  birthYear: number | null;
  referralSource: string | null;
  referredBy: string | null;
  preferredChannel: string | null;
  flags: string[];
  portalActive: boolean;
}

export interface ReceptionSummaryShift {
  open: boolean;
  shiftId: number | null;
}

export interface ReceptionSummaryOpenVisit {
  id: number;
  status: string;
  chair: number | null;
  arrivedAt: string;
  doctorName: string | null;
  appointmentTime: string | null;
  appointmentType: string | null;
}

export interface ReceptionSummaryAppointment {
  id: number;
  date: string;
  time: string;
  durationMinutes: number;
  doctorName: string | null;
  appointmentType: string | null;
  status: string;
  patientConfirmedAt: string | null;
}

export interface ReceptionSummaryCurrencyBalance {
  currency: Currency;
  dueMinor: number;
  paidMinor: number;
  scheduledDueMinor: number | null;
  otherMinor: number;
}

export interface ReceptionSummaryAccount {
  balances: ReceptionSummaryCurrencyBalance[];
  openInvoicesCount: number;
  canCollect: boolean;
  canPrintOwnReceipts: boolean;
  canCancelMistakenInvoices: boolean;
}

export interface ReceptionSummaryLabItem {
  id: number;
  labName: string;
  workType: string;
  status: string;
  dueDate: string;
}

export interface ReceptionSummaryLab {
  readyCount: number;
  openCount: number;
  items: ReceptionSummaryLabItem[];
}

export interface ReceptionSummaryPayload {
  id: number;
  today: string;
  timeZone: string;
  patient: ReceptionSummaryPatient;
  permissions: ReceptionGrants;
  shift?: ReceptionSummaryShift;
  openVisit?: ReceptionSummaryOpenVisit | null;
  upcomingAppointments?: ReceptionSummaryAppointment[];
  upcomingAppointmentsCount?: number;
  plannedVisitsCount?: number;
  accountSummary?: ReceptionSummaryAccount;
  labSummary?: ReceptionSummaryLab;
  documentsAccess: {
    canUpload: boolean;
    canView: false;
  };
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function toIsoStringOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

async function activeVisit(id: number, today: string) {
  const { rows } = await getPool().query<{ openVisitId: number | null }>(
    `SELECT (SELECT v.id FROM visits v WHERE v.patient_id = p.id AND v.signed_at IS NULL
      AND v.status NOT IN ('done', 'cancelled') AND ${onClinicDaySql("v.arrived_at", "$2", "$3::date")}
      AND ${sqlExcludeTrashedVisit("v.id")}
      ORDER BY v.id DESC LIMIT 1) AS "openVisitId" FROM patients p WHERE p.id = $1`,
    [id, CLINIC_TIME_ZONE, today],
  );
  return rows[0];
}

async function loadLiveReceptionGrants(session: SessionPayload): Promise<ReceptionGrants | null> {
  const user = await findUserByUsername(session.username);
  if (!user || user.isActive === false) return null;
  if (typeof user.id === "number" && typeof session.userId === "number" && user.id !== session.userId) {
    return null;
  }
  if (typeof user.role === "string" && user.role !== "reception") return null;
  if (
    typeof user.username === "string" &&
    typeof session.username === "string" &&
    user.username.toLowerCase() !== session.username.toLowerCase()
  ) {
    return null;
  }
  const parsed = parseDoctorPermissions(user.permissions, "reception");
  const grants = {} as ReceptionGrants;
  for (const key of RECEPTION_EDITOR_KEYS) {
    grants[key] = parsed[key] === true;
  }
  return grants;
}

async function readReceptionSummary(session: SessionPayload, id: number): Promise<Response> {
  const missing = () => json({ message: "الملف غير متاح." }, 404);
  if (!(await canAccessPatient(session, id))) return missing();

  const grants = await loadLiveReceptionGrants(session);
  if (!grants || !grants.canViewPatients) {
    return receptionPermissionDenied("canViewPatients");
  }

  const pool = getPool();
  const {
    rows: [patientRow],
  } = await pool.query<{
    id: number;
    fullName: string;
    patientNumber: string;
    phone: string | null;
    gender: string | null;
    birthYear: number | null;
    referralSource: string | null;
    referredBy: string | null;
    preferredChannel: string | null;
    flags: unknown;
    portalActive: boolean | null;
  }>(
    `SELECT p.id,
            p.full_name AS "fullName",
            p.patient_number AS "patientNumber",
            p.phone,
            p.gender,
            p.birth_year AS "birthYear",
            p.referral_source AS "referralSource",
            p.referred_by AS "referredBy",
            p.preferred_channel AS "preferredChannel",
            p.flags,
            EXISTS (
              SELECT 1 FROM patient_portal_accounts ppa
              WHERE ppa.patient_id = p.id AND ppa.status = 'active'
            ) AS "portalActive"
     FROM patients p
     WHERE p.id = $1`,
    [id],
  );
  if (!patientRow || patientRow.id !== id) return missing();

  const patient: ReceptionSummaryPatient = {
    id: patientRow.id,
    fullName: patientRow.fullName,
    patientNumber: patientRow.patientNumber,
    phone: patientRow.phone ?? null,
    gender: patientRow.gender ?? "unknown",
    birthYear: typeof patientRow.birthYear === "number" ? patientRow.birthYear : null,
    referralSource: patientRow.referralSource ?? null,
    referredBy: patientRow.referredBy ?? null,
    preferredChannel: patientRow.preferredChannel ?? null,
    flags: Array.isArray(patientRow.flags)
      ? patientRow.flags.filter((item): item is string => typeof item === "string")
      : [],
    portalActive: patientRow.portalActive === true,
  };

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const canReadShift = grants.canOperateShift || grants.canCollectPayments;
  const canReadVisit = grants.canViewVisits || grants.canCreateVisits;
  const canReadAppointments = grants.canViewAppointments;
  const canReadAccount = grants.canViewPatientPayments;
  const canReadLab = grants.canViewLabOrders;

  const [shiftSlice, openVisitSlice, appointmentsSlice, plannedCountSlice, accountSlice, labSlice] =
    await Promise.all([
      canReadShift
        ? pool
            .query<{ id: number }>(`SELECT id FROM cashier_shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1`)
            .then(({ rows }) => {
              const shiftRow = rows[0];
              return { open: Boolean(shiftRow), shiftId: shiftRow ? Number(shiftRow.id) : null };
            })
        : Promise.resolve(undefined),

      canReadVisit
        ? pool
            .query<{
              id: number;
              status: string;
              chair: number | null;
              arrivedAt: Date | string;
              doctorName: string | null;
              appointmentTime: string | null;
              appointmentType: string | null;
            }>(
              `SELECT v.id,
                      v.status,
                      v.chair,
                      v.arrived_at AS "arrivedAt",
                      COALESCE(vd.name, ad.name) AS "doctorName",
                      CASE WHEN a.scheduled_time IS NOT NULL THEN to_char(a.scheduled_time, 'HH24:MI') ELSE NULL END AS "appointmentTime",
                      a.appointment_type AS "appointmentType"
               FROM visits v
               LEFT JOIN appointments a ON a.id = v.appointment_id
               LEFT JOIN parties vd ON vd.id = v.doctor_id
               LEFT JOIN parties ad ON ad.id = a.doctor_id
               WHERE v.patient_id = $1
                 AND v.signed_at IS NULL
                 AND v.status NOT IN ('done', 'cancelled')
                 AND ${onClinicDaySql("v.arrived_at", "$2", "$3::date")}
                 AND ${sqlExcludeTrashedVisit("v.id")}
               ORDER BY v.id DESC
               LIMIT 1`,
              [id, CLINIC_TIME_ZONE, today],
            )
            .then(({ rows }): ReceptionSummaryOpenVisit | null => {
              const row = rows[0];
              if (!row) return null;
              return {
                id: row.id,
                status: row.status,
                chair: typeof row.chair === "number" ? row.chair : null,
                arrivedAt: toIsoStringOrNull(row.arrivedAt) ?? "",
                doctorName: row.doctorName ?? null,
                appointmentTime: row.appointmentTime ?? null,
                appointmentType: row.appointmentType ?? null,
              };
            })
        : Promise.resolve(undefined),

      canReadAppointments
        ? pool
            .query<{
              id: number;
              date: string;
              time: string;
              durationMinutes: number;
              doctorName: string | null;
              appointmentType: string | null;
              status: string;
              patientConfirmedAt: Date | string | null;
              totalCount: number;
            }>(
              `SELECT a.id,
                      to_char(a.scheduled_date, 'YYYY-MM-DD') AS "date",
                      to_char(a.scheduled_time, 'HH24:MI') AS "time",
                      a.duration_minutes AS "durationMinutes",
                      d.name AS "doctorName",
                      a.appointment_type AS "appointmentType",
                      a.status,
                      a.patient_confirmed_at AS "patientConfirmedAt",
                      COUNT(*) OVER ()::int AS "totalCount"
               FROM appointments a
               LEFT JOIN parties d ON d.id = a.doctor_id
               WHERE a.patient_id = $1
                 AND a.status IN ('booked', 'arrived')
                 AND a.scheduled_date >= $2::date
                 AND ${sqlExcludeTrashedAppointment("a.id")}
               ORDER BY a.scheduled_date ASC, a.scheduled_time ASC, a.id ASC
               LIMIT 3`,
              [id, today],
            )
            .then(({ rows }) => {
              const items: ReceptionSummaryAppointment[] = rows.map((row) => ({
                id: row.id,
                date: row.date,
                time: row.time,
                durationMinutes: row.durationMinutes,
                doctorName: row.doctorName ?? null,
                appointmentType: row.appointmentType ?? null,
                status: row.status,
                patientConfirmedAt: toIsoStringOrNull(row.patientConfirmedAt),
              }));
              const count = rows[0] ? Number(rows[0].totalCount) : 0;
              return { items, count };
            })
        : Promise.resolve(undefined),

      canReadAppointments
        ? pool
            .query<{ count: number }>(
              `SELECT COUNT(*)::int AS "count"
               FROM planned_visits v
               WHERE v.patient_id = $1
                 AND v.status NOT IN ('completed', 'cancelled')`,
              [id],
            )
            .then(({ rows }) => Number(rows[0]?.count ?? 0))
        : Promise.resolve(undefined),

      canReadAccount
        ? patientStatementSnapshot(id, today, { reception: true }).then((snapshot): ReceptionSummaryAccount => {
            const { ledger, plans, planCurrencies, reception } = snapshot;
            if (!reception) throw new Error("Incomplete account snapshot");
            if ([...ledger.invoices, ...ledger.payments, ...plans].some((row) => row.patientId !== id)) {
              throw new Error("Unexpected account owner");
            }
            const buckets = ledgerBalancesByCurrency(id, ledger, planCurrencies);
            const balances: ReceptionSummaryCurrencyBalance[] = CURRENCIES.map((currency) => {
              const dueMinor = buckets[currency].dueMinor;
              const row = reception.due.currencies.find((item) => item.currency === currency);
              if (dueMinor !== (row?.currentBalanceMinor ?? 0)) {
                throw new Error("Inconsistent balance");
              }
              return {
                currency,
                dueMinor,
                paidMinor: buckets[currency].collectedMinor,
                scheduledDueMinor: row?.dueNowMinor ?? (row ? null : 0),
                otherMinor: row?.otherRemainingMinor ?? 0,
              };
            });
            const openInvoicesCount = ledger.invoices.filter((inv) => inv.status === "open").length;
            return {
              balances,
              openInvoicesCount,
              canCollect: grants.canCollectPayments,
              canPrintOwnReceipts: grants.canPrintOwnReceipts,
              canCancelMistakenInvoices: grants.canCancelMistakenInvoices,
            };
          })
        : Promise.resolve(undefined),

      canReadLab
        ? pool
            .query<{
              id: number;
              labName: string;
              workType: string;
              status: string;
              dueDate: string;
              readyCount: number;
              openCount: number;
            }>(
              `SELECT l.id,
                      l.lab_name AS "labName",
                      l.work_type AS "workType",
                      l.status,
                      to_char(l.due_date, 'YYYY-MM-DD') AS "dueDate",
                      COUNT(*) FILTER (WHERE l.status = 'received') OVER ()::int AS "readyCount",
                      COUNT(*) OVER ()::int AS "openCount"
               FROM lab_orders l
               WHERE l.patient_id = $1
                 AND l.status NOT IN ('delivered', 'cancelled')
                 AND ${sqlExcludeTrashedLabOrder("l.id")}
               ORDER BY (l.status = 'received') DESC, l.due_date ASC, l.id DESC
               LIMIT 2`,
              [id],
            )
            .then(({ rows }): ReceptionSummaryLab => ({
              readyCount: rows[0] ? Number(rows[0].readyCount) : 0,
              openCount: rows[0] ? Number(rows[0].openCount) : 0,
              items: rows.map((row) => ({
                id: row.id,
                labName: row.labName,
                workType: row.workType,
                status: row.status,
                dueDate: row.dueDate,
              })),
            }))
        : Promise.resolve(undefined),
    ]);

  const payload: ReceptionSummaryPayload = {
    id,
    today,
    timeZone: CLINIC_TIME_ZONE,
    patient,
    permissions: grants,
    ...(shiftSlice !== undefined ? { shift: shiftSlice } : {}),
    ...(openVisitSlice !== undefined ? { openVisit: openVisitSlice } : {}),
    ...(appointmentsSlice !== undefined
      ? {
          upcomingAppointments: appointmentsSlice.items,
          upcomingAppointmentsCount: appointmentsSlice.count,
        }
      : {}),
    ...(plannedCountSlice !== undefined ? { plannedVisitsCount: plannedCountSlice } : {}),
    ...(accountSlice !== undefined ? { accountSummary: accountSlice } : {}),
    ...(labSlice !== undefined ? { labSummary: labSlice } : {}),
    documentsAccess: {
      canUpload: grants.canUploadXrays,
      canView: false,
    },
  };

  return json(payload, 200);
}

export async function receptionRead(request: Request, session: SessionPayload, rawId: string) {
  const params = new URL(request.url).searchParams;
  const mode = params.get("projection");
  const id = patientAppointmentId(rawId);
  if (
    id === null ||
    params.size !== 1 ||
    (mode !== "reception" &&
      mode !== "reception-money" &&
      mode !== "reception-booking" &&
      mode !== "reception-summary")
  ) {
    return json({ message: "طلب غير صالح." }, 400);
  }
  if (session.role !== "reception") return json({ message: "هذه الواجهة للاستقبال." }, 403);
  const missing = () => json({ message: "الملف غير متاح." }, 404);
  try {
    if (mode === "reception-summary") {
      return await readReceptionSummary(session, id);
    }
    if (!await canAccessPatient(session, id)) return missing();
    const pool = getPool();
    if (mode === "reception") {
      if (!(await hasLiveReceptionPermission(session, "canViewPatients"))) return receptionPermissionDenied("canViewPatients");
      const { rows: [row] } = await pool.query<DeskPatient>(
        'SELECT id, full_name AS "fullName", patient_number AS "patientNumber", phone FROM patients WHERE id = $1', [id]);
      if (!row || row.id !== id) return missing();
      const { fullName, patientNumber, phone } = row;
      return json({ id, fullName, patientNumber, phone });
    }
    if (mode === "reception-booking") {
      if (!(await hasLiveReceptionPermission(session, "canViewPatients"))) return receptionPermissionDenied("canViewPatients");
      const [canViewAppointments, canViewVisits, canCreateVisits] = await Promise.all([
        hasLiveReceptionPermission(session, "canViewAppointments"),
        hasLiveReceptionPermission(session, "canViewVisits"),
        hasLiveReceptionPermission(session, "canCreateVisits"),
      ]);
      if (!canViewAppointments && !canViewVisits && !canCreateVisits) {
        return receptionPermissionDenied("canViewAppointments");
      }
      const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
      const patient = await activeVisit(id, today);
      if (!patient) return missing();
      const visits = !canViewAppointments || patient.openVisitId !== null ? [] : await listPatientPlannedVisits(id);
      const plannedVisits = visits.map(visit => {
        const { id, sequence, title, doctorName, durationMinutes, status, appointmentId, appointmentStatus,
          canRebook, rebookBlockedReason, rebookGeneration, appointmentDate, appointmentTime } = projectPlannedVisitRebooking(visit, session);
        return { id, sequence, title, doctorName, durationMinutes, status, appointmentId, appointmentStatus,
          canRebook, rebookBlockedReason, rebookGeneration, appointmentDate, appointmentTime, note: null, planTitle: null };
      });
      return json({ id, plannedVisits, openVisitId: patient.openVisitId, today, timeZone: CLINIC_TIME_ZONE });
    }
    if (!await canViewPatientMoney(session, id)) return json({ message: "الرصيد غير متاح." }, 403);
    const patient = await activeVisit(id, clinicDateString(new Date(), CLINIC_TIME_ZONE));
    if (!patient) return missing();
    const account = await readReceptionPatientAccount(id, session.username);
    return json({ ...account, openVisitId: patient.openVisitId });
  } catch {
    return json({ message: "تعذّر التحقق من بيانات المريض." }, 500);
  }
}

