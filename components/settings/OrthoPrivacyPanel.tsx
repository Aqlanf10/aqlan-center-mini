"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Clock,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
} from "lucide-react";
import type { Language, OrthoPermissionAuditEntry, UserRole } from "@/lib/orthocore/types";
import {
  ORTHO_PERMISSION_CATALOG,
  ORTHO_PERMISSION_GROUPS,
  OWNER_ONLY_PERMISSIONS,
  type OrthoPermissionDelegation,
  type OrthoPermissionEffect,
  type OrthoPermissionKey,
  type OrthoPermissionRule,
  type OrthoScopeType,
  type OrthoSubjectType,
} from "@/lib/orthocore/orthoPermissions";
import { ROLE_LABELS, tr } from "@/lib/orthocore/translations";

interface OrthoPrivacyPanelProps {
  lang?: Language;
  role?: UserRole;
  onPermissionsChanged?: () => Promise<void>;
}

type PrivacySubTab = "rules" | "delegations" | "audit";

interface PrivacyAuditRow {
  id: string;
  timestamp: string;
  actor_name: string;
  actor_role: UserRole;
  action: OrthoPermissionAuditEntry["action"] | string;
  subject_type: string;
  subject_key: string;
  permission_key: string;
  scope_type: string;
  scope_value: string | null;
  reason: string;
  details: string;
}

interface StaffItem {
  id: string;
  username: string;
  full_name_ar: string;
  full_name_en: string;
  role: UserRole;
  is_owner?: boolean;
  title_ar: string;
  title_en: string;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { message?: string } & T;
  if (!res.ok) {
    throw new Error(data.message || `Request failed (${res.status})`);
  }
  return data;
}

