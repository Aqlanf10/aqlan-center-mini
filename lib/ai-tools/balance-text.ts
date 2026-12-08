import { balancesText } from "../money";

/** Do not describe a settled currency as if the patient's entire account were settled. */
export function assistantBalanceText(balances: Parameters<typeof balancesText>[0]): string {
  const outstanding = { ...balances };
  for (const currency of Object.keys(outstanding) as (keyof typeof outstanding)[]) {
    const bucket = outstanding[currency];
    if (bucket.dueMinor === 0) {
      outstanding[currency] = { ...bucket, billedMinor: 0, collectedMinor: 0, openingMinor: 0 };
    }
  }
  return balancesText(outstanding);
}
