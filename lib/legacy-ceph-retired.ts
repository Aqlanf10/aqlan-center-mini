import { NextResponse } from "next/server";

/** The legacy Ceph route is an archive, not a second clinical editing path.
 * Do not delete historical records or recalculate approved measurements here.
 */
export function legacyCephRetired() {
  return NextResponse.json(
    { code: "legacy_ceph_retired", message: "مسار السيفالو القديم للعرض والطباعة فقط. افتح استديو التقويم الموحّد من ملف المريض لإجراء تحليل جديد." },
    { status: 410, headers: { "Cache-Control": "private, no-store" } },
  );
}
