"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Boxes,
  MapPin,
  ShieldCheck,
  Plus,
  RefreshCw,
  Search,
  X,
  Package,
} from "lucide-react";
import { useSession } from "@/components/SessionProvider";
import { formatMoney, parseAmount } from "@/lib/money";
import { validateReferenceInput } from "@/lib/inventory-domain/reference-validation";
import type { ReferenceInput, ReferenceRead } from "@/lib/inventory-reference-protocol";
import type { InventoryFirstUseReadiness } from "@/lib/inventory-domain/first-use-readiness";
import styles from "./inventory.module.css";
import setup from "./reference-setup.module.css";

type Section = "items" | "locations" | "policy";
type EditorMode = "item" | "unit" | "location" | "policy" | null;

type Draft = {
  name: string;
  category: string;
  baseUnit: string;
  precision: string;
  minLevel: string;
  note: string;
  itemId: string;
  enteredUnit: string;
  factor: string;
  enteredPrecision: string;
  locationId: string;
  locationLabel: string;
  kind: "store" | "transit" | "custody";
  doctorId: string;
  limit: string;
  reason: string;
  expectedVersion: string;
};

const BLANK: Draft = {
  name: "",
  category: "other",
  baseUnit: "",
  precision: "0",
  minLevel: "0",
  note: "",
  itemId: "",
  enteredUnit: "",
  factor: "",
  enteredPrecision: "0",
  locationId: "",
  locationLabel: "",
  kind: "store",
  doctorId: "",
  limit: "",
  reason: "",
  expectedVersion: "0",
};

function makeOperationKey(action: string): string {
  const raw = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `ref-${action}-${raw}`.slice(0, 120);
}

export function InventoryReferenceSetup() {
  const session = useSession();
  return <ReferenceSetupScreen key={`${session?.username ?? "none"}:${session?.role ?? "none"}`} />;
}

