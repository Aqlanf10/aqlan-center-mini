"use client";
import { useState, type FormEvent } from "react";
import type { ReferenceAuthority } from "@/lib/inventory-reference-protocol";
import type {
  SettlementAgreement,
  SettlementPeriod,
} from "@/lib/inventory-domain/settlement-period";
import type { Currency } from "@/lib/money";

type Decision = {
  id: string;
  decision: string;
  reason: string;
  appealId: string | null;
};
type Review = {
  id: string;
  digest: string;
  document: {
    reason: string;
    signedMinor: number | null;
    counterAccount: string;
  };
  decisions: Decision[] | null;
  posting: { id: string; signedMinor: number; entryId: number | null } | null;
  original_post: string | null;
};
interface Statement {
  authority: ReferenceAuthority;
  permissions: string[];
  reviews: Review[];
  opening: { lot_id: string; qty: string }[];
  snapshot: {
    period: SettlementPeriod;
    counterAccounts: string[];
    agreementIds: string[];
    deductions: {
      netAppliedMinor: number;
      theoreticalMinor: number;
      reversedMinor: number;
    };
    knownAttributableMinor: number;
    pending: string[];
    result: { supplementalMinor: number | null; priorAdjustmentMinor: number };
    counts: {
      lotId: string;
      locationId: string;
      qty: string;
      verified: boolean;
    }[];
    deductionSources: {
      id: string;
      entryDate: string;
      serviceDate: string;
      appliedMinor: number;
    }[];
  };
}
function amount(n: number | null, c: Currency) {
  return n === null
    ? "قيد المراجعة"
    : new Intl.NumberFormat("ar", { style: "currency", currency: c }).format(
        n / (c === "YER" ? 1 : 100),
      );
}
export function AnnualCustodyStatement({
  ownParty,
}: {
  ownParty: number | null;
}) {
  const [data, setData] = useState<Statement | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [reason, setReason] = useState(""),
    [register, setRegister] = useState("");
  async function load(p: SettlementPeriod) {
    const q = new URLSearchParams({
      doctorId: String(p.doctorId),
      year: String(p.year),
      currency: p.currency,
    });
    const response = await fetch("/api/inventory/settlements?" + q, {
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message);
    setData(result);
  }
  async function select(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setData(null);
    setMessage("");
    setBusy(true);
    try {
      await load({
        doctorId: Number(f.get("doctorId")),
        year: Number(f.get("year")),
        currency: String(f.get("currency")) as Currency,
      });
    } catch (error) {
      setMessage(String((error as Error).message));
    } finally {
      setBusy(false);
    }
  }
  async function act(kind: string, details: object) {
    if (!data || busy) return;
    if (reason.trim().length < 3) {
      setMessage("اكتب سبباً موثقاً للعملية.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const body = {
        ...data.snapshot.period,
        authority: data.authority,
        reason: reason.trim(),
        kind,
        ...details,
      };
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(body)),
      );
      const digest = Array.from(new Uint8Array(hash), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
      const key = "custody-finance:" + digest;
      const nonce = sessionStorage.getItem(key) ?? crypto.randomUUID();
      sessionStorage.setItem(key, nonce);
      const response = await fetch("/api/inventory/settlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, nonce }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      await load(data.snapshot.period);
      sessionStorage.removeItem(key);
      setMessage("حُفظت العملية.");
      setReason("");
    } catch (error) {
      setMessage(String((error as Error).message));
    } finally {
      setBusy(false);
    }
  }
  const p = data?.snapshot.period;
  return (
    <section>
      <form onSubmit={select}>
        <label>
          رقم جهة الطبيب{" "}
          <input
            name="doctorId"
            defaultValue={ownParty ?? ""}
            type="number"
            min="1"
            required
          />
        </label>{" "}
        <label>
          السنة{" "}
          <input
            name="year"
            type="number"
            min="2020"
            max="2100"
            defaultValue={new Date().getUTCFullYear() - 1}
            required
          />
        </label>{" "}
        <label>
          عملة التسوية{" "}
          <select name="currency">
            <option>YER</option>
            <option>SAR</option>
            <option>USD</option>
          </select>
        </label>{" "}
        <button disabled={busy}>عرض الكشف</button>
      </form>
      <p role="status">{message}</p>
      {data && p && (
        <>
          <h2>
            حساب الطبيب {p.doctorId} لعام {p.year}
          </h2>
          <dl>
            <dt>الاستقطاع الفعلي بعد المردود</dt>
            <dd>
              {amount(data.snapshot.deductions.netAppliedMinor, p.currency)}
            </dd>
            <dt>تكلفة الاستهلاك الموثّق</dt>
            <dd>{amount(data.snapshot.knownAttributableMinor, p.currency)}</dd>
            <dt>التسويات المرحلة سابقاً</dt>
            <dd>
              {amount(data.snapshot.result.priorAdjustmentMinor, p.currency)}
            </dd>
            <dt>فرق التسوية الإضافي لصالح الطبيب (+) أو المركز (−)</dt>
            <dd>
              {amount(data.snapshot.result.supplementalMinor, p.currency)}
            </dd>
          </dl>
          {data.snapshot.pending.length > 0 && (
            <details>
              <summary>
                أدلة تحتاج مراجعة ({data.snapshot.pending.length})
              </summary>
              <ul>
                {data.snapshot.pending.map((v) => (
                  <li key={v}>{v}</li>
                ))}
              </ul>
            </details>
          )}
          <details>
            <summary>مستندات الاستقطاع والجرد</summary>
            {data.snapshot.deductionSources.map((s) => (
              <p key={s.id}>
                {s.id} · تاريخ القيد {s.entryDate} · الخدمة {s.serviceDate} ·{" "}
                {amount(s.appliedMinor, p.currency)}
              </p>
            ))}
            {data.snapshot.counts.map((c) => (
              <p key={c.locationId + c.lotId}>
                {c.locationId} · {c.lotId} · {c.qty} ·{" "}
                {c.verified
                  ? "جارٍ ترحيل الرصيد بعد الاعتماد"
                  : "يحتاج جرداً موثّقاً"}
              </p>
            ))}
            {data.opening.map((v, i) => (
              <p key={i}>
                رصيد افتتاحي مرحّل · {v.lot_id} · {v.qty}
              </p>
            ))}
          </details>
          <label>
            سبب العملية{" "}
            <input
              value={reason}
              maxLength={240}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {data.permissions.includes("approve") && (
            <label>
              مرجع مطابقة سجل الاستقطاع والجرد الكامل{" "}
              <input
                value={register}
                maxLength={240}
                onChange={(e) => setRegister(e.target.value)}
              />
            </label>
          )}
          {data.permissions.includes("propose") &&
            data.snapshot.counterAccounts.map((account) => (
              <button
                type="button"
                disabled={busy}
                key={account}
                onClick={() => act("propose", { counterAccount: account })}
              >
                إعداد كشف للحساب {account}
              </button>
            ))}
          {data.reviews.map((r) => (
            <article key={r.id}>
              <h3>
                {r.original_post ? "عكس تسوية" : "مراجعة تسوية"} ·{" "}
                {amount(r.document.signedMinor, p.currency)}
              </h3>
              <p>
                {r.document.reason} · {r.id}
              </p>
              {(r.decisions ?? []).map((d) => (
                <p key={d.id}>
                  {
                    (
                      {
                        approve: "اعتماد",
                        appeal: "اعتراض",
                        resolve: "بتّ في الاعتراض",
                      } as Record<string, string>
                    )[d.decision]
                  }{" "}
                  · {d.reason}{" "}
                  {d.decision === "appeal" &&
                    !r.decisions?.some((other) => other.appealId === d.id) &&
                    data.permissions.includes("resolve") && (
                      <button
                        disabled={busy}
                        onClick={() =>
                          act("resolve", { reviewId: r.id, appealId: d.id })
                        }
                      >
                        تسجيل قرار الاعتراض
                      </button>
                    )}
                </p>
              ))}
              {r.posting ? (
                <p>القيد المالي {r.posting.entryId ?? "تسوية متوازنة"}</p>
              ) : (
                <>
                  {!r.decisions?.some((d) => d.decision === "approve") &&
                    data.permissions.includes("approve") && (
                      <button
                        disabled={busy || register.trim().length < 3}
                        onClick={() =>
                          act("approve", {
                            reviewId: r.id,
                            expectedDigest: r.digest,
                            reconciledRegisterRef: register,
                          })
                        }
                      >
                        اعتماد السجل المطابق
                      </button>
                    )}
                  {r.decisions?.some((d) => d.decision === "approve") &&
                    data.permissions.includes("post") && (
                      <button
                        disabled={busy}
                        onClick={() => act("post", { reviewId: r.id })}
                      >
                        ترحيل القيد لحساب الطبيب
                      </button>
                    )}
                </>
              )}
              {data.permissions.includes("appeal") && (
                <button
                  disabled={busy}
                  onClick={() => act("appeal", { reviewId: r.id })}
                >
                  تقديم اعتراض
                </button>
              )}
              {r.posting?.entryId &&
                !r.original_post &&
                data.permissions.includes("propose") && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      act("propose", {
                        counterAccount: r.document.counterAccount,
                        reversePost: r.posting!.id,
                      })
                    }
                  >
                    طلب قيد عكسي
                  </button>
                )}
            </article>
          ))}
          {data.permissions.includes("register") &&
            data.snapshot.pending.includes("deduction_register_missing") && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act("register", {
                    reference: String(
                      new FormData(e.currentTarget).get("reference"),
                    ),
                  });
                }}
              >
                <label>
                  مرجع السجل الموقّع المثبت لعدم وجود استقطاع{" "}
                  <input name="reference" required minLength={3} />
                </label>
                <button disabled={busy}>توثيق الاستقطاع الصفري</button>
              </form>
            )}
          {data.permissions.includes("agreement") && (
            <details>
              <summary>إثبات اتفاق موقع</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const v = (k: string) => String(f.get(k) ?? "").trim();
                  const agreement: SettlementAgreement = {
                    id: v("agreementId"),
                    documentRef: v("source"),
                    starts: v("starts"),
                    ends: v("ends"),
                    locationIds: v("locations")
                      .split(",")
                      .map((x) => x.trim()),
                    itemIds: v("items").split(",").map(Number),
                    shareBp: Number(v("share")),
                    rateBp: Number(v("rate")),
                    basis: v("basis") as SettlementAgreement["basis"],
                    coveredWaste: f.has("waste"),
                    counterAccount: v("offset"),
                    ...(v("fxBasis") === "posted_invoice"
                      ? { fx: { basis: "posted_invoice" as const } }
                      : v("fxBasis") === "signed_rate"
                        ? {
                            fx: {
                              basis: "signed_rate" as const,
                              from: v("fxFrom") as Currency,
                              numerator: Number(v("fxNum")),
                              denominator: Number(v("fxDen")),
                              quotedAt: v("fxDate"),
                              quoteRef: v("fxRef"),
                            },
                          }
                        : {}),
                  };
                  void act("agreement", { agreement });
                }}
              >
                {(
                  [
                    ["agreementId", "معرّف الاتفاق UUID", "text"],
                    ["source", "مرجع الاتفاق الموقع", "text"],
                    ["starts", "تاريخ السريان", "date"],
                    ["ends", "أول يوم خارج السريان", "date"],
                    ["locations", "معرّفات مواقع العهدة مفصولة بفاصلة", "text"],
                    ["items", "أرقام الأصناف مفصولة بفاصلة", "text"],
                    [
                      "rate",
                      "نسبة الاستقطاع بنقاط الأساس (100 = 1٪)",
                      "number",
                    ],
                    ["share", "حصة المواد بنقاط الأساس", "number"],
                    ["offset", "حساب المواد المقابل المتفق عليه", "text"],
                  ] as const
                ).map(([k, label, type]) => (
                  <label key={k}>
                    {label}
                    <input name={k} type={type} required />
                  </label>
                ))}
                <label>
                  وعاء النسبة
                  <select name="basis">
                    <option value="collections">التحصيل</option>
                    <option value="commission">العمولة</option>
                    <option value="agreed_other">وعاء آخر موثّق</option>
                  </select>
                </label>
                <label>
                  <input type="checkbox" name="waste" />
                  يشمل الاتفاق التالف المعتمد
                </label>
                <label>
                  تقييم العملات{" "}
                  <select name="fxBasis">
                    <option value="">عملة الاتفاق الأصلية</option>
                    <option value="posted_invoice">
                      تقييم الفاتورة المرحل بالريال اليمني
                    </option>
                    <option value="signed_rate">
                      سعر تحويل متفق عليه للوحدات الصغرى
                    </option>
                  </select>
                </label>
                <label>
                  عملة المصدر{" "}
                  <select name="fxFrom">
                    <option>SAR</option>
                    <option>USD</option>
                    <option>YER</option>
                  </select>
                </label>
                <label>
                  بسط السعر <input name="fxNum" type="number" min="1" />
                </label>
                <label>
                  مقام السعر <input name="fxDen" type="number" min="1" />
                </label>
                <label>
                  تاريخ السعر <input name="fxDate" type="date" />
                </label>
                <label>
                  مرجع سعر الاتفاق <input name="fxRef" />
                </label>
                <button disabled={busy}>حفظ الاتفاق</button>
              </form>
            </details>
          )}
          {data.permissions.includes("deduction") && (
            <details>
              <summary>ربط استقطاع مثبت بقيد مالي</summary>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const v = (n: string) => String(f.get(n) ?? "").trim();
                  void act("deduction", {
                    agreementId: v("agreementId"),
                    source: {
                      id: v("id"),
                      journalId: Number(v("journalId")),
                      documentRef: v("ref"),
                      basisMinor: Number(v("basis")),
                      availableCommissionMinor: Number(v("available")),
                      serviceDate: v("date"),
                      ...(v("original") ? { originalId: v("original") } : {}),
                    },
                  });
                }}
              >
                <label>
                  الاتفاق
                  <select name="agreementId" required>
                    {data.snapshot.agreementIds.map((id) => (
                      <option key={id}>{id}</option>
                    ))}
                  </select>
                </label>
                {(
                  [
                    ["id", "معرّف مستند الاستقطاع UUID", "text"],
                    ["journalId", "رقم القيد الأصلي", "number"],
                    ["ref", "مرجع السجل الموقّع", "text"],
                    ["basis", "وعاء النسبة بالوحدة النقدية الصغرى", "number"],
                    ["available", "العمولة المتاحة بالوحدة الصغرى", "number"],
                    ["date", "تاريخ الخدمة", "date"],
                    ["original", "معرّف الاستقطاع الأصلي عند العكس", "text"],
                  ] as const
                ).map(([k, label, type]) => (
                  <label key={k}>
                    {label}
                    <input name={k} type={type} required={k !== "original"} />
                  </label>
                ))}
                <button disabled={busy}>توثيق الرابط</button>
              </form>
            </details>
          )}
        </>
      )}
    </section>
  );
}
