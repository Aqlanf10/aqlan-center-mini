import { parseAmount, type Currency } from "@/lib/money";
import { invoiceOfferedPrice, INVOICE_ZERO_CONVERSION_MESSAGE } from "@/lib/invoice-price-quote";
import { invoiceCatalogPrice } from "@/lib/invoice-catalog-price";
import { lineLinkage, validateLineSite, type ToothScopeMode } from "@/lib/invoice-clinical-linkage";
import type { InvoiceTemplatePreview } from "@/lib/invoice-template";
import type {
  InvoiceTemplateReceiptExpectation,
  InvoiceTemplateReceiptExpectedLine,
} from "@/lib/invoice-template-receipt";
import type { InvoiceTemplateDraft } from "../InvoiceTemplatePicker";
import type { InvoiceTemplatePreviewRow } from "../dental/invoice-template-preview";
import { invoiceLineInputProblem } from "../dental/invoice-preview-state";
import type { InvoiceSelectionPreviewState } from "../dental/invoice-selection-state";
import { invoiceToothMode, toothPayload } from "../dental/invoice-tooth-selection";
import type { InvoiceRow, Ledger, Service } from "./patientLedgerTypes";

export type PreviewStateWithTemplate = InvoiceSelectionPreviewState & {
  owner: object;
  template?: InvoiceTemplatePreview;
  rows?: InvoiceTemplatePreviewRow[];
};

export function computeSelectorServices(services: Service[], currency: Currency) {
  return services.map(service => {
    const price = invoiceOfferedPrice(service, currency);
    return {
      ...service,
      priceConfigured: price !== null,
      priceIn: {
        [currency]: {
          minor: price,
          source: service.invoiceQuotes?.[currency]?.source ?? (price === null ? "none" as const : "catalog" as const),
        },
      },
    };
  });
}

export function computeManualTotal(rows: InvoiceRow[], services: Service[], currency: Currency) {
  return rows.reduce((sum, row) => {
    const service = services.find((item) => String(item.id) === row.serviceId);
    const typed = row.price.trim() ? parseAmount(row.price, currency) : null;
    const unit = typed ?? (service ? invoiceOfferedPrice(service, currency) : null) ?? 0;
    const quantity = Math.max(1, Math.round(Number(row.quantity) || 1));
    return sum + unit * quantity;
  }, 0);
}

export function computeRowPreviewAmount(row: InvoiceRow, services: Service[], currency: Currency) {
  const service = services.find((item) => String(item.id) === row.serviceId);
  const typed = row.price.trim() ? parseAmount(row.price, currency) : null;
  const unit = typed ?? (service ? invoiceOfferedPrice(service, currency) : null) ?? 0;
  return unit * Math.max(1, Math.round(Number(row.quantity) || 1));
}

export function computeInputProblems(rows: InvoiceRow[], services: Service[], currency: Currency) {
  const serviceOf = (serviceId: string) => services.find((item) => String(item.id) === serviceId);
  return rows.map(row => {
    if (!row.serviceId && !row.description.trim()) return null;
    const service = serviceOf(row.serviceId);
    const catalogue = service ? invoiceOfferedPrice(service, currency) : null;
    if (service?.invoiceQuotes?.[currency]?.source === "converted" && service.invoiceQuotes[currency]?.minor === 0
      && (!row.price.trim() || (parseAmount(row.price, currency) ?? 0) <= 0)) return INVOICE_ZERO_CONVERSION_MESSAGE;
    if (service && invoiceCatalogPrice(service, currency) === null
      && !(service.invoiceQuotes?.[currency]?.source === "converted" && parseAmount(row.price, currency) === catalogue)
      && (row.priceReason.trim().length < 3) && row.price.trim() && (parseAmount(row.price, currency) ?? 0) > 0) return "اكتب سبب التسعير اليدوي لهذه الخدمة قبل الحفظ.";
    if (service && catalogue === null && (!row.price.trim() || (parseAmount(row.price, currency) ?? 0) <= 0)) {
      return "لا يوجد سعر مقرر بهذه العملة؛ اكتب قيمة الاتفاق صراحةً أو اطلب تسعير الخدمة. لا يُحفظ سعر صفري تلقائيًا.";
    }
    return invoiceLineInputProblem({ price: row.price, quantity: row.quantity, currency, servicePriceMinor: catalogue });
  });
}

export function computeApplicableAdvanceMinor(params: {
  historical: boolean;
  availableAdvances?: Ledger["availableAdvances"];
  currency: Currency;
  existingPlanId: number | null;
  selectedItemIds: ReadonlyMap<string, number>;
  currentPreview: PreviewStateWithTemplate | null;
}) {
  const { historical, availableAdvances, currency, existingPlanId, selectedItemIds, currentPreview } = params;
  if (historical || !availableAdvances) return 0;
  let totalAdvance = currency === "YER" ? Math.max(0, availableAdvances.generalYerMinor) : 0;
  const planIds = new Set<number>();
  if (existingPlanId !== null) planIds.add(existingPlanId);
  if (currentPreview?.selections?.itemChoices) {
    for (const [rowKey, chosenItemId] of selectedItemIds) {
      const match = currentPreview.selections.itemChoices.get(rowKey)?.find((choice) => choice.id === chosenItemId);
      if (match) planIds.add(match.planId);
    }
  }
  for (const pid of planIds) {
    const entry = availableAdvances.byPlanId[String(pid)];
    if (entry && entry.currency === currency && entry.availableMinor > 0) {
      totalAdvance += entry.availableMinor;
    }
  }
  return totalAdvance;
}

