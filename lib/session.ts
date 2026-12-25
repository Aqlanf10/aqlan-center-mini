import { cookies, headers } from "next/headers";
import { SESSION_COOKIE, readSessionToken, sessionCredentialVersion, type SessionPayload } from "./auth";
import { sessionPermissionVersion, sessionRevocationKey } from "./auth";
import { staffBearerToken } from "./sessionCookie";
import { financeAccessFor } from "./finance-permissions";
import { findUserByUsername, type DbClient } from "./db";

type CurrentSession = SessionPayload & { canCollectPayments?: boolean; canPrintOwnReceipts?: boolean };

async function currentSession(payload: SessionPayload | null, client?: DbClient): Promise<CurrentSession | null> {
  if (!payload?.credentialVersion) return null;
  const user = await findUserByUsername(payload.username, client, sessionRevocationKey(payload));
  if (payload.expiresAt <= Date.now()) return null;
  if (!user || !user.isActive || user.id !== payload.userId
    || payload.credentialVersion !== sessionCredentialVersion(user.passwordHash)) return null;
  /* (P2-1) تغيير الدور يُبطل الجلسة: الباب (proxy) يحرس الكاشير والمحاسب بالدور
     الموقَّع في التوكن، فلا يجوز أن يبقى توكنٌ بدورٍ غير دوره في القاعدة — موظفٌ
     نُقل من «استقبال» إلى «كاشير» يدخل من جديد فيحمل دوره الجديد. */
  if (payload.role !== user.role) return null;
  if ((user.role === "cashier" || user.role === "accountant")
    && payload.permissionVersion !== sessionPermissionVersion(user.role, user.permissions?.financeAccess)) return null;
  return { ...payload, role: user.role, partyId: user.partyId,
    canCollectPayments: user.role === "reception" && user.permissions?.canCollectPayments === true,
    canPrintOwnReceipts: user.role === "reception" && user.permissions?.canPrintOwnReceipts === true,
    financeAccess: user.role === "cashier" || user.role === "accountant"
      ? financeAccessFor(user.role, user.permissions?.financeAccess) : undefined };
}

/**
 * الجلسة الموثوقة — مصادقة رقمية صارمة وموقعة بتوقيع HMAC-SHA256.
 *
 * تقرأ Authorization: Bearer أولاً، وتدعم الكوكي الموقّعة كخيار بديل
 * معتمد ومتحقق منه رقمياً للتطبيقات الخارجية ومزامنة الهواتف.
 * لا يُعتمد أي تجاوز غير موقّع، ولا جلسة افتراضية.
 */
/**
 * قراءة الحمولة الموقّعة حصرًا — Bearer ثم كوكي، بتحقق HMAC كامل ولا **أي**
 * وصولٍ إلى قاعدة البيانات.
 *
 * هذه هي الطبقة التي يبني عليها المسار القرائي لنظام النسخ
 * (lib/backupReadOnly): التوقيع يمنع التزوير هنا، وتأكيد الحساب (وجود/نشاط/
 * دور/credential version) يجري بعدها بـSELECT قرائي مباشر بلا ensureSchema —
 * فلا يصل مسار النسخ أبدًا إلى أي DDL ضمني.
 */
export async function readSessionPayload(): Promise<SessionPayload | null> {
  let bearer: string | null | undefined;
  try {
    bearer = staffBearerToken((await headers()).get("authorization"));
  } catch {
    // Outside a request context, cookie access below also fails closed.
  }
  if (bearer !== undefined) {
    try { return readSessionToken(bearer ?? undefined); } catch { return null; }
  }

  try {
    const store = await cookies();
    const cookieSession = readSessionToken(store.get(SESSION_COOKIE)?.value);
    if (cookieSession) return cookieSession;
  } catch {
    // تجاهل أخطاء قراءة الكوكيز
  }

  return null;
}

export async function requireSession(client?: DbClient): Promise<CurrentSession | null> {
  const payload = await readSessionPayload();
  if (!payload?.credentialVersion) return null;
  // فشل التحقق (قاعدة ساقطة مثلًا) فشلٌ مغلق: جلسة null لا استثناء يطيح بالمسار —
  // نفس سلوك النسخة السابقة التي كانت تحيط الاستدعاء كله بالـtry.
  try {
    return await currentSession(payload, client);
  } catch {
    return null;
  }
}

/**
 * الجلسة الصارمة — مطابقة لـ requireSession بتأمين رقمي كامل.
 */
export async function requireSessionStrict(): Promise<SessionPayload | null> {
  return requireSession();
}

/** Revalidate an already authenticated server-side payload under the caller's
 * transaction. The caller must supply the admitted signed session; this does not
 * authenticate arbitrary client JSON. Reuses the canonical account/credential/
 * role/permission checks and held user SHARE lock, without rereading cookies. */
export async function revalidateSessionInTransaction(
  payload: SessionPayload, client: DbClient,
): Promise<SessionPayload | null> {
  return currentSession(payload, client);
}
