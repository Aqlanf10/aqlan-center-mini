import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { readJsonBody, bodyErrorResponse } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { NameEditRefusal, editReceptionPatientName, parseNameEdit } from "@/lib/reception-patient-name";
export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => NextResponse.json(body, {status, headers:{"Cache-Control":"private, no-store"}});
type Context = { params: Promise<{id:string}> };
async function admission(context: Context) {
  const session = await requireSession();
  if (!session || session.role !== "reception") throw new NameEditRefusal(session ? 403 : 401, "هذا الأمر للاستقبال المخوّل فقط.");
  const raw = (await context.params).id, id = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(id) || id > 2147483647) throw new NameEditRefusal(400, "رقم الملف غير صالح.");
  if (!await canAccessPatient(session,id)) throw new NameEditRefusal(404, "الملف غير متاح.");
  return {session,id};
}
function failure(error: unknown) {
  return error instanceof NameEditRefusal ? reply({message:error.message},error.status) : reply({message:"تعذّر تأكيد العملية. أعد تحميل الملف قبل المحاولة."},503);
}
export async function GET(_request: Request, context: Context) {
  try { const {session} = await admission(context);const user=await findUserByUsername(session.username);
    return reply({canEdit: user?.permissions?.canEditPatientName === true});
  } catch(error) {return failure(error);}
}
export async function PATCH(request: Request, context: Context) {
  try { const {session,id}=await admission(context);
    let raw:unknown;
    try {raw=await readJsonBody(request,FORM_BODY_LIMIT_BYTES);}catch(error){const bounded=bodyErrorResponse(error);return reply({message:"طلب غير صالح."},bounded?.status ?? 400);}
    const input=parseNameEdit(raw);if(!input)return reply({message:"يسمح هذا الأمر باسم المريض فقط."},400);
    return reply(await editReceptionPatientName(session,id,input));
  }catch(error){return failure(error);}
}
