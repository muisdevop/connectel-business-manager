// Shared frontend types. Permissions come from the server (/api/me); the UI never
// re-derives them. Register rows store money/qty as text, so row values are loose.

export type Role = "admin" | "accountant" | "cashier" | "collector" | "viewer" | "custom";
export type Action = "view" | "create" | "edit" | "delete";
export type Module =
  | "dashboard" | "income" | "expenses" | "cashbook" | "ledger" | "customers"
  | "salaries" | "stock" | "items" | "employees" | "salary_liabilities"
  | "pnl" | "reconciliation" | "users" | "audit";

export type Permissions = Record<Module, Action[]>;

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  edit_own_only?: boolean;
  employee_id?: string | null;
  assigned_customers_only?: boolean;
  limited_visibility?: boolean;
  mask_phone?: boolean;
}

export interface PublicUser extends User {
  permissions: Permissions;
  edit_own_only: boolean;
  employee_id: string | null;
  assigned_customers_only: boolean;
  limited_visibility: boolean;
  mask_phone: boolean;
  is_active: boolean;
  created_at: string;
  version: number;
}

export interface Meta {
  app_version?: string;
  payment_methods: string[];
  income_types: string[];
  expense_categories: string[];
  stock_tx_types: string[];
  ledger_entry_types: string[];
  charge_kinds: string[];
  customer_kinds: string[];
  recharge_statuses: string[];
  service_ports: string[];
  olt_types: string[];
  olt_ports: string[];
  olt_ports_by_type?: Record<string, string[]>;
  distributors: string[];
  salary_kinds: string[];
  account_types?: string[];
  transfer_kinds?: string[];
  transfer_channels?: string[];
}

// A register/master row as returned by the API (fingerprint stripped server-side).
export interface Row {
  id: string;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  version: number;
  voided: boolean;
  voided_by?: string | null;
  voided_at?: string | null;
  created_by_name?: string;
  created_by_username?: string;
  created_by_role?: string;
  reviewed_by_name?: string;
  cnic?: string;
  has_cnic_front?: boolean;
  has_cnic_back?: boolean;
  cnic_front_image?: string;
  cnic_back_image?: string;
  [key: string]: unknown;
}

export interface MigrationRow {
  id: string;
  date: string;
  customer_id: string;
  customer_code?: string;
  customer_name?: string;
  package_from: string;
  package_to: string;
  amount_impact: number;
  notes: string;
}

export interface CustomSaleRow {
  customer_id: string;
  code: string;
  name: string;
  package_speed: string;
  package_list_price: number;
  agreed_bill_amount: number;
  uplift: number;
}

export interface CollectorBreakdown {
  name: string;
  cash: number;
  bank: number;
  total: number;
  count: number;
}

export interface PendingDueGroup {
  due_date: string | null;
  label: string;
  total: number;
  rows: OutstandingRow[];
}

export interface ServicePortStat {
  port: string;
  active_count: number;
  inactive_count: number;
  agreed_bill: number;
  outstanding: number;
}

export interface OltPortStat {
  olt_type: string;
  olt_port: string;
  active_count: number;
  inactive_count: number;
  agreed_bill: number;
  outstanding: number;
  split_capacity: number | null;
}

export interface OltTypeStat {
  olt_type: string;
  active_count: number;
  inactive_count: number;
  agreed_bill: number;
  outstanding: number;
  split_capacity: number | null;
  ports_in_use: number;
  ports: OltPortStat[];
}

export interface PortTotals {
  total_active: number;
  service_assigned: number;
  service_unassigned: number;
  olt_assigned: number;
  olt_unassigned: number;
  gpon_active: number;
  gpon_ports_in_use: number;
  gpon_agreed_bill: number;
  epon_active: number;
  epon_ports_in_use: number;
  epon_agreed_bill: number;
}

export interface DailyCashFlow {
  date: string;
  income: number;
  expenses: number;
  net: number;
}

export type CashierDay = {
  cashier: string;
  date: string;
  income: number;
  expenses: number;
  opening: number | null;
  closing: number | null;
  handed_over?: number;
  pending_handover?: number;
  retained?: number;
};
export type Submission = { resource: "income" | "expenses" | "ledger"; cashier: string; subscriber: string; row: Row };

