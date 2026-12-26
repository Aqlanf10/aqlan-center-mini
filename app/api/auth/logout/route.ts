import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, readSessionToken } from "@/lib/auth";
import { revokeStaffSession } from "@/lib/db";
import { PORTAL_ADMIN_PREVIEW_COOKIE_NAME, staffSessionCookieSecure, staffBearerToken } from "@/lib/sessionCookie";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const cookieToken = new NextRequest(request).cookies.get(SESSION_COOKIE)?.value;
  const bearer = staffBearerToken(request.headers.get("authorization"));
  const token = bearer === undefined ? cookieToken : bearer ?? undefined;
  try {
    const payload = readSessionToken(token);
    if (payload?.credentialVersion) await revokeStaffSession(payload);
  } catch {
    // Never falsely confirm logout; browser retains its cookie and may retry.
    return NextResponse.json({ message: "تعذّر إنهاء الجلسة. أعد المحاولة." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  // An explicit bearer must not clear a different browser/preview session.
  if (bearer !== undefined && (!token || token !== cookieToken)) return response;
  const secure = staffSessionCookieSecure(request.headers.get("host"));

  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    /* (P2-FINAL-1) نفس قرار كوكي الدخول: الإنتاج Secure=true دائمًا — لا
       Host يكتبه العميل ولا ترويسة مُعاد توجيهها يستطيع إطفاءها، والتساهل
       المحلي dev/test-only فوق مضيف محلي حقيقي. */
    secure,
    sameSite: "lax",     // (P2/S4) مطابقة لسمات كوكي الدخول نفسها
    path: "/",
    maxAge: 0,
  });
  response.cookies.set(PORTAL_ADMIN_PREVIEW_COOKIE_NAME, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}
