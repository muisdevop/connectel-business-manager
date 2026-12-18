// One-shot, idempotent DB setup run at container start before the server:
//   1. create the `app` schema + tables from schema.sql (skipped if already present)
//   2. seed accounts + demo data only when the database has no users yet
// On first bootstrap it prints the account credentials once so the operator can
// record them; they are never stored in plaintext and are not shown again.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createPool, createPostgresDb } from './db-postgres.mjs';
import { FINANCIAL_TABLES, LEGACY_ROLES, permissionsFor } from '../functions/rbac.mjs';
import { seedAll, seedDefaultAccounts } from '../functions/seed.mjs';
import { backfillJournal } from '../functions/journal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(here, '..', 'schema.sql');

function accountsFromEnv() {
  const pick = (name, fallbackRole, display) => ({
    username: name,
    role: fallbackRole,
    display_name: display,
    password: process.env[`${name.toUpperCase()}_PASSWORD`] || undefined,
  });
  return [
    pick('admin', 'admin', 'Owner / Admin'),
    pick('cashier', 'cashier', 'Cashier'),
  ];
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');

  const pool = createPool(connectionString, { max: 1 });
  try {
    const present = await pool.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'app' AND table_name = 'users' LIMIT 1`,
    );
    if (present.rowCount === 0) {
      const sql = await readFile(SCHEMA_PATH, 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('CREATE SCHEMA IF NOT EXISTS app');
        await client.query(sql);
        await client.query('COMMIT');
        console.log('[migrate] app schema and tables created');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } else {
      console.log('[migrate] app schema already present');
    }

    // Idempotent column upgrades for existing deployments (schema.sql only runs on first boot).
    const alters = [
      `CREATE TABLE IF NOT EXISTS app.audit_events (
        id uuid PRIMARY KEY, at timestamptz NOT NULL, actor_id uuid,
        actor text NOT NULL, actor_role text NOT NULL, resource text NOT NULL,
        record_id text NOT NULL, action text NOT NULL, label text NOT NULL,
        version integer, changes jsonb NOT NULL
      )`,
      'CREATE INDEX IF NOT EXISTS audit_time_idx ON app.audit_events (at, id)',
      'CREATE INDEX IF NOT EXISTS audit_record_idx ON app.audit_events (resource, record_id)',
      `CREATE OR REPLACE FUNCTION app.reject_audit_change() RETURNS trigger LANGUAGE plpgsql AS $audit$
        BEGIN RAISE EXCEPTION 'Audit history is append-only'; END;
      $audit$`,
      `CREATE OR REPLACE TRIGGER audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON app.audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION app.reject_audit_change()`,
      `CREATE TABLE IF NOT EXISTS app.app_settings (
        key text PRIMARY KEY,
        value jsonb NOT NULL,
        updated_by uuid,
        updated_at timestamptz NOT NULL,
        version integer NOT NULL
      )`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS permissions jsonb`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS edit_own_only boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS employee_id uuid`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS assigned_customers_only boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS limited_visibility boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.users ADD COLUMN IF NOT EXISTS mask_phone boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS cnic text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS cnic_front_image text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS cnic_back_image text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS address text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS package_speed text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS package_list_price text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS agreed_bill_amount text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS installation_date text`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS agreed_billing_date text`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS due_date text`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS customer_kind text NOT NULL DEFAULT 'Existing'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS assigned_employee_id uuid`,
      `CREATE INDEX IF NOT EXISTS customers_assigned_employee_idx ON app.customers (assigned_employee_id)`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS distributor text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS recharge_date text`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS recharge_status text NOT NULL DEFAULT 'On Time'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS recharge_days integer NOT NULL DEFAULT 0`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS service_port text NOT NULL DEFAULT 'Unassigned'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS router_model text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS olt_type text NOT NULL DEFAULT 'Unassigned'`,
      `ALTER TABLE app.customers ADD COLUMN IF NOT EXISTS olt_port text NOT NULL DEFAULT 'Unassigned'`,
      `ALTER TABLE app.customers ALTER COLUMN followup_status SET DEFAULT ''`,
      `ALTER TABLE app.employees ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.employees ADD COLUMN IF NOT EXISTS role_title text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.employees ADD COLUMN IF NOT EXISTS monthly_salary text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.employees ADD COLUMN IF NOT EXISTS joining_date text`,
      `ALTER TABLE app.employees ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS charge_kind text NOT NULL DEFAULT 'Monthly Billing'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'Cash'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS received_by text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS package_from text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS package_to text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS amount_impact text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS wire_charge text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS router_charge text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS shifting_charge text NOT NULL DEFAULT '0'`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS wire_installed boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS router_installed boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS only_shifting boolean NOT NULL DEFAULT false`,
      `ALTER TABLE app.income ADD COLUMN IF NOT EXISTS distributor text NOT NULL DEFAULT ''`,
      `ALTER TABLE app.income ADD COLUMN IF NOT EXISTS ledger_entry_id uuid`,
      `CREATE INDEX IF NOT EXISTS income_ledger_entry_idx ON app.income (ledger_entry_id)`,
      `CREATE TABLE IF NOT EXISTS app.accounts (
        id uuid PRIMARY KEY,
        code text NOT NULL UNIQUE,
        name text NOT NULL,
        account_type text NOT NULL CHECK (account_type IN ('cash', 'bank', 'wallet')),
        opening_balance text NOT NULL DEFAULT '0',
        is_active boolean NOT NULL DEFAULT true,
        notes text NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        updated_by uuid NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        version integer NOT NULL,
        voided boolean NOT NULL,
        voided_by uuid,
        voided_at timestamptz,
        fingerprint text NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS app.register_transfers (
        financial_role text,
        id uuid PRIMARY KEY,
        date text NOT NULL,
        transfer_kind text NOT NULL CHECK (transfer_kind IN ('cashier_handover', 'contra', 'upper_handover')),
        channel text NOT NULL CHECK (channel IN ('Cash', 'Bank')),
        amount text NOT NULL,
        from_register_owner text NOT NULL,
        from_account_id uuid,
        to_register_owner text NOT NULL DEFAULT 'office',
        to_account_id uuid NOT NULL,
        to_user_id uuid,
        status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
        reviewed_by uuid,
        reviewed_at timestamptz,
        review_note text,
        reference text NOT NULL DEFAULT '',
        notes text NOT NULL DEFAULT '',
        created_by uuid NOT NULL,
        updated_by uuid NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL,
        version integer NOT NULL,
        voided boolean NOT NULL,
        voided_by uuid,
        voided_at timestamptz,
        fingerprint text NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS register_transfers_date_idx ON app.register_transfers (date)`,
      `CREATE INDEX IF NOT EXISTS register_transfers_status_idx ON app.register_transfers (status)`,
      `ALTER TABLE app.income ADD COLUMN IF NOT EXISTS account_id uuid`,
      `ALTER TABLE app.expenses ADD COLUMN IF NOT EXISTS account_id uuid`,
      `ALTER TABLE app.customer_ledger ADD COLUMN IF NOT EXISTS account_id uuid`,
      `ALTER TABLE app.salary_payments ADD COLUMN IF NOT EXISTS account_id uuid`,
      `ALTER TABLE app.accounts ADD COLUMN IF NOT EXISTS opening_date text`,
      `ALTER TABLE app.accounts ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false`,
      `UPDATE app.accounts SET is_system = true WHERE code IN ('CASH-OFFICE', 'BANK-MAIN')`,
      `ALTER TABLE app.register_transfers ADD COLUMN IF NOT EXISTS settlement_date text`,
      `ALTER TABLE app.register_transfers ADD COLUMN IF NOT EXISTS from_user_id uuid`,
      `ALTER TABLE app.register_transfers ALTER COLUMN to_account_id DROP NOT NULL`,
      `ALTER TABLE app.register_transfers DROP CONSTRAINT IF EXISTS register_transfers_transfer_kind_check`,
      `ALTER TABLE app.register_transfers ADD CONSTRAINT register_transfers_transfer_kind_check CHECK (transfer_kind IN ('cashier_handover', 'accountant_handover', 'float_funding', 'contra', 'collector_settlement', 'upper_handover'))`,
      `UPDATE app.register_transfers SET settlement_date = date WHERE status = 'accepted' AND settlement_date IS NULL`,
      `CREATE TABLE IF NOT EXISTS app.journal_entries (
        id uuid PRIMARY KEY,
        voucher_no text NOT NULL,
        date text NOT NULL,
        source_type text NOT NULL,
        source_id text,
        description text NOT NULL,
        reference text NOT NULL DEFAULT '',
        register_owner text NOT NULL DEFAULT 'office',
        financial_role text,
        reverses_entry_id uuid,
        is_reversed boolean NOT NULL DEFAULT false,
        created_by uuid NOT NULL,
        created_at timestamptz NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS journal_entries_date_idx ON app.journal_entries (date)`,
      `CREATE INDEX IF NOT EXISTS journal_entries_source_idx ON app.journal_entries (source_type, source_id)`,
      `CREATE TABLE IF NOT EXISTS app.journal_lines (
        id uuid PRIMARY KEY,
        entry_id uuid NOT NULL REFERENCES app.journal_entries (id) ON DELETE CASCADE,
        line_no integer NOT NULL,
        gl_code text NOT NULL,
        gl_name text NOT NULL,
        gl_type text NOT NULL CHECK (gl_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
        account_id uuid,
        custody_owner text,
        channel text,
        debit text NOT NULL DEFAULT '0',
        credit text NOT NULL DEFAULT '0',
        memo text NOT NULL DEFAULT ''
      )`,
      `CREATE INDEX IF NOT EXISTS journal_lines_entry_idx ON app.journal_lines (entry_id)`,
      `CREATE INDEX IF NOT EXISTS journal_lines_gl_idx ON app.journal_lines (gl_code)`,
      `CREATE INDEX IF NOT EXISTS journal_lines_account_idx ON app.journal_lines (account_id)`,
    ];
    for (const sql of alters) {
      await pool.query(sql);
    }
    for (const table of ['income', 'expenses', 'customer_ledger']) {
      await pool.query(`ALTER TABLE app.${table}
        ADD COLUMN IF NOT EXISTS approval_status text CHECK (approval_status IN ('pending', 'approved', 'rejected')),
        ADD COLUMN IF NOT EXISTS reviewed_by uuid,
        ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
        ADD COLUMN IF NOT EXISTS review_note text`);
    }
    // For pre-hierarchy entries use the higher of the creator and last editor.
    // Unknown identities remain admin-only. Never recalculate an existing label.
    for (const table of [...FINANCIAL_TABLES, 'employees']) {
      if (table === 'journal_entries') {
        await pool.query(`ALTER TABLE app.journal_entries ADD COLUMN IF NOT EXISTS financial_role text`);
        continue;
      }
      await pool.query(`ALTER TABLE app.${table} ADD COLUMN IF NOT EXISTS financial_role text`);
      await pool.query(`
        UPDATE app.${table} AS r SET financial_role = COALESCE((
          SELECT CASE WHEN creator.role = editor.role THEN creator.role
            WHEN creator.role = ANY($1::text[]) AND editor.role = ANY($1::text[])
              THEN ($1::text[])[LEAST(array_position($1, creator.role), array_position($1, editor.role))]
            ELSE 'admin' END
          FROM app.users creator, app.users editor
          WHERE creator.id = r.created_by AND editor.id = r.updated_by
        ), 'admin') WHERE r.financial_role IS NULL`, [['admin', 'accountant', 'cashier', 'collector', 'viewer']]);
    }
    await pool.query(`
      BEGIN;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS register_owner text;
      UPDATE app.daily_reconciliation SET register_owner =
        CASE WHEN financial_role = 'cashier' THEN created_by::text ELSE 'office' END WHERE register_owner IS NULL;
      ALTER TABLE app.daily_reconciliation ALTER COLUMN register_owner SET DEFAULT 'office';
      ALTER TABLE app.daily_reconciliation ALTER COLUMN register_owner SET NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS daily_reconciliation_date_register_owner_key
        ON app.daily_reconciliation(date, register_owner);
      ALTER TABLE app.daily_reconciliation DROP CONSTRAINT IF EXISTS daily_reconciliation_date_key;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS owner_role text NOT NULL DEFAULT 'admin';
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
      ALTER TABLE app.daily_reconciliation DROP CONSTRAINT IF EXISTS daily_reconciliation_status_check;
      ALTER TABLE app.daily_reconciliation ADD CONSTRAINT daily_reconciliation_status_check CHECK (status IN ('open', 'closed'));
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS opened_at timestamptz;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS opened_by uuid;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS opening_override_reason text;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS closed_at timestamptz;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS closed_by uuid;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS variance_reason text;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS denominations jsonb;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS reopened_by uuid;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS reopen_reason text;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS handover_cash text NOT NULL DEFAULT '0';
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS handover_bank text NOT NULL DEFAULT '0';
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS retained_closing_cash text;
      ALTER TABLE app.daily_reconciliation ADD COLUMN IF NOT EXISTS retained_closing_bank text;
      UPDATE app.daily_reconciliation SET owner_role = COALESCE(financial_role, 'admin')
        WHERE owner_role = 'admin' AND financial_role IS NOT NULL AND financial_role <> 'admin';
      UPDATE app.daily_reconciliation AS r SET register_owner = r.created_by::text
        WHERE r.financial_role IN ('accountant', 'custom') AND r.register_owner = 'office'
          AND NOT EXISTS (
            SELECT 1 FROM app.daily_reconciliation x
            WHERE x.date = r.date AND x.register_owner = r.created_by::text
          );
      UPDATE app.daily_reconciliation SET
        status = CASE WHEN actual_closing_cash IS NOT NULL OR actual_closing_bank IS NOT NULL THEN 'closed' ELSE 'open' END,
        opened_at = COALESCE(opened_at, created_at),
        opened_by = COALESCE(opened_by, created_by),
        closed_at = CASE WHEN (actual_closing_cash IS NOT NULL OR actual_closing_bank IS NOT NULL) THEN COALESCE(closed_at, updated_at) ELSE closed_at END,
        closed_by = CASE WHEN (actual_closing_cash IS NOT NULL OR actual_closing_bank IS NOT NULL) THEN COALESCE(closed_by, updated_by) ELSE closed_by END,
        retained_closing_cash = CASE WHEN actual_closing_cash IS NOT NULL AND retained_closing_cash IS NULL THEN actual_closing_cash ELSE retained_closing_cash END,
        retained_closing_bank = CASE WHEN actual_closing_bank IS NOT NULL AND retained_closing_bank IS NULL THEN actual_closing_bank ELSE retained_closing_bank END
      WHERE opened_at IS NULL;
      COMMIT;
    `);
    // Presets were copied into user rows. Only upgrade unchanged snapshots
    // once, so later permission changes (including dashboard opt-outs) stick.
    for (const role of ['cashier']) {
      const previous = permissionsFor(role);
      previous.dashboard = [];
      await pool.query(`
        WITH first_run AS (
          INSERT INTO app.app_settings (key, value, updated_at, version)
          VALUES ($1, 'true'::jsonb, NOW(), 1) ON CONFLICT (key) DO NOTHING RETURNING key
        )
        UPDATE app.users SET permissions = $2::jsonb, version = version + 1, updated_at = NOW()
        WHERE role = $3 AND permissions = $4::jsonb AND EXISTS (SELECT 1 FROM first_run)
      `, [`live_dashboard_${role}_v1`, permissionsFor(role), role, previous]);
    }
    // Safely deactivate accounts with retired roles (accountant, collector, viewer)
    // and revoke their active sessions while preserving rows for audit references.
    await pool.query(`
      UPDATE app.sessions SET revoked_at = NOW()
      WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM app.users WHERE role = ANY($1::text[]))
    `, [LEGACY_ROLES]);
    await pool.query(`
      UPDATE app.users SET is_active = false, updated_at = NOW(), version = version + 1
      WHERE role = ANY($1::text[]) AND is_active = true
    `, [LEGACY_ROLES]);
    console.log('[migrate] column upgrades applied');

    const db = createPostgresDb(pool);
    const anyUser = await pool.query(`SELECT id FROM app.users LIMIT 1`);
    if (anyUser.rowCount === 0) {
      const result = await seedAll(db, { accounts: accountsFromEnv() });
      if (result.bootstrapped) {
        console.log('[migrate] bootstrapped accounts (record these now; not shown again):');
        for (const cred of result.credentials) console.log(`  ${cred.username}  ${cred.password}  (${cred.role})`);
      }
      console.log('[migrate] business rows inserted:', JSON.stringify(result.counts));
    } else {
      const adminRow = await pool.query(`SELECT id FROM app.users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1`);
      const actorId = adminRow.rows[0]?.id ?? anyUser.rows[0]?.id;
      if (actorId) {
        await seedDefaultAccounts(db, actorId);
        await backfillJournal(db, actorId);
      }
      console.log('[migrate] database already initialized; ensured default accounts, journal backfill, and skipped demo seed');
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[migrate] failed:', error?.message || error);
  process.exit(1);
});