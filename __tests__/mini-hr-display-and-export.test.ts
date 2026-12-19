import { afterEach, describe, expect, it, vi } from "vitest";
import { formatHrReportMetric, METRIC_UNAVAILABLE_LABEL } from "@/components/hr/ReportsPanel";
import { confirmTopLevelOrInline, isEmbeddedPreviewFrame, promptTopLevelOrInline } from "@/lib/hr-inline-dialog";
import { hrCsvFile } from "@/lib/hr-safe-csv";

afterEach(() => vi.unstubAllGlobals());

describe("Mini HR port", () => {
  it("displays zero counts without treating withheld metrics as zero", () => {
    expect(formatHrReportMetric(0, "يوم")).toBe("0 يوم");
    for (const missing of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatHrReportMetric(missing)).toBe(METRIC_UNAVAILABLE_LABEL);
    }
  });
  it("produces Arabic Windows CSV with safely quoted employee fields", () => {
    const result = hrCsvFile(["الموظف", "القيمة"], [["أحمد، تجريبي", 0], ["ملاحظة, اصطناعية", 12], ["اسم فيه \"اقتباس\"", 1]]);
    expect(result.startsWith("\uFEFFالموظف,القيمة\r\n")).toBe(true);
    expect(result).toContain("\"ملاحظة, اصطناعية\",12\r\n");
    expect(result).toContain("\"اسم فيه \"\"اقتباس\"\"\",1\r\n");
  });
  it("exports a formula-like value as literal text and preserves numeric cells", () => {
    const result = hrCsvFile(["مدخل", "مبلغ"], [["=1+1", -12], ["  @اقتراح", 0]]);
    expect(result).toContain("'=1+1,-12\r\n");
    expect(result).toContain("'  @اقتراح,0\r\n");
  });
  it("uses embedded confirmation and reason input without triggering browser modals", () => {
    const confirm = vi.fn();
    const prompt = vi.fn();
    vi.stubGlobal("window", { self: {}, top: {} });
    vi.stubGlobal("confirm", confirm);
    vi.stubGlobal("prompt", prompt);
    expect(isEmbeddedPreviewFrame()).toBe(true);
    expect(confirmTopLevelOrInline("تأكيد")).toBe("inline");
    expect(promptTopLevelOrInline("السبب")).toBe("inline");
    expect(confirm).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });
  it("preserves cancel from top-level dialogs", () => {
    const same = {};
    vi.stubGlobal("window", { self: same, top: same });
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    vi.stubGlobal("prompt", vi.fn().mockReturnValue(null));
    expect(confirmTopLevelOrInline("تأكيد")).toBe(false);
    expect(promptTopLevelOrInline("السبب")).toBeNull();
  });
});
