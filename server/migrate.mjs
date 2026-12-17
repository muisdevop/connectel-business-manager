// One-shot, idempotent DB setup run at container start before the server:
//   1. create the `app` schema + tables from schema.sql (skipped if already present)
//   2. seed accounts + demo data only when the database has no users yet
// On first bootstrap it prints the account credentials once so the operator can
// record them; they are never stored in plaintext and are not shown again.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createPool, createPostgresDb } from './db-postgres.mjs';
import { FINANCIAL_TABLES, permissionsFor, ROLES } from '../functions/rbac.mjs';
import { seedAll, seedDefaultAccounts } from '../functions/seed.mjs';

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
    pick('accountant', 'accountant', 'Accountant'),
    pick('cashier', 'cashier', 'Cashier / Entry'),
    pick('viewer', 'viewer', 'Viewer'),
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
      await pool.query(`ALTER TABLE app.${table} ADD COLUMN IF NOT EXISTS financial_role text`);
      await pool.query(`
        UPDATE app.${table} AS r SET financial_role = COALESCE((
          SELECT CASE WHEN creator.role = editor.role THEN creator.role
            WHEN creator.role = ANY($1::text[]) AND editor.role = ANY($1::text[])
              THEN ($1::text[])[LEAST(array_position($1, creator.role), array_position($1, editor.role))]
            ELSE 'admin' END
          FROM app.users creator, app.users editor
          WHERE creator.id = r.created_by AND editor.id = r.updated_by
        ), 'admin') WHERE r.financial_role IS NULL`, [ROLES]);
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
      COMMIT;
    `);
    // Presets were copied into user rows. Only upgrade unchanged snapshots
    // once, so later permission changes (including dashboard opt-outs) stick.
    for (const role of ['cashier', 'collector']) {
      const previous = permissionsFor(role);
      previous.dashboard = [];
      if (role === 'collector') previous.expenses = [];
      await pool.query(`
        WITH first_run AS (
          INSERT INTO app.app_settings (key, value, updated_at, version)
          VALUES ($1, 'true'::jsonb, NOW(), 1) ON CONFLICT (key) DO NOTHING RETURNING key
        )
        UPDATE app.users SET permissions = $2::jsonb, version = version + 1, updated_at = NOW()
        WHERE role = $3 AND permissions = $4::jsonb AND EXISTS (SELECT 1 FROM first_run)
      `, [`live_dashboard_${role}_v1`, permissionsFor(role), role, previous]);
    }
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
      if (actorId) await seedDefaultAccounts(db, actorId);
      console.log('[migrate] database already initialized; ensured default accounts and skipped demo seed');
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[migrate] failed:', error?.message || error);
  process.exit(1);
});