export const OrthoPrivacyPanel: React.FC<OrthoPrivacyPanelProps> = ({
  lang = "ar",
  onPermissionsChanged,
}) => {
  const [subTab, setSubTab] = useState<PrivacySubTab>("rules");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [isOwner, setIsOwner] = useState(false);
  const [rules, setRules] = useState<OrthoPermissionRule[]>([]);
  const [delegations, setDelegations] = useState<OrthoPermissionDelegation[]>([]);
  const [auditLogs, setAuditLogs] = useState<PrivacyAuditRow[]>([]);
  const [staff, setStaff] = useState<StaffItem[]>([]);

  const [subjectType, setSubjectType] = useState<OrthoSubjectType>("role");
  const [subjectKey, setSubjectKey] = useState<string>("doctor");
  const [permissionKey, setPermissionKey] = useState<OrthoPermissionKey>("ortho.report.export");
  const [effect, setEffect] = useState<OrthoPermissionEffect>("deny");
  const [scopeType, setScopeType] = useState<OrthoScopeType>("global");
  const [scopeValue, setScopeValue] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [reason, setReason] = useState("");

  const [delegateUserId, setDelegateUserId] = useState("");
  const [delegatePerms, setDelegatePerms] = useState<OrthoPermissionKey[]>([
    "ortho.report.export",
    "ortho.report.print",
    "ortho.photo.download",
  ]);
  const [delegateBranches, setDelegateBranches] = useState("main");
  const [delegateDoctors, setDelegateDoctors] = useState("");
  const [delegateCases, setDelegateCases] = useState("");
  const [delegateExpiresAt, setDelegateExpiresAt] = useState("");
  const [delegateReason, setDelegateReason] = useState("");
  const [nowMs, setNowMs] = useState(0);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchJson<{
        isOwner?: boolean;
        actorIsOwner?: boolean;
        rules: OrthoPermissionRule[];
        delegations: OrthoPermissionDelegation[];
        auditLogs: PrivacyAuditRow[];
        staff: StaffItem[];
      }>("/api/settings/ortho-privacy");
      setNowMs(Date.now());
      setIsOwner(Boolean(res.actorIsOwner ?? res.isOwner));
      setRules(res.rules ?? []);
      setDelegations(res.delegations ?? []);
      setAuditLogs(res.auditLogs ?? []);
      setStaff(res.staff ?? []);
      setDelegateUserId((prev) => {
        if (prev) return prev;
        const eligible = (res.staff ?? []).find((s) => !s.is_owner);
        return eligible ? eligible.id : "";
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr(lang, "تعذر تحميل إعدادات الصلاحيات", "Failed to load permissions"),
      );
    } finally {
      setLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await fetchJson("/api/settings/ortho-privacy/rules", {
        method: "POST",
        body: JSON.stringify({
          subjectType,
          subjectKey,
          permissionKey,
          effect,
          scopeType,
          scopeValue: scopeType === "global" ? null : scopeValue.trim() || null,
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
          reason: reason.trim(),
        }),
      });
      setReason("");
      setExpiresAt("");
      setNotice(
        tr(lang, "تم تطبيق قاعدة الصلاحية وتسجيلها في سجل التدقيق.", "Permission rule saved and recorded in audit log."),
      );
      await loadConfig();
      if (onPermissionsChanged) await onPermissionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save rule");
    }
  };

  const handleRevokeRule = async (ruleId: string) => {
    setError("");
    setNotice("");
    try {
      await fetchJson(`/api/settings/ortho-privacy/rules/${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
        body: JSON.stringify({
          reason: tr(lang, "إلغاء القاعدة من لوحة الخصوصية", "Revoked from privacy panel"),
        }),
      });
      setNotice(tr(lang, "تم سحب القاعدة فورًا وتحديث السجل.", "Rule revoked immediately."));
      await loadConfig();
      if (onPermissionsChanged) await onPermissionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke rule");
    }
  };

  const handlePreset = async (
    preset: "blind_photo_assistant" | "hide_ortho_module" | "standard_doctor" | "reset_subject",
  ) => {
    setError("");
    setNotice("");
    try {
      await fetchJson("/api/settings/ortho-privacy/presets", {
        method: "POST",
        body: JSON.stringify({
          subjectType,
          subjectKey,
          preset,
          reason: tr(lang, `تطبيق قالب الخصوصية (${preset})`, `Applied privacy preset (${preset})`),
        }),
      });
      setNotice(tr(lang, "تم تطبيق القالب السريع بنجاح على الطرف المحدد.", "Quick preset applied successfully."));
      await loadConfig();
      if (onPermissionsChanged) await onPermissionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preset failed");
    }
  };

  const handleCreateDelegation = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setNotice("");
    try {
      await fetchJson("/api/settings/ortho-privacy/delegations", {
        method: "POST",
        body: JSON.stringify({
          delegateUserId,
          allowedPermissionKeys: delegatePerms,
          allowedBranches: delegateBranches
            .split(",")
            .map((b) => b.trim())
            .filter(Boolean),
          allowedDoctors: delegateDoctors
            .split(",")
            .map((d) => d.trim())
            .filter(Boolean),
          allowedCases: delegateCases
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean),
          expiresAt: delegateExpiresAt ? new Date(delegateExpiresAt).toISOString() : null,
          reason: delegateReason.trim() || tr(lang, "تفويض إداري مقيد من المالك", "Bounded delegation from owner"),
        }),
      });
      setDelegateReason("");
      setDelegateExpiresAt("");
      setNotice(tr(lang, "تم منح التفويض المقيد وتسجيله.", "Delegation created and logged."));
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delegation failed");
    }
  };

  const handleRevokeDelegation = async (id: string) => {
    setError("");
    setNotice("");
    try {
      await fetchJson(`/api/settings/ortho-privacy/delegations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      setNotice(tr(lang, "تم إلغاء التفويض بنجاح.", "Delegation revoked."));
      await loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Revoke delegation failed");
    }
  };

  const targetableStaff = staff.filter((s) => !s.is_owner);
  const activeRules = rules.filter((r) => !r.revokedAt && (!r.expiresAt || Date.parse(r.expiresAt) > nowMs));
  const inactiveRules = rules.filter(
    (r) => Boolean(r.revokedAt) || (r.expiresAt && Date.parse(r.expiresAt) <= nowMs),
  );

  const getPermLabel = (key: string) => {
    const found = ORTHO_PERMISSION_CATALOG.find((c) => c.key === key);
    if (!found) return key;
    return lang === "ar" ? found.labelAr : found.labelEn;
  };

  const getSubjectDisplay = (sType: string, sKey: string) => {
    if (sType === "role") {
      if (sKey === "admin") return lang === "ar" ? "دور: مدير العيادة (Manager)" : "Role: Clinic Manager";
      const r = sKey as UserRole;
      return ROLE_LABELS[r]
        ? lang === "ar"
          ? `دور: ${ROLE_LABELS[r].ar}`
          : `Role: ${ROLE_LABELS[r].en}`
        : sKey;
    }
    const found = staff.find((u) => u.id === sKey || u.username === sKey);
    return found
      ? lang === "ar"
        ? `${found.full_name_ar} (${found.title_ar})`
        : `${found.full_name_en} (${found.title_en})`
      : sKey;
  };

  const scopePlaceholder = () => {
    switch (scopeType) {
      case "branch":
        return "main";
      case "doctor":
        return "د. عقلان";
      case "patient":
        return "14";
      case "case":
        return "ORT-7001-14";
      case "section":
        return "diagnosis | treatment_plan | medical_history | measurements | finance";
      case "tab":
        return "overview | questionnaire | exam | media | analysis | diagnosis | plan | sessions | retention | reports";
      case "field":
        return "diagnosis | treatment_plan | medical_history | measurements_ceph | media | finance";
      case "operation":
        return "read | create | edit | approve | download_media | export_report";
      default:
        return "";
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-amber-700">
            <Lock className="h-3.5 w-3.5" />
            <span>
              {tr(
                lang,
                "الإعدادات ← الخصوصية والصلاحيات ← وحدة التقويم",
                "Settings → Privacy & Permissions → Orthodontics Module",
              )}
            </span>
          </div>
          <h3 className="text-base font-bold text-slate-900">
            {tr(
              lang,
              "مصفوفة الخصوصية والصلاحيات التفصيلية لوحدة تقويم الأسنان (تضييق فقط)",
              "Orthodontics Granular Privacy & RBAC Matrix (Narrowing-Only)",
            )}
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            {tr(
              lang,
              "القواعد تضيّق الصلاحيات فقط فوق حدود الأدوار السريرية في النظام، والمالك الموثّق مستقل عن المدير العام.",
              "Rules strictly narrow permissions within Mini's clinical role boundaries; verified Owner authority is independent from Manager accounts.",
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`rounded-md border px-2.5 py-1 text-[11px] font-bold ${
              isOwner
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {isOwner
              ? tr(lang, "المالك الموثّق (Verified Owner)", "Verified Owner")
              : tr(lang, "مفوّض مقيد النطاق (Bounded Delegate)", "Bounded Delegate")}
          </span>
          <button
            type="button"
            onClick={() => void loadConfig()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{tr(lang, "تحديث", "Refresh")}</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSubTab("rules")}
          className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
            subTab === "rules" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          {tr(lang, `قواعد الصلاحيات (${activeRules.length} نشطة)`, `Permission Rules (${activeRules.length} active)`)}
        </button>
        <button
          type="button"
          onClick={() => setSubTab("delegations")}
          className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
            subTab === "delegations" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          {tr(
            lang,
            `تفويضات المالك (${delegations.filter((d) => !d.revokedAt).length})`,
            `Owner Delegations (${delegations.filter((d) => !d.revokedAt).length})`,
          )}
        </button>
        <button
          type="button"
          onClick={() => setSubTab("audit")}
          className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
            subTab === "audit" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          {tr(lang, `سجل تدقيق الخصوصية (${auditLogs.length})`, `Immutable Privacy Audit (${auditLogs.length})`)}
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-xs text-slate-500">
          {tr(lang, "جاري تحميل مصفوفة الخصوصية...", "Loading privacy matrix...")}
        </div>
      ) : subTab === "rules" ? (
        <div className="space-y-5">
          {isOwner && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-900">
                  {tr(lang, "قوالب سريعة من المالك للطرف المحدد أدناه:", "Owner Quick Presets for Selected Target:")}
                </div>
                <span className="font-mono text-[11px] text-slate-600">
                  {getSubjectDisplay(subjectType, subjectKey)}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handlePreset("blind_photo_assistant")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>{tr(lang, "تقييد قراءة السجلات التاريخية", "Restrict Historical Read")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePreset("hide_ortho_module")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
                >
                  <UserX className="h-3.5 w-3.5" />
                  <span>{tr(lang, "إخفاء وحدة التقويم بالكامل", "Hide Entire Ortho Module")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePreset("standard_doctor")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>{tr(lang, "طبيب تقويم سريري قياسي", "Standard Clinical Orthodontist")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePreset("reset_subject")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <span>{tr(lang, "إلغاء جميع القواعد الخاصة وإعادة الضبط", "Clear Custom Rules & Reset")}</span>
                </button>
              </div>
            </div>
          )}

          <form onSubmit={handleAddRule} className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <Plus className="h-4 w-4 text-amber-600" />
              <span>
                {tr(
                  lang,
                  "إضافة قاعدة منع صريح أو سماح ضمن السقف (9 نطاقات: عام/فرع/طبيب/مريض/حالة/قسم/تبويب/حقل/عملية)",
                  "Add Granular Explicit Deny / Bounded Allow Rule (9 Scopes)",
                )}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "نوع المستهدف", "Target Type")}
                </label>
                <select
                  value={subjectType}
                  onChange={(e) => {
                    const next = e.target.value as OrthoSubjectType;
                    setSubjectType(next);
                    setSubjectKey(next === "role" ? "doctor" : targetableStaff[0]?.id || "");
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="role">{tr(lang, "دور وظيفي (Role)", "Job Role")}</option>
                  <option value="user">{tr(lang, "موظف محدد (User)", "Specific Staff Member")}</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "الدور أو الموظف", "Role / Staff")}
                </label>
                {subjectType === "role" ? (
                  <select
                    value={subjectKey}
                    onChange={(e) => setSubjectKey(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  >
                    {isOwner && (
                      <option value="admin">
                        {tr(lang, "مدير العيادة غير المالك (admin manager)", "Clinic Manager (Non-Owner Admin)")}
                      </option>
                    )}
                    <option value="doctor">{tr(lang, "طبيب تقويم (doctor)", "Doctor")}</option>
                  </select>
                ) : (
                  <select
                    value={subjectKey}
                    onChange={(e) => setSubjectKey(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  >
                    {targetableStaff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {lang === "ar" ? `${s.full_name_ar} (${s.title_ar})` : `${s.full_name_en} (${s.title_en})`}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "نوع القرار", "Effect")}
                </label>
                <select
                  value={effect}
                  onChange={(e) => setEffect(e.target.value as OrthoPermissionEffect)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                >
                  <option value="deny">{tr(lang, "منع صريح (Explicit Deny)", "Explicit Deny")}</option>
                  <option value="allow">{tr(lang, "سماح ضمن السقف (Allow)", "Bounded Allow")}</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "نطاق التطبيق (9 مستويات)", "Scope (9 Levels)")}
                </label>
                <select
                  value={scopeType}
                  onChange={(e) => setScopeType(e.target.value as OrthoScopeType)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="global">{tr(lang, "عام (Global)", "Global")}</option>
                  <option value="branch">{tr(lang, "فرع محدد (Branch)", "Branch")}</option>
                  <option value="doctor">{tr(lang, "طبيب محدد (Doctor)", "Doctor")}</option>
                  <option value="patient">{tr(lang, "مريض محدد (Patient)", "Patient")}</option>
                  <option value="case">{tr(lang, "حالة محددة (Case)", "Case")}</option>
                  <option value="section">{tr(lang, "قسم سريري (Section)", "Section")}</option>
                  <option value="tab">{tr(lang, "تبويب محدد (Tab)", "Tab")}</option>
                  <option value="field">{tr(lang, "حقل بيانات (Field)", "Field")}</option>
                  <option value="operation">{tr(lang, "عملية محددة (Operation)", "Operation")}</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="md:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "الصلاحية التفصيلية", "Granular Permission")}
                </label>
                <select
                  value={permissionKey}
                  onChange={(e) => setPermissionKey(e.target.value as OrthoPermissionKey)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                >
                  {ORTHO_PERMISSION_GROUPS.map((g) => (
                    <optgroup key={g.id} label={lang === "ar" ? g.labelAr : g.labelEn}>
                      {ORTHO_PERMISSION_CATALOG.filter((c) => c.group === g.id).map((c) => (
                        <option key={c.key} value={c.key} disabled={!isOwner && OWNER_ONLY_PERMISSIONS.has(c.key)}>
                          {lang === "ar" ? c.labelAr : c.labelEn}
                          {OWNER_ONLY_PERMISSIONS.has(c.key) ? (lang === "ar" ? " [حصري للمالك]" : " [Owner Only]") : ""}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              {scopeType !== "global" ? (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "قيمة النطاق", "Scope Value")}
                  </label>
                  <input
                    type="text"
                    required
                    value={scopeValue}
                    onChange={(e) => setScopeValue(e.target.value)}
                    placeholder={scopePlaceholder()}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                  />
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "تاريخ انتهاء مؤقت (اختياري)", "Temporary Expiry (Optional)")}
                  </label>
                  <input
                    type="datetime-local"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-4">
              <div className="md:col-span-3">
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "سبب القاعدة (إلزامي لسجل التدقيق)", "Reason (Mandatory for Audit Log)")}
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={tr(lang, "سبب تقييد أو ضبط الصلاحية...", "Reason for rule...")}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {tr(lang, "حفظ القاعدة وتطبيقها فورًا", "Apply Rule Now")}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            <h4 className="text-xs font-bold text-slate-800">
              {tr(lang, `القواعد النشطة حاليًا (${activeRules.length})`, `Active Rules (${activeRules.length})`)}
            </h4>
            {activeRules.length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                {tr(
                  lang,
                  "لا توجد قواعد تقييد مخصصة بعد — تُطبّق حدود الصلاحيات الأساسية للنظام.",
                  "No custom rules yet — baseline clinical ceilings apply.",
                )}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-start">{tr(lang, "المستهدف", "Target")}</th>
                      <th className="px-3 py-2 text-start">{tr(lang, "الصلاحية", "Permission")}</th>
                      <th className="px-3 py-2 text-start">{tr(lang, "القرار", "Effect")}</th>
                      <th className="px-3 py-2 text-start">{tr(lang, "النطاق والانتهاء", "Scope & Expiry")}</th>
                      <th className="px-3 py-2 text-start">{tr(lang, "المصدر والسبب", "Source & Reason")}</th>
                      <th className="px-3 py-2 text-end">{tr(lang, "سحب", "Revoke")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRules.map((r) => {
                      const lockedByOwner = !isOwner && r.grantedByIsOwner === true;
                      return (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap px-3 py-2 font-medium text-slate-900">
                            {getSubjectDisplay(r.subjectType, r.subjectKey)}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-slate-900">{getPermLabel(r.permissionKey)}</div>
                            <div className="font-mono text-[10px] text-slate-500">{r.permissionKey}</div>
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${
                                r.effect === "deny"
                                  ? "border-red-200 bg-red-100 text-red-800"
                                  : "border-emerald-200 bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {r.effect === "deny" ? tr(lang, "منع صريح", "DENY") : tr(lang, "سماح", "ALLOW")}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            <span className="font-mono">
                              {r.scopeType}
                              {r.scopeValue ? `: ${r.scopeValue}` : ""}
                            </span>
                            {r.expiresAt && (
                              <div className="ms-1 inline-flex items-center gap-1 text-[10px] text-amber-700">
                                <Clock className="h-3 w-3" />
                                {r.expiresAt.slice(0, 16).replace("T", " ")}
                              </div>
                            )}
                          </td>
                          <td className="max-w-xs truncate px-3 py-2 text-slate-600" title={r.reason}>
                            <div>{r.reason}</div>
                            {r.grantedByIsOwner === true && (
                              <span className="text-[10px] font-semibold text-emerald-700">
                                {tr(lang, "قاعدة سيادية من المالك", "Owner Rule")}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-end">
                            {lockedByOwner ? (
                              <span className="text-[10px] font-semibold text-slate-400">
                                {tr(lang, "محمية للمالك", "Owner Locked")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleRevokeRule(r.id)}
                                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>{tr(lang, "سحب", "Revoke")}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {inactiveRules.length > 0 && (
              <p className="text-[11px] text-slate-500">
                {tr(
                  lang,
                  `توجد ${inactiveRules.length} قاعدة منتهية أو مسحوبة محفوظة في الأرشيف.`,
                  `${inactiveRules.length} revoked/expired rule(s) archived.`,
                )}
              </p>
            )}
          </div>
        </div>
      ) : subTab === "delegations" ? (
        <div className="space-y-4">
          {isOwner ? (
            <form onSubmit={handleCreateDelegation} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                <KeyRound className="h-4 w-4 text-amber-600" />
                <span>
                  {tr(
                    lang,
                    "منح تفويض إداري مقيد (حصري بالمالك الموثّق فقط)",
                    "Grant Bounded Delegation (Verified Owner Only)",
                  )}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "المفوَّض", "Delegate Staff")}
                  </label>
                  <select
                    value={delegateUserId}
                    onChange={(e) => setDelegateUserId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  >
                    {targetableStaff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {lang === "ar" ? `${s.full_name_ar} (${s.title_ar})` : `${s.full_name_en} (${s.title_en})`}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "الفروع المسموحة (مفصولة بفاصلة)", "Allowed Branches")}
                  </label>
                  <input
                    type="text"
                    value={delegateBranches}
                    onChange={(e) => setDelegateBranches(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "تاريخ انتهاء التفويض", "Expiry")}
                  </label>
                  <input
                    type="datetime-local"
                    value={delegateExpiresAt}
                    onChange={(e) => setDelegateExpiresAt(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "الأطباء المسموحون (اختياري)", "Allowed Doctors (Optional)")}
                  </label>
                  <input
                    type="text"
                    value={delegateDoctors}
                    onChange={(e) => setDelegateDoctors(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    {tr(lang, "أرقام الحالات المسموحة (اختياري)", "Allowed Cases (Optional)")}
                  </label>
                  <input
                    type="text"
                    value={delegateCases}
                    onChange={(e) => setDelegateCases(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  {tr(lang, "الصلاحيات القابلة للتفويض:", "Delegatable Permissions:")}
                </label>
                <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 sm:grid-cols-2 lg:grid-cols-3">
                  {ORTHO_PERMISSION_CATALOG.filter((c) => !OWNER_ONLY_PERMISSIONS.has(c.key)).map((c) => {
                    const checked = delegatePerms.includes(c.key);
                    return (
                      <label key={c.key} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-700">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setDelegatePerms((prev) =>
                              e.target.checked ? [...prev, c.key] : prev.filter((k) => k !== c.key),
                            )
                          }
                        />
                        <span className="truncate">{lang === "ar" ? c.labelAr : c.labelEn}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  required
                  minLength={3}
                  value={delegateReason}
                  onChange={(e) => setDelegateReason(e.target.value)}
                  placeholder={tr(lang, "سبب التفويض...", "Reason for delegation...")}
                  className="min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  {tr(lang, "منح التفويض", "Grant Delegation")}
                </button>
              </div>
            </form>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              {tr(
                lang,
                "إنشاء وإلغاء التفويضات محصور بحساب المالك الموثّق فقط.",
                "Creating and revoking delegations is restricted to the Verified Owner account.",
              )}
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-start">{tr(lang, "المفوَّض", "Delegate")}</th>
                  <th className="px-3 py-2 text-start">{tr(lang, "الصلاحيات", "Permissions")}</th>
                  <th className="px-3 py-2 text-start">{tr(lang, "النطاق", "Scope")}</th>
                  <th className="px-3 py-2 text-start">{tr(lang, "السبب", "Reason")}</th>
                  <th className="px-3 py-2 text-end">{tr(lang, "إلغاء", "Revoke")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {delegations.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      {tr(lang, "لا توجد تفويضات نشطة حاليًا.", "No active delegations.")}
                    </td>
                  </tr>
                ) : (
                  delegations.map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-2 font-medium text-slate-900">
                        {getSubjectDisplay("user", d.delegateUserId)}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                        {d.allowedPermissionKeys.join(", ")}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-600">
                        {[
                          d.allowedBranches.length ? `branches=${d.allowedBranches.join(",")}` : "",
                          d.allowedDoctors?.length ? `doctors=${d.allowedDoctors.join(",")}` : "",
                          d.allowedCases?.length ? `cases=${d.allowedCases.join(",")}` : "",
                        ]
                          .filter(Boolean)
                          .join(" | ") || tr(lang, "عام ضمن المفاتيح", "All within keys")}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{d.reason}</td>
                      <td className="px-3 py-2 text-end">
                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeDelegation(d.id)}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{tr(lang, "سحب", "Revoke")}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-start">{tr(lang, "الوقت", "Time")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "الفاعل", "Actor")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "الإجراء", "Action")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "الصلاحية / النطاق", "Permission / Scope")}</th>
                <th className="px-3 py-2 text-start">{tr(lang, "التفاصيل", "Details")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                    {tr(lang, "لا توجد قيود في سجل تدقيق الخصوصية بعد.", "No privacy audit entries yet.")}
                  </td>
                </tr>
              ) : (
                auditLogs.map((a) => (
                  <tr key={a.id}>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-500">
                      {a.timestamp.slice(0, 19).replace("T", " ")}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-900">
                      {a.actor_name} ({a.actor_role})
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] font-semibold text-slate-700">{a.action}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                      {a.permission_key || "—"} ({a.scope_type}
                      {a.scope_value ? `:${a.scope_value}` : ""})
                    </td>
                    <td className="px-3 py-2 text-slate-600">{a.details || a.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
