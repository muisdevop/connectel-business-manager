// Permission-based RBAC. Single source of truth for module actions and presets.
// Effective user permissions live on app.users (permissions JSON + edit_own_only flag)
// with role preset templates as fallback defaults. /api/me returns the resolved matrix.

export const ROLES = ['admin', 'accountant', 'cashier', 'collector', 'viewer'];
export const USER_ROLE_LABELS = [...ROLES, 'custom'];
export const ACTIONS = ['view', 'create', 'edit', 'delete'];

export const MODULES = [
  'dashboard', 'income', 'expenses', 'cashbook', 'ledger', 'customers',
  'salaries', 'stock', 'items', 'employees', 'salary_liabilities',
  'pnl', 'reconciliation', 'users', 'audit',
];

const ALL = [...ACTIONS];
const VIEW = ['view'];
const EDIT = ['view', 'create', 'edit'];

function fullAccess() {
  return Object.fromEntries(MODULES.map((m) => [m, [...ALL]]));
}

const MATRIX = {
  admin: fullAccess(),
  accountant: {
    dashboard: VIEW, income: EDIT, expenses: EDIT, cashbook: EDIT, ledger: EDIT,
    customers: EDIT, salaries: EDIT, stock: EDIT, items: EDIT, employees: EDIT,
    salary_liabilities: EDIT, pnl: VIEW, reconciliation: EDIT, users: [], audit: VIEW,
  },
  cashier: {
    dashboard: VIEW, income: EDIT, expenses: EDIT, cashbook: EDIT, ledger: EDIT,
    customers: VIEW, salaries: [], stock: [], items: [], employees: [],
    salary_liabilities: [], pnl: [], reconciliation: EDIT, users: [], audit: [],
  },
  collector: {
    dashboard: VIEW, income: VIEW, expenses: VIEW, cashbook: [], ledger: EDIT,
    customers: VIEW, salaries: [], stock: [], items: [], employees: [],
    salary_liabilities: [], pnl: [], reconciliation: [], users: [], audit: [],
  },
  viewer: {
    dashboard: VIEW, income: VIEW, expenses: VIEW, cashbook: VIEW, ledger: VIEW,
    customers: VIEW, salaries: VIEW, stock: VIEW, items: VIEW, employees: VIEW,
    salary_liabilities: VIEW, pnl: VIEW, reconciliation: VIEW, users: [], audit: VIEW,
  },
};

export function isRole(value) {
  return typeof value === 'string' && ROLES.includes(value);
}

export function isValidUserRole(value) {
  return typeof value === 'string' && USER_ROLE_LABELS.includes(value);
}

export function permissionsFor(role) {
  const base = MATRIX[role];
  if (!base) return Object.fromEntries(MODULES.map((m) => [m, []]));
  return Object.fromEntries(MODULES.map((m) => [m, [...(base[m] ?? [])]]));
}

export function normalizePermissions(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!MODULES.includes(key)) return null;
    const list = raw[key];
    if (!Array.isArray(list)) return null;
    for (const a of list) {
      if (!ACTIONS.includes(a)) return null;
    }
  }
  for (const mod of MODULES) {
    const list = Array.isArray(raw[mod]) ? raw[mod] : [];
    out[mod] = ACTIONS.filter((a) => list.includes(a));
  }
  return out;
}

export function resolvePermissions(subject) {
  if (!subject) return permissionsFor(null);
  if (typeof subject === 'string') return permissionsFor(subject);
  if (subject.permissions && typeof subject.permissions === 'object') {
    const normalized = normalizePermissions(subject.permissions);
    if (normalized) return normalized;
  }
  return permissionsFor(subject.role);
}

export function roleDefaults(role) {
  return {
    edit_own_only: role === 'cashier' || role === 'collector',
    assigned_customers_only: role === 'collector',
    limited_visibility: role === 'collector',
    mask_phone: role === 'collector',
  };
}

export function resolveEditOwnOnly(subject) {
  if (!subject || typeof subject === 'string') return subject === 'cashier' || subject === 'collector';
  if (typeof subject.edit_own_only === 'boolean') return subject.edit_own_only;
  return subject.role === 'cashier' || subject.role === 'collector';
}

export function resolveAssignedOnly(subject) {
  if (!subject || typeof subject === 'string') return subject === 'collector';
  if (typeof subject.assigned_customers_only === 'boolean') return subject.assigned_customers_only;
  return subject.role === 'collector';
}

export function resolveLimitedVisibility(subject) {
  if (!subject || typeof subject === 'string') return subject === 'collector';
  if (typeof subject.limited_visibility === 'boolean') return subject.limited_visibility;
  return subject.role === 'collector';
}

export function resolveMaskPhone(subject) {
  if (!subject || typeof subject === 'string') return subject === 'collector';
  if (typeof subject.mask_phone === 'boolean') return subject.mask_phone;
  return subject.role === 'collector';
}

export function maskPhoneNumber(phone) {
  if (!phone) return '';
  const str = String(phone).trim();
  if (!str) return '';
  if (str.length <= 4) return '*'.repeat(str.length);
  return `${'*'.repeat(str.length - 4)}${str.slice(-4)}`;
}

export function maskCnic(cnic) {
  if (!cnic) return '';
  const str = String(cnic).trim();
  if (!str) return '';
  const m = str.match(/^\d{5}-\d{5}(\d{2}-\d)$/);
  if (m) return `*****-*****${m[1]}`;
  const digits = str.replace(/\D/g, '');
  if (digits.length === 13) return `*****-*****${digits.slice(10, 12)}-${digits.slice(12)}`;
  if (str.length <= 3) return '*'.repeat(str.length);
  return `${'*'.repeat(str.length - 3)}${str.slice(-3)}`;
}

