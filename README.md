# Qoder Sites React starter

A React, TypeScript, Vite and Tailwind frontend with a bundled Shadcn component catalog. Vite produces static files in `dist/`. Server behavior belongs in the optional Qoder Sites Function, not a Node or framework server.

## Develop

Use a Node version accepted by `package.json` (`^22.13.0 || >=24.0.0`). Select an installed compatible runtime and keep it selected for installation, development and build:

```sh
npm ci
npm run dev
```

Use the loopback URL printed by Vite. Edit `src/App.tsx`, `src/globals.css` and the title/description in `index.html`. Replace the sample page with the requested product before presenting a first meaningful preview. Import existing UI primitives from `@/components/ui/<component>` and compose them for the site's design. The neutral starter theme is a starting point, not the finished visual direction.

For production output:

```sh
npm run build
npm run preview
```

The build fixes `NODE_ENV=production` before loading Vite, independently of the terminal environment. It checks the frontend and bundled component types and emits `dist/index.html` and assets. `npm run preview` serves this output locally.

## Browser tests

Run `npm run test:ui` with ports 5173 and 8000 free. Playwright uses an installed
Edge browser on Windows and Chrome elsewhere. Set `UI_BROWSER` to `msedge` or
`chrome` to select a different installed browser.

The command builds the app, starts a loopback preview and runs the application router
with a fresh in-memory database. Eight isolated browser sessions exercise the six
role configurations, including two cashiers and collectors with and without assignments.
The tests create records through the UI, compare visible balances and CSV exports,
check restricted links and exercise navigation at 1440 and 390 pixels. The console
prints the temporary folder containing screenshots and `results.json`. The fixture
is discarded at exit. Run `node --test dev/check.mjs` for the API and accounting tests.

## Optional Function

The default page is entirely static and does not call a Function. For server behavior, adapt the public, credential-free example in `functions/handler.ts`. `functions/index.ts` is the Deno deployment entry point. Check `deno --version` before using a separate terminal for:

```sh
npm run check:function
npm run dev:function
```

If Deno is unavailable, the static frontend can still build and run. Keep Function validation pending until Deno or an equivalent existing Function checker is available; `npm run build` checks the frontend only. Local proxy requests also need a running compatible Function server.

The local service binds to `127.0.0.1:8000`; Vite development and built preview proxy `/functions/v1/app` to it, preserving the path. Probe with an available HTTP tool or Node `fetch`; with `curl` installed, for example:

```sh
curl --fail 'http://127.0.0.1:5173/functions/v1/app?name=Visitor'
```

Use Vite's actual port if it differs. The same frontend request after deployment is routed by Qoder Sites. Local proxy configuration is not production routing. Keep local-only servers and fixtures in `dev/`, outside both publication directories. The included Function has no dependencies; add self-contained runtime imports as required. Frontend npm dependencies are not automatically installed in Functions.

## Publish with Qoder Sites

Open a local conversation in this project and follow the `sites-hosting` skill. Workspace registration is optional. Use the directory returned by `get_context` with:

- `webDirectory: "dist"` after the build.
- `spa: false` for the default single page; use `true` when adding client-side deep routes that need fallback.
- `functionDirectory: "functions"` only if the application uses the Function. Omit it for static-only delivery.

The Sites tools prepare artifacts and generate the publication descriptor; publish completed hosted work by default, unless the user explicitly requests a preview first or defers publication. Do not upload the project root, `node_modules`, `dev`, or source as the web artifact. A successful build or release does not prove an external integration works.

For a new database-backed React page, follow the installed `sites-building` Skill's `references/function-backend.md`. Its assembled `assets/function-backend/` example includes `Notes.tsx`, Function routes and a schema using the platform's private database credentials. For a runnable records-and-attachments workbench, use that Skill's `references/records-example.md`; its setup command assembles a new project from this starter and keeps local fixtures outside deployment outputs. Preserve and adapt its application identity and ownership checks before exposing private records. `references/database.md`, `assets/database-react/App.tsx` and `assets/database-function/` are for existing legacy allocations only. These optional assets stay in the Skill rather than being copied into every static project.

For database or Storage, follow the corresponding `sites-building` references and `sites-management` capability workflow. For AI, follow `sites-build-agent-app` and keep Cloud Agents access in the Function. Application credentials belong in server-side Sites Settings; frontend environment variables are public. This starter does not implement visitor login, database permissions, Cloud resource coordination or QCA sessions; add those only for the requested feature using the existing skills.

See `PROVENANCE.md` and `vendor/` for source attribution and the preserved stylesheet license.

After copying the starter, rename `gitignore.template` to `.gitignore` before installing dependencies. This keeps the file available in npm and bundled CLI resources.

## Deploy on Coolify (Docker)

This repo also runs self-hosted on Coolify with no Qoder platform dependency: a small
Node server (`server/`) serves the built `dist/` and mounts the application router at
`/functions/v1/app/*` against its own Postgres.

1. In Coolify, create a resource from this repo and choose **Docker Compose** (it uses
   `docker-compose.yml`).
2. Set environment variables (Coolify → Environment):
   - `DB_PASSWORD` — strong password for Postgres.
   - `APP_ORIGIN` — the app's public **https** origin, e.g. `https://app.example.com`.
     It must match the domain you assign to the `app` service (used for CSRF origin checks).
   - Optional first-boot account passwords: `ADMIN_PASSWORD`, `ACCOUNTANT_PASSWORD`,
     `CASHIER_PASSWORD`, `VIEWER_PASSWORD`. If omitted, a random password is generated and
     printed **once** in the `app` logs on first start.
