-- ConnecTEL Business Management — application schema (function_backend, private).
-- Supported subset only: CREATE TABLE app.<t>, CREATE INDEX. No functions/triggers/DML.
-- Column types limited to boolean/integer/bigint/text/uuid/timestamptz/jsonb.
--   * Calendar dates are text 'YYYY-MM-DD' (validated in the Function).
--   * Money / quantity are text holding a rounded decimal string (numeric is unsupported);
--     the Function validates and rounds, calc.mjs parses with Number().
-- Access policies are platform-generated private for function_backend (accessPolicies: []).

-- ---- Application-owned identity ----
CREATE TABLE app.users (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  role text NOT NULL,
  permissions jsonb,
  edit_own_only boolean NOT NULL DEFAULT false,
  employee_id uuid,
  assigned_customers_only boolean NOT NULL DEFAULT false,
  limited_visibility boolean NOT NULL DEFAULT false,
  mask_phone boolean NOT NULL DEFAULT false,
  password_salt text NOT NULL,
  password_hash text NOT NULL,
  password_iterations integer NOT NULL,
  is_active boolean NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL
);

CREATE TABLE app.app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL
);

CREATE TABLE app.sessions (
  token_digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app.users (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE app.auth_limiter (
  key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL,
  attempt_count integer NOT NULL
);

-- ---- Masters ----
CREATE TABLE app.customers (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  phone text NOT NULL,
  cnic text NOT NULL DEFAULT '',
  cnic_front_image text NOT NULL DEFAULT '',
  cnic_back_image text NOT NULL DEFAULT '',
  address text NOT NULL,
  package_speed text NOT NULL,
  package_list_price text NOT NULL,
  agreed_bill_amount text NOT NULL,
  installation_date text,
  agreed_billing_date text,
  due_date text,
  customer_kind text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  assigned_employee_id uuid,
  distributor text NOT NULL DEFAULT '',
  recharge_date text,
  recharge_status text NOT NULL DEFAULT 'On Time',
  recharge_days integer NOT NULL DEFAULT 0,
  service_port text NOT NULL,
  router_model text NOT NULL,
  olt_type text NOT NULL,
  olt_port text NOT NULL,
  followup_status text NOT NULL DEFAULT '',
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX customers_assigned_employee_idx ON app.customers (assigned_employee_id);

CREATE TABLE app.items (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  unit text NOT NULL,
  reorder_level text NOT NULL,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);

CREATE TABLE app.employees (
  financial_role text,
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  role_title text NOT NULL DEFAULT '',
  monthly_salary text NOT NULL DEFAULT '0',
  joining_date text,
  is_active boolean NOT NULL DEFAULT true,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);

-- ---- Registers ----
CREATE TABLE app.income (
  approval_status text CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  receipt_ref text NOT NULL,
  customer_id uuid,
  customer_name text NOT NULL,
  income_type text NOT NULL,
  distributor text NOT NULL DEFAULT '',
  payment_method text NOT NULL,
  account_id uuid,
  service_amount text NOT NULL,
  other_amount text NOT NULL,
  ledger_entry_id uuid,
  notes text NOT NULL,
  received_by text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX income_date_idx ON app.income (date);
CREATE INDEX income_ledger_entry_idx ON app.income (ledger_entry_id);

CREATE TABLE app.expenses (
  approval_status text CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  voucher_ref text NOT NULL,
  category text NOT NULL,
  description text NOT NULL,
  amount text NOT NULL,
  payment_method text NOT NULL,
  account_id uuid,
  notes text NOT NULL,
  approved_by text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX expenses_date_idx ON app.expenses (date);

CREATE TABLE app.cashbook (
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  opening_balance text NOT NULL,
  cash_received text NOT NULL,
  cash_paid text NOT NULL,
  bank_received text NOT NULL,
  bank_paid text NOT NULL,
  notes text NOT NULL,
  checked_by text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX cashbook_date_idx ON app.cashbook (date);

CREATE TABLE app.customer_ledger (
  approval_status text CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  customer_id uuid NOT NULL,
  entry_type text NOT NULL,
  charge_kind text NOT NULL,
  invoice_ref text NOT NULL,
  due_date text,
  bill_amount text NOT NULL,
  payment_amount text NOT NULL,
  payment_method text NOT NULL,
  account_id uuid,
  received_by text NOT NULL,
  package_from text NOT NULL,
  package_to text NOT NULL,
  amount_impact text NOT NULL,
  wire_charge text NOT NULL DEFAULT '0',
  router_charge text NOT NULL DEFAULT '0',
  shifting_charge text NOT NULL DEFAULT '0',
  wire_installed boolean NOT NULL DEFAULT false,
  router_installed boolean NOT NULL DEFAULT false,
  only_shifting boolean NOT NULL DEFAULT false,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX customer_ledger_customer_idx ON app.customer_ledger (customer_id);
CREATE INDEX customer_ledger_date_idx ON app.customer_ledger (date);

CREATE TABLE app.salary_payments (
  financial_role text,
  id uuid PRIMARY KEY,
  payment_date text NOT NULL,
  employee_id uuid,
  employee_name text NOT NULL,
  period text,
  amount_paid text NOT NULL,
  kind text NOT NULL,
  payment_method text NOT NULL,
  account_id uuid,
  notes text NOT NULL,
  paid_by text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX salary_payments_date_idx ON app.salary_payments (payment_date);

CREATE TABLE app.stock_transactions (
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  item_id uuid,
  item_code text NOT NULL,
  txn_type text NOT NULL,
  item_name text NOT NULL,
  qty_in text NOT NULL,
  qty_out text NOT NULL,
  unit_cost text NOT NULL,
  total_purchase text NOT NULL,
  supplier_issued_to text NOT NULL,
  ref_notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX stock_transactions_item_idx ON app.stock_transactions (item_id);
CREATE INDEX stock_transactions_date_idx ON app.stock_transactions (date);

CREATE TABLE app.salary_liabilities (
  financial_role text,
  id uuid PRIMARY KEY,
  month text NOT NULL,
  employee_id uuid NOT NULL,
  agreed_salary text NOT NULL,
  advance_paid text NOT NULL,
  salary_paid text NOT NULL,
  adjustment text NOT NULL,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);
CREATE INDEX salary_liabilities_employee_idx ON app.salary_liabilities (employee_id);

-- ---- Daily manual inputs (single row per date) ----
CREATE TABLE app.daily_salary_accrual (
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL UNIQUE,
  salary_expense text NOT NULL,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);

CREATE TABLE app.daily_reconciliation (
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  register_owner text NOT NULL DEFAULT 'office',
  owner_role text NOT NULL DEFAULT 'admin',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at timestamptz,
  opened_by uuid,
  opening_override_reason text,
  closed_at timestamptz,
  closed_by uuid,
  variance_reason text,
  denominations jsonb,
  reopened_at timestamptz,
  reopened_by uuid,
  reopen_reason text,
  reopen_count integer NOT NULL DEFAULT 0,
  handover_cash text NOT NULL DEFAULT '0',
  handover_bank text NOT NULL DEFAULT '0',
  retained_closing_cash text,
  retained_closing_bank text,
  UNIQUE (date, register_owner),
  opening_cash text NOT NULL,
  cash_received text NOT NULL,
  cash_paid text NOT NULL,
  actual_closing_cash text,
  opening_bank text NOT NULL,
  bank_received text NOT NULL,
  bank_paid text NOT NULL,
  actual_closing_bank text,
  checked_by text NOT NULL,
  notes text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  version integer NOT NULL,
  voided boolean NOT NULL,
  voided_by uuid,
  voided_at timestamptz,
  fingerprint text NOT NULL
);

-- ---- Account registers & transfers ----
CREATE TABLE app.accounts (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('cash', 'bank', 'wallet')),
  opening_balance text NOT NULL DEFAULT '0',
  opening_date text,
  is_system boolean NOT NULL DEFAULT false,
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
);

CREATE TABLE app.register_transfers (
  financial_role text,
  id uuid PRIMARY KEY,
  date text NOT NULL,
  settlement_date text,
  transfer_kind text NOT NULL CHECK (transfer_kind IN ('cashier_handover', 'accountant_handover', 'float_funding', 'contra', 'collector_settlement', 'upper_handover')),
  channel text NOT NULL CHECK (channel IN ('Cash', 'Bank')),
  amount text NOT NULL,
  from_register_owner text NOT NULL,
  from_account_id uuid,
  from_user_id uuid,
  to_register_owner text NOT NULL DEFAULT 'office',
  to_account_id uuid,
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
);
CREATE INDEX register_transfers_date_idx ON app.register_transfers (date);
CREATE INDEX register_transfers_status_idx ON app.register_transfers (status);

-- ---- Double-entry general journal (SUM(debit) = SUM(credit) per entry) ----
CREATE TABLE app.journal_entries (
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
);
CREATE INDEX journal_entries_date_idx ON app.journal_entries (date);
CREATE INDEX journal_entries_source_idx ON app.journal_entries (source_type, source_id);

CREATE TABLE app.journal_lines (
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
);
CREATE INDEX journal_lines_entry_idx ON app.journal_lines (entry_id);
CREATE INDEX journal_lines_gl_idx ON app.journal_lines (gl_code);
CREATE INDEX journal_lines_account_idx ON app.journal_lines (account_id);

-- Append-only history, retained when business registers are cleared.
CREATE TABLE app.audit_events (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL,
  actor_id uuid,
  actor text NOT NULL,
  actor_role text NOT NULL,
  resource text NOT NULL,
  record_id text NOT NULL,
  action text NOT NULL,
  label text NOT NULL,
  version integer,
  changes jsonb NOT NULL
);
CREATE INDEX audit_time_idx ON app.audit_events (at, id);
CREATE INDEX audit_record_idx ON app.audit_events (resource, record_id);
