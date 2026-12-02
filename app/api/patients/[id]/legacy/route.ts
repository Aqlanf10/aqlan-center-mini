import { historyAccessError } from "@/lib/staff-history-access";
import { NextResponse } from "next/server";
import { readHistoryArchive } from "@/lib/staff-history-reads";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * (P1-5ج) سجل النظام القديم لمريض — معالجاته ودفعاته كما كانت، للقراءة.
 * حارس الملف مع صلاحية قراءة ماله: الأرشيف يحتوي مبالغ حتى لو كان مسدّدًا بالكامل.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const id = Number((await context.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  try {
    return NextResponse.json(await readHistoryArchive(session, id), {headers: {"Cache-Control": "private, no-store"}});
  } catch (error) {
    const denied = historyAccessError(error); if (denied) return denied;
    return NextResponse.json({ message: "تعذّر تحميل سجل النظام القديم." }, { status: 500 });
  }
}
