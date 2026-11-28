import "server-only";
import { NextResponse } from "next/server";
import { ensureSchema, getPool, type DbClient } from "./db";
import { revalidateSessionInTransaction } from "./session";
import type { SessionPayload } from "./auth";
import { isAdmin } from "./roles";
import { withTransaction } from "./transactions";

type Actor = { role: string; username: string };
type Result = { body: unknown; status?: number };
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function withMaterialRateSettingsAuthority(
  readSession: () => Promise<SessionPayload | null>,
  work: (db: DbClient, actor: Actor) => Promise<Result>,
) {
  const actor = await readSession();
  if (!actor) return reply({ message: "سجّل الدخول من جديد." }, 401);
  if (!isAdmin(actor.role)) return reply({ message: "نسب إهلاك المواد للمدير وحده." }, 403);
  try {
    await ensureSchema();
    const result = await withTransaction(getPool(), async client => {
      const current = await revalidateSessionInTransaction(actor, client);
      if (!current) return { body: { message: "سجّل الدخول من جديد." }, status: 401 };
      if (!isAdmin(current.role)) return { body: { message: "نسب إهلاك المواد للمدير وحده." }, status: 403 };
      return work(client, current);
    });
    return reply(result.body, result.status);
  } catch {
    return reply({ message: "تعذّر حفظ أو قراءة نسب إهلاك الخدمات." }, 500);
  }
}
