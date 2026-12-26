"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { restoreInvoiceRevision, type InvoiceRevisionCommand } from "@/lib/invoice-revision-view";
import { restoreInvoiceMaintenance, type InvoiceMaintenanceCommand } from "@/lib/invoice-maintenance-view";
import { restoreReconciliationCommand, type ReconciliationDraft } from "@/lib/agreement-reconciliation-view";
import { restoreMoneyCommand, type DurableMoneyCommand } from "@/lib/durable-money-command";
import { restoreHistoricalCorrection, type HistoricalCorrectionCommand } from "@/lib/historical-correction-view";
import {
  acknowledgeFinancialCommand,
  FinancialRecoveryError,
  readFinancialJournal,
  reserveFinancialCommand,
  type FinancialCommand,
  type FinancialRecoveryControl,
} from "@/lib/financial-command-journal";
import type { SessionInfo } from "../SessionProvider";
import { MONEY_JOURNAL_EVENT } from "../useDurableMoneyAttempt";
import { restoreDebtCommand, type DebtRepaymentCommand } from "../DebtRepaymentPanel";
import type { InvoiceCommandState, RetainedInvoiceRecovery } from "./patientLedgerTypes";
import { restoreInvoiceCommand } from "./patientLedgerValidation";

export function useLedgerFinancialRecovery(patientId: number, visitId: number | undefined, session: SessionInfo | null) {
  // A fresh patient/principal/permission owner cannot reuse another owner's read.
  const scope = JSON.stringify([patientId, session, visitId ?? null]);
  const principal = JSON.stringify([session?.username, session?.role]);
  const [recoveries, setRecoveries] = useState<ReadonlyMap<string, RetainedInvoiceRecovery>>(() => new Map());
  const [debtRecoveries, setDebtRecoveries] = useState<ReadonlyMap<string, DebtRepaymentCommand>>(() => new Map());
  const [revisionRecoveries, setRevisionRecoveries] = useState<ReadonlyMap<string, InvoiceRevisionCommand>>(() => new Map());
  const [historicalRecoveries, setHistoricalRecoveries] = useState<ReadonlyMap<string, HistoricalCorrectionCommand>>(() => new Map());
  const [moneyRecoveries, setMoneyRecoveries] = useState<ReadonlyMap<string, DurableMoneyCommand>>(() => new Map());
  const [maintenanceRecoveries, setMaintenanceRecoveries] = useState<ReadonlyMap<string, InvoiceMaintenanceCommand>>(() => new Map());
  const [reconciliationRecoveries, setReconciliationRecoveries] = useState<ReadonlyMap<string, ReconciliationDraft>>(() => new Map());
  const recoveryKey = JSON.stringify([patientId, principal]);
  const recoveryOwner = useMemo(() => ({ scope }), [scope]);
  const recoveryLifetime = useRef<{ owner: object | null; active: boolean }>({ owner: null, active: false });
  const [journal, setJournal] = useState<{ scope: string; revision: number; error: string | null } | null>(null);
  const [restoredCommandKey, setRestoredCommandKey] = useState("");

  useLayoutEffect(() => {
    recoveryLifetime.current = { owner: recoveryOwner, active: true };
    return () => { if (recoveryLifetime.current.owner === recoveryOwner) recoveryLifetime.current.active = false; };
  }, [recoveryOwner]);

  const adoptDurable = useCallback((command: FinancialCommand | null) => {
    if (recoveryLifetime.current.owner !== recoveryOwner || !recoveryLifetime.current.active) return;
    const invoice = command?.kind === "invoice" ? restoreInvoiceCommand(command, patientId) : null;
    const debt = command?.kind === "debt" ? restoreDebtCommand(command, patientId, session?.username ?? "") : null;
    const revision = command?.kind === "invoice-correction" ? restoreInvoiceRevision(command, patientId, session?.username ?? "") : null;
    const historical = command?.kind === "historical-correction" ? restoreHistoricalCorrection(command, patientId, session?.username ?? "") : null;
    const money = command && (command.kind === "collection" || command.kind === "receipt-correction") ? restoreMoneyCommand(command, patientId, session?.username ?? "") : null;
    const reconciliation = command?.kind === "agreement-reconciliation" ? restoreReconciliationCommand(command, patientId, session?.username ?? "") : null;
    const maintenance = command?.kind === "invoice-maintenance" ? restoreInvoiceMaintenance(command, patientId, session?.username ?? "") : null;
    if (command && !invoice && !debt && !revision && !historical && !money && !reconciliation && !maintenance) throw new FinancialRecoveryError("invalid");
    setRecoveries(current => { const next = new Map(current); if (invoice) next.set(recoveryKey, { patientId, principal, command: invoice }); else next.delete(recoveryKey); return next; });
    setDebtRecoveries(current => { const next = new Map(current); if (debt) next.set(recoveryKey, debt); else next.delete(recoveryKey); return next; });
    setRevisionRecoveries(current => { const next = new Map(current); if (revision) next.set(recoveryKey, revision); else next.delete(recoveryKey); return next; });
    setHistoricalRecoveries(current => { const next = new Map(current); if (historical) next.set(recoveryKey, historical); else next.delete(recoveryKey); return next; });
    setMoneyRecoveries(current => { const next = new Map(current); if (money) next.set(recoveryKey, money); else next.delete(recoveryKey); return next; });
    setReconciliationRecoveries(current => { const next = new Map(current); if (reconciliation) next.set(recoveryKey, reconciliation); else next.delete(recoveryKey); return next; });
    setMaintenanceRecoveries(current => { const next = new Map(current); if (maintenance) next.set(recoveryKey, maintenance); else next.delete(recoveryKey); return next; });
    setRestoredCommandKey(invoice ? command!.key : "");
  }, [patientId, principal, recoveryKey, recoveryOwner, session?.username, setRecoveries, setDebtRecoveries, setRevisionRecoveries, setHistoricalRecoveries, setMoneyRecoveries, setReconciliationRecoveries, setMaintenanceRecoveries]);

  useEffect(() => {
    if (!session?.username) return;
    let active = true, generation = 0;
    const read = () => {
      const request = ++generation;
      void readFinancialJournal({ actor: session.username, patientId }).then(saved => {
        if (!active || request !== generation) return;
        adoptDurable(saved.command); setJournal({ scope, revision: saved.revision, error: null });
      }).catch(() => { if (active && request === generation) setJournal({ scope, revision: 0, error: new FinancialRecoveryError("unavailable").message }); });
    };
    read(); window.addEventListener(MONEY_JOURNAL_EVENT, read);
    return () => { active = false; window.removeEventListener(MONEY_JOURNAL_EVENT, read); };
  }, [scope, patientId, session?.username, adoptDurable]);

  const financialRecovery: FinancialRecoveryControl = {
    ready: journal?.scope === scope && !journal.error && !reconciliationRecoveries.has(recoveryKey),
    revision: journal?.scope === scope ? journal.revision : 0,
    error: journal?.scope === scope ? journal.error : null,
    reserve: async (command, revision) => {
      if (!session || journal?.scope !== scope || journal.error || recoveryLifetime.current.owner !== recoveryOwner || !recoveryLifetime.current.active) return false;
      try {
        const saved = await reserveFinancialCommand({ actor: session.username, patientId }, revision, command);
        if (recoveryLifetime.current.owner !== recoveryOwner || !recoveryLifetime.current.active) return false;
        if (saved.command?.key !== command.key || saved.command.kind !== command.kind || saved.command.original !== command.original) {
          adoptDurable(saved.command); setJournal({ scope, revision: saved.revision, error: null }); return false;
        }
        return true;
      } catch (error) {
        if (recoveryLifetime.current.owner === recoveryOwner && recoveryLifetime.current.active) setJournal({ scope, revision, error: error instanceof FinancialRecoveryError ? error.message : new FinancialRecoveryError("unavailable").message });
        return false;
      }
    },
    acknowledge: async command => {
      if (!session) throw new FinancialRecoveryError("unavailable");
      const saved = await acknowledgeFinancialCommand({ actor: session.username, patientId }, command);
      if (recoveryLifetime.current.owner === recoveryOwner && recoveryLifetime.current.active) setJournal({ scope, revision: saved.revision, error: null });
    },
  };

  const guardOwner = () => recoveryLifetime.current.owner === recoveryOwner && recoveryLifetime.current.active;
  const recovery = recoveries.get(recoveryKey) ?? null;
  const reconciliationRecovery = reconciliationRecoveries.get(recoveryKey) ?? null;
  const debtRecovery = debtRecoveries.get(recoveryKey) ?? null;
  const moneyRecovery = moneyRecoveries.get(recoveryKey) ?? null;
  const historicalRecovery = historicalRecoveries.get(recoveryKey) ?? null;
  const maintenanceRecovery = maintenanceRecoveries.get(recoveryKey) ?? null;
  const revisionRecovery = revisionRecoveries.get(recoveryKey) ?? null;

  return {
    scope,
    principal,
    financialRecovery,
    restoredCommandKey,
    recovery,
    reconciliationRecovery,
    debtRecovery,
    moneyRecovery,
    historicalRecovery,
    maintenanceRecovery,
    revisionRecovery,
    changeDebtRecovery: (command: DebtRepaymentCommand | null) => {
      if (!guardOwner()) return;
      setDebtRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, command); else next.delete(recoveryKey); return next; });
    },
    onMoneyRecoveryChange: (command: DurableMoneyCommand | null) => {
      if (!guardOwner()) return;
      setMoneyRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, command); else next.delete(recoveryKey); return next; });
    },
    onHistoricalRecoveryChange: (command: HistoricalCorrectionCommand | null) => {
      if (!guardOwner()) return;
      setHistoricalRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, command); else next.delete(recoveryKey); return next; });
    },
    onMaintenanceRecoveryChange: (command: InvoiceMaintenanceCommand | null) => {
      if (!guardOwner()) return;
      setMaintenanceRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, command); else next.delete(recoveryKey); return next; });
    },
    onRevisionRecoveryChange: (command: InvoiceRevisionCommand | null) => {
      if (!guardOwner()) return;
      setRevisionRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, command); else next.delete(recoveryKey); return next; });
    },
    onRecoveryChange: (command: InvoiceCommandState | null) => {
      if (!guardOwner()) return;
      setRecoveries(current => { const next = new Map(current); if (command) next.set(recoveryKey, { patientId, principal, command }); else next.delete(recoveryKey); return next; });
    },
  };
}
