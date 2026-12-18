// Domain definitions: enums, per-resource field specs, and server-side validation.
// Editable fields are whitelisted here; audit/ownership/version fields are server-set only.
import { AppError } from './http.mjs';
import { round2 } from './calc.mjs';
import { APP_VERSION } from './version.mjs';

export const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'Card', 'Other'];
export const INCOME_TYPES = ['Monthly Bill', 'New Connection', 'Reconnection', 'Installation', 'Distributor', 'Recharge', 'Shifting Charge', 'Router Charge', 'Wire Charge', 'Other'];
export const EXPENSE_CATEGORIES = ['Bandwidth', 'Fiber & splicing', 'OLT & network equipment', 'Tower rent', 'Power backup', 'Fuel', 'Food', 'Utilities', 'Rent', 'Maintenance', 'Supplies', 'Transport', 'Other'];
export const STOCK_TX_TYPES = ['Purchase', 'Issued', 'Returned'];
export const LEDGER_ENTRY_TYPES = ['Invoice', 'Payment'];
export const CHARGE_KINDS = [
  'Monthly Billing', 'Installation', 'Wire Charge', 'Router Charge',
  'Shifting Charge', 'Package Migration', 'Recharge', 'Other',
];
export const CUSTOMER_KINDS = ['Existing', 'New', 'Shifted'];
export const RECHARGE_STATUSES = ['On Time', 'Advance', 'Late'];
export const DEFAULT_SERVICE_PORTS = ['Unassigned', 'Port 1', 'Port 2', 'Port 3', 'Port 4'];
export const DEFAULT_OLT_TYPES = ['Unassigned', 'GPON', 'EPON'];
export const DEFAULT_OLT_PORTS = ['Unassigned', 'Port 1', 'Port 2', 'Port 3', 'Port 4'];
export const DEFAULT_OLT_PORTS_BY_TYPE = {
  GPON: ['Unassigned', 'Port 1', 'Port 2', 'Port 3', 'Port 4'],
  EPON: ['Unassigned', 'Port 1', 'Port 2', 'Port 3', 'Port 4'],
};
export const DEFAULT_DISTRIBUTORS = ['Direct ConnecTEL'];
export const SALARY_KINDS = ['Monthly Salary', 'Advance'];
export const ACCOUNT_TYPES = ['cash', 'bank', 'wallet'];
export const TRANSFER_KINDS = [
  'cashier_handover', 'accountant_handover', 'float_funding', 'contra', 'collector_settlement', 'upper_handover',
];
export const TRANSFER_CHANNELS = ['Cash', 'Bank'];

const isUuid = (v) => typeof v === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
export const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

function fail(field) {
  const err = new AppError('invalid_input', 400);
  err.field = field;
  throw err;
}

function cleanValue(name, spec, raw) {
  const present = raw !== undefined && raw !== null && raw !== '';
  switch (spec.type) {
    case 'date':
      if (!present) { if (spec.required) fail(name); return null; }
      if (!isDate(raw)) fail(name);
      return raw;
    case 'money':
    case 'qty': {
      if (!present) { if (spec.required) fail(name); return 0; }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) fail(name);
      return round2(n);
    }
    case 'int': {
      if (!present) return spec.default ?? 0;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > (spec.max ?? 3650)) fail(name);
      return n;
    }
    case 'signed': {
      if (!present) return 0;
      const n = Number(raw);
      if (!Number.isFinite(n)) fail(name);
      return round2(n);
    }
    case 'money?': {
      if (!present) return null;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) fail(name);
      return round2(n);
    }
    case 'text': {
      if (!present) { if (spec.required) fail(name); return spec.default ?? ''; }
      if (typeof raw !== 'string') fail(name);
      const t = raw.trim();
      if (spec.required && !t) fail(name);
      if ([...t].length > (spec.max ?? 300)) fail(name);
      return t || (spec.default ?? '');
    }
    case 'enum': {
      if (!present) { if (spec.required) fail(name); return spec.values[0]; }
      if (!spec.values.includes(raw)) fail(name);
      return raw;
    }
    case 'ref': {
      if (!present) { if (spec.required) fail(name); return null; }
      if (!isUuid(raw)) fail(name);
      return raw;
    }
    case 'bool': {
      if (raw === undefined || raw === null || raw === '') return spec.default ?? false;
      if (typeof raw !== 'boolean') fail(name);
      return raw;
    }
    case 'cnic': {
      if (!present) { if (spec.required) fail(name); return ''; }
      if (typeof raw !== 'string') fail(name);
      const t = raw.trim();
      if (!t) { if (spec.required) fail(name); return ''; }
      if (/^\d{13}$/.test(t)) return `${t.slice(0, 5)}-${t.slice(5, 12)}-${t.slice(12)}`;
      if (/^\d{5}-\d{7}-\d$/.test(t)) return t;
      fail(name);
    }
    default:
      fail(name);
  }
}

