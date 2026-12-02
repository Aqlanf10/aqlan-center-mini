export const openingImportFields = ["rowKey","mode","itemId","name","category","baseUnit","precision","locationId","doctorPartyId","quantity","lot","expiry","unitCostMinor"] as const;
export type OpeningRow = Record<typeof openingImportFields[number],string>;
export interface OpeningSheet {
  source:string;
  cutover:string;
  rows:OpeningRow[];
}
export interface OpeningReport {
  rows:{rowKey:string;number:number;issue:string|null;effect:string;costReview?:boolean;quarantined?:boolean;historyQuantity?:string}[];
  digest:string;
  applicable:boolean;
}