export function buildExpectedInvoiceReceipt(params: {
  templateDraft: InvoiceTemplateDraft | null;
  currentTemplate: InvoiceTemplatePreview | null;
  currentPreview: PreviewStateWithTemplate | null;
  templatePreviewBlocked: boolean;
  clinicalPreviewBlocked: boolean;
  discountInvalid: boolean;
  repaymentOk: boolean;
  repaymentValue: InvoiceTemplateReceiptExpectation["repaymentTerms"];
  rows: InvoiceRow[];
  services: Service[];
  currency: Currency;
  authority: object;
  patientId: number;
  visitId?: number;
  discountMinor: number;
  existingPlanId: number | null;
}): InvoiceTemplateReceiptExpectation | null {
  const {
    templateDraft, currentTemplate, currentPreview, templatePreviewBlocked,
    clinicalPreviewBlocked, discountInvalid, repaymentOk, repaymentValue,
    rows, services, currency, authority, patientId, visitId, discountMinor, existingPlanId,
  } = params;
  if (templateDraft && (!currentTemplate || !currentPreview || templatePreviewBlocked) || clinicalPreviewBlocked || discountInvalid || !repaymentOk) return null;
  const serviceOf = (serviceId: string) => services.find((item) => String(item.id) === serviceId);
  const modeOf = (row: InvoiceRow): ToothScopeMode => invoiceToothMode(serviceOf(row.serviceId)?.category);
  const expectedLines: InvoiceTemplateReceiptExpectedLine[] = [];
  const append = (
    source: "manual" | "template",
    value: { serviceId: number | null; doctorId: number | null; description: string; quantity: number; unitPriceMinor: number; toothCode: number | null; surfaces: string | null },
    key: string,
    category: string | null,
  ) => {
    const linkage = lineLinkage({ serviceId: value.serviceId, category });
    const proof = currentPreview?.byRow.get(key);
    const scheduled = source === "template" || linkage.kind === "clinical";
    if (scheduled && (!proof?.item || !proof.case || proof.case.mode === "choose")) return false;
    const planItem: InvoiceTemplateReceiptExpectedLine["planItem"] = !scheduled ? { mode: "none" }
      : proof!.item!.mode === "existing" && proof!.item!.id !== null ? { mode: "existing", id: proof!.item!.id } : { mode: "new" };
    let caseChoice: InvoiceTemplateReceiptExpectedLine["case"] = !scheduled || proof!.case!.mode === "none" ? { mode: "none" }
      : proof!.case!.mode === "existing" && proof!.case!.id !== null ? { mode: "existing", id: proof!.case!.id }
      : proof!.case!.mode === "bridge" ? { mode: "bridge" } : { mode: "new" };
    if (source === "manual" && linkage.kind === "clinical" && linkage.specialty === "restorative" && planItem.mode === "existing" && caseChoice.mode === "none") {
      const candidate = currentPreview?.selections?.itemChoices.get(key)?.find(one => one.id === planItem.id);
      if (!candidate) return false;
      if (candidate.clinicalCaseId !== null) caseChoice = { mode: "existing", id: candidate.clinicalCaseId };
    }
    expectedLines.push({
      source, ...value, kind: linkage.kind, specialty: linkage.kind === "clinical" ? linkage.specialty : null,
      scheduled, planItem, case: caseChoice,
    });
    return true;
  };
  for (const row of rows.filter(one => one.serviceId || one.description.trim())) {
    const service = serviceOf(row.serviceId);
    const fields = toothPayload(modeOf(row), row);
    const site = validateLineSite({ category: service?.category ?? null, ...fields, toothCode: fields.toothCode ?? null });
    const price = row.price.trim() ? parseAmount(row.price, currency) : service ? invoiceOfferedPrice(service, currency) : null;
    if (!site.ok || price === null || !append("manual", {
      serviceId: service?.id ?? null, doctorId: row.doctorId ? Number(row.doctorId) : null,
      description: service?.name ?? row.description.trim().slice(0, 160), quantity: Math.max(1, Math.round(Number(row.quantity) || 1)), unitPriceMinor: price,
      toothCode: site.site.toothCode, surfaces: site.site.surfaces,
    }, row.key, service?.category ?? null)) return null;
  }
  for (const line of currentTemplate?.lines ?? []) {
    const key = currentPreview?.rows?.[line.line]?.key, service = services.find(one => one.id === line.serviceId);
    if (!key || !service || !append("template", {
      serviceId: line.serviceId, doctorId: line.doctorId, description: line.description,
      quantity: line.quantity, unitPriceMinor: line.unitPriceMinor, toothCode: line.toothCode, surfaces: line.surfaces,
    }, key, service.category)) return null;
  }
  return {
    owner: authority, patientId, ...(visitId !== undefined ? { visitId } : {}), currency, discountMinor, note: null,
    expectedPlanId: existingPlanId, lines: expectedLines, repaymentTerms: repaymentValue,
  };
}
