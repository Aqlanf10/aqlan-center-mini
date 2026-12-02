"use client";

import { StaffFinancialDocuments } from "./StaffFinancialDocuments";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { StaffInvoiceMaintenance } from "./StaffInvoiceMaintenance";
import { InvoiceCancellation } from "@/components/InvoiceCancellation";
import { CollectPaymentModal } from "@/components/CollectPaymentModal";
import { CURRENCIES, CURRENCY_LABEL, formatMoney, isCurrency, parseAmount, type Currency } from "@/lib/money";
import { acknowledgeFinancialCommand, readFinancialJournal, reserveFinancialCommand, type FinancialCommand } from "@/lib/financial-command-journal";
import { readInvoiceCommandResponse } from "@/lib/invoice-command-transport";
import type { LabPricingRule } from "@/lib/lab";

type Patient = {id: number; fullName: string; patientNumber: string; balances?: {currency: Currency; dueMinor: number}[]};
type Rule = Pick<LabPricingRule, "partyName" | "serviceName" | "costMinor" | "costCurrency" | "effectiveFrom" | "effectiveTo">;
type InvoiceIntent = {patientId: number; idempotencyKey: string; currency: Currency; items: [{description: string; price: string; priceReason: string}]};
const field = "min-h-11 rounded-lg border border-slate-400 bg-white px-3";
const button = "min-h-11 rounded-lg bg-navy-800 px-4 font-bold text-white disabled:opacity-50";
const card = "space-y-4 rounded-xl border border-slate-200 bg-white p-4";

