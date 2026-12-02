import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createParty, listParties, recordAudit } from "@/lib/db";
import { PARTY_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { isPartyKind } from "@/lib/expenses";
import { labCatalogManageVisible, labDirectoryVisible, labOperationsRole } from "@/lib/staff-access-lab";
import { authorizeLabPartyWrite, LabPartyWriteDenied, labAccessDenied, labDirectoryProjection, labPartyRow, privateLabJson } from "@/lib/lab-directory-access";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const kind = new URL(request.url).searchParams.get("kind");
  const hideLabs = labOperationsRole(session.role) && !labDirectoryVisible(session);
  if (hideLabs && kind === "lab") return labAccessDenied();
  try {
    const all = await listParties(isPartyKind(kind) ? kind : undefined);
    const parties = hideLabs ? all.filter(p => p.kind !== "lab") : all;
    if (session.role === "reception") {
      return NextResponse.json(parties.map(({id, name, kind, isActive}) => ({ id, name, kind, isActive })));
    }
    const currency = parties.some(p => p.kind === "lab") && (await labDirectoryProjection(session)).currency;
    if (!isAdmin(session.role)) {
      return NextResponse.json(
        parties.map((p) => {
          if (p.kind === "lab") return labPartyRow(p, session, currency);
          if (p.kind === "doctor" && p.id !== session.partyId) {
            return { ...p, commissionPercent: 0 };
          }
          return p;
        }),
      );
    }
    return privateLabJson(parties.map(p => p.kind === "lab" ? labPartyRow(p, session, currency) : p));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الجهات." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  // نسبة العمولة تحكم ما يُصرف للأطباء شهريًا، فإنشاء الجهات وتعديلها للمدير وحده.
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إدارة الجهات للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الجهة." }, { status: 400 });
  }
  if (!isPartyKind(source.kind)) {
    return NextResponse.json({ message: "اختر نوع الجهة." }, { status: 400 });
  }

  if (source.kind === "lab" && !labCatalogManageVisible(session)) return labAccessDenied();
  const percentRaw = Number(String(source.commissionPercent ?? 0).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
  // نسبة فوق المئة أو سالبة تعني عمولة تفوق قيمة العمل نفسه — خطأ إدخال لا سياسة.
  if (!Number.isFinite(percentRaw) || percentRaw < 0 || percentRaw > 100) {
    return NextResponse.json({ message: "النسبة بين 0 و100." }, { status: 400 });
  }

  const phone = typeof source.phone === "string" && source.phone.trim()
    ? source.phone.trim().slice(0, 40) : null;
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;

  try {
    let labSession = session;
    const party = await createParty(
      { name, kind: source.kind, phone, commissionPercent: percentRaw, note },
      { actor: session.username, actorRole: session.role, reason: "إنشاء جهة" },
      source.kind === "lab" ? async client => { labSession = await authorizeLabPartyWrite(session, client); } : undefined,
    );
    // (P1-4) إنشاء الجهة نفسه يُدقَّق (سجلّ النسبة الزمني لا يغني عنه لغير الأطباء).
    await recordAudit({
      action: "party.create",
      entity: "party", entityId: party.id, entityLabel: party.name,
      details: auditSnapshot(party as unknown as Record<string, unknown>, PARTY_AUDIT_FIELDS),
      actor: session.username, actorRole: session.role,
    });
    if (party.kind === "lab") return privateLabJson(labPartyRow(party, labSession, (await labDirectoryProjection(labSession)).currency), 201);
    return NextResponse.json(party, { status: 201 });
  } catch (error) {
    if (error instanceof LabPartyWriteDenied) return labAccessDenied();
    return NextResponse.json({ message: "تعذّر حفظ الجهة." }, { status: 500 });
  }
}
