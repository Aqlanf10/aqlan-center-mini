import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { FULL_BACKUP_NO_STORE, fullBackupDownloadDecision } from "@/lib/full-backup-grant";

export const dynamic = "force-dynamic";
export async function GET() {
  const decision = await fullBackupDownloadDecision(await requireSession());
  return NextResponse.json({ allowed: decision === 200 }, {
    status: decision === 401 || decision === 503 ? decision : 200, headers: FULL_BACKUP_NO_STORE,
  });
}
