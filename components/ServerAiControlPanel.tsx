"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface PrivateAiConfigDto {
  aiAssistantEnabled: boolean;
  privateAiEnabled: boolean;
  externalAiEnabled: boolean;
  externalAiFallback: boolean;
  externalPatientDataSharing: false;
  localMemoryEnabled: boolean;
  supervisedLearningEnabled: boolean;
  aiActionsEnabled: boolean;
  voiceAssistantEnabled: boolean;
  requireConfirmationForWrites: true;
  activeLocalModel: string;
  activeExternalProviderId: string | null;
  activeExternalModel: string | null;
}

interface OwnerProfileDto {
  communicationStyle: string;
  managementPreferences: string[];
  standingInstructions: string[];
}

interface OperationsPayload {
  ok: boolean;
  enabled: boolean;
  modelProfile: string;
  privateMode: boolean;
  privateConfig: PrivateAiConfigDto;
  ownerProfile: OwnerProfileDto;
  activeEngineMode: "disabled" | "generative_plus_embedded" | "embedded_autonomous";
  runtimeMode: "railway_cloud" | "local_server";
  localLlm: {
    available: boolean;
    configured: boolean;
    runtime?: string;
    model?: string;
    topology?: string;
    latencyMs: number;
    reason: string;
  };
  embeddedNlu: {
    modelName: string;
    version: string;
    trainedAt: string;
    trainSamples: number;
    numClasses: number;
    valAccuracy: number;
    testAccuracy: number;
  } | null;
  resources: {
    processRssMb: number;
    heapUsedMb: number;
    uptimeSeconds: number;
    registeredToolsCount: number;
    ragDocumentsCount: number;
    paymentToolContained: boolean;
  };
  externalProviders: Array<{
    id: string;
    name: string;
    model: string;
    models: string[];
    enabled: boolean;
    hasKey: boolean;
  }>;
  recommendedModels: Array<{
    id: string;
    family: string;
    sizeGb: number;
    minRamGb: number;
    recommendedVcpu: number;
    gpuRequired: boolean;
    railwayMonthlyEstimateUsd: string;
    arabicQuality: string;
    recommendedFor: string;
  }>;
  recentAudit: Array<{
    id: number | string;
    createdAt: string;
    actor: string;
    actorRole: string;
    action: string;
    summary: string;
  }>;
  userPermissions: Array<{
    id: number;
    username: string;
    displayName: string;
    role: string;
    isActive: boolean;
    canUseAi: boolean;
    canViewClinicFinance: boolean;
    canViewXrays: boolean;
    canViewAllPatients: boolean;
  }>;
}

interface MemoryPayload {
  memory: {
    activePatientId: number | null;
    activePatientName: string | null;
    lastTopic: string | null;
    updatedAt: string;
  };
  preferences: Array<{
    id: string;
    phrase: string;
    meaning: string;
    scope: string;
    approvedForTraining?: boolean;
  }>;
}

interface KnowledgeDocDto {
  id: string;
  title: string;
  author: string;
  year?: string;
  domain: string;
  sourceType: string;
  pageCount: number;
  builtIn: boolean;
}

const CLINICAL_DOMAINS: Array<{ id: string; label: string }> = [
  { id: "orthodontics", label: "تقويم الأسنان (Orthodontics)" },
  { id: "cephalometrics", label: "التحليل السيفالومتري (Cephalometric Analysis)" },
  { id: "growth_development", label: "النمو والتطور (Growth & Development)" },
  { id: "treatment_planning", label: "تخطيط العلاج (Treatment Planning)" },
  { id: "dental_diagnosis", label: "التشخيص السني (Dental Diagnosis)" },
  { id: "periodontics", label: "أمراض اللثة (Periodontics)" },
  { id: "endodontics", label: "علاج العصب (Endodontics)" },
  { id: "prosthodontics", label: "التركيبات السنية (Prosthodontics)" },
  { id: "oral_surgery", label: "جراحة الفم (Oral Surgery)" },
  { id: "dental_materials", label: "المواد السنية (Dental Materials)" },
  { id: "dental_pharmacology", label: "الأدوية السنية (Dental Pharmacology)" },
  { id: "scientific_research", label: "البحث العلمي (Scientific Research)" },
  { id: "evidence_based_dentistry", label: "طب الأسنان المبني على الدليل (EBD)" },
];