export interface Dashboard {
  cashier_days?: CashierDay[];
  pending_handovers?: number;
  revision: number;
  daily?: DailyCashFlow[];
  limited?: boolean;
  month: string;
  service_income: number;
  other_income: number;
  received_mtd: number;
  cash_received_mtd?: number;
  bank_received_mtd?: number;
  received_by_collector?: CollectorBreakdown[];
  pending_total: number;
  billed_mtd: number;
  collected_mtd: number;
  operating_expenses?: number;
  cash_expenses_mtd?: number;
  bank_expenses_mtd?: number;
  today_date?: string;
  today_income?: number;
  today_expenses?: number;
  operating_net?: number;
  salaries_paid?: number;
  cash_pnl?: number;
  monthly_pnl?: number;
  customer_outstanding: number;
  migration_impact?: number;
  migration_count?: number;
  migration_upgrade_count?: number;
  migration_upgrade_impact?: number;
  migration_downgrade_count?: number;
  migration_downgrade_impact?: number;
  migrations?: MigrationRow[];
  custom_sale_uplift?: number;
  custom_sales?: CustomSaleRow[];
  customer_counts?: {
    total: number;
    inactive?: number;
    existing: number;
    new: number;
    shifted: number;
    pending_customers: number;
    recharge_advance?: number;
    recharge_late?: number;
  };
  port_summary?: {
    service_ports: Record<string, number>;
    olt_types: Record<string, number>;
    olt_ports_by_type?: Record<string, Record<string, number>>;
    service_port_stats?: ServicePortStat[];
    olt_type_stats?: OltTypeStat[];
    port_totals?: PortTotals;
  };
  pendings_by_due: PendingDueGroup[];
  stock_below_reorder?: number;
  salary_outstanding?: number;
}

export interface PnlTotals {
  billed: number;
  other: number;
  opex: number;
  salary: number;
  profit: number;
}

export interface PnlRow extends PnlTotals {
  period: string;
  date?: string;
}

export interface PnlReport {
  basis: "cash" | "billed";
  excluded: string[];
  from: string;
  to: string;
  group: "day" | "month" | "year";
  rows: PnlRow[];
  totals: PnlTotals;
}

export interface OutstandingRow {
  customer_id: string;
  assigned_employee_id?: string | null;
  code: string;
  name: string;
  phone?: string;
  cnic?: string;
  address?: string;
  customer_kind?: string;
  is_active?: boolean;
  distributor?: string;
  recharge_date?: string | null;
  recharge_status?: string;
  recharge_days?: number;
  package_speed?: string;
  package_list_price?: number;
  agreed_bill_amount?: number;
  service_port?: string;
  router_model?: string;
  olt_type?: string;
  olt_port?: string;
  bills: number;
  payments: number;
  outstanding: number;
  wire_charges?: number;
  router_charges?: number;
  shifting_charges?: number;
  wire_installed?: boolean;
  router_installed?: boolean;
  only_shifting?: boolean;
  cash_received?: number;
  bank_received?: number;
  last_payment_date?: string | null;
  last_payment_method?: string;
  last_received_by?: string;
  due_date?: string | null;
  agreed_billing_date?: string | null;
  installation_date?: string | null;
}

export interface OutstandingReport {
  rows: OutstandingRow[];
  total: number;
  by_due?: PendingDueGroup[];
  summary?: {
    total_billed: number;
    total_received: number;
    total_cash: number;
    total_bank: number;
    pending_count: number;
  };
}

export interface StockRow {
  item_id: string;
  code: string;
  name: string;
  unit: string;
  total_in: number;
  total_out: number;
  remaining: number;
  reorder_level: number;
  alert: "OK" | "REORDER" | "NEGATIVE STOCK";
}

export interface StockReport {
  rows: StockRow[];
}

export interface SalaryLiabilityRow {
  id: string;
  month: string;
  employee_id: string;
  employee_name: string;
  agreed_salary: number;
  advance_paid: number;
  salary_paid: number;
  adjustment: number;
  notes: string;
  version: number;
  total_paid: number;
  outstanding: number;
  status: "Cleared" | "Pending";
}

export interface SalaryLiabilitiesReport {
  rows: SalaryLiabilityRow[];
  total: number;
}

