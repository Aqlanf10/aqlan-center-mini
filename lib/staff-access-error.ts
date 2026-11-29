export class StaffAccessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const failures = {
  "session-expired": [401, "انتهت الجلسة أو تغيّر الحساب. سجّل الدخول من جديد."],
  "owner-unverified": [403, "تعذّر التحقق من حساب المالك. يلزم إكمال ربط الحساب من إعدادات الخادم."],
  forbidden: [403, "لا تملك صلاحية هذه العملية."],
  "protected-owner": [403, "حساب المالك محميّ من التعديل عبر إدارة الطاقم."],
  "self-edit": [403, "لا يمكنك تعديل صلاحيات حسابك بنفسك."],
  "delegation-bound": [403, "هذه العملية تتجاوز حدود التفويض الممنوحة لك."],
  inactive: [409, "الحساب غير نشط."],
  "role-policy-review": [
    409,
    "أعد الصلاحيات الفردية إلى القالب وأزل التفويض قبل تغيير الدور، ثم راجع صلاحيات الدور الجديد.",
  ],
  "managed-target": [409, "تُدار صلاحيات هذا الحساب من لوحة صلاحيات الموظفين."],
  "stale-revision": [409, "تغيّرت بيانات الصلاحيات. حدّث الصفحة وراجع التعديل قبل حفظه."],
  "invalid-profile": [409, "تعذّرت قراءة وثيقة الصلاحيات الحالية بأمان."],
  "missing-target": [404, "الموظف غير موجود."],
  "missing-prerequisite": [422, "راجع الصلاحيات المرتبطة وحدد المتطلبات اللازمة صراحةً."],
  "invalid-edit": [422, "طلب تعديل الصلاحيات غير صالح."],
  "no-changes": [422, "لم يتغير أي تفويض أو صلاحية."],
  "separate-connection-required": [503, "تحتاج كتابة الصلاحيات إلى اتصال PostgreSQL مستقل."],
} as const;
export function refuseStaffAccess(code: keyof typeof failures): never {
  const [status, message] = failures[code];
  throw new StaffAccessError(status, code, message);
}