// validateFields returns only whitelisted, cleaned editable fields.
// partial=true (edit) skips untouched fields; partial=false (create) applies defaults/required.
export function validateFields(resource, body, { partial = false } = {}) {
  const spec = RESOURCES[resource];
  if (!spec) throw new AppError('not_found', 404);
  if (typeof body !== 'object' || body === null) throw new AppError('invalid_input', 400);
  const out = {};
  for (const [name, fieldSpec] of Object.entries(spec.fields)) {
    if (partial && !(name in body)) continue;
    out[name] = cleanValue(name, fieldSpec, body[name]);
  }
  return out;
}

const T = (max, def = '') => ({ type: 'text', max, default: def });
export const RESOURCES = {
  income: {
    table: 'income', module: 'income', byField: 'received_by',
    fields: {
      date: { type: 'date', required: true }, receipt_ref: T(120), customer_id: { type: 'ref' },
      customer_name: T(160), income_type: { type: 'text', max: 80, required: true }, distributor: T(120),
      payment_method: { type: 'enum', values: PAYMENT_METHODS, required: true },
      account_id: { type: 'ref' },
      service_amount: { type: 'money', required: true }, other_amount: { type: 'money' },
      ledger_entry_id: { type: 'ref' }, notes: T(500),
    },
  },
  expenses: {
    table: 'expenses', module: 'expenses', byField: 'approved_by',
    fields: {
      date: { type: 'date', required: true }, voucher_ref: T(120), category: T(80),
      description: { ...T(200), required: true }, amount: { type: 'money', required: true },
      payment_method: { type: 'enum', values: PAYMENT_METHODS, required: true },
      account_id: { type: 'ref' }, notes: T(500),
    },
  },
  cashbook: {
    table: 'cashbook', module: 'cashbook', byField: 'checked_by',
    fields: {
      date: { type: 'date', required: true }, opening_balance: { type: 'money' },
      cash_received: { type: 'money' }, cash_paid: { type: 'money' },
      bank_received: { type: 'money' }, bank_paid: { type: 'money' }, notes: T(500),
    },
  },
  ledger: {
    table: 'customer_ledger', module: 'ledger', byField: null,
    fields: {
      date: { type: 'date', required: true }, customer_id: { type: 'ref', required: true },
      entry_type: { type: 'enum', values: LEDGER_ENTRY_TYPES, required: true },
      charge_kind: { type: 'enum', values: CHARGE_KINDS },
      invoice_ref: T(120), due_date: { type: 'date' },
      bill_amount: { type: 'money' }, payment_amount: { type: 'money' },
      payment_method: { type: 'enum', values: PAYMENT_METHODS },
      account_id: { type: 'ref' },
      received_by: T(160),
      package_from: T(80), package_to: T(80), amount_impact: { type: 'signed' },
      wire_charge: { type: 'money' }, router_charge: { type: 'money' }, shifting_charge: { type: 'money' },
      wire_installed: { type: 'bool' }, router_installed: { type: 'bool' }, only_shifting: { type: 'bool' },
      notes: T(500),
    },
  },
  salaries: {
    table: 'salary_payments', module: 'salaries', byField: 'paid_by',
    fields: {
      payment_date: { type: 'date', required: true }, employee_id: { type: 'ref' }, employee_name: T(160),
      period: { type: 'date' }, amount_paid: { type: 'money', required: true },
      kind: { type: 'enum', values: SALARY_KINDS, required: true },
      payment_method: { type: 'enum', values: PAYMENT_METHODS, required: true },
      account_id: { type: 'ref' }, notes: T(500),
    },
  },
  stock: {
    table: 'stock_transactions', module: 'stock', byField: null,
    fields: {
      date: { type: 'date', required: true }, item_id: { type: 'ref' }, item_code: T(80),
      txn_type: { type: 'enum', values: STOCK_TX_TYPES, required: true }, item_name: T(200),
      qty_in: { type: 'qty' }, qty_out: { type: 'qty' }, unit_cost: { type: 'money' },
      total_purchase: { type: 'money' }, supplier_issued_to: T(160), ref_notes: T(500),
    },
  },
  customers: {
    table: 'customers', module: 'customers', byField: null, uniqueField: 'code',
    fields: {
      code: { ...T(80), required: true }, name: { ...T(160), required: true },
      phone: T(40), cnic: { type: 'cnic' }, address: T(300),
      package_speed: T(80), package_list_price: { type: 'money' }, agreed_bill_amount: { type: 'money' },
      installation_date: { type: 'date' }, agreed_billing_date: { type: 'date' },
      customer_kind: { type: 'enum', values: CUSTOMER_KINDS },
      is_active: { type: 'bool', default: true },
      assigned_employee_id: { type: 'ref' },
      distributor: T(120),
      recharge_date: { type: 'date' },
      recharge_status: { type: 'enum', values: RECHARGE_STATUSES },
      recharge_days: { type: 'int', max: 365, default: 0 },
      service_port: T(80, 'Unassigned'),
      router_model: T(120),
      olt_type: T(80, 'Unassigned'),
      olt_port: T(80, 'Unassigned'),
      notes: T(500),
    },
  },
  items: {
    table: 'items', module: 'items', byField: null, uniqueField: 'code',
    fields: {
      code: { ...T(80), required: true }, name: { ...T(200), required: true },
      unit: T(40), reorder_level: { type: 'qty' }, notes: T(500),
    },
  },
  employees: {
    table: 'employees', module: 'employees', byField: null, uniqueField: 'code',
    fields: {
      code: T(80),
      name: { ...T(160), required: true },
      phone: T(40),
      role_title: T(120),
      monthly_salary: { type: 'money' },
      joining_date: { type: 'date' },
      is_active: { type: 'bool', default: true },
      notes: T(500),
    },
  },
  salary_liabilities: {
    table: 'salary_liabilities', module: 'salary_liabilities', byField: null,
    fields: {
      month: { type: 'date', required: true }, employee_id: { type: 'ref', required: true },
      agreed_salary: { type: 'money' }, advance_paid: { type: 'money' },
      salary_paid: { type: 'money' }, adjustment: { type: 'signed' }, notes: T(500),
    },
  },
  daily_salary_accrual: {
    table: 'daily_salary_accrual', module: 'pnl', byField: null, uniqueField: 'date',
    fields: { date: { type: 'date', required: true }, salary_expense: { type: 'money' }, notes: T(500) },
  },
  daily_reconciliation: {
    table: 'daily_reconciliation', module: 'reconciliation', byField: 'checked_by', uniqueField: 'date,register_owner',
    fields: {
      date: { type: 'date', required: true }, opening_cash: { type: 'money' },
      cash_received: { type: 'money' }, cash_paid: { type: 'money' },
      actual_closing_cash: { type: 'money?' }, opening_bank: { type: 'money' },
      bank_received: { type: 'money' }, bank_paid: { type: 'money' },
      actual_closing_bank: { type: 'money?' }, notes: T(500),
    },
  },
  accounts: {
    table: 'accounts', module: 'reconciliation', byField: null, uniqueField: 'code',
    fields: {
      code: { ...T(40), required: true },
      name: { ...T(120), required: true },
      account_type: { type: 'enum', values: ACCOUNT_TYPES, required: true },
      opening_balance: { type: 'money' },
      opening_date: { type: 'date' },
      is_active: { type: 'bool', default: true },
      notes: T(500),
    },
  },
  register_transfers: {
    table: 'register_transfers', module: 'reconciliation', byField: null,
    fields: {
      date: { type: 'date', required: true },
      transfer_kind: { type: 'enum', values: TRANSFER_KINDS, required: true },
      channel: { type: 'enum', values: TRANSFER_CHANNELS, required: true },
      amount: { type: 'money', required: true },
      from_account_id: { type: 'ref' },
      from_user_id: { type: 'ref' },
      to_account_id: { type: 'ref' },
      to_user_id: { type: 'ref' },
      reference: T(120),
      notes: T(500),
    },
  },
};