3. Assign a domain to the `app` service (container port `3000`). The compose publishes no
   host ports — Coolify's proxy routes to the container port.
4. Deploy. On first boot the `app` container creates the schema and seeds demo data, then
   serves. Record the bootstrap credentials from the `app` logs.

Local run (binds to 127.0.0.1 for testing only):

```bash
cp .env.example .env      # set DB_PASSWORD, and APP_ORIGIN=http://127.0.0.1:3000
docker compose up --build # http://127.0.0.1:3000
```

Notes:
- Writes require `Origin` to equal `APP_ORIGIN` (CSRF). Behind Coolify's TLS proxy this
  matches automatically; for local http, set `APP_ORIGIN=http://127.0.0.1:3000`
  (enforcement auto-disables for non-https origins).
- Data lives in the `db_data` volume; back it up. `docker compose down -v` deletes it.
- The seed is synthetic demo data; the source workbook is not part of the image.

## Financial visibility and daily reporting

The role order is Admin / Owner, Accountant, Cashier, Collector, Viewer. A user can see
entries from their own level and below within their permitted modules. Customer profiles
and assignments retain their own access rules. Collectors still need an assigned customer
for ledger activity. A custom role has access to its own financial entries only. The
cashier preset allows editing the cashier's own pending or rejected submissions.

Financial records store the writer's role. When someone at a higher level changes an
entry, the revised entry is protected at that higher level. The same applies to
ledger-generated receipts. Existing records are classified at migration using the
higher of the creator's and last editor's available roles. Missing identities default
to admin-only. Historical role changes before the migration cannot be reconstructed.

Run `npm run migrate` before starting an existing PostgreSQL installation with this
release. The Docker entrypoint runs it automatically. The upgrade also refreshes
unchanged cashier and collector permission presets once.

The dashboard groups active receipts and operating expenses by entry date in the
selected month. Net equals service income plus other income less expenses. Salaries
are separate. The visible tab uses long polling, refreshing on local server writes
or after a 12-second wait for changes from other processes. Run `node --test dev/check.mjs`
for the local API and accounting regression suite.

## ISP receipts and cashier approval

Run `npm run migrate` before serving the updated app on an existing PostgreSQL
installation. The upgrade preserves existing transactions as posted and separates
cashier day records by creator. Docker runs the upgrade at startup.

- **Income → Income settings** lets an Admin / Owner manage manual receipt types
  and distributors. Distributor receipts require a distributor. Names are shared
  with customer profiles. Choosing a customer fills its distributor when available.
  Use **Record customer payment** to pay down a subscriber balance. A manual
  receipt does not reduce an outstanding bill.
- **Cashier approvals** appears on the Admin / Owner and Accountant dashboards.
  Either role can approve or reject cashier income, expense and customer ledger
  submissions with view and edit access to that register. One approval is enough.
  Reviewers cannot approve their own submissions. Opening and closing counts
  remain separate for each cashier and require no approval.
  Approving a ledger payment creates its linked receipt exactly once. Only posted
  rows affect reports, P&L, subscriber balances and day totals.
- **Reject** requires a reason. The cashier can correct the submission in the
  original register and submit again. Approval locks the entry for the cashier.
  Existing higher-role correction and void permissions continue to apply.
  The audit trail records the submission, changes, review and linked receipt.
- **Day Start & Closing** keeps separate cash and bank counts for each cashier
  on each date. The cashier enters opening and physical closing counts directly.
  Register movements come from that cashier's approved entries. The office sheet
  remains separate and uses consolidated register movements.
- **Cashier day totals** on the admin dashboard groups the selected month's
  activity by date and cashier. Opening and counted closing combine cash and bank.
  Variance is counted closing less opening and approved net movement. An approval
  after a count changes the expected balance. Review the difference before handover.

## Audit Trail and Profit & Loss

Both pages are under **Reports**. The Admin, Accountant and Viewer presets have report access.
Financial hierarchy, source module permissions, and assigned-customer restrictions apply
before the server returns results. A viewer may see no activity under the current hierarchy.

### Audit Trail

Run `npm run migrate` on PostgreSQL before serving the updated app. Docker runs this step
at startup. The migration adds the audit table, indexes, and an append-only trigger. The
server commits a change and its history in the same database transaction. Clearing business
registers preserves this history. Full revision history starts with this release. Earlier
field values cannot be recovered from the old last-edit metadata.

Expand an event to see the record ID, version, and changed values. Search by username,
record ID or label, or filter by module, action and date. Timestamps and date filters use
Pakistan time. Events include register changes, ledger-generated receipts, customer
assignments, settings changes, account administration, sign-ins and sign-outs. The audit
log records password resets as a flag. It excludes password hashes and session tokens.
Bulk clears and demo imports have summary events. Direct database operations outside
the application are outside the scope of the event log.

### Profit & Loss

The page defaults to cash basis. The invoice basis is also available for comparison.
Select the period, group by day, month or year, and export the displayed figures as CSV.

- **Cash basis** uses service receipts and other income less operating expenses and
  salary payments, including advances. Ledger receipts enter through the income register once.
- **Invoice basis** uses ledger invoices plus manual other income less operating expenses and
  recorded daily salary accruals. Ledger-linked receipts are excluded. Record accruals
  in the Daily salary accruals tab. Missing accruals contribute zero.
- Both views exclude voided rows. The API keeps invoice basis as the default for existing
  callers. Pass `basis=cash` or `basis=billed` explicitly to `/api/pnl` to select a view.
