import { NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { admittedHrHistoryAuthority, hrHistoryErrorResponse } from '@/lib/hr-temporal-http';
import { readHrPolicyHistories, withHrHistoryRead } from '@/lib/hr-temporal-read';
import { requireSession } from '@/lib/session';
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from '@/lib/staff-role-permissions-server';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const session = await requireSession();
    const authority = admittedHrHistoryAuthority(request, session);
    if (session?.role === 'admin' && !(await hasLiveStaffRolePermission(session, 'canManageHrStaff'))) {
      return staffRolePermissionDenied(session.role, 'canManageHrStaff');
    }
    return NextResponse.json(await withHrHistoryRead(getPool(), authority, async client => ({ activation: 'documented_only', policies: await readHrPolicyHistories(client), warning: 'شروط موثقة وليست معادلات مالية؛ غياب السياسة أو اعتمادها يبقى غير محسوم.' })));
  } catch (error) { return hrHistoryErrorResponse(error); }
}
