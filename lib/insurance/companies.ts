import type { AuditAction } from "../audit";
import {
  ensureSchema,
  getPool,
  insertAuditRow,
  type DbClient,
} from "../db";
import { INSURANCE_AR_ACCOUNT } from "../insurance-accounting";
import type { InsuranceCompany } from "../insurance";
import { isCurrency, type Currency } from "../money";
import {
  COMPANY_SELECT_COLS,
  InsuranceError,
  isUniqueViolation,
  mapCompany,
  runTx,
  toMinor,
  validateCoveragePercent,
  validateMaxCoverageMinor,
  validateReceivableAccount,
  validateSettlementAssetAccount,
  type CompanyRow,
} from "./shared";

// ── شركات التأمين ─────────────────────────────────────────────────────────────

export async function listInsuranceCompanies(options?: { activeOnly?: boolean }, client?: Pick<DbClient, "query">): Promise<InsuranceCompany[]> {
  if (!client) await ensureSchema();
  const activeOnly = options?.activeOnly ?? false;
  const { rows } = await (client ?? getPool()).query<CompanyRow>(
    `SELECT ${COMPANY_SELECT_COLS}
       FROM insurance_companies
      WHERE ($1::boolean = FALSE OR is_active = TRUE)
      ORDER BY is_active DESC, name ASC, id ASC`,
    [activeOnly],
  );
  return rows.map(mapCompany);
}

export async function createInsuranceCompany(input: {
  name: string;
  code?: string | null;
  phone?: string | null;
  email?: string | null;
  contactPerson?: string | null;
  defaultCurrency?: Currency;
  defaultCoveragePercent?: number;
  maxCoverageMinor?: number | null;
  receivableAccountCode?: string;
  settlementAssetAccountCode?: string;
  note?: string | null;
  createdBy: string;
  actorRole: string | null;
}, outerClient?: DbClient): Promise<InsuranceCompany> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 160) {
    throw new InsuranceError("invalid", "اسم شركة التأمين مطلوب (بين حرفين و١٦٠ حرفًا).");
  }
  const code = input.code?.trim() ? input.code.trim().toUpperCase().slice(0, 40) : null;
  const defaultCurrency: Currency = input.defaultCurrency && isCurrency(input.defaultCurrency) ? input.defaultCurrency : "YER";
  const defaultCoveragePercent = validateCoveragePercent(input.defaultCoveragePercent, 80);
  const maxCoverageMinor = validateMaxCoverageMinor(input.maxCoverageMinor, null);
  const receivableAccountCode = validateReceivableAccount(input.receivableAccountCode, INSURANCE_AR_ACCOUNT);
  const settlementAssetAccountCode = validateSettlementAssetAccount(input.settlementAssetAccountCode, "1111");
  return runTx(async (client) => {
    try {
      const { rows } = await client.query<CompanyRow>(
        `INSERT INTO insurance_companies (
           name, code, phone, email, contact_person, default_currency,
           default_coverage_percent, max_coverage_minor, receivable_account_code,
           settlement_asset_account_code, note, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING ${COMPANY_SELECT_COLS}`,
        [
          name,
          code,
          input.phone?.trim() || null,
          input.email?.trim() || null,
          input.contactPerson?.trim() || null,
          defaultCurrency,
          defaultCoveragePercent,
          maxCoverageMinor,
          receivableAccountCode,
          settlementAssetAccountCode,
          input.note?.trim() || null,
          input.createdBy,
        ],
      );
      const company = mapCompany(rows[0]);
      await insertAuditRow(client, {
        action: "insurance.company.create" as AuditAction,
        entity: "insurance_companies",
        entityId: company.id,
        entityLabel: company.name,
        details: {
          الاسم: company.name,
          الرمز: company.code,
          العملة_الافتراضية: company.defaultCurrency,
          نسبة_التغطية_المرجعية: `${company.defaultCoveragePercent}%`,
          حساب_الذمم: company.receivableAccountCode,
          حساب_الأصل_للتحصيل: company.settlementAssetAccountCode,
        },
        actor: input.createdBy,
        actorRole: input.actorRole,
      });
      return company;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new InsuranceError("conflict", "رمز شركة التأمين مستخدم بالفعل.");
      }
      throw error;
    }
  }, outerClient);
}