export const RESOURCE_NAMES = Object.keys(RESOURCES);

// Map ledger charge kinds onto income types when auto-posting collections.
export function incomeTypeForCharge(chargeKind) {
  switch (chargeKind) {
    case 'Monthly Billing': return 'Monthly Bill';
    case 'Recharge': return 'Recharge';
    case 'Installation':
    case 'Wire Charge':
    case 'Router Charge':
    case 'Shifting Charge': return chargeKind;
    case 'Package Migration': return 'Other';
    default: return 'Other';
  }
}

// Map income types onto ledger charge kinds when syncing customer-linked income entries.
export function chargeKindForIncomeType(incomeType) {
  switch (incomeType) {
    case 'Monthly Bill': return 'Monthly Billing';
    case 'New Connection':
    case 'Installation': return 'Installation';
    case 'Recharge': return 'Recharge';
    case 'Wire Charge':
    case 'Router Charge':
    case 'Shifting Charge': return incomeType;
    default: return 'Other';
  }
}

// DB-ready row: money/qty are stored as text (numeric is unsupported by the platform).
// The Function validates + rounds numbers; calc.mjs parses them back with Number().
export function serializeFields(resource, cleaned) {
  const spec = RESOURCES[resource];
  const out = {};
  for (const [name, value] of Object.entries(cleaned)) {
    const type = spec.fields[name]?.type;
    const numeric = type === 'money' || type === 'qty' || type === 'signed' || type === 'money?';
    out[name] = numeric ? (value == null ? null : String(value)) : value;
  }
  return out;
}

