import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { getDocumentForDownload, getDocumentAppearance, saveDocumentAppearance } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { normalizePhotoAppearance, PHOTO_APPEARANCE_BODY_LIMIT } from "@/lib/document-photo-appearance";
import { canEditDocumentRaster } from "@/lib/document-presentation-copy";

export const dynamic = "force-dynamic";
type Context = {params:Promise<{id:string}>};
const json = (body: object,status=200) => NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const inaccessible = () => json({message:"لا يمكن الوصول إلى إعدادات عرض هذه الصورة."},404);

type DocumentSession = NonNullable<Awaited<ReturnType<typeof requireSession>>>;

async function authorizeAppearance() {
  const session=await requireSession();
  if (!session) return json({message:"انتهت الجلسة. سجّل الدخول من جديد."},401);
  if (session.role!=="admin" && session.role!=="doctor") {
    return json({message:"غير مصرّح لك بالوصول إلى إعدادات عرض الصور."},403);
  }
  return session;
}

async function target(session: DocumentSession,context: Context,writing:boolean) {
  const id=Number((await context.params).id);
  if (!Number.isSafeInteger(id) || id<=0 || id>2147483647) return null;
  const found=await getDocumentForDownload(id);
  if (!found || !canEditDocumentRaster(found.document)) return null;
  const {patientId}=found.document;
  if (!(await canAccessPatient(session,patientId,"canViewXrays")) ||
      (writing && !(await canAccessPatient(session,patientId,"canUploadXrays")))) return null;
  return {id,patientId,session};
}

export async function GET(_request:Request,context:Context) {
  try {
    const session=await authorizeAppearance();
    if (session instanceof NextResponse) return session;
    const source=await target(session,context,false);
    if (!source) return inaccessible();
    const state=await getDocumentAppearance(source.id,source.patientId);
    return state?json(state):inaccessible();
  } catch {
    return json({message:"تعذّر قراءة مظهر الصورة."},500);
  }
}

export async function PUT(request:Request,context:Context) {
  try {
    const session=await authorizeAppearance();
    if (session instanceof NextResponse) return session;
    const source=await target(session,context,true);
    if (!source) return inaccessible();
    let body:unknown;
    try { body=await readJsonBody(request,PHOTO_APPEARANCE_BODY_LIMIT); }
    catch(error){
      const bounded=bodyErrorResponse(error);
      if (bounded) {
        bounded.headers.set("Cache-Control","private, no-store");
        return bounded;
      }
      return json({message:"الإعدادات غير صالحة."},400);
    }
    if (!body || typeof body!=="object" || Array.isArray(body)) return json({message:"الإعدادات غير صالحة."},400);
    const input=body as Record<string,unknown>;
    const revision=input.expectedRevision;
    if (typeof revision!=="number" || !Number.isSafeInteger(revision) || revision<0 || revision>=Number.MAX_SAFE_INTEGER)
      return json({message:"إصدار الصورة غير صالح."},400);
    const state=input.state===null?null:normalizePhotoAppearance(input.state);
    if (input.state!==null && !state) return json({message:"إعدادات مظهر الصورة غير صالحة."},400);
    const result=await saveDocumentAppearance({documentId:source.id,patientId:source.patientId,
      session:source.session,expectedRevision:revision,state});
    if (result.status==="denied") return inaccessible();
    if (result.status==="conflict") return json({message:"تغير مظهر الصورة. أعد فتحها قبل الحفظ."},409);
    if (result.status==="saved") return json(result.result);
    return inaccessible();
  } catch {
    return json({message:"تعذّر تأكيد الحفظ. أعد فتح الصورة للتأكد قبل المحاولة."},500);
  }
}
