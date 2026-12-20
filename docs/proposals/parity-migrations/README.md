# Parity Migrations Coordination Index

All promoted migrations for this review branch (`review/classic-parity-and-advance-fix-20261220`) live under `migrations/0151_*` .. `migrations/0161_*` (registered in `docs/DATABASE_MIGRATIONS.md`).

## Isolated Proposals (Not Yet Promoted)

The Inventory & Suppliers supplier-finance/returns/advances DDL proposals remain staged here because they depend on the unnumbered base procurement & custody proposals (`lib/inventory-domain/schema-proposal.ts` and `lib/inventory-domain/custody-schema-proposal.ts`):

| File | Classic Source | Tables / Views / Guards |
| --- | --- | --- |
| `inventory_supplier_finance.sql` | `0085_inventory_supplier_finance.sql` | `supplier_invoice_finance_roots`, `supplier_invoice_revisions`, `supplier_invoice_postings`, `supplier_invoice_cancellations`, `supplier_invoice_number_claims`, `inventory_effective_supplier_invoices`, `inventory_effective_invoice_allocations`, `inventory_supplier_number_sources`, immutability & source guards |
| `supplier_partial_returns.sql` | `0102_supplier_partial_returns.sql` | `supplier_invoice_returns`, unique credit-note index per supplier, updated `inventory_invoice_adjustment_source_guard()` |
| `supplier_advances_and_opening_import.sql` | `0105_supplier_advances_and_opening_import.sql` | `supplier_po_advances`, `supplier_po_advance_settlements`, `inventory_opening_import_batches`, `inventory_opening_import_rows` |

Inventory routes fail closed with HTTP `503 schema_not_ready` until those base and dependent migrations are numbered and activated.