// Inverse of serializeFields: editable fields with money/qty parsed back to numbers.
// Used to merge a partial edit into the current row for a stable content fingerprint.
export function deserializeFields(resource, row) {
  const spec = RESOURCES[resource];
  const out = {};
  for (const name of Object.keys(spec.fields)) {
    const f = spec.fields[name];
    const type = f.type;
    const numeric = type === 'money' || type === 'qty' || type === 'signed' || type === 'money?';
    const value = row?.[name];
    if (type === 'bool') out[name] = value === undefined || value === null ? (f.default ?? false) : Boolean(value);
    else if (type === 'int') out[name] = value == null || value === '' ? (f.default ?? 0) : Math.trunc(Number(value));
    else if (numeric) out[name] = value == null || value === '' ? (type === 'money?' ? null : 0) : Number(value);
    else out[name] = value ?? (f.default ?? '');
  }
  return out;
}

export function cleanOptionList(raw, { ensureUnassigned = false, fallback = [] } = {}) {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set();
  const out = [];
  if (ensureUnassigned) {
    seen.add('Unassigned');
    out.push('Unassigned');
  }
  for (const item of raw) {
    if (typeof item !== 'string') throw new AppError('invalid_input', 400);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if ([...trimmed].length > 80) throw new AppError('invalid_input', 400);
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
    if (out.length >= 60) break;
  }
  return out.length > 0 ? out : [...fallback];
}

export function cleanOltPortsByType(rawMap, oltTypes, fallbackPorts = DEFAULT_OLT_PORTS) {
  const types = (Array.isArray(oltTypes) ? oltTypes : DEFAULT_OLT_TYPES).filter((t) => t && t !== 'Unassigned');
  const mapObj = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? rawMap : {};
  const out = {};
  for (const t of types) {
    if (Array.isArray(mapObj[t])) {
      out[t] = cleanOptionList(mapObj[t], {
        ensureUnassigned: true,
        fallback: DEFAULT_OLT_PORTS_BY_TYPE[t] ?? fallbackPorts,
      });
    } else {
      out[t] = [...(DEFAULT_OLT_PORTS_BY_TYPE[t] ?? fallbackPorts)];
    }
  }
  return out;
}

export function meta(customOptions = null) {
  const opts = customOptions && typeof customOptions === 'object' ? customOptions : {};
  const oltTypes = opts.olt_types ?? DEFAULT_OLT_TYPES;
  const fallbackOltPorts = opts.olt_ports ?? DEFAULT_OLT_PORTS;
  const oltPortsByType = opts.olt_ports_by_type ?? cleanOltPortsByType(null, oltTypes, fallbackOltPorts);
  const unionPorts = new Set(['Unassigned', ...fallbackOltPorts]);
  for (const list of Object.values(oltPortsByType)) {
    for (const p of list) unionPorts.add(p);
  }
  return {
    app_version: APP_VERSION,
    payment_methods: PAYMENT_METHODS,
    income_types: opts.income_types ?? INCOME_TYPES,
    expense_categories: EXPENSE_CATEGORIES,
    stock_tx_types: STOCK_TX_TYPES,
    ledger_entry_types: LEDGER_ENTRY_TYPES,
    charge_kinds: CHARGE_KINDS,
    customer_kinds: CUSTOMER_KINDS,
    recharge_statuses: RECHARGE_STATUSES,
    service_ports: opts.service_ports ?? DEFAULT_SERVICE_PORTS,
    olt_types: oltTypes,
    olt_ports: Array.from(unionPorts),
    olt_ports_by_type: oltPortsByType,
    distributors: opts.distributors ?? DEFAULT_DISTRIBUTORS,
    salary_kinds: SALARY_KINDS,
    account_types: ACCOUNT_TYPES,
    transfer_kinds: TRANSFER_KINDS,
    transfer_channels: TRANSFER_CHANNELS,
  };
}
