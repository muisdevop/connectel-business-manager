// Permission-based RBAC. Single source of truth for module actions and presets.
// Effective user permissions live on app.users (permissions JSON + edit_own_only flag)
// with role preset templates as fallback defaults. /api/me returns the resolved matrix.

export const ROLES = ['admin', 'accountant', 'cashier', 'viewer'];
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
    dashboard: [], income: EDIT, expenses: EDIT, cashbook: EDIT, ledger: EDIT,
    customers: VIEW, salaries: [], stock: [], items: [], employees: [],
    salary_liabilities: [], pnl: [], reconciliation: EDIT, users: [], audit: [],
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

export function resolveEditOwnOnly(subject) {
  if (!subject || typeof subject === 'string') return subject === 'cashier';
  if (typeof subject.edit_own_only === 'boolean') return subject.edit_own_only;
  return subject.role === 'cashier';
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
    viewer: 'Viewer',
    custom: 'Custom Permissions',
  }[role] ?? role;
}
