# Changelog

All notable changes to ConnecTEL Business Manager are documented in this file.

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