function StandaloneInvoice({ patient, actor, onIssued }: { patient: Patient; actor: string; onIssued: () => void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef(false);
  const revision = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void readFinancialJournal({ actor, patientId: patient.id }).then(saved => {
      if (!mounted) return;
      revision.current = saved.revision;
      setReady(!saved.command || saved.command.kind === "standalone-invoice");
      if (saved.command) setNotice(saved.command.kind === "standalone-invoice"
        ? "توجد فاتورة محفوظة. استعد بياناتها للتحقق من نتيجتها."
        : "يوجد طلب مالي آخر لهذا المريض. أكمل الطلب في شاشة الحساب أولًا.");
    }).catch(() => { if (mounted) setNotice("تعذّر قراءة سجل المحاولات في المتصفح."); });
    return () => { mounted = false; };
  }, [actor, patient.id]);
  async function issue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (active.current || confirmed || !ready || revision.current === null) return;
    const form = new FormData(e.currentTarget);
    const currency = form.get("currency");
    const price = String(form.get("price") ?? "").trim();
    const description = String(form.get("description") ?? "").trim();
    const priceReason = String(form.get("reason") ?? "").trim();
    if (!isCurrency(currency) || (parseAmount(price, currency) ?? 0) <= 0 || !description || priceReason.length < 3) {
      setNotice("أدخل البند وسعره الموجب وسبب السعر اليدوي."); return;
    }
    active.current = true;
    setBusy(true); setNotice("");
    try {
      const scope = { actor, patientId: patient.id };
      const journal = await readFinancialJournal(scope);
      if (journal.command && journal.command.kind !== "standalone-invoice") {
        setNotice("يوجد طلب مالي آخر لهذا المريض. أكمله في شاشة الحساب أولًا."); return;
      }
      const intent: InvoiceIntent = journal.command ? JSON.parse(journal.command.original) : {
        patientId: patient.id, currency, items: [{ description, price, priceReason }], idempotencyKey: crypto.randomUUID(),
      };
      if (intent.patientId !== patient.id || intent.currency !== currency || intent.items.length !== 1
        || intent.items[0].price !== price || intent.items[0].description !== description || intent.items[0].priceReason !== priceReason) {
        setNotice("توجد فاتورة لم تتأكد نتيجتها. استعد المحاولة المحفوظة قبل تغيير البنود."); return;
      }
      const original = JSON.stringify(intent);
      const command: FinancialCommand = {kind:"standalone-invoice", key:intent.idempotencyKey, original, payload:original};
      const claim = await reserveFinancialCommand(scope, revision.current, command);
      if (claim.command?.key !== command.key || claim.command.original !== original) {
        setNotice("توجد عملية مالية محفوظة في نافذة أخرى. تحقق من نتيجتها أولًا."); return;
      }
      const {response, payload} = await readInvoiceCommandResponse(signal => fetch("/api/invoices", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: original, signal }));
      const saved = payload as {message?:string; patientId?: number; baseCurrency?: Currency; totalMinor?:number; id?:number; invoiceNumber?:string;
        discountMinor?:number; items?:{quantity:number; description:string; totalMinor:number; serviceId:number|null}[]};
      if (!response.ok) {
        setNotice(saved.message ?? "تعذّر تأكيد إصدار الفاتورة."); return;
      }
      if (saved.patientId !== patient.id || saved.baseCurrency !== currency || saved.totalMinor !== parseAmount(price, currency)
        || typeof saved.id !== "number" || !Number.isSafeInteger(saved.id) || saved.id <= 0 || typeof saved.invoiceNumber !== "string"
        || !saved.invoiceNumber || saved.discountMinor !== 0 || saved.items?.length !== 1
        || saved.items[0].quantity !== 1 || saved.items[0].serviceId !== null || saved.items[0].description !== description
        || saved.items[0].totalMinor !== saved.totalMinor) {
        throw new Error("unexpected invoice");
      }
      const acknowledged = await acknowledgeFinancialCommand(scope, command);
      revision.current = acknowledged.revision; setConfirmed(true);
      setNotice(`صدرت الفاتورة ${saved.invoiceNumber} بمبلغ ${formatMoney(saved.totalMinor, currency)}.`); onIssued();
    } catch { setNotice("تعذّر تأكيد النتيجة. أعد المحاولة المحفوظة نفسها."); }
    finally { active.current = false; setBusy(false); }
  }
  async function restore(form: HTMLFormElement) {
    try {
      const { command } = await readFinancialJournal({ actor, patientId: patient.id });
      if (command?.kind !== "standalone-invoice") { setNotice("لا توجد محاولة محفوظة."); return; }
      const intent: InvoiceIntent = JSON.parse(command.original);
      if (intent.patientId !== patient.id || !isCurrency(intent.currency)) return;
      for (const [name, value] of Object.entries({currency: intent.currency, description: intent.items[0].description,
        price: intent.items[0].price, reason: intent.items[0].priceReason})) {
        const control = form.elements.namedItem(name) as HTMLInputElement;
        control.value = value;
      }
      setNotice("استُعيدت البيانات. تحقق منها ثم اضغط إصدار الفاتورة.");
    } catch { setNotice("تعذّر قراءة المحاولة المحفوظة."); }
  }
  return <form className={card} onSubmit={issue}><h2 className="text-lg font-bold">فاتورة مريض</h2>
    <fieldset disabled={busy || confirmed || !ready} className="flex flex-wrap gap-3">
      <label>وصف البند <input className={field} required maxLength={160} name="description" /></label>
      <label>العملة <select className={field} name="currency">{CURRENCIES.map(c=><option key={c} value={c}>{CURRENCY_LABEL[c]}</option>)}</select></label>
      <label>سعر البند <input className={field} name="price" inputMode="decimal" required /></label>
      <label>سبب السعر اليدوي <input className={field} name="reason" minLength={3} maxLength={300} required /></label>
      <button className={button}>إصدار الفاتورة</button>
      <button type="button" className={field} onClick={e=>void restore(e.currentTarget.form!)}>استعادة محاولة سابقة</button>
    </fieldset>
    {notice && <p role="status">{notice}</p>}
    {confirmed && <button type="button" className={field} onClick={e => { e.currentTarget.form?.reset(); setConfirmed(false); setNotice(""); }}>فاتورة جديدة</button>}
  </form>;
}

