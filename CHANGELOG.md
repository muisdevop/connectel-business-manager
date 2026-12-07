# Changelog

All notable changes to ConnecTEL Business Manager are documented in this file.

## [0.2.2] - 2026-12-07

- **Separate GPON & EPON OLT Port Catalogs & Scoped Customer Filtering**:
  - Separated OLT PON port lists by OLT technology (`olt_ports_by_type` for GPON vs EPON vs custom OLT types) in [domain.mjs](functions/domain.mjs), [router.mjs](functions/router.mjs), and **Customize Ports & Distributors**.
  - Customer create/edit forms dynamically load only the PON ports belonging to the selected OLT (`GPON` vs `EPON`), and the **Ports & OLT / Router** view separates GPON and EPON port pills and counts.
- **Dashboard Network & Port Distribution Stats Cards**:
  - Added Dashboard network KPI cards (**Service Ports Assigned**, **GPON OLT Subscribers**, **EPON OLT Subscribers**, **Port Gaps / Other OLT**) and separate per-port breakdown cards for **Service Ports**, **GPON OLT Ports** (`1:128` PON headroom), and **EPON OLT Ports** (`1:64` PON headroom) showing active/inactive counts, monthly agreed billing, and pending dues per port with direct drill-down links to Customers.

## [0.2.1] - 2026-12-06

- **Employee-Customer Collector Assignment (`assigned_employee_id`, `POST /api/customers/assign`)**:
  - Assign different customers to different Employees individually in the Customer dialog, in bulk from **Customers** (`Collector` filter, `Collector` column, multi-select checkboxes + assignment bar), or per employee from **Employees** (**Assign customers** modal with search & reassign preview).
  - Display **Assigned Collector** badges directly inside Customer Profiles (`/customers/:id`) and **Customers** counts on **Employees**.
- **Server-Enforced Data Protection & Scoped Collection (`collector` preset & policy flags)**:
  - Added `employee_id`, `assigned_customers_only`, `limited_visibility`, and `mask_phone` per-user controls on `app.users` (`Users` modal & API `/api/users`), alongside a new **Collector / Field Staff** preset.
  - **Assigned Customers Only** enforces fail-closed row scoping on the server across `customers`, `ledger`, `income`, and `/api/outstanding`, blocking unassigned/other-collector IDs (`403`) and blocking company-wide financial reports (`dashboard`, `pnl`, `reconciliation`, `salary_liabilities`, `audit`, `stock`).
  - **Limited Data Visibility** strips infrastructure/cost internals (`router_model`, `olt_type`, `olt_port`, `service_port`, `distributor`, `package_list_price`, `installation_date`, wire/router/shifting charges, and notes) server-side and hides those tabs/panels cleanly in Customers, Customer Profile, Ledger, and Income.
  - **Phone Masking** masks customer phone numbers server-side except the last 4 digits (`********0001`).

## [0.2.0] - 2026-12-06

- **Customers — Active/Inactive, Recharge, Custom Ports & Distributor Tags**:
  - Added **Active / Inactive** connection status on Customers (`is_active`), status filters, and quick Activate / Deactivate actions.
  - Added the **Recharge System** (`recharge_date`, `recharge_status` `Advance | On Time | Late`, `recharge_days`), auto-computing Advance/Late days against Agreed Billing Date, plus a **Record Recharge** dialog that optionally posts collection directly to Customer Ledger & Income.
  - Added custom **Distributor Tag / Label** (`distributor`), persistent **Service Port / OLT Type / OLT Port / Distributor** customization (`/api/settings/customer-options` + **Customize Ports & Tags** dialog), and inline custom values.
  - Removed Customer **Due Date** and **Follow-up Status** across forms, tables, and API outputs.
- **Dedicated Customer Profile (`/customers/:id`)**: Full profile view showing KPIs (Agreed Bill, Pending Balance, Total Paid, Recharge Status), Distributor/Port/Setup details, quick Recharge / Receive Payment / Migrate / Active toggle actions, and sortable Ledger History.
- **Employees Module (`/employees`)**: Re-enabled Employees under Operations & Team with phone, designation, agreed monthly salary, joining date, active/inactive toggle, and KPI cards.
- **Permission-Based RBAC**: Upgraded `app.users` (`permissions` JSONB + `edit_own_only`) and all API/UI gates (`functions/rbac.mjs`, `Users.tsx`) so module/action permissions and row ownership checks are stored and editable per user rather than hardcoded by role name.
- **Pak Dates (`DD-MM-YYYY`) & Universal Table Sorting**: Switched displayed dates globally (`src/lib/format.ts`) to `DD-MM-YYYY` and added clickable column sorting (`src/lib/sort.ts`, `SortableHead`, `DataTable`) across every table in the app.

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
