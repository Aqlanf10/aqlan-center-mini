import { expect, it } from "vitest";
import { calculateMiniCastDraft } from "@/lib/mini-ortho-cast-input";

const widths = Object.fromEntries([1, 2, 3, 4].flatMap(q =>
  [1, 2, 3, 4, 5, 6].map(t => [q * 10 + t, q <= 2 ? 8 : 7])));

it("checks a 24-tooth reference including a zero discrepancy and both excess directions", () => {
  const draft = calculateMiniCastDraft({
    stage: "permanent", toothWidths: widths, spaceAvailableUpper: 80, spaceAvailableLower: 68,
    measurements: {
      curveOfSpee: 2, premolarBasalWidthU: 40, littleContacts: [0, 0, 1, 2, 3],
      flWidths: { 41: 8, 42: 10, 31: 7, 32: 8 }, overjet: 0,
    },
  }, "permanent");
  // 42 - .772*48 = 4.944, 96 - 84/.913 = 3.9956. SI = 32, Pont = 3200/80 and 3200/64, apical base = 40/96.
  expect(draft).toMatchObject({ ok: true, computed: {
    bolton: { u6: 48, l6: 42, u12: 96, l12: 84, u10: 80, l10: 70,
      anteriorRatio: 87.5, overallRatio: 87.5, anteriorExcess: 4.9, anteriorExcessArch: "lower",
      overallExcess: 4, overallExcessArch: "upper", upperDiscrepancy: 0, lowerDiscrepancy: -2 },
    careyNetLower: -3, siUpper: 32, pontPremolarIdeal: 40, pontMolarIdeal: 50,
    linderPremolarIdeal: 37.6, linderMolarIdeal: 49.2, korkhausIdealLu: 20, ashleyHowePct: 41.7,
    littleSum: 6, peck41: 87.5, peck42: 70, peck31: 100, peck32: 87.5,
  } });
});

const mixed = {
  sex: "female", moyersConfidence: 75, spaceMode: "quadrant", canineSource: "radiographic",
  w42: 5.5, w41: 5.5, w31: 5.5, w32: 5.5, w12: 7, w11: 8, w21: 8, w22: 7,
  spaceUR: 20, spaceUL: 21, spaceLR: 22, spaceLL: 23,
  xrayCanineLR: 8, xrayCanineLL: 8, xrayPmLR: 14, xrayPmLL: 15,
  castRefToothLR: 8, xrayRefToothLR: 10, castRefToothLL: 9, xrayRefToothLL: 10,
  primaryCdeLR: 20, primaryCdeLL: 21, primaryUpperIncisorsSum: 24, primaryLowerIncisorsSum: 19,
};
const calculate = (measurements: object) => calculateMiniCastDraft({ stage: "mixed", measurements }, "mixed");

it("keeps quadrant and arch totals separate at the female P75 table knot of 22 mm", () => {
  // Hixon table at 25 and 26. Staley y = 0.7158x + 2.1267. Huckaba ratios 8/10 and 9/10.
  expect(calculate(mixed)).toMatchObject({ ok: true, computed: {
    moyersUpperQuad: 21, moyersLowerQuad: 20.8, moyersDiscUR: -1, moyersDiscUL: 0,
    moyersTotalUpperDisc: -1, moyersTotalLowerDisc: 3.4,
    tjUpperQuad: 22, tjLowerQuad: 21.5, tjDiscLR: 0.5, tjDiscLL: 1.5,
    tjTotalUpperDisc: -3, tjTotalLowerDisc: 2,
    nanceRadPredLR: 22, nanceRadPredLL: 23, huckabaPredLR: 17.6, huckabaPredLL: 20.7,
    leewayLR: 2.4, leewayLL: 0.3, totalLowerLeeway: 2.7, totalUpperLeeway: null,
    upperIncisorLiability: 6, lowerIncisorLiability: 3,
    hixonPredLR: 19.7, hixonPredLL: 20.3, staleyPredLR: 20, staleyPredLL: 20.7,
  } });
  expect(calculate({ ...mixed, spaceMode: "arch_perimeter", archPerimeterU: 74, archPerimeterL: 64 }))
    .toMatchObject({ computed: { effectiveSpaceUR: 22, effectiveSpaceUL: 22, effectiveSpaceLR: 21,
      effectiveSpaceLL: 21, tjTotalUpperDisc: 0, tjTotalLowerDisc: -1 } });
});

it("does not mirror a missing quadrant or turn missing measurements into zero", () => {
  expect(calculate({ ...mixed, spaceLR: null, xrayPmLR: null })).toMatchObject({ computed: {
    tjDiscLR: null, tjTotalLowerDisc: null, tjDiscLL: 1.5, hixonPredLR: null, hixonPredLL: 20.3,
    staleyPredLR: null, staleyPredLL: 20.7, totalLowerLeeway: null, leewayLL: 0.3,
  } });
});