export function StaffFinanceWorkspace({ allowed, actor, initialPatientId }: {allowed: string[]; actor: string; initialPatientId: string}) {
  const may = (key: string) => allowed.includes(key);
  const balance = may("finance.patient-ledger.view"), issue = may("finance.invoices.create"), collect = may("finance.payments.collect");
  const ownPrint = may("finance.receipts.print-own"), otherPrint = may("finance.receipts.print-others");
  const [id, setId] = useState(initialPatientId);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [receiptId, setReceiptId] = useState("");
  const [collecting, setCollecting] = useState(false);
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [notice, setNotice] = useState("");
  const serial = useRef(0);
  async function loadPatient(preserve = false) {
    const request = ++serial.current;
    if (!preserve) setPatient(null);
    setNotice(""); setCollecting(false);
    try {
      const res = await fetch(`/api/patients/${encodeURIComponent(id)}/balance${balance ? "" : "?view=identity"}`, { cache: "no-store" });
      const next = await res.json();
      if (request !== serial.current) return;
      if (!res.ok || next.id !== Number(id)) { setPatient(null); setNotice(next.message ?? "تعذّر قراءة المريض."); return; }
      setPatient(next);
    } catch { if (request === serial.current) setNotice("تعذّر تحميل بيانات المريض."); }
  }
  async function loadRules() {
    setRules(null); setNotice("");
    try {
      const res = await fetch("/api/lab/pricing", { cache: "no-store" });
      const next = await res.json();
      if (!res.ok || !Array.isArray(next.rules)) throw new Error();
      setRules(next.rules);
    } catch { setNotice("تعذّر عرض أسعار المختبر."); }
  }
  return <main dir="rtl" className="mx-auto max-w-4xl space-y-5 p-5"><h1 className="text-2xl font-bold">عمليات الموظف المالية</h1>
    <StaffFinancialDocuments allowed={allowed} />
    {(balance || issue || collect) && <form className={card} onSubmit={e=>{e.preventDefault(); void loadPatient();}}>
      <label>معرّف المريض <input className={field} required inputMode="numeric" pattern="[1-9][0-9]*" value={id} onChange={e=>{
        ++serial.current; setId(e.target.value); setPatient(null); setCollecting(false); setNotice(""); }} /></label>
      <button className={button}>فتح المريض</button></form>}
    {patient && <section className={card}><h2 className="text-lg font-bold">{patient.fullName}</h2><p>رقم الملف <bdi>{patient.patientNumber}</bdi></p>
      {balance && <ul>{patient.balances?.map(row=><li key={row.currency}>{row.dueMinor < 0 ? "رصيد دائن" : "متبقي"} · {formatMoney(Math.abs(row.dueMinor), row.currency)}</li>)}</ul>}
      {collect && <button className={button} onClick={()=>setCollecting(true)}>تحصيل دفعة على الحساب</button>}
      {collect && <CollectPaymentModal patientId={patient.id} patientName={patient.fullName} isOpen={collecting} onClose={()=>setCollecting(false)}
        canPrintOwnReceipts={ownPrint} onSuccess={receipt=>{ setCollecting(false); setReceiptId(String(receipt)); void loadPatient(); }} />}
    </section>}
    {patient && issue && <StandaloneInvoice key={patient.id} actor={actor} patient={patient}
      onIssued={()=>{ if (balance) void loadPatient(true); }} />}
    {(ownPrint || otherPrint) && <section className={card}><h2 className="font-bold">طباعة سند قبض</h2>
      <label>معرّف السند <input className={field} inputMode="numeric" value={receiptId} onChange={e=>setReceiptId(e.target.value)} /></label>
      {/^[1-9][0-9]*$/.test(receiptId) && <a className={field} href={`/print/receipt/${receiptId}`} target="_blank" rel="noopener">فتح السند للطباعة</a>}
    </section>}
    {may("finance.lab-price-list.view") && <section className={card}><button className={field} onClick={()=>void loadRules()}>عرض أسعار تكلفة المختبر</button>
      {rules && (rules.length ? <table className="w-full text-start"><thead><tr>{["المختبر","الخدمة","التكلفة","من","حتى"].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{rules.map((r,i)=><tr key={i}><td>{r.partyName}</td><td>{r.serviceName}</td><td>{formatMoney(r.costMinor,r.costCurrency)}</td><td>{r.effectiveFrom}</td><td>{r.effectiveTo ?? "مستمر"}</td></tr>)}</tbody>
      </table> : <p>لا توجد أسعار مسجلة.</p>)}</section>}
    {may("finance.invoices.correct") && <StaffInvoiceMaintenance action="correct" />}
    {may("finance.invoices.mark-paid") && <StaffInvoiceMaintenance action="mark-paid" />}
    {may("finance.invoices.cancel") && <InvoiceCancellation />}
    {may("finance.clinic-revenue-summary.view") && <a className={field} href="/finance/reports">فتح ملخص إيرادات العيادة</a>}
    {notice && <p role="status">{notice}</p>}
  </main>;
}
