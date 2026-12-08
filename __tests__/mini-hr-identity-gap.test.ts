import { describe, expect, it } from "vitest";
import { hrIdentityGapReport } from "@/lib/hr-identity-gap-report";
import type { IdentityPreview } from "@/lib/hr-identity-preview-shared";

const sample: IdentityPreview = {
  version: 1, readOnly: true, sourceDigest: "synthetic", previewDigest: "synthetic",
  counts: { create: 0, link: 0, skip: 0, conflict: 1 },
  candidates: [{ key:"staff:11", action:"conflict", userIds:[], partyIds:[], staffIds:[11],
    reasons:["different_parties"], unknowns:[], explicit:false }],
  sources: {
    staff: [{ id:10, label:"موظف اصطناعي أ", userId:1, workStatus:"active", hireDateRecorded:true, salaryTermsComplete:false, contractKind:"commission" },
      { id:11, label:"موظف اصطناعي ب", userId:null, workStatus:"active", hireDateRecorded:true, salaryTermsComplete:false, contractKind:"commission" }],
    accounts: [{ id:1, label:"حساب أ", role:"doctor", active:true, partyId:30 },
      { id:2, label:"حساب ب", role:"doctor", active:true, partyId:31 }],
    parties: [
      { id:30, label:"مرجع جهة حساب", kind:"doctor", active:true },
      { id:31, label:"بلا ربط فعلي", kind:"employee", active:true },
      { id:32, label:"مرجع تاريخي", kind:"doctor", active:true },
      { id:33, label:"مورد خارج النطاق", kind:"supplier", active:true },
    ],
    accountLinks: [{ id:"closed", staffId:11, userId:2, closed:true, openedEventId:"1", closedEventId:"2" }],
    partyLinks: [{ id:"closed", staffId:11, partyId:31, closed:true, openedEventId:"3", closedEventId:"4" }],
    payrollLinks: [{staffId:11,partyId:32}], contracts: [],
  },
};
describe("HR identity gap report", () => {
  it("keeps historical evidence descriptive, ignores closed links, and excludes suppliers", () => {
    const output = hrIdentityGapReport(sample);
    expect(output.accountsWithoutStaff.map(row => row.id)).toEqual([2]);
    expect(output.partiesWithoutStaff.map(row => row.id)).toEqual([31]);
    expect(output.staffMissingLinks).toMatchObject([{
      staff: {id:11}, missingAccount:true, missingParty:false,
      accountSources:[], partySources:["مرجع مسير تاريخي ← جهة #32"],
    }]);
    expect(output.conflicts).toEqual(sample.candidates);
  });
});
