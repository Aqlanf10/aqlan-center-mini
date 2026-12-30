import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AccountSummaryCard,
  LabAndDocumentsCard,
  UpcomingAppointmentsCard,
  VisitJourneyTracker,
} from "@/app/patients/[id]/reception-workspace/SummaryCards";
import type { ReceptionSummaryAccount, ReceptionSummaryLab } from "@/app/api/patients/[id]/reception-read";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const noop = () => {};
const account: ReceptionSummaryAccount = {
  balances: [{ currency: "YER", dueMinor: 1000, paidMinor: 200, scheduledDueMinor: null, otherMinor: 0 }],
  openInvoicesCount: 1,
  canCollect: true,
  canPrintOwnReceipts: false,
  canCancelMistakenInvoices: false,
};
const lab: ReceptionSummaryLab = {
  readyCount: 1,
  openCount: 2,
  items: [{ id: 7, labName: "SYNTHETIC LAB", workType: "SYNTHETIC WORK", status: "ready", dueDate: "2027-01-01" }],
};
describe("Reception summary after moving components", () => {
  it("keeps permission-dependent booking actions and empty state", () => {
    const render = (allowed: boolean) => renderToStaticMarkup(
      <UpcomingAppointmentsCard appointments={[]} totalCount={0} canCreateAppointments={allowed} onOpenTab={noop} onBookNew={noop} />,
    );
    expect(render(true)).toContain("حجز موعد جديد");
    expect(render(false)).not.toContain("حجز موعد جديد");
    expect(render(false)).toContain('aria-label="المواعيد القادمة"');
  });
  it("keeps collection button scoped to live permission, even when server projection permits it", () => {
    const render = (allowed: boolean) => renderToStaticMarkup(
      <AccountSummaryCard patientId={42} account={account} canCollect={allowed} onCollect={noop} onOpenAccountTab={noop} />,
    );
    expect(render(true)).toContain("تحصيل دفعة");
    expect(render(false)).not.toContain("تحصيل دفعة");
    expect(render(false)).toContain('aria-label="ملخص حساب المريض"');
  });
  it("shows only permitted laboratory and upload content", () => {
    const render = (showLab: boolean, showDocuments: boolean) => renderToStaticMarkup(
      <LabAndDocumentsCard labSummary={lab} canViewLabOrders={showLab} canUploadXrays={showDocuments} onOpenLabTab={noop} onOpenDocumentsTab={noop} />,
    );
    expect(render(false, false)).toBe("");
    expect(render(true, false)).toContain("SYNTHETIC LAB");
    expect(render(true, false)).not.toContain("المستندات والأشعة الخارجية");
    expect(render(false, true)).not.toContain("SYNTHETIC LAB");
    expect(render(false, true)).toContain("المستندات والأشعة الخارجية");
  });
  it("prevents starting visits when permission is absent", () => {
    const render = (allowed: boolean) => renderToStaticMarkup(
      <VisitJourneyTracker openVisit={null} hasTodayAppointment={false} plannedVisitsCount={0}
        canCreateVisits={allowed} startingVisit={false} startVisitError="" onStartVisit={noop}
        onOpenTodayTab={noop} onOpenAppointmentsTab={noop} />,
    );
    expect(render(true)).toContain("بدء زيارة اليوم");
    expect(render(false)).not.toContain("بدء زيارة اليوم");
    expect(render(false)).toContain('aria-label="زيارة اليوم وحالة الانتظار"');
  });
  it("preserves static imports through the extracted files", () => {
    for (const file of ["SummaryCards.tsx", "ReceptionContactEditor.tsx", "ExternalUploadWorkspace.tsx", "styles.ts"]) {
      const src = readFileSync(resolve(process.cwd(), "app/patients/[id]/reception-workspace", file), "utf8");
      expect(src).not.toContain('from "next/dynamic"');
      expect(src).not.toMatch(/\bimport\s*\(/);
    }
  });
});