export function ServerAiControlPanel() {
  const [ops, setOps] = useState<OperationsPayload | null>(null);
  const [mem, setMem] = useState<MemoryPayload | null>(null);
  const [docs, setDocs] = useState<KnowledgeDocDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // إدارة التعلّم والمصطلحات
  const [phrase, setPhrase] = useState("");
  const [meaning, setMeaning] = useState("");
  const [scope, setScope] = useState<"personal" | "clinic">("clinic");

  // إدارة أسلوب المالك طويل المدى
  const [ownerStyle, setOwnerStyle] = useState("");
  const [ownerInstruction, setOwnerInstruction] = useState("");

  // إدارة مكتبة المراجع العلمية المحلية (RAG)
  const [docTitle, setDocTitle] = useState("");
  const [docAuthor, setDocAuthor] = useState("");
  const [docDomain, setDocDomain] = useState("orthodontics");
  const [docText, setDocText] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [oRes, mRes, kRes] = await Promise.all([
        fetch("/api/ai/operations", { cache: "no-store" }),
        fetch("/api/ai/memory", { cache: "no-store" }),
        fetch("/api/ai/knowledge", { cache: "no-store" }),
      ]);
      if (oRes.ok) {
        const data = (await oRes.json()) as OperationsPayload;
        setOps(data);
        setOwnerStyle(data.ownerProfile?.communicationStyle || "");
      }
      if (mRes.ok) setMem((await mRes.json()) as MemoryPayload);
      if (kRes.ok) {
        const kData = (await kRes.json()) as { documents?: KnowledgeDocDto[] };
        setDocs(kData.documents || []);
      }
    } catch {
      setBanner({ kind: "err", text: "تعذّر تحميل حالة AQLAN PRIVATE AI." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updateConfig = async (patch: Record<string, unknown>, okMessage: string) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/operations", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "تعذّر حفظ التحديث.");
      setBanner({ kind: "ok", text: okMessage });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "خطأ غير متوقع." });
    } finally {
      setBusy(false);
    }
  };

  const testPrivateConnection = async () => {
    setTestingConn(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/operations", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "فشل فحص الاتصال.");
      const p = data?.probe;
      setBanner({
        kind: p?.available ? "ok" : "err",
        text: p?.available
          ? `✅ النموذج التوليدي الخاص متصل وجاهز (${p.model || "local"} · ${p.latencyMs}ms · ${p.topology}).`
          : `ℹ️ ${p?.reason || "النموذج التوليدي غير متصل — يعمل المحرك المحلي الاحتياطي 24/7 بأمان."}`,
      });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "فشل اختبار الاتصال." });
    } finally {
      setTestingConn(false);
    }
  };

  const clearMemory = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/memory?scope=memory", { method: "DELETE" });
      if (!res.ok) throw new Error("تعذّر مسح الذاكرة.");
      setBanner({ kind: "ok", text: "تم مسح ذاكرة المحادثة الحالية بنجاح." });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "خطأ في مسح الذاكرة." });
    } finally {
      setBusy(false);
    }
  };

  const savePreference = async () => {
    if (!phrase.trim() || !meaning.trim()) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_preference", phrase, meaning, scope }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "تعذّر حفظ المصطلح.");
      setPhrase("");
      setMeaning("");
      setBanner({ kind: "ok", text: "تم حفظ المصطلح/التصحيح في الذاكرة المحلية القابلة للمراجعة." });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "فشل الحفظ." });
    } finally {
      setBusy(false);
    }
  };

  const deletePreference = async (id: string) => {
    setBusy(true);
    try {
      await fetch(`/api/ai/memory?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const exportApprovedTraining = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "export_training" }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "تعذّر التصدير.");
      setBanner({
        kind: "ok",
        text: `تم اعتماد وتصدير ${data.count ?? 0} مثالًا منزوع الهوية (PII-Scrubbed) جاهزًا للتدريب المستقبلي.`,
      });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "فشل التصدير." });
    } finally {
      setBusy(false);
    }
  };

  const saveOwnerStyleAndInstruction = async () => {
    if (!ops) return;
    const nextInstructions = ownerInstruction.trim()
      ? [...(ops.ownerProfile.standingInstructions || []), ownerInstruction.trim()]
      : ops.ownerProfile.standingInstructions || [];
    await updateConfig(
      {
        ownerProfile: {
          communicationStyle: ownerStyle,
          managementPreferences: ops.ownerProfile.managementPreferences || [],
          standingInstructions: nextInstructions,
        },
      },
      "تم حفظ أسلوب وتفضيلات المالك في الذاكرة طويلة المدى.",
    );
    setOwnerInstruction("");
  };

  const addKnowledgeReference = async () => {
    if (!docTitle.trim() || docText.trim().length < 10) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await fetch("/api/ai/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: docTitle,
          author: docAuthor || "مرجع معتمد من المالك",
          domain: docDomain,
          sourceType: "book",
          rawText: docText,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || "تعذّرت إضافة المرجع.");
      setDocTitle("");
      setDocAuthor("");
      setDocText("");
      setBanner({ kind: "ok", text: "تمت فهرسة المرجع العلمي داخل مكتبة RAG المحلية بنجاح." });
      await loadAll();
    } catch (e) {
      setBanner({ kind: "err", text: e instanceof Error ? e.message : "فشل إضافة المرجع." });
    } finally {
      setBusy(false);
    }
  };

  const deleteKnowledgeReference = async (id: string) => {
    setBusy(true);
    try {
      await fetch(`/api/ai/knowledge?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  if (loading && !ops) {
    return (
      <section className="mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <p className="text-sm text-slate-500">جاري تحميل لوحة التحكم الخادمية لـ AQLAN PRIVATE AI…</p>
      </section>
    );
  }

  if (!ops) return null;

  const cfg = ops.privateConfig;
  const activeModeBadge =
    ops.activeEngineMode === "disabled"
      ? { label: "متوقف حاليًا (على الخادم)", cls: "bg-rose-50 text-rose-800 border-rose-200" }
      : ops.activeEngineMode === "generative_plus_embedded"
        ? { label: "PRIVATE AI متصل 24/7 (توليدي + مدمج)", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" }
        : { label: "PRIVATE MODE 24/7 (المحرك المدمج الاحتياطي)", cls: "bg-sky-50 text-sky-800 border-sky-200" };

  const selectedModel = ops.recommendedModels.find((m) => m.id === cfg.activeLocalModel);

  const toggleRows: Array<{
    key: keyof PrivateAiConfigDto;
    title: string;
    subtitle: string;
    value: boolean;
    disabled?: boolean;
    badge?: string;
  }> = [
    {
      key: "aiAssistantEnabled",
      title: "1. تشغيل المساعد الذكي (Enable AI Assistant)",
      subtitle: "إيقافه يمنع الاستدلال واستدعاء أي أداة أو تأكيد على مستوى الخادم فورًا.",
      value: cfg.aiAssistantEnabled,
    },
    {
      key: "privateAiEnabled",
      title: "2. النموذج الخاص بالمركز (Enable Private Local AI)",
      subtitle: "استخدام خادم النموذج التوليدي الخاص (Qwen / Gemma / Llama) محليًا أو على سيرفر المركز.",
      value: cfg.privateAiEnabled,
      disabled: !cfg.aiAssistantEnabled,
    },
    {
      key: "externalAiEnabled",
      title: "3. المزودات الخارجية (Enable External AI Providers)",
      subtitle: "معطّل افتراضيًا (PRIVATE MODE) — يمنع جميع الاتصالات الخارجية حتى مع وجود مفاتيح API محفوظة.",
      value: cfg.externalAiEnabled,
      badge: cfg.externalAiEnabled ? "مفتوح بإذن المالك (بلا بيانات مرضى)" : "🔒 محجوب على الخادم",
    },
    {
      key: "externalAiFallback",
      title: "4. التراجع لمزود خارجي (Enable External Fallback)",
      subtitle: "يسمح بالاستعانة بمزود خارجي معزول للأسئلة العامة فقط عند تعذّر المحلي، وبلا سجل محلي أو بيانات مرضى.",
      value: cfg.externalAiFallback,
      disabled: !cfg.externalAiEnabled,
    },
    {
      key: "localMemoryEnabled",
      title: "5. الذاكرة المحلية المعزولة (Enable Conversation Memory)",
      subtitle: "تتبع سياق المحادثة والمريض النشط مع عزل كامل لكل مستخدم وجلسة ومريض.",
      value: cfg.localMemoryEnabled,
    },
    {
      key: "supervisedLearningEnabled",
      title: "6. التعلم من التصحيحات المعتمدة (Enable Supervised Learning)",
      subtitle: "حفظ مصطلحات وتصحيحات المالك والموظفين محليًا مع المراجعة وإزالة البيانات الحساسة.",
      value: cfg.supervisedLearningEnabled,
    },
    {
      key: "aiActionsEnabled",
      title: "7. التفاعل مع وظائف البرنامج (Enable AI Actions)",
      subtitle: "السماح باستدعاء الـ57 أداة ضمن الصلاحيات (وتبقى الكتابة بتأكيد صريح دائمًا).",
      value: cfg.aiActionsEnabled,
    },
    {
      key: "voiceAssistantEnabled",
      title: "8. المساعد الصوتي العربي المحلي (Enable Voice Assistant)",
      subtitle: "خيار مستقبلي للتحدث والاستماع باللغة العربية محليًا دون خدمات سحابية.",
      value: cfg.voiceAssistantEnabled,
    },
  ];

  return (
    <section
      data-testid="server-ai-control-panel"
      className="mb-8 max-w-full overflow-x-hidden rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-5"
    >
      {/* الرأس والحالة العامة */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-extrabold text-slate-900">
              AQLAN PRIVATE AI — المساعد الشخصي والسريري والتنفيذي المدمج
            </h2>
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${activeModeBadge.cls}`}>
              {activeModeBadge.label}
            </span>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                ops.privateMode
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : "bg-amber-50 text-amber-800 border-amber-200"
              }`}
            >
              {ops.privateMode ? "🔒 الوضع الخاص: لا يستخدم مزوّدًا خارجيًا" : "🌐 مزود خارجي معزول مفعّل"}
            </span>
          </div>
          <p className="mt-1 break-words text-xs text-slate-600">
            {ops.runtimeMode === "railway_cloud"
              ? "ملاحظة الاستضافة (Railway): المساعد في الوضع الخاص لا يستخدم أي مزوّد ذكاء خارجي ولا يخرج منه أي طلب خارجي حتى عند تعطل النموذج الخاص، لكن الوصول إلى برنامج Mini نفسه من أجهزة العيادة ما زال يحتاج إنترنت."
              : "بيئة التشغيل: خادم محلي — المساعد في الوضع الخاص لا يستخدم أي مزوّد ذكاء خارجي. (ملاحظة: عند استضافة Mini على Railway، يظل الوصول إلى البرنامج من أجهزة العيادة يحتاج إنترنت مع بقاء المزوّد الخارجي مقفلًا)."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={testingConn}
            onClick={() => void testPrivateConnection()}
            className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-xs font-bold text-sky-900 hover:bg-sky-100 disabled:opacity-50"
          >
            {testingConn ? "جاري فحص الاتصال…" : "اختبار الاتصال بالنموذج"}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            تحديث الحالة
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* بطاقات الموارد والأداء ومصدر الإجابة */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <div className="text-[11px] font-semibold text-slate-500">النموذج التوليدي الخاص</div>
          <div className="mt-1 text-sm font-extrabold text-slate-900">
            {ops.localLlm.available ? ops.localLlm.model || cfg.activeLocalModel : "المحرك المدمج نشط"}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {ops.localLlm.topology || "embedded"} ({ops.localLlm.latencyMs} ms)
          </div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <div className="text-[11px] font-semibold text-slate-500">النموذج المدمج (Fallback)</div>
          <div className="mt-1 text-sm font-extrabold text-slate-900">
            {ops.embeddedNlu?.modelName || "aqlan-local-nlu-v1"}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {ops.embeddedNlu ? `${ops.embeddedNlu.numClasses} فئة · ${ops.embeddedNlu.trainSamples} مثال` : "جاهز"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <div className="text-[11px] font-semibold text-slate-500">الأدوات والمراجع العلمية</div>
          <div className="mt-1 text-sm font-extrabold text-slate-900">
            {ops.resources.registeredToolsCount} أداة · {ops.resources.ragDocumentsCount} مراجع RAG
          </div>
          <div className="mt-0.5 text-[11px] text-emerald-700">
            {ops.resources.paymentToolContained ? "🔒 الدفع المالي محتوى بـ /finance" : "تحذير"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <div className="text-[11px] font-semibold text-slate-500">استهلاك ذاكرة الخادم</div>
          <div className="mt-1 text-sm font-extrabold text-slate-900">{ops.resources.processRssMb} MB RSS</div>
          <div className="mt-0.5 text-[11px] text-slate-500">Heap: {ops.resources.heapUsedMb} MB</div>
        </div>

        <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3">
          <div className="text-[11px] font-semibold text-slate-500">مصدر الإجابات والاستضافة</div>
          <div className="mt-1 text-sm font-extrabold text-slate-900">
            {ops.privateMode ? "بلا مزوّد خارجي" : "محلي + خارجي معزول"}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            {ops.runtimeMode === "railway_cloud" ? "Railway (الوصول يحتاج إنترنت)" : "خادم محلي"} ·{" "}
            {Math.floor(ops.resources.uptimeSeconds / 60)} د
          </div>
        </div>
      </div>

      {/* مفاتيح التحكم الخادمية الـ8 المستقلة */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold text-slate-900">
            مفاتيح التحكم الخادمية المستقلة (للمالك فقط — مسجّلة في سجل التدقيق)
          </h3>
          <span className="break-words text-[11px] font-semibold text-emerald-700">
            🔒 مشاركة بيانات المرضى: معطّلة · التأكيد قبل الكتابة: إلزامي
          </span>
        </div>
        <div className="grid gap-2.5 md:grid-cols-2">
          {toggleRows.map((row) => (
            <div
              key={row.key}
              className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-extrabold text-slate-900">{row.title}</span>
                  {row.badge && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                      {row.badge}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">{row.subtitle}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={row.value}
                aria-label={row.title}
                disabled={busy || row.disabled}
                onClick={() =>
                  void updateConfig(
                    { [row.key]: !row.value },
                    `تم ${!row.value ? "تفعيل" : "إيقاف"} «${row.title}» على الخادم.`,
                  )
                }
                className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-extrabold transition disabled:opacity-40 ${
                  row.value
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : "bg-slate-200 text-slate-700 hover:bg-slate-300"
                }`}
              >
                {row.value ? "مفعّل" : "معطّل"}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* 9 & 10: اختيار النموذج المحلي النشط (1.5B..14B) + اختيار المزود الخارجي عند التفعيل */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <label className="block text-xs font-extrabold text-slate-900">
            9. اختيار النموذج المحلي النشط (قابل للتبديل دون إعادة بناء البرنامج)
          </label>
          <p className="mt-0.5 text-[11px] text-slate-500">
            يدعم النماذج المفتوحة من 1.5B حتى 14B (Qwen2.5 / Qwen3 / Gemma 3 / Llama 3.1) مع المحرك المدمج الاحتياطي.
          </p>
          <select
            aria-label="اختيار النموذج"
            value={cfg.activeLocalModel}
            disabled={busy}
            onChange={(e) =>
              void updateConfig(
                { activeLocalModel: e.target.value },
                `تم تحديث النموذج المحلي النشط إلى ${e.target.value}.`,
              )
            }
            className="mt-2.5 w-full max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800"
          >
            {ops.recommendedModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} ({m.minRamGb === 0 ? "مدمج $0" : `${m.minRamGb}GB RAM${m.gpuRequired ? " · GPU موصى به" : ""}`})
              </option>
            ))}
          </select>
          {selectedModel && (
            <div className="mt-2.5 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] text-slate-600 space-y-1">
              <div>
                <strong>الجودة العربية والسريرية:</strong> {selectedModel.arabicQuality}
              </div>
              <div>
                <strong>الموارد والتكلفة التقديرية:</strong> {selectedModel.railwayMonthlyEstimateUsd}
              </div>
              <div>
                <strong>الأنسب لـ:</strong> {selectedModel.recommendedFor}
              </div>
            </div>
          )}
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <label className="block text-xs font-extrabold text-slate-900">
            10. اختيار المزود الخارجي والنموذج (OpenAI / Gemini / Claude — عند تفعيله مستقبلًا)
          </label>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {cfg.externalAiEnabled
              ? "مفعّل للأسئلة العامة فقط ومعزول تمامًا عن بيانات المرضى وقاعدة البيانات والسجل المحلي."
              : "🔒 المزودات الخارجية محفوظة أدناه لكنها محجوبة تمامًا على الخادم طالما EXTERNAL_AI_ENABLED=false."}
          </p>
          <select
            aria-label="اختيار المزود الخارجي"
            value={cfg.activeExternalProviderId || ""}
            disabled={busy || !cfg.externalAiEnabled}
            onChange={(e) =>
              void updateConfig(
                { activeExternalProviderId: e.target.value || null },
                "تم تحديث المزود الخارجي المختار.",
              )
            }
            className="mt-2.5 w-full max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 disabled:bg-slate-100 disabled:text-slate-400"
          >
            <option value="">— الترتيب التلقائي لسلسلة المزودات (Fallback Chain) —</option>
            {ops.externalProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.model}) {p.hasKey ? "✓ مفتاح محفوظ" : "— بلا مفتاح"}
              </option>
            ))}
          </select>
          <div className="mt-2.5 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] text-slate-600">
            المزودات المحفوظة حاليًا: <strong>{ops.externalProviders.length}</strong> · لا يُحذف أي مزود عند تعطيل الاتصال
            الخارجي.
          </div>
        </div>
      </div>

      {/* 11: إدارة الذاكرة + أسلوب المالك طويل المدى + التعلم المستمر */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold text-slate-900">
              11. إدارة الذاكرة السياقية وتفضيلات المالك طويلة المدى
            </h3>
            <button
              type="button"
              disabled={busy}
              onClick={() => void clearMemory()}
              className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
            >
              مسح ذاكرة الجلسة
            </button>
          </div>
          <div className="text-xs text-slate-600 space-y-1">
            <div>
              • المريض النشط حاليًا: <strong>{mem?.memory?.activePatientName || "لا يوجد (جلسة نظيفة)"}</strong>
            </div>
            <div>
              • آخر موضوع: <strong>{mem?.memory?.lastTopic || "—"}</strong>
            </div>
          </div>

          <div className="border-t border-slate-100 pt-2.5 space-y-2">
            <div className="text-[11px] font-bold text-slate-800">أسلوب المالك وتعليماته الدائمة للمساعد:</div>
            <input
              type="text"
              value={ownerStyle}
              onChange={(e) => setOwnerStyle(e.target.value)}
              placeholder="أسلوب التواصل المفضل..."
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={ownerInstruction}
                onChange={(e) => setOwnerInstruction(e.target.value)}
                placeholder="أضف تعليمة دائمة جديدة للمساعد..."
                className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveOwnerStyleAndInstruction()}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800"
              >
                حفظ
              </button>
            </div>
            {(ops.ownerProfile.standingInstructions || []).length > 0 && (
              <ul className="space-y-1 text-[11px] text-slate-600">
                {ops.ownerProfile.standingInstructions.map((ins, i) => (
                  <li key={i} className="rounded bg-slate-50 px-2 py-1">
                    • {ins}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold text-slate-900">
              التعلم المستمر والمصطلحات المعتمدة ({mem?.preferences?.length ?? 0})
            </h3>
            <button
              type="button"
              disabled={busy || !(mem?.preferences?.length)}
              onClick={() => void exportApprovedTraining()}
              className="rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-40"
            >
              اعتماد وتصدير JSONL
            </button>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <input
              type="text"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="العبارة (مثلًا: الشدات)"
              className="min-w-[110px] flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={meaning}
              onChange={(e) => setMeaning(e.target.value)}
              placeholder="المعنى (جلسات متابعة التقويم)"
              className="min-w-[130px] flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
            />
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as "personal" | "clinic")}
              className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
            >
              <option value="clinic">للمركز</option>
              <option value="personal">شخصي</option>
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() => void savePreference()}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-700"
            >
              حفظ
            </button>
          </div>
          {(mem?.preferences?.length ?? 0) > 0 && (
            <ul className="mt-2.5 max-h-32 space-y-1 overflow-y-auto text-xs">
              {mem!.preferences.map((p) => (
                <li key={p.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5">
                  <span>
                    <strong>«{p.phrase}»</strong> ← {p.meaning}
                  </span>
                  <button
                    type="button"
                    onClick={() => void deletePreference(p.id)}
                    className="text-[11px] font-bold text-rose-600 hover:underline"
                  >
                    حذف
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* مكتبة المراجع العلمية والطبية المحلية (Local Clinical RAG) */}
      <div className="rounded-xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold text-slate-900">
              📚 مكتبة المراجع العلمية والطبية المحلية (Local Clinical RAG — {docs.length} مراجع مفهرسة)
            </h3>
            <p className="text-[11px] text-slate-500">
              أضف كتبك ومحاضراتك ومقالاتك المصرح باستخدامها (استخدم `---PAGE N---` لترقيم الصفحات) ليسترجعها المساعد
              مع ذكر اسم المرجع ورقم الصفحة دون أي اتصال خارجي.
            </p>
          </div>
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          <input
            type="text"
            value={docTitle}
            onChange={(e) => setDocTitle(e.target.value)}
            placeholder="عنوان الكتاب / المحاضرة / البحث"
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
          />
          <input
            type="text"
            value={docAuthor}
            onChange={(e) => setDocAuthor(e.target.value)}
            placeholder="المؤلف / المصدر"
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
          />
          <select
            value={docDomain}
            onChange={(e) => setDocDomain(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
          >
            {CLINICAL_DOMAINS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <textarea
            rows={2}
            value={docText}
            onChange={(e) => setDocText(e.target.value)}
            placeholder="ألصق النص العلمي المعتمد هنا (يدعم ---PAGE 1--- لتحديد أرقام الصفحات بدقة)..."
            className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={busy || !docTitle.trim() || docText.trim().length < 10}
            onClick={() => void addKnowledgeReference()}
            className="shrink-0 self-end rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            إضافة للمكتبة المحلية
          </button>
        </div>
        <div className="max-h-36 space-y-1 overflow-y-auto text-xs">
          {docs.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5">
              <div className="min-w-0 truncate">
                <strong className="text-slate-800">{d.title}</strong>{" "}
                <span className="text-[11px] text-slate-500">
                  ({d.author} · {d.pageCount} صفحات · {d.builtIn ? "تأسيسي" : "مضاف"})
                </span>
              </div>
              {!d.builtIn && (
                <button
                  type="button"
                  onClick={() => void deleteKnowledgeReference(d.id)}
                  className="shrink-0 text-[11px] font-bold text-rose-600 hover:underline"
                >
                  حذف
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* صلاحيات المساعد لكل مستخدم + سجل عمليات المساعد */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-slate-200 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold text-slate-900">
              صلاحيات المساعد لكل مستخدم ({ops.userPermissions.length})
            </h3>
            <Link href="/settings/staff-access" className="text-[11px] font-bold text-sky-700 hover:underline">
              تعديل الصلاحيات ←
            </Link>
          </div>
          <div className="mt-2.5 max-h-40 overflow-x-auto overflow-y-auto">
            <table className="w-full text-right text-[11px]">
              <thead className="border-b border-slate-100 text-slate-500">
                <tr>
                  <th className="py-1 font-semibold">المستخدم</th>
                  <th className="py-1 font-semibold">الدور</th>
                  <th className="py-1 font-semibold">المساعد</th>
                  <th className="py-1 font-semibold">المالية/الأشعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ops.userPermissions.map((u) => (
                  <tr key={u.id}>
                    <td className="py-1 font-bold text-slate-800">{u.displayName}</td>
                    <td className="py-1 text-slate-600">{u.role}</td>
                    <td className="py-1">{u.canUseAi ? "✅ متاح" : "⛔ محجوب"}</td>
                    <td className="py-1 text-slate-600">
                      {u.canViewClinicFinance ? "مالية" : "—"} / {u.canViewXrays ? "أشعة" : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold text-slate-900">
              سجل عمليات المساعد الأخير ({ops.recentAudit.length})
            </h3>
            <Link href="/settings/audit" className="text-[11px] font-bold text-sky-700 hover:underline">
              سجل التدقيق الكامل ←
            </Link>
          </div>
          <div className="mt-2.5 max-h-40 space-y-1 overflow-y-auto text-[11px]">
            {ops.recentAudit.length === 0 ? (
              <p className="text-slate-500">لا توجد عمليات مسجلة بعد.</p>
            ) : (
              ops.recentAudit.map((row) => (
                <div key={String(row.id)} className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1">
                  <span className="truncate text-slate-800">
                    <strong>{row.actor}</strong> [{row.action}] {row.summary}
                  </span>
                  <span className="shrink-0 text-[10px] text-slate-400">
                    {String(row.createdAt).slice(0, 16).replace("T", " ")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export default ServerAiControlPanel;
