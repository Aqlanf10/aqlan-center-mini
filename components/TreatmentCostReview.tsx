"use client";
import { useEffect, useState, type FormEvent } from "react";
import { MINOR_UNITS, type Currency } from "@/lib/money";
import type { ReferenceAuthority } from "@/lib/inventory-reference-protocol";
type Observation = {
  id: string;
  document: { kind: string; report: Record<string, unknown>; reason: string };
};
type Amount = {
  knownMinor: number;
  estimatedMinor: number;
  totalMinor: number | null;
  currency: Currency;
};
type Result = {
  base: Amount;
  native: Amount[];
  rows: {
    usageId: string;
    quantityAtoms: number | null;
    quantityState: string;
    caseId: string | null;
    visitId: string | null;
    roundedNativeMinor: number | null;
  }[];
  caseFinance: {
    currency: Currency;
    agreementMinor: number | null;
    billedMinor: number | null;
    collectedMinor: number | null;
    remainingMinor: number | null;
  } | null;
};
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const money = (n: number | null, c: Currency) =>
  n === null
    ? "غير مكتمل"
    : new Intl.NumberFormat("ar", { style: "currency", currency: c }).format(
        n / MINOR_UNITS[c],
      );
function reportText(o: Observation) {
  const r = o.document.report,
    c = r.currency as Currency;
  if (o.document.kind === "price")
    return `هامش ${r.marginBp === null ? "غير محدد" : Number(r.marginBp) / 100 + "٪"} · سعر الهدف ${money(Number(r.targetNetPriceMinor), c)} · المرجع ${r.quoteRef} · ${r.quoteDate}`;
  if (o.document.kind === "valuation") {
    const delta = r.variance as {
      issuedMinor: number;
      remainingMinor: number;
    } | null;
    return `دفعة ${r.lotId} · ${r.captured} · فرق المصروف ${money(delta?.issuedMinor ?? null, c)} · فرق المتبقي ${money(delta?.remainingMinor ?? null, c)}`;
  }
  if (o.document.kind === "forecast") {
    const f = r.financial as {
      currency: Currency;
      agreementMinor: number;
      collectedMinor: number;
    };
    const e = r.result as {
      performedRevenueMinor: number | null;
      projectedCompletionContributionMinor: number | null;
    };
    return `اتفاق ${money(f.agreementMinor, f.currency)} · مسدد ${money(f.collectedMinor, f.currency)} · إيراد المراحل المنجزة ${money(e.performedRevenueMinor, f.currency)} · مساهمة متوقعة عند الإكمال ${money(e.projectedCompletionContributionMinor, f.currency)}`;
  }
  const a = r.allocation as {
    unallocatedMinor: number;
    currency: Currency;
    allocations: { id: string; amountMinor: number }[];
  };
  return a
    ? `طاقة غير مستغلة ${money(a.unallocatedMinor, a.currency)} · ${a.allocations.map((x) => x.id + " " + money(x.amountMinor, a.currency)).join("، ")}`
    : o.document.reason;
}
export function TreatmentCostReview() {
  const [binding, setBinding] = useState<ReferenceAuthority | null>(null),
    [history, setHistory] = useState<Observation[]>([]);
  const [report, setReport] = useState<Result | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function json(url: string, opts?: RequestInit) {
    const r = await fetch(url, { ...opts, cache: "no-store" });
    const data = await r.json();
    if (!r.ok) throw new Error(data.message);
    return data;
  }
  async function reload() {
    const data = await json("/api/inventory/treatment-cost");
    setBinding(data.authority);
    setHistory(data.history);
  }
  useEffect(() => {
    let current = true;
    void json("/api/inventory/treatment-cost")
      .then((v) => {
        if (current) {
          setBinding(v.authority);
          setHistory(v.history);
        }
      })
      .catch((e) => {
        if (current) setMessage(e.message);
      });
    return () => {
      current = false;
    };
  }, []);
  async function select(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setReport(null);
    setMessage("");
    const f = new FormData(e.currentTarget);
    const params = new URLSearchParams();
    for (const k of ["patientId", "caseId", "visitId", "procedureId"]) {
      const v = text(f, k);
      if (v) params.set(k, v);
    }
    try {
      const data = await json("/api/inventory/treatment-cost?" + params);
      setReport(data.report);
      setBinding(data.authority);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent<HTMLFormElement>, kind: string) {
    e.preventDefault();
    if (!binding || busy) return;
    setBusy(true);
    setMessage("");
    const f = new FormData(e.currentTarget),
      v = (n: string) => text(f, n),
      n = (k: string) => Number(v(k)),
      reason = v("reason");
    try {
      let fields: object;
      if (kind === "price") {
        const currency = v("currency");
        fields = {
          model: {
            quoteDate: v("date"),
            quoteRef: v("ref"),
            netPrice: { amountMinor: n("net"), currency },
            fixedCost: { amountMinor: n("fixed"), currency },
            targetMarginBp: n("margin"),
            commission: n("commission")
              ? { basis: "net_price", rateBp: n("commission") }
              : { basis: "included_in_fixed_cost" },
          },
        };
      } else if (kind === "valuation")
        fields = {
          lotId: v("lot"),
          ...(v("replacement") ? { replacementLotId: v("replacement") } : {}),
        };
      else if (kind === "overhead")
        fields = {
          policy: {
            expenseIds: v("expenses").split(",").map(Number),
            starts: v("starts"),
            ends: v("ends"),
            currency: v("currency"),
            capacityUnits: n("capacity"),
            approvedPolicyRef: v("ref"),
            targets: v("targets")
              .split(",")
              .map((pair) => {
                const [id, units] = pair.split("=");
                return { id: id.trim(), units: Number(units) };
              }),
          },
        };
      else if (kind === "forecast")
        fields = {
          forecast: {
            patientId: n("patient"),
            caseId: n("case"),
            currency: v("currency"),
            stagePolicyRef: v("stageRef"),
            completedItemIds: v("stages")
              ? v("stages").split(",").map(Number)
              : [],
            costToDateMinor: n("toDate"),
            remainingCostMinor: v("remaining") === "" ? null : n("remaining"),
            costEstimateRef: v("ref"),
            asOf: v("date"),
          },
        };
      else
        fields = {
          inspection: {
            authority: binding,
            patientId: n("patient"),
            usageId: v("usage"),
            inspectionRef: v("ref"),
            quantity: v("qty"),
            condition: "sealed_unused",
            reason,
          },
        };
      const body = { authority: binding, reason, kind, ...fields };
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(body)),
      );
      const storageKey =
        "treatment-cost:" +
        Array.from(new Uint8Array(hash), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      const id = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
      sessionStorage.setItem(storageKey, id);
      const request =
        kind === "return"
          ? {
              ...body,
              id,
              inspection: {
                ...(fields as { inspection: object }).inspection,
                id,
              },
            }
          : { ...body, id };
      await json("/api/inventory/treatment-cost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      await reload();
      setReport(null);
      sessionStorage.removeItem(storageKey);
      setMessage("حُفظ المستند.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const field = (
    key: string,
    label: string,
    type = "text",
    required = true,
  ) => (
    <label key={key}>
      {label} <input name={key} type={type} required={required} />
    </label>
  );
  const cur = (
    <label>
      العملة{" "}
      <select name="currency">
        <option>YER</option>
        <option>SAR</option>
        <option>USD</option>
      </select>
    </label>
  );
  const note = field("reason", "سبب حفظ المستند");
  return (
    <section>
      <p role="status">{message}</p>
      <form onSubmit={select}>
        {field("patientId", "رقم المريض", "number")}
        {field("caseId", "رقم الحالة", "number", false)}
        {field("visitId", "رقم الزيارة", "number", false)}
        {field("procedureId", "رقم الإجراء", "number", false)}
        <button disabled={busy || !binding}>عرض المواد</button>
      </form>
      {report && (
        <section>
          <h2>استهلاك المواد المسجّل</h2>
          {[report.base, ...report.native].map((a, i) => (
            <p key={i}>
              {i === 0 ? "التقييم الأساسي" : "العملة الأصلية"} · موثّق{" "}
              {money(a.knownMinor, a.currency)} · تقديري{" "}
              {money(a.estimatedMinor, a.currency)} · الإجمالي{" "}
              {money(a.totalMinor, a.currency)}
            </p>
          ))}
          {report.caseFinance && (
            <p>
              الاتفاق{" "}
              {money(
                report.caseFinance.agreementMinor,
                report.caseFinance.currency,
              )}{" "}
              · المفوتر{" "}
              {money(
                report.caseFinance.billedMinor,
                report.caseFinance.currency,
              )}{" "}
              · المسدد{" "}
              {money(
                report.caseFinance.collectedMinor,
                report.caseFinance.currency,
              )}{" "}
              · المتبقي{" "}
              {money(
                report.caseFinance.remainingMinor,
                report.caseFinance.currency,
              )}
            </p>
          )}
          {report.rows.map((r) => (
            <p key={r.usageId}>
              مستند الصرف {r.usageId} ·{" "}
              {r.quantityAtoms === null
                ? "كمية مجهولة"
                : r.quantityAtoms / 1000}{" "}
              · {r.quantityState === "estimated" ? "تقديرية" : "مؤكدة"}
            </p>
          ))}
        </section>
      )}
      <details>
        <summary>محاكاة سعر الخدمة</summary>
        <form onSubmit={(e) => save(e, "price")}>
          {cur}
          {field("fixed", "التكلفة الثابتة بالوحدة الصغرى", "number")}
          {field("net", "صافي السعر بالوحدة الصغرى", "number")}
          {field("margin", "هامش الهدف بنقاط الأساس", "number")}
          {field("commission", "العمولة من صافي السعر بنقاط الأساس", "number")}
          {field("date", "تاريخ العرض", "date")}
          {field("ref", "مرجع السعر")}
          {note}
          <button disabled={!binding || busy}>حفظ المحاكاة</button>
        </form>
      </details>
      <details>
        <summary>تقييم فاتورة لاحقة على الصرف</summary>
        <form onSubmit={(e) => save(e, "valuation")}>
          {field("lot", "معرّف دفعة الاستلام UUID")}
          {field("replacement", "دفعة سعر بديل للصنف نفسه", "text", false)}
          {note}
          <button disabled={!binding || busy}>حفظ مقارنة التقييم</button>
        </form>
      </details>
      <details>
        <summary>توزيع المصاريف المشتركة</summary>
        <form onSubmit={(e) => save(e, "overhead")}>
          {cur}
          {field("starts", "أول يوم للفترة", "date")}
          {field("ends", "أول يوم خارج الفترة", "date")}
          {field("expenses", "أرقام سندات المصاريف مفصولة بفاصلة")}
          {field("capacity", "الطاقة المخططة", "number")}
          {field("targets", "الحالة ووحداتها بصيغة حالة=وحدات مفصولة بفاصلة")}
          {field("ref", "مرجع سياسة التوزيع المعتمدة")}
          {note}
          <button disabled={!binding || busy}>حفظ التوزيع</button>
        </form>
      </details>
      <details>
        <summary>توقع إكمال حالة ممتدة</summary>
        <form onSubmit={(e) => save(e, "forecast")}>
          {cur}
          {field("patient", "رقم المريض", "number")}
          {field("case", "رقم الحالة", "number")}
          {field("stageRef", "مرجع سياسة توزيع إيراد المراحل")}
          {field("stages", "بنود الحالة المنجزة مفصولة بفاصلة", "text", false)}
          {field(
            "toDate",
            "تكلفة العمل حتى اليوم حسب التقدير بالوحدة الصغرى",
            "number",
          )}
          {field(
            "remaining",
            "التكلفة المتوقعة لإكمال الحالة بالوحدة الصغرى",
            "number",
            false,
          )}
          {field("ref", "مرجع تقدير التكلفة")}
          {field("date", "تاريخ حساب الكشف الحالي", "date")}
          {note}
          <button disabled={!binding || busy}>حفظ توقع الحالة</button>
        </form>
      </details>
      <details>
        <summary>إرجاع كمية مفحوصة من صرف مريض</summary>
        <form onSubmit={(e) => save(e, "return")}>
          {field("patient", "رقم المريض", "number")}
          {field("usage", "مستند الصرف الأصلي UUID")}
          {field("qty", "الكمية بالوحدة الأساسية")}
          {field("ref", "مرجع فحص الكمية")}
          <label>
            <input type="checkbox" required />
            تحققت من أن الكمية مختومة وغير مستخدمة وصالحة للإرجاع.
          </label>
          {note}
          <button disabled={!binding || busy}>تسجيل المرتجع</button>
        </form>
      </details>
      {history.length > 0 && (
        <section>
          <h2>المستندات المحفوظة</h2>
          {history.map((o) => (
            <p key={o.id}>{reportText(o)}</p>
          ))}
        </section>
      )}
    </section>
  );
}
