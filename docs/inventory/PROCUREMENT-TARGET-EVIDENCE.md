# Procurement and opening inventory evidence

The original inventory requirements and expected outcomes are in [requirements-ledger.json](requirements-ledger.json). The exercises below used disposable PostgreSQL 18.6 databases, authenticated sessions on a production-compiled standalone application and separate signed owner and staff accounts. The independent custodian was provisioned for the disposable target. Inventory proposal SQL was installed explicitly by the test fixtures. The release migration registry and deployment process have their own acceptance.

| Scenario | Observed result and witness |
| --- | --- |
| P01 | Submitting the same request twice produced one request and left stock movements, payables and cash unchanged. The separate browser request also went through the production form. |
| P02 | The Arabic and English administration forms preserved the original quantity, the revised estimate, the partial approval and its reason. Order allocation used the approved quantity. |
| P03 | A price or quantity change produced a fresh revision. An old approval and a second attempt to allocate an already ordered request failed. |
| P04 | A doctor could request supplies. Approval, direct receipt posting and priced workbench reads enforced the operation's live permission. Independent approval and policy ceilings applied inside the transaction. |
| P05 | A three-box order at 50 pieces per box retained the immutable conversion through receipt, stock lot and custody. Legacy stock issue and clinical signing encountered the tracking guard in the procurement-only fixture. The tracked issue and signing implementations have their own integration fixture. |
| P06 | A delegated purchaser combined two separately approved requests. Remaining demand was consumed once under concurrent ordering. |
| P07 | An order for three boxes received two. Its 100 accepted pieces reached stock and 50 remained available for delivery. A later valid delivery reached 150 without generating supplier debt. |
| P08 | A rejected delivery created no available stock. A receipt against its reserved remainder needed a separately authorized, same-item, same-order replacement. Excess authorization failed. The single posted replacement's native A4 PDF contained the original rejected portion identifier and the authorizer's reason. Returned quarantine retains its source, and the explicit return of additional excess does not consume more replacement authority. |
| P09 | Unapproved overdelivery failed. The separate HTTP hold/amendment exercise kept excess in quarantine until a new order revision allowed release. Deliberate truck returns stayed outside stock. |
| P10 | A failing line, including a failing audit insert, rolled back the receipt header, allocations and stock. |
| P11 | Chromium dropped the response after the receipt committed. Reloading the tab and checking the receipt returned its original identifier. Another operator with receiving rights could not observe that nonce. The database contained one receipt, movement, allocation and audit. In-tab retry also reuses the original payload and operation key. |
| P12 | Concurrent receiving operators competed for the same remaining quantity. The order lock admitted one outcome within the available quantity. |
| P31 | The valuation page correctly classified the reorder boundary. A failed read withdrew the previous result and disabled printing. Refresh restored the server-backed result on both viewport sizes. |
| P32 | Import of a signed historic ledger created tracking allocations against the original movement. Quantity, amount, the linked original payable, and expense counts stayed the same. The dry preview plans against the current signed movements, their units and existing allocations. |
| P33 | A verified owner mapped an XLSX opening, saw the unknown-cost review, confirmed once and recovered the same batch on exact retry. A new operation could not apply the same source row. A CSV with renamed headings allowed explicit remapping and produced a rejection download for a duplicate physical opening. |
| P34 | Direct API receipts for another branch or supplier failed before any document, allocation or stock effect. A requester without receiving authority also failed. |
| P35 | Purchase approval and receipt audit rows contained the authenticated actor, revision and decision/inspection details. Failure in the receipt audit rolled back every receipt effect. Supplier posting, payment and matching finance audit are exercised in the supplier journey. |
| P36 | The separate supplier-target journey connected three boxes of 50, two real receipts and a two-piece issue to the same lot, patient and visit. Two supplier invoices totaled SAR 300, SAR 100 was paid and SAR 200 remained due. |
| P37 | The inherited built journeys exercised 390 and 1280 pixel layouts, Arabic and English controls, clinic-branded documents and native PDFs. The replacement receipt proof additionally extracted the immutable original line reference from the actual PDF. |
| P49 | Signed store issue and clinician acceptance split 100 pieces into 70 in store and 30 in clinician custody. |
| P50 | Eight pieces consumed at a specific patient visit and two unused pieces returned to the store left 72 in store, 20 in custody, and 92 total. The immutable custody usage linked the clinical issue to the movement. |
| P51 | A second doctor accepted five of the remaining 20. Store and custody balances became 72, 15 and 5. Recording a count of four at the receiving doctor produced a difference of one for review and left stock and finance untouched. The variance suite exercises independent approval and reason. |
| P64 | Concurrent confirmations of a physically empty package produced one closure without reversing its cost or material. |
| P65 | Forty unexplained units remained subject to independent investigation, reason and authorized review, with no automatic liability. |
| P66 | Reusing evidence left one closure. Reopening preserved the original event and its evidence. |
| P67 | A delegated assistant requested early replenishment and an independent approver reviewed current balances and the emergency reason. |
| P68 | A sharp or contaminated package used the safe-disposal workflow. Clinical evidence and stocktake closure preserved prior consumption and prevented a second charge. |

## Reproduction

The PostgreSQL suites are `__tests__/postgres/inventory-procurement-store.test.ts` and `__tests__/postgres/inventory-custody-transfer.test.ts`. Both suites passed, 39 cases in total.

The opt-in standalone suites are `__tests__/security-http/inventory-receipt-governance.test.ts`, `inventory-procurement-http-ui.test.ts` and `inventory-custody-governance.test.ts`. Set `INVENTORY_SCHEMA_TEST=1` and use the project's normal isolated HTTP and Chromium test configuration. The regular standalone suite `inventory-foundation-http-ui.test.ts` passed its four price-visibility, valuation, print and unavailable-state cases. The supplier example runs under `inventory-supplier-target-journey.test.ts` with its independent target and employee bindings.

## Cutover records

The file importer accepts a source register, count date and explicit mapping for up to 200 CSV or XLSX data rows. Catalog creation, actual counted opening and historical reconciliation have distinct row types. Existing history uses the original signed movements. Fresh physical opening creates one counted adjustment and one lot allocation, carrying the cutover date, source row, unit and evidenced price when supplied. Unit or price ambiguity is visible at preview. A known zero price and a missing price survive as distinct states. The known price projects through the stock valuation and the lot's base-unit quote. A direct custody opening additionally requires the active doctor named on the counted location and the dispatch grant. Existing stock can be assigned to custody through the ordinary signed transfer and receiving workflow. The settlement lane owns the linkage to provable prior deductions.

Preview and posting require a live signed subject bound to the target by the external custodian. Confirmation binds that subject and generation, source, original file rows and current ledger facts to the preview digest. Completed source rows survive browser loss or employee changes and prevent duplicate opening. Reinspection of current data happens under database locks at confirmation. A candidate target still needs its approved identity, inventory schema and cutover record before using these operations with clinic data.
