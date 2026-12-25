import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { isAdmin } from "@/lib/roles";
import { recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { AI_CHAT_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import {
  addClinicalReferenceDocument,
  CLINICAL_DOMAIN_LABELS,
  deleteClinicalReferenceDocument,
  listAllClinicalReferences,
  searchClinicalReferenceLibrary,
  type ClinicalSpecialtyDomain,
} from "@/lib/local-llm/clinical-rag";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!["admin", "doctor", "reception"].includes(session.role)) {
    return privateJson({ message: "غير مصرح بعرض مكتبة المراجع العلمية." }, 403);
  }

  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim();
  if (query) {
    const hits = await searchClinicalReferenceLibrary(query, 5);
    return privateJson({ ok: true, query, hits });
  }

  const docs = await listAllClinicalReferences();
  return privateJson({
    ok: true,
    domains: CLINICAL_DOMAIN_LABELS,
    documents: docs.map((d) => ({
      id: d.id,
      title: d.title,
      author: d.author,
      year: d.year,
      domain: d.domain,
      sourceType: d.sourceType,
      pageCount: d.pages.length,
      addedAt: d.addedAt,
      addedBy: d.addedBy,
      builtIn: Boolean(d.builtIn),
    })),
  });
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إضافة المراجع العلمية للمكتبة المحلية محصورة بالمدير/المالك فقط." }, 403);
  }
  if (!(await hasLiveStaffRolePermission(session, "canEditOperationalSettings"))) {
    return staffRolePermissionDenied(session.role, "canEditOperationalSettings");
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, AI_CHAT_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "private, no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح." }, 400);
  }

  const src = (body ?? {}) as Record<string, unknown>;
  try {
    const doc = await addClinicalReferenceDocument({
      title: String(src.title || ""),
      author: String(src.author || ""),
      year: typeof src.year === "string" ? src.year : undefined,
      domain: String(src.domain || "orthodontics") as ClinicalSpecialtyDomain,
      sourceType: (src.sourceType as "book" | "lecture" | "article" | "guideline" | "clinic_protocol") || "book",
      rawText: typeof src.rawText === "string" ? src.rawText : undefined,
      pages: Array.isArray(src.pages) ? src.pages : undefined,
      addedBy: session.username,
    });

    await recordAudit({
      action: "ai.knowledge.add",
      entity: "ai_knowledge",
      entityId: doc.id,
      entityLabel: doc.title,
      details: { domain: doc.domain, pageCount: doc.pages.length, sourceType: doc.sourceType },
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});

    return privateJson({ ok: true, document: doc }, 201);
  } catch (err) {
    return privateJson(
      { message: err instanceof Error ? err.message : "تعذّرت إضافة المرجع العلمي." },
      400,
    );
  }
}

export async function DELETE(request: Request) {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!isAdmin(session.role)) {
    return privateJson({ message: "حذف المراجع العلمية محصور بالمدير/المالك فقط." }, 403);
  }
  if (!(await hasLiveStaffRolePermission(session, "canEditOperationalSettings"))) {
    return staffRolePermissionDenied(session.role, "canEditOperationalSettings");
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  if (!id) return privateJson({ message: "يرجى تحديد معرّف المرجع." }, 400);

  const deleted = await deleteClinicalReferenceDocument(id);
  if (!deleted) {
    return privateJson({ message: "المرجع غير موجود أو أنه مرجع تأسيسي مدمج." }, 404);
  }

  await recordAudit({
    action: "ai.knowledge.delete",
    entity: "ai_knowledge",
    entityId: id,
    entityLabel: `حذف مرجع علمي (${id})`,
    actor: session.username,
    actorRole: session.role,
  }).catch(() => {});

  return privateJson({ ok: true, deletedId: id });
}