export function redactCustomerRow(user, row) {
  if (!row) return row;
  const mask = resolveMaskPhone(user);
  const limited = resolveLimitedVisibility(user);
  if (!mask && !limited) return row;
  const out = { ...row };
  if (mask) {
    out.phone = maskPhoneNumber(out.phone);
    out.cnic = maskCnic(out.cnic);
  }
  if (limited) {
    out.cnic = '';
    out.cnic_front_image = '';
    out.cnic_back_image = '';
    out.has_cnic_front = false;
    out.has_cnic_back = false;
    out.package_list_price = '0';
    out.router_model = '';
    out.service_port = '';
    out.olt_type = '';
    out.olt_port = '';
    out.distributor = '';
    out.installation_date = null;
    out.notes = '';
  }
  return out;
}

export function redactLedgerRow(user, row) {
  if (!row || !resolveLimitedVisibility(user)) return row;
  return {
    ...row,
    package_from: '',
    package_to: '',
    amount_impact: '0',
    wire_charge: '0',
    router_charge: '0',
    shifting_charge: '0',
    wire_installed: false,
    router_installed: false,
    only_shifting: false,
    notes: '',
  };
}

// ROLES is ordered from highest to lowest. Record the writer's level on
// financial rows so demoting an account cannot publish its previous entries.
export const FINANCIAL_TABLES = [
  'income', 'expenses', 'cashbook', 'customer_ledger', 'salary_payments',
  'stock_transactions', 'salary_liabilities', 'daily_salary_accrual', 'daily_reconciliation',
  'register_transfers', 'journal_entries',
];

export function canSeeFinance(user, row) {
  if (user.role === 'admin') return true;
  if (user.role === 'custom') return row.financial_role === 'custom' && row.created_by === user.id;
  const rank = ROLES.indexOf(user.role);
  return rank >= 0 && ROLES.indexOf(row.financial_role) >= rank;
}

export function posted(row) {
  return row.approval_status == null || row.approval_status === 'approved';
}

// Admin operates the shared 'office' treasury register; every other active staff role
// (accountant, cashier, custom, collector) maintains strict personal custody by user.id.
export function registerOwner(user) {
  if (!user) return 'office';
  if (user.role === 'admin' || user.role === 'viewer') return 'office';
  return user.id;
}

// Billing staff share read visibility of posted customer_ledger rows (bills & payments)
// for their accessible customers so cashiers/collectors see true pending balances.
// Assigned-only scoping still restricts collectors/scoped cashiers to assigned clients,
// and higher-role entries remain strictly read-only. Income/expenses/P&L/audit stay private.
export const BILLING_STAFF_ROLES = ['admin', 'accountant', 'cashier', 'collector'];

export function visibleRow(user, table, row) {
  if (!posted(row)) return false;
  if (table === 'customer_ledger' && BILLING_STAFF_ROLES.includes(user.role)) return true;
  if (table === 'daily_reconciliation' && (row.register_owner ?? 'office') !== registerOwner(user)) return false;
  if (table === 'register_transfers') {
    if (user.role === 'admin') return true;
    if (user.role === 'cashier') {
      return row.from_register_owner === user.id
        || row.to_register_owner === user.id
        || row.to_user_id === user.id
        || row.created_by === user.id;
    }
    if (row.from_register_owner === user.id || row.to_register_owner === user.id || row.to_user_id === user.id || row.created_by === user.id) {
      return true;
    }
  }
  return !FINANCIAL_TABLES.includes(table) || canSeeFinance(user, row);
}

export function redactIncomeRow(user, row) {
  if (!row || !resolveLimitedVisibility(user)) return row;
  return { ...row, notes: '', distributor: '' };
}

export function redactOutstandingRow(user, row) {
  if (!row) return row;
  const mask = resolveMaskPhone(user);
  const limited = resolveLimitedVisibility(user);
  if (!mask && !limited) return row;
  const out = { ...row };
  if (mask) {
    out.phone = maskPhoneNumber(out.phone);
    out.cnic = maskCnic(out.cnic);
  }
  if (limited) {
    out.cnic = '';
    out.cnic_front_image = '';
    out.cnic_back_image = '';
    out.has_cnic_front = false;
    out.has_cnic_back = false;
    out.package_list_price = 0;
    out.router_model = '';
    out.service_port = '';
    out.olt_type = '';
    out.olt_port = '';
    out.distributor = '';
    out.installation_date = null;
    out.wire_charges = 0;
    out.router_charges = 0;
    out.shifting_charges = 0;
    out.wire_installed = false;
    out.router_installed = false;
    out.only_shifting = false;
  }
  return out;
}

export function can(subject, module, action) {
  const perms = resolvePermissions(subject);
  return Boolean(perms?.[module]?.includes(action));
}

// Ownership constraint driven by user's edit_own_only permission flag.
export function canEditRow(user, row) {
  if (!user) return false;
  if (resolveEditOwnOnly(user)) return row.created_by === user.id;
  return true;
}

export function roleLabel(role) {
  return {
    admin: 'Admin / Owner',
    accountant: 'Accountant',
    cashier: 'Cashier / Entry',
    collector: 'Collector / Field Staff',
    viewer: 'Viewer',
    custom: 'Custom Permissions',
  }[role] ?? role;
}
