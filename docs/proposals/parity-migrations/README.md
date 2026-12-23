# Parity Migrations Coordination Index

All promoted migrations for this review branch (`review/classic-inventory-i0-i3-20261220`, stacked on PR #788) live under:
- `migrations/0151_*` .. `migrations/0161_*` (from PR #788, unmodified)
- `migrations/0162_*` .. `migrations/0166_*` (Inventory & Suppliers `I0–I3`, registered in `docs/DATABASE_MIGRATIONS.md` and `lib/inventory-parity-schemas.ts`)

## Promoted Reference Copies (Staged History Only)

The 3 SQL files below have been promoted with idempotent guards and numbered `0164`–`0166` (alongside `0162_inventory_procurement.sql` and `0163_inventory_custody.sql`). Runtime access remains gated behind `INVENTORY_INTEGRATION_ENABLED=true`.

| Proposal File | Promoted Migration | Classic Source | Tables / Views / Guards |
| --- | --- | --- | --- |
| `inventory_supplier_finance.sql` | `migrations/0164_inventory_supplier_finance.sql` | `0085_inventory_supplier_finance.sql` | `supplier_invoice_finance_roots`, `supplier_invoice_revisions`, `supplier_invoice_postings`, `supplier_invoice_cancellations`, `supplier_invoice_number_claims`, `inventory_effective_supplier_invoices`, `inventory_effective_invoice_allocations`, `inventory_supplier_number_sources`, immutability & source guards |
| `supplier_partial_returns.sql` | `migrations/0165_supplier_partial_returns.sql` | `0102_supplier_partial_returns.sql` | `supplier_invoice_returns`, unique credit-note index per supplier, updated `inventory_invoice_adjustment_source_guard()` |
| `supplier_advances_and_opening_import.sql` | `migrations/0166_supplier_advances_and_opening_import.sql` | `0105_supplier_advances_and_opening_import.sql` | `supplier_po_advances`, `supplier_po_advance_settlements`, `inventory_opening_import_batches`, `inventory_opening_import_rows` |

Classic's `0086_inventory_command_lifecycle.sql` (`Canonical*` staff authority tables) is intentionally **not** promoted.
