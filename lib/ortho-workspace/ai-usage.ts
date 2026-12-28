import crypto from "node:crypto";
import * as dbMod from "../db";
import type { SqlQueryable } from "../ortho-adjustment-photos-db";
import { ensureOrthoWorkspaceSchema } from "./helpers";

export async function countActorAiUsageWindow(
  actorUsername: string,
  windowMinutes = 60,
  client?: SqlQueryable,
): Promise<{ requestCount: number; totalTokens: number }> {
  if (!client) await ensureOrthoWorkspaceSchema();
  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await pool.query<{ req_count: string | number; token_sum: string | number }>(
    `SELECT COUNT(*)::int AS req_count,
            COALESCE(SUM(COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0) + COALESCE(estimated_tokens, 0)), 0)::int AS token_sum
     FROM ortho_ai_usage_logs
     WHERE LOWER(actor_username) = LOWER($1)
       AND timestamp >= NOW() - ($2::int * INTERVAL '1 minute')`,
    [actorUsername, Math.max(1, Math.round(windowMinutes))],
  );
  return {
    requestCount: Number(rows[0]?.req_count ?? 0),
    totalTokens: Number(rows[0]?.token_sum ?? 0),
  };
}

/**
 * Strictly local-only AI usage logging (0168 CHECK constraints enforce
 * `mode = 'local_deterministic'` and `provider_id = 'local'`).
 */
export async function logAqlanAiUsage(
  entry: {
    actorUsername: string;
    actorRole: string;
    mode?: "local_deterministic";
    action: string;
    modelName?: string;
    patientId?: number | null;
    caseId?: number | null;
    phiBlocked?: boolean;
    promptTokens?: number;
    completionTokens?: number;
    estimatedTokens?: number;
    status?: string;
    summary?: string;
  },
  client?: SqlQueryable,
): Promise<string> {
  if (!client) await ensureOrthoWorkspaceSchema();
  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const id = `ai-${crypto.randomUUID()}`;
  const promptTokens = Math.max(0, Math.round(entry.promptTokens ?? 0));
  const completionTokens = Math.max(0, Math.round(entry.completionTokens ?? 0));
  const totalTokens = Math.max(0, Math.round(entry.estimatedTokens ?? promptTokens + completionTokens));

  await pool.query(
    `INSERT INTO ortho_ai_usage_logs
       (id, actor_username, actor_role, mode, action, provider_id, model_name, patient_id, case_id,
        phi_blocked, prompt_tokens, completion_tokens, estimated_tokens, billed_cost_usd, estimated_cost_usd, status, summary)
     VALUES ($1,$2,$3,'local_deterministic',$4,'local',$5,$6,$7,$8,$9,$10,$11,NULL,0,$12,$13)`,
    [
      id,
      entry.actorUsername,
      entry.actorRole,
      entry.action,
      entry.modelName || "local-rules-v1",
      entry.patientId ?? null,
      entry.caseId ?? null,
      Boolean(entry.phiBlocked),
      promptTokens,
      completionTokens,
      totalTokens,
      entry.status ?? "ok",
      entry.summary ?? "",
    ],
  );
  return id;
}

export async function listAqlanAiUsageLogs(limit = 50, client?: SqlQueryable) {
  if (!client) await ensureOrthoWorkspaceSchema();
  const pool = (client ?? dbMod.getPool()) as SqlQueryable;
  const { rows } = await pool.query<{
    id: string;
    timestamp: string | Date;
    actor_username: string;
    actor_role: string;
    mode: "local_deterministic";
    action: string;
    provider_id: string;
    model_name: string;
    patient_id: number | null;
    case_id: number | null;
    phi_blocked: boolean;
    prompt_tokens: number;
    completion_tokens: number;
    estimated_tokens: number;
    billed_cost_usd: string | number | null;
    estimated_cost_usd: string | number;
    status: string;
    summary: string;
  }>(`SELECT * FROM ortho_ai_usage_logs ORDER BY timestamp DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({
    id: r.id,
    timestamp: new Date(r.timestamp).toISOString(),
    actorId: r.actor_username,
    actorName: r.actor_username,
    actorRole: (
      r.actor_role === "admin" || r.actor_role === "doctor" || r.actor_role === "assistant"
        ? r.actor_role
        : "reception"
    ) as "admin" | "doctor" | "assistant" | "reception",
    mode: r.mode,
    action: r.action,
    model: r.model_name,
    providerId: r.provider_id,
    blockedByFirewall: Boolean(r.phi_blocked),
    promptTokens: Number(r.prompt_tokens || 0),
    completionTokens: Number(r.completion_tokens || 0),
    estimatedTokens: Number(r.estimated_tokens || 0),
    billedCostUsd: r.billed_cost_usd !== null && r.billed_cost_usd !== undefined ? Number(r.billed_cost_usd) : null,
    estimatedCostUsd: Number(r.estimated_cost_usd || 0),
    status: (
      r.status === "blocked_phi" || r.status === "blocked"
        ? "blocked"
        : r.status === "disabled"
          ? "disabled"
          : r.status === "rate_limited"
            ? "rate_limited"
            : r.status === "error"
              ? "error"
              : "ok"
    ) as "ok" | "blocked" | "disabled" | "rate_limited" | "error",
    summary: r.summary,
  }));
}
