# Tracked issue, branch transfer and stock-control acceptance

The frozen M3b ledger identifies the eleven scenarios below. The Stage implementation records physical effects in the existing inventory movements and lot allocations. Branch transfers use the existing source, transit and receipt allocation tables. The optional proposals record source, authorization and review evidence. Stock startup never installs a proposal.

| Scenario | Witness in the normal Stage flow |
| --- | --- |
| P05 | A signed purchase request, approval, order and inspected receipt for three boxes of fifty produce 150 pieces. A subsequent unit version defines sixty pieces. A two-piece manual issue leaves 148 using the receipt’s frozen conversion. |
| P13 | An issue of two consumes the earliest eligible lot. The next issue of four takes its last piece and three from the later lot. The allocation rows identify both originating stock movements. |
| P14 | An item has twenty expired, thirty quarantined, fifty recalled and one valid piece. A two-piece direct issue and a two-piece clinical signature both refuse. The visit remains unsigned, its invoice remains absent and stock stays unchanged. |
| P25 | Two authorized accounts race to confirm and sign one consumption. The item and visit source identify one actual issue. With one piece remaining, two concurrent physical issues produce one success. |
| P26 | Registered headquarters sends six of ten units to a separately registered branch. Its receiver accepts three, returns one and records the two outstanding as a discrepancy. Later acceptance leaves five in each store and zero in transit. The single original clinic-wide receipt remains the only stock movement until a local issue. The branch operator sees four locally after using one. Out-of-scope writes and a replay after scope revocation refuse. |
| P27 | A physical count opens at ten. A two-piece issue during the count invalidates its cutoff. A fresh count of seven posts exactly one adjustment of minus one. Replaying the completed count returns the original movement. |
| P28 | A second, later-expiring lot has an independent three-piece destruction approval. The approver and an attempt against the first lot both refuse. The executor removes three exclusively from the approved lot. |
| P29 | A recall prevents further automatic allocation of the named lot. Prior proved use retains its patient and visit where the reader can see them. Reconciled historical receipts explicitly report their traceability limit. A split kit carries a link to its source lot, and a parent recall also records its derived lots. |
| P39 | Real SAR orders, inspected receipts and recorded issues reproduce 300 minor units for six cones from a 6,000/120 box, 100 for ten points from 2,000/200, and 800 for one wire from 8,000/10. A one-minor-unit package containing 1,000 pieces extends to one minor unit. Quote values remain estimates and final supplier verification remains distinguishable. A reader without cost authority is denied. |
| P40 | Opening one known-value kit creates no stock movement. Splitting it records the one source withdrawal, five pieces worth 1,000 YER and four worth 2,000 YER. Replaying the split leaves the same movement IDs. A second issue of the original kit refuses and the separately tracked pieces can be issued. |
| P42 | Manual confirmation before signing produces one issue. Signing first records estimated recipe consumption. Subsequent exact manual confirmations add one immutable confirmation and leave the original stock issue intact. Patient, visit, procedure, responsible doctor, plan, case and tooth are recorded only when the underlying execution supplies them. |

## Rehearsal

The PostgreSQL tests run on isolated PostgreSQL 18 against the normal route handlers. The built test uses authenticated accounts and the same scenarios over HTTP, with one additional Arabic inventory-screen journey for closing a count and reading a branch transfer. The former six-case built checkpoint used standalone build `lmmmkBskCd7Wpx6LsTP97`. The current combined build is verified separately by the integration runner.

```sh
npm run test:postgres -- __tests__/postgres/inventory-stock-movement.test.ts
INVENTORY_SCHEMA_TEST=1 npm run test:security-http -- __tests__/security-http/inventory-stock-movement.test.ts
```

Use the repository’s isolated PostgreSQL test URL and a built standalone app for the HTTP run. Both fixtures own their test data. The shared assertions live in `__tests__/stock-movement-scenarios.ts`.

## Operational boundaries

- The existing private inventory flag and explicitly installed schemas govern activation. The main application migration registry and target cutover remain separate. The branch addendum requires its own coordinated installation.
- The server uses an unambiguous physical store for automatic issue. If more than one store can supply the item, the operator chooses the actual source when confirming the visit material. Missing lot allocations, inconsistent units, expired stock and held quarantine quantities refuse.
- A registered branch and dated account access events govern branch stock. Historical staff profile labels do not establish this authority. A receiver can record a shortage and leave it in transit for later verification. Material disposition and financial liability are independent.
- A kit split requires a known native inventory value, verified component quantities, expiry, unit versions and a value-conserving manifest. A component unit value that cannot be represented by the current native minor-unit ledger stays pending explicit valuation. A free supplier quote cannot become a final payable or a replacement historical acquisition value.
- A manually confirmed procedure and a signing estimate use the same physical event identity. An old custody event without a provable service link requires reconciliation before a new automatic issue. Costing consumes immutable scope evidence and keeps unknown historical fields null.

The pinned source is `e01d667f`. This evidence adds synthetic Stage witnesses to the original 69-scenario ledger. Clinic target release signoff is a separate acceptance record.
