# Changelog

All notable changes to ConnecTEL Business Manager are documented in this file.

## [0.1.1] - 2026-12-02

- Enabled **Expenses** (`/expenses`) and **Salaries** (`/salaries`) modules with Light & Dark KPI cards, category/kind/payment method filters, date ranges, and Add/Edit/Void actions while keeping unrequested modules gated under **Coming Soon**.
- Delivered the **Day Start & Closing** (`/reconciliation`) workflow covering Day Start opening balances (auto-suggested from the latest prior closing), live Daily Cash In & Paid Out synced from Customer Ledger/Income/Expenses/Salaries, and physical Day Closing counts with short/excess variance indicators.
- Updated RBAC (`functions/rbac.mjs`, `src/lib/roles.ts`) so `accountant` and `cashier` can record and close Daily Cash/Closing sheets (`reconciliation: ['view', 'create', 'edit']`) alongside `admin`, and updated `functions/calc.mjs` so all non-cash receipts/payouts roll into Account/Bank totals.

## [0.1.0] - 2026-11-29

- Created the ConnecTEL Design System (`DESIGN_SYSTEM.md`) with full **Light** and **Dark** theme support (`ThemeProvider`, `ThemeToggle` Light/Dark/System switcher, pre-paint theme initialization, and semantic fiber-teal/slate palette tokens).
- Redesigned and relaid out the entire UI across `Login`, `AppShell` (collapsible `Coming Soon` section, breadcrumb topbar, live version badge), `Dashboard` (collection split progress bar, date-by-date pendings timeline, migrations, custom sales), `Customers`, `Customer Ledger`, `Income`, `Users`, and `ComingSoon`.

## [0.0.2] - 2026-11-29

- Added temporary Admin-only **Clean / Fresh Database** reset tool (`POST /api/admin/clear` and **Users** page card with typed `CLEAR` confirmation) to wipe all business/demo records while keeping user accounts and sessions intact.
- Updated startup migration (`server/migrate.mjs`) so demo seed data only runs on an empty uninitialized database and never re-populates after a clean reset.

## [0.0.1] - 2026-11-29

- Initial ConnecTEL ISP operations release:
  - Collective Customers list (`All Customers`) and `Ports & OLT / Router` tab (Service Port 1–4, Client Router, GPON/EPON, OLT Port 1–3).
  - Customer Ledger sections for Old continuous monthly billing, New customer wire/router installation charges, Shifted customer work details (`New Wire` / `Router` / `Only Shifting`), Cash vs Account/Bank tracking, collector attribution (`received_by`), and Date-by-Date Pendings.
  - Auto-sync from Customer Ledger payments into Income (`Receivings` + `Pendings Date by Date`).
  - Dashboard KPIs for package migration recovery impact and dedicated/random custom sale uplift.
  - Coming Soon gating for future modules and semantic versioning starting at `0.0.1`.
