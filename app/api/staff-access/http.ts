import { NextResponse } from "next/server";
import { StaffAccessError } from "@/lib/staff-access-error";
import { bodyErrorResponse } from "@/lib/http-body";

export function staffJson(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
export function staffError(error: unknown) {
  if (error instanceof StaffAccessError) return staffJson({ code: error.code, message: error.message }, error.status);
  return bodyErrorResponse(error) ?? staffJson({ code: "unavailable", message: "تعذّر الوصول إلى بيانات الصلاحيات." }, 503);
}