function ReferenceSetupScreen() {
  const session = useSession();
  const isAdmin = session?.role === "admin";
  const [locale, setLocale] = useState<"ar" | "en">("ar");
  const t = (ar: string, en: string) => (locale === "ar" ? ar : en);
  const [section, setSection] = useState<Section>("items");
  const [editor, setEditor] = useState<EditorMode>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);

  const [loaded, setLoaded] = useState<{ owner: string; data: ReferenceRead } | null>(null);
  const [failure, setFailure] = useState<{ owner: string; message: string } | null>(null);
  const [readiness, setReadiness] = useState<InventoryFirstUseReadiness | null>(null);
  const [readinessError, setReadinessError] = useState("");
  const [draft, setDraft] = useState<Draft>(BLANK);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  const owner = `${session?.username ?? "none"}:${search}:${page}:${refresh}`;
  const data = loaded?.owner === owner ? loaded.data : null;

  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    const abort = new AbortController();
    fetch(
      `/api/inventory/procurement/setup?query=${encodeURIComponent(search)}&page=${page}`,
      { cache: "no-store", signal: abort.signal },
    )
      .then(async (response) => {
        const value = await response.json();
        if (!response.ok) throw new Error(value.message ?? "تعذّر تحميل التهيئة.");
        if (alive) {
          setLoaded({ owner, data: value });
          setFailure(null);
        }
      })
      .catch((e) => {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) {
          setFailure({
            owner,
            message: e instanceof Error ? e.message : "تعذّر التحميل.",
          });
        }
      });
    return () => {
      alive = false;
      abort.abort();
    };
  }, [isAdmin, owner, search, page]);

  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    const abort = new AbortController();
    fetch("/api/inventory/procurement/setup?view=first-use-readiness", {
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (response) => {
        const value = await response.json();
        if (!response.ok) throw new Error(value.message ?? "تعذّر قراءة الجاهزية.");
        if (alive) {
          setReadiness(value);
          setReadinessError("");
        }
      })
      .catch((e) => {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) {
          setReadinessError(e instanceof Error ? e.message : "تعذّر قراءة الجاهزية.");
        }
      });
    return () => {
      alive = false;
      abort.abort();
    };
  }, [isAdmin, refresh]);

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setError("");
    setNotice("");
    setDraft((old) => ({ ...old, [key]: value }));
  }

  function open(mode: NonNullable<EditorMode>, item?: ReferenceRead["items"][number]) {
    if (busy) return;
    setEditor(mode);
    setError("");
    if (item) {
      setDraft((old) => ({
        ...old,
        itemId: String(item.id),
        precision: String(item.basePrecision ?? 0),
        enteredUnit: "",
        factor: "",
        reason: "",
        expectedVersion: String(item.version),
      }));
    } else if (mode === "policy") {
      setDraft((old) => ({
        ...old,
        expectedVersion: String(data?.policy?.version ?? 0),
        limit: "",
        reason: "",
      }));
    } else {
      setDraft((old) => ({ ...old, reason: "" }));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!data || busy || !editor) return;
    setError("");
    setNotice("");
    try {
      const reason = draft.reason.trim();
      if (reason.length < 3) {
        throw new Error(t("اكتب سببًا واضحًا للحفظ.", "Enter a clear reason for saving."));
      }
      let input: ReferenceInput;
      if (editor === "item") {
        input = {
          action: "item.create",
          name: draft.name.trim(),
          category: draft.category.trim(),
          baseUnit: draft.baseUnit.trim(),
          basePrecision: Number(draft.precision),
          minLevel: draft.minLevel,
          note: draft.note.trim(),
          reason,
        };
      } else if (editor === "unit") {
        const item = data.items.find((i) => String(i.id) === draft.itemId);
        if (!item) {
          throw new Error(t("اختر مادة من الصفحة الحالية.", "Select an item from this page."));
        }
        input = {
          action: "unit.revise",
          itemId: item.id,
          expectedVersion: Number(draft.expectedVersion),
          enteredUnit: draft.enteredUnit.trim(),
          factor: draft.factor,
          enteredPrecision: Number(draft.enteredPrecision),
          basePrecision: item.basePrecision ?? Number(draft.precision),
          reason,
        };
      } else if (editor === "location") {
        input = {
          action: "location.create",
          id: draft.locationId.trim(),
          label: draft.locationLabel.trim(),
          kind: draft.kind,
          doctorPartyId: draft.kind === "custody" ? Number(draft.doctorId) : null,
          reason,
        };
      } else {
        const limit = parseAmount(draft.limit, "YER");
        if (limit === null) {
          throw new Error(t("راجع سقف الاعتماد بالريال اليمني.", "Check the approval limit in YER."));
        }
        input = {
          action: "policy.revise",
          expectedVersion: Number(draft.expectedVersion),
          limitMinor: limit,
          reason,
        };
      }
      validateReferenceInput(input);
      setBusy(true);
      const response = await fetch("/api/inventory/procurement/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operationKey: makeOperationKey(input.action), input }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.message ?? t("تعذّر حفظ التهيئة.", "Could not save setup change."));
      }
      setNotice(t("تم حفظ التهيئة المرجعية وتوثيقها في سجل التدقيق.", "Reference setup saved and audited."));
      setEditor(null);
      setDraft(BLANK);
      setRefresh((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("تعذّر الحفظ.", "Could not save."));
    } finally {
      setBusy(false);
    }
  }

  if (!isAdmin) {
    return (
      <main
        className={`${styles.root} ${setup.root}`}
        dir={locale === "ar" ? "rtl" : "ltr"}
        lang={locale}
        data-testid="reference-setup-forbidden"
      >
        <p role="alert" className={styles.feedback}>
          {t(
            "تهيئة المواد والمواقع وحدود الاعتماد مخصصة للإدارة فقط.",
            "Materials, locations and approval policy setup is restricted to administrators.",
          )}
        </p>
      </main>
    );
  }

  return (
    <main
      className={`${styles.root} ${setup.root}`}
      dir={locale === "ar" ? "rtl" : "ltr"}
      lang={locale}
      data-testid="inventory-reference-setup"
    >
      <header className={styles.toolbar}>
        <div>
          <p className={styles.caption}>
            {t("المخزون / الإدارة", "Inventory / Administration")}
          </p>
          <h1 className={styles.title}>
            {t("تهيئة المواد والمواقع", "Materials and locations setup")}
          </h1>
          <p className={styles.caption}>
            {t(
              "سجّل الوحدات والمواقع وحدود الاعتماد قبل أول طلب.",
              "Register units, locations and approval limits before the first request.",
            )}
          </p>
        </div>
        <div className={styles.actions}>
          <Link className={styles.button} href="/inventory/procurement">
            {t("طلبات المواد", "Material requests")}
          </Link>
          <button
            type="button"
            className={styles.button}
            onClick={() => setLocale((v) => (v === "ar" ? "en" : "ar"))}
          >
            {locale === "ar" ? "English" : "العربية"}
          </button>
        </div>
      </header>

      <div className={setup.commandBar}>
        <button
          type="button"
          className={styles.button}
          onClick={() => setRefresh((v) => v + 1)}
          disabled={busy}
        >
          <RefreshCw size={16} />
          {t("تحديث", "Refresh")}
        </button>
        <span className={styles.caption}>
          {t(
            "تسجيل مرجعي فقط؛ لا رصيد افتتاحي ولا حركة مخزون أو دين.",
            "Reference records only; no opening stock, movement or debt.",
          )}
        </span>
      </div>

      <section
        className={styles.panel}
        aria-label={t("فحص الاستخدام الأول", "First-use check")}
      >
        <div className={styles.panelHeading}>
          {t("فحص الاستخدام الأول", "First-use check")}
        </div>
        <div className={styles.note}>
          {readiness ? (
            <>
              <p>
                {readiness.state === "first_use_candidate"
                  ? t(
                      "مرشح للتهيئة بعد التحقق من المخطط. لا تظهر حركة مخزون سابقة في هذه اللقطة.",
                      "Candidate for initial setup after schema verification. No prior inventory history appears in this snapshot.",
                    )
                  : readiness.state === "history_review_required"
                    ? t(
                        "توجد سجلات مخزون سابقة تحتاج مراجعة قبل البدء. لا تُحذف ولا تُتبنّى تلقائيًا.",
                        "Existing inventory records require review before activation. Nothing is deleted or auto-adopted.",
                      )
                    : t(
                        "بعض جداول المخطط غير متاحة؛ لا تُعامل كمجموع صفر.",
                        "Some schema tables are missing; they are not treated as zero.",
                      )}
              </p>
              <p>
                {t("وقت الملاحظة:", "Observed at:")}{" "}
                <time dateTime={readiness.observedAt}>{readiness.observedAt}</time>
              </p>
            </>
          ) : (
            <p>{readinessError || t("جارٍ قراءة الملاحظة…", "Reading observation…")}</p>
          )}
        </div>
      </section>

      {notice ? <p role="status" className={setup.notice}>{notice}</p> : null}
      {error ? <p role="alert" className={setup.error}>{error}</p> : null}

      <div className={setup.workspace}>
        <nav className={setup.nav} aria-label={t("أقسام التهيئة", "Setup sections")}>
          {(
            [
              { id: "items", icon: Boxes, label: t("المواد والعبوات", "Items and packages") },
              { id: "locations", icon: MapPin, label: t("المواقع والعهد", "Locations and custody") },
              { id: "policy", icon: ShieldCheck, label: t("حدود الاعتماد", "Approval limits") },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-current={section === tab.id ? "page" : undefined}
              onClick={() => {
                setSection(tab.id);
                setEditor(null);
                setError("");
              }}
            >
              <tab.icon size={18} />
              {tab.label}
            </button>
          ))}
        </nav>

        <section className={`${styles.panel} ${setup.content}`}>
          {failure?.owner === owner ? (
            <div role="alert" className={styles.feedback}>
              <h2>{t("التهيئة غير متاحة", "Setup unavailable")}</h2>
              <p>{failure.message}</p>
            </div>
          ) : !data ? (
            <p role="status" className={styles.feedback}>
              {t("جارٍ تحميل التهيئة…", "Loading setup…")}
            </p>
          ) : (
            <>
              <div className={styles.panelHeading}>
                <h2>
                  {section === "items"
                    ? t("المواد ووحدات الصرف", "Items and issue units")
                    : section === "locations"
                      ? t("المواقع المسجلة", "Registered locations")
                      : t("سياسة الاعتماد الحالية", "Current approval policy")}
                </h2>
                <button
                  type="button"
                  className={`${styles.button} ${styles.primary}`}
                  disabled={busy}
                  onClick={() =>
                    open(
                      section === "items"
                        ? "item"
                        : section === "locations"
                          ? "location"
                          : "policy",
                    )
                  }
                >
                  <Plus size={16} />
                  {t("إضافة إصدار", "Add record or version")}
                </button>
              </div>

              {section === "items" ? (
                <>
                  <form
                    noValidate
                    className={setup.search}
                    onSubmit={(e) => {
                      e.preventDefault();
                      setSearch(query.trim());
                      setPage(0);
                    }}
                  >
                    <label>
                      <Search size={16} />
                      <input
                        ref={searchRef}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        maxLength={120}
                        placeholder={t("ابحث باسم المادة", "Search by item name")}
                      />
                    </label>
                    {query ? (
                      <button
                        type="button"
                        className={styles.button}
                        onClick={() => {
                          setQuery("");
                          setSearch("");
                          setPage(0);
                          searchRef.current?.focus();
                        }}
                      >
                        <X size={16} />
                      </button>
                    ) : null}
                    <button type="submit" className={styles.button}>
                      {t("بحث", "Search")}
                    </button>
                  </form>
                  <div className={setup.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          <th>{t("المادة", "Item")}</th>
                          <th>{t("الوحدة الأساسية", "Base unit")}</th>
                          <th>{t("آخر عبوة مسجلة", "Latest registered package")}</th>
                          <th>{t("الحالة", "State")}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {data.items.map((item) => (
                          <tr key={item.id}>
                            <th scope="row">{item.name}</th>
                            <td>{item.unit}</td>
                            <td>
                              {item.version
                                ? `${item.enteredUnit} = ${item.factor} ${item.unit} · v${item.version}`
                                : t("لم تسجّل وحدة", "No registered unit")}
                            </td>
                            <td>{item.isActive ? t("نشطة", "Active") : t("غير نشطة", "Inactive")}</td>
                            <td>
                              <button
                                type="button"
                                className={styles.button}
                                disabled={busy || !item.isActive}
                                onClick={() => open("unit", item)}
                              >
                                <Package size={15} />
                                {t("عبوة جديدة", "New package")}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className={setup.pager}>
                    <button
                      type="button"
                      className={styles.button}
                      disabled={!page}
                      onClick={() => setPage((v) => v - 1)}
                    >
                      {t("السابق", "Previous")}
                    </button>
                    <span>
                      {t("صفحة", "Page")} {page + 1}
                    </span>
                    <button
                      type="button"
                      className={styles.button}
                      disabled={!data.hasMore}
                      onClick={() => setPage((v) => v + 1)}
                    >
                      {t("التالي", "Next")}
                    </button>
                  </div>
                </>
              ) : null}

              {section === "locations" ? (
                <div className={setup.tableWrap}>
                  <table>
                    <thead>
                      <tr>
                        <th>{t("الموقع", "Location")}</th>
                        <th>{t("النوع", "Type")}</th>
                        <th>{t("العهدة", "Custody")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.locations.map((l) => (
                        <tr key={l.id}>
                          <th scope="row">
                            {l.label}
                            <small>{l.id}</small>
                          </th>
                          <td>
                            {l.kind === "store"
                              ? t("مخزن", "Store")
                              : l.kind === "transit"
                                ? t("قيد النقل", "Transit")
                                : t("عهدة طبيب", "Doctor custody")}
                          </td>
                          <td>
                            {l.doctorPartyId
                              ? (data.doctors.find((d) => d.id === l.doctorPartyId)?.name ??
                                `#${l.doctorPartyId}`)
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {section === "policy" ? (
                <div className={styles.note}>
                  {data.policy ? (
                    <p>
                      {t("الإصدار الحالي:", "Current version:")} v{data.policy.version} ·{" "}
                      {t("السقف:", "Limit:")} {formatMoney(data.policy.limitMinor, "YER")} ·{" "}
                      {t("الاعتماد الذاتي:", "Self-approval:")}{" "}
                      {data.policy.allowSelfApproval ? t("مسموح", "Allowed") : t("ممنوع", "Disabled")}
                    </p>
                  ) : (
                    <p>{t("لم تُسجّل سياسة اعتماد بعد.", "No approval policy registered yet.")}</p>
                  )}
                </div>
              ) : null}

              {editor ? (
                <form className={setup.editor} onSubmit={submit} noValidate>
                  <h3>
                    {editor === "item"
                      ? t("إضافة مادة جديدة", "Add new item")
                      : editor === "unit"
                        ? t("إضافة إصدار عبوة", "Add package unit version")
                        : editor === "location"
                          ? t("إضافة موقع مخزني", "Add inventory location")
                          : t("تحديث سقف الاعتماد", "Update approval limit")}
                  </h3>
                  <div className={setup.fields}>
                    {editor === "item" ? (
                      <>
                        <label className={setup.field}>
                          {t("اسم المادة", "Item name")}
                          <input value={draft.name} onChange={(e) => change("name", e.target.value)} maxLength={120} />
                        </label>
                        <label className={setup.field}>
                          {t("التصنيف", "Category")}
                          <input value={draft.category} onChange={(e) => change("category", e.target.value)} maxLength={40} />
                        </label>
                        <label className={setup.field}>
                          {t("الوحدة الأساسية", "Base unit")}
                          <input value={draft.baseUnit} onChange={(e) => change("baseUnit", e.target.value)} maxLength={20} />
                        </label>
                        <label className={setup.field}>
                          {t("دقة الكسور (0–3)", "Decimal precision (0–3)")}
                          <input value={draft.precision} onChange={(e) => change("precision", e.target.value)} inputMode="numeric" />
                        </label>
                        <label className={setup.field}>
                          {t("الحد الأدنى للطلب", "Reorder min level")}
                          <input value={draft.minLevel} onChange={(e) => change("minLevel", e.target.value)} inputMode="decimal" />
                        </label>
                        <label className={setup.field}>
                          {t("ملاحظة", "Note")}
                          <input value={draft.note} onChange={(e) => change("note", e.target.value)} maxLength={300} />
                        </label>
                      </>
                    ) : null}

                    {editor === "unit" ? (
                      <>
                        <label className={setup.field}>
                          {t("اسم العبوة", "Package unit")}
                          <input value={draft.enteredUnit} onChange={(e) => change("enteredUnit", e.target.value)} maxLength={80} />
                        </label>
                        <label className={setup.field}>
                          {t("المعامل للوحدة الأساسية", "Factor to base unit")}
                          <input value={draft.factor} onChange={(e) => change("factor", e.target.value)} inputMode="decimal" />
                        </label>
                        <label className={setup.field}>
                          {t("دقة العبوة (0–3)", "Package precision (0–3)")}
                          <input value={draft.enteredPrecision} onChange={(e) => change("enteredPrecision", e.target.value)} inputMode="numeric" />
                        </label>
                      </>
                    ) : null}

                    {editor === "location" ? (
                      <>
                        <label className={setup.field}>
                          {t("معرّف الموقع (a-z0-9_.:-)", "Location ID (a-z0-9_.:-)")}
                          <input value={draft.locationId} onChange={(e) => change("locationId", e.target.value)} maxLength={80} />
                        </label>
                        <label className={setup.field}>
                          {t("اسم الموقع", "Location label")}
                          <input value={draft.locationLabel} onChange={(e) => change("locationLabel", e.target.value)} maxLength={120} />
                        </label>
                        <label className={setup.field}>
                          {t("نوع الموقع", "Location kind")}
                          <select value={draft.kind} onChange={(e) => change("kind", e.target.value as Draft["kind"])}>
                            <option value="store">{t("مخزن", "Store")}</option>
                            <option value="transit">{t("قيد النقل", "Transit")}</option>
                            <option value="custody">{t("عهدة طبيب", "Doctor custody")}</option>
                          </select>
                        </label>
                        {draft.kind === "custody" ? (
                          <label className={setup.field}>
                            {t("الطبيب", "Doctor")}
                            <select value={draft.doctorId} onChange={(e) => change("doctorId", e.target.value)}>
                              <option value="">{t("اختر طبيبًا", "Select doctor")}</option>
                              {data.doctors.map((d) => (
                                <option key={d.id} value={d.id}>{d.name}</option>
                              ))}
                            </select>
                          </label>
                        ) : null}
                      </>
                    ) : null}

                    {editor === "policy" ? (
                      <label className={setup.field}>
                        {t("سقف الاعتماد بالريال اليمني (YER)", "Approval limit (YER)")}
                        <input value={draft.limit} onChange={(e) => change("limit", e.target.value)} inputMode="decimal" />
                      </label>
                    ) : null}

                    <label className={setup.field}>
                      {t("سبب التعديل (إلزامي)", "Change reason (required)")}
                      <input value={draft.reason} onChange={(e) => change("reason", e.target.value)} maxLength={2000} />
                    </label>
                  </div>
                  <div className={styles.actions}>
                    <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={busy}>
                      {t("حفظ الإصدار", "Save version")}
                    </button>
                    <button type="button" className={styles.button} disabled={busy} onClick={() => setEditor(null)}>
                      {t("إلغاء", "Cancel")}
                    </button>
                  </div>
                </form>
              ) : null}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