export async function updateInsuranceCompany(input: {
  id: number;
  name?: string;
  code?: string | null;
  phone?: string | null;
  email?: string | null;
  contactPerson?: string | null;
  defaultCurrency?: Currency;
  defaultCoveragePercent?: number;
  maxCoverageMinor?: number | null;
  receivableAccountCode?: string;
  settlementAssetAccountCode?: string;
  isActive?: boolean;
  note?: string | null;
  updatedBy: string;
  actorRole: string | null;
}, outerClient?: DbClient): Promise<InsuranceCompany> {
  if (!Number.isSafeInteger(input.id) || input.id <= 0) {
    throw new InsuranceError("invalid", "معرّف شركة التأمين غير صالح.");
  }
  return runTx(async (client) => {
    const { rows: [existing] } = await client.query<CompanyRow>(
      `SELECT ${COMPANY_SELECT_COLS}
         FROM insurance_companies WHERE id = $1 FOR UPDATE`,
      [input.id],
    );
    if (!existing) throw new InsuranceError("missing", "شركة التأمين غير موجودة.");

    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (name.length < 2 || name.length > 160) {
      throw new InsuranceError("invalid", "اسم شركة التأمين مطلوب (بين حرفين و١٦٠ حرفًا).");
    }
    const code = input.code !== undefined ? (input.code?.trim() ? input.code.trim().toUpperCase().slice(0, 40) : null) : existing.code;
    const defaultCurrency = input.defaultCurrency !== undefined
      ? (isCurrency(input.defaultCurrency) ? input.defaultCurrency : (() => { throw new InsuranceError("invalid", "عملة غير صالحة."); })())
      : existing.default_currency;
    const defaultCoveragePercent = validateCoveragePercent(input.defaultCoveragePercent, Number(existing.default_coverage_percent ?? 80));
    const maxCoverageMinor = validateMaxCoverageMinor(
      input.maxCoverageMinor,
      existing.max_coverage_minor !== null && existing.max_coverage_minor !== undefined ? toMinor(existing.max_coverage_minor) : null,
    );
    const receivableAccountCode = validateReceivableAccount(input.receivableAccountCode, existing.receivable_account_code || INSURANCE_AR_ACCOUNT);
    const settlementAssetAccountCode = validateSettlementAssetAccount(input.settlementAssetAccountCode, existing.settlement_asset_account_code || "1111");
    const isActive = input.isActive !== undefined ? Boolean(input.isActive) : existing.is_active;

    try {
      const { rows } = await client.query<CompanyRow>(
        `UPDATE insurance_companies
            SET name = $2, code = $3, phone = $4, email = $5, contact_person = $6,
                default_currency = $7, default_coverage_percent = $8, max_coverage_minor = $9,
                receivable_account_code = $10, settlement_asset_account_code = $11,
                is_active = $12, note = $13
          WHERE id = $1
          RETURNING ${COMPANY_SELECT_COLS}`,
        [
          input.id,
          name,
          code,
          input.phone !== undefined ? (input.phone?.trim() || null) : existing.phone,
          input.email !== undefined ? (input.email?.trim() || null) : existing.email,
          input.contactPerson !== undefined ? (input.contactPerson?.trim() || null) : existing.contact_person,
          defaultCurrency,
          defaultCoveragePercent,
          maxCoverageMinor,
          receivableAccountCode,
          settlementAssetAccountCode,
          isActive,
          input.note !== undefined ? (input.note?.trim() || null) : existing.note,
        ],
      );
      const company = mapCompany(rows[0]);
      await insertAuditRow(client, {
        action: "insurance.company.update" as AuditAction,
        entity: "insurance_companies",
        entityId: company.id,
        entityLabel: company.name,
        details: {
          الاسم: company.name,
          نشطة: company.isActive,
          العملة_الافتراضية: company.defaultCurrency,
          نسبة_التغطية_المرجعية: `${company.defaultCoveragePercent}%`,
          حساب_الذمم: company.receivableAccountCode,
          حساب_الأصل_للتحصيل: company.settlementAssetAccountCode,
        },
        actor: input.updatedBy,
        actorRole: input.actorRole,
      });
      return company;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new InsuranceError("conflict", "رمز شركة التأمين مستخدم بالفعل.");
      }
      throw error;
    }
  }, outerClient);
}