export interface ReconciliationRow {
  date: string;
  opening_cash: number;
  cash_received: number;
  cash_paid: number;
  expected_cash: number;
  actual_closing_cash: number | null;
  cash_difference: number | null;
  opening_bank: number;
  bank_received: number;
  bank_paid: number;
  expected_bank: number;
  actual_closing_bank: number | null;
  bank_difference: number | null;
  register_cash_received: number;
  register_cash_paid: number;
  register_bank_received: number;
  register_bank_paid: number;
  transfers_cash_in?: number;
  transfers_cash_out?: number;
  transfers_bank_in?: number;
  transfers_bank_out?: number;
  pending_handovers_cash?: number;
  pending_handovers_bank?: number;
  retained_cash?: number;
  retained_bank?: number;
  checked_by: string;
  has_record: boolean;
}

export interface ReconciliationReport {
  from: string;
  to: string;
  rows: ReconciliationRow[];
}

export type AccountType = "cash" | "bank" | "wallet";
export type TransferKind = "cashier_handover" | "contra" | "upper_handover";
export type TransferChannel = "Cash" | "Bank";
export type TransferStatus = "pending" | "accepted" | "rejected";

export interface Account extends Row {
  code: string;
  name: string;
  account_type: AccountType;
  opening_balance: string | null;
  is_active: boolean;
  notes: string;
}

export interface RegisterTransfer extends Row {
  date: string;
  transfer_kind: TransferKind;
  channel: TransferChannel;
  amount: string;
  from_register_owner: string;
  from_account_id: string | null;
  to_register_owner: string;
  to_account_id: string;
  to_user_id: string | null;
  status: TransferStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  reference: string;
  notes: string;
  from_account_name?: string;
  from_account_code?: string;
  to_account_name?: string;
  to_account_code?: string;
  to_user_name?: string;
}

export interface AccountLedgerEntry {
  id: string;
  date: string;
  created_at: string;
  source: "opening" | "income" | "expense" | "salary" | "transfer_in" | "transfer_out";
  description: string;
  reference: string;
  channel: string;
  inflow: number;
  outflow: number;
  running_balance: number;
  actor_name?: string;
  actor_role?: string;
  transfer_kind?: string;
}

export interface AccountRegisterSummary {
  id: string;
  code: string;
  name: string;
  account_type: AccountType;
  is_active: boolean;
  notes?: string;
  version?: number;
  opening_balance?: number;
  total_in?: number;
  total_out?: number;
  balance?: number;
  pending_in?: number;
  ledger?: AccountLedgerEntry[];
}

export interface CashierRegisterSummary {
  cashier_id: string;
  cashier_name: string;
  cashier_username: string;
  last_date: string | null;
  opening_cash: number;
  opening_bank: number;
  income_cash: number;
  income_bank: number;
  expenses_cash: number;
  expenses_bank: number;
  closing_cash: number | null;
  closing_bank: number | null;
  handed_over_cash: number;
  handed_over_bank: number;
  pending_handover_cash: number;
  pending_handover_bank: number;
  retained_cash: number;
  retained_bank: number;
  total_handed_over_cash: number;
  total_handed_over_bank: number;
  total_pending_cash: number;
  total_pending_bank: number;
}

export interface UpperUserOption {
  id: string;
  username: string;
  display_name: string;
  role: "admin" | "accountant";
}

export interface AccountRegisterReport {
  role_view: "office" | "cashier";
  accounts: AccountRegisterSummary[];
  totals?: {
    cash_balance: number;
    bank_balance: number;
    wallet_balance: number;
    total_balance: number;
    pending_handovers_total: number;
  };
  pending_handovers?: RegisterTransfer[];
  transfers: RegisterTransfer[];
  cashier_registers?: CashierRegisterSummary[];
  cashier_summary?: CashierRegisterSummary;
  upper_users: UpperUserOption[];
}

export interface AuditEvent {
  resource: string;
  id: string;
  action: string;
  record_id: string;
  version: number | null;
  actor_role: string;
  changes: Record<string, { before: unknown; after: unknown }>;
  actor: string;
  at: string;
  label: string;
}

export interface AuditReport {
  total: number;
  rows: AuditEvent[];
}