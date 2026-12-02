import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import type { DbClient } from "@/lib/db";
import { refuseStaffAccess } from "@/lib/staff-access-error";
import { readStaffActionOverrides } from "@/lib/staff-access-store";
import { bookingRequestAccess } from "@/lib/staff-booking-requests";

export const privateReply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function requireBookingRequestAccess(
  session: SessionPayload,
  client: DbClient,
  operation: keyof ReturnType<typeof bookingRequestAccess>,
) {
  const overrides = await readStaffActionOverrides(session, client);
  if (!overrides) refuseStaffAccess("session-expired");
  const access = bookingRequestAccess(session.role, overrides);
  if (!access[operation]) refuseStaffAccess("forbidden");
  return access;
}
