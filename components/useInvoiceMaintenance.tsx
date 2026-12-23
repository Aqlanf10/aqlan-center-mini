"use client";

import { useState } from "react";
import { readInvoiceCommandResponse } from "@/lib/invoice-command-transport";
import {
  readInvoiceMaintenanceReceipt,
  readInvoiceMaintenanceRejection,
  type InvoiceMaintenanceCommand,
  type InvoiceMaintenanceSuccess,
} from "@/lib/invoice-maintenance-view";

export const maintenanceButton =
  "min-h-10 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-900 hover:bg-slate-50 disabled:opacity-50";
export const maintenanceInput =
  "mt-1 min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-xs text-slate-900 disabled:bg-slate-100";

export interface InvoiceMaintenanceProps {
  patientId: number;
  invoiceId: number;
  actor?: string;
  allowed?: boolean;
  recovery?: InvoiceMaintenanceCommand | null;
  onRecoveryChange?: (next: InvoiceMaintenanceCommand | null) => void;
  onSuccess?: (result: InvoiceMaintenanceSuccess) => void;
  onCancel: () => void;
}

export function useInvoiceMaintenance(props: InvoiceMaintenanceProps) {
  const actor = props.actor ?? "";
  const allowed = props.allowed ?? true;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InvoiceMaintenanceSuccess | null>(null);
  const [retired, setRetired] = useState(0);

  async function send(command: InvoiceMaintenanceCommand) {
    if (busy || !allowed) return;
    setBusy(true);
    setError(null);
    props.onRecoveryChange?.(command);
    const endpoint =
      command.operation === "archive"
        ? `/api/invoices/${command.invoiceId}/archive`
        : `/api/invoices/${command.invoiceId}/add-service`;
    try {
      const { response, payload } = await readInvoiceCommandResponse((signal) =>
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: command.body,
          signal,
        }),
      );
      if (response.ok) {
        const verified = readInvoiceMaintenanceReceipt(payload, command);
        if (!verified) {
          throw new Error("تعذّر التحقق من إقرار الخادم؛ احتفظ بالطلب نفسه وأعد التحقق.");
        }
        setResult(verified);
        props.onRecoveryChange?.(null);
        props.onSuccess?.(verified);
        return;
      }
      const rejection = readInvoiceMaintenanceRejection(payload, command);
      if (rejection) {
        setError(rejection);
        props.onRecoveryChange?.(null);
        setRetired((count) => count + 1);
        return;
      }
      const msg =
        payload && typeof payload === "object" && "message" in payload && typeof payload.message === "string"
          ? payload.message
          : "تعذّر تأكيد تنفيذ الطلب؛ أعد المحاولة بنفس المفتاح.";
      setError(msg);
      if (response.status >= 400 && response.status < 500 && response.status !== 409) {
        props.onRecoveryChange?.(null);
      } else {
        props.onRecoveryChange?.({ ...command, outcome: "uncertain", message: msg });
      }
    } catch (problem) {
      const message =
        problem instanceof Error
          ? problem.message
          : "انقطع الاتصال قبل تأكيد النتيجة؛ أعد الطلب نفسه.";
      setError(message);
      props.onRecoveryChange?.({ ...command, outcome: "uncertain", message });
    } finally {
      setBusy(false);
    }
  }

  return { busy, allowed, actor, error, result, retired, send };
}

export function InvoiceMaintenanceRecovery({
  recovery,
  busy,
  allowed,
  onRetry,
}: {
  recovery?: InvoiceMaintenanceCommand | null;
  busy: boolean;
  allowed: boolean;
  onRetry: () => void;
}) {
  if (!recovery) return null;
  return (
    <div
      role="alert"
      data-testid="invoice-maintenance-recovery"
      className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
    >
      <p className="font-bold">
        {recovery.message || "يوجد طلب سابق لم تتأكد نتيجته بعد. أعد التحقق بالطلب نفسه قبل بدء عملية جديدة."}
      </p>
      <button
        type="button"
        className={maintenanceButton}
        disabled={busy || !allowed}
        onClick={onRetry}
      >
        {busy ? "جارٍ التحقق…" : "إعادة إرسال الطلب نفسه للتحقق"}
      </button>
    </div>
  );
}
