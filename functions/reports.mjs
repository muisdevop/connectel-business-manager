// Report endpoints. All aggregation is pure (calc.mjs); this layer only loads rows
// and gates access by module. Money/qty arrive as text and calc parses with Number().
import { AppError, json, rows } from './http.mjs';
import { can, redactOutstandingRow, resolveAssignedOnly, resolveLimitedVisibility, visibleRow } from './rbac.mjs';
import {
  dashboard, dailyCashFlow, pnlForRange, groupedPnl, customerBalances, totalOutstanding, pendingsByDueDate,
  stockBalances, salaryLiabilityComputed, totalSalaryOutstanding, reconciliationRange, monthEnd,
} from './calc.mjs';

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isMonth = (v) => typeof v === 'string' && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(v);
const currentMonth = () => new Date().toISOString().slice(0, 7);

async function table(db, user, name) {
  return rows(await db.from(name).select('*')).filter((row) => visibleRow(user, name, row));
}

// Every aggregation uses the same financial visibility as the registers.
async function loadData(db, user, modules) {
  const read = (name, module) => (!modules || modules.includes(module)) && can(user, module, 'view')
    ? table(db, user, name) : [];
  const [income, expenses, customers, ledger, salaries, accruals, stock, items, liabilities, reconciliation] = await Promise.all([
    read('income', 'income'), read('expenses', 'expenses'), read('customers', 'customers'),
    read('customer_ledger', 'ledger'), read('salary_payments', 'salaries'),
    read('daily_salary_accrual', 'pnl'), read('stock_transactions', 'stock'),
    read('items', 'items'), read('salary_liabilities', 'salary_liabilities'),
    read('daily_reconciliation', 'reconciliation'),
  ]);
  const data = { income, expenses, customers, ledger, salaries, accruals, stock, items, liabilities, reconciliation };
  if (resolveAssignedOnly(user)) {
    data.customers = customers.filter((c) => user.employee_id && !c.voided && c.assigned_employee_id === user.employee_id);
    const ids = new Set(data.customers.map((c) => c.id));
    data.ledger = ledger.filter((r) => ids.has(r.customer_id));
    data.income = income.filter((r) => r.customer_id ? ids.has(r.customer_id) : r.created_by === user.id);
  }
  return data;
}

function gate(user, module) {
  if (!can(user, module, 'view')) throw new AppError('forbidden', 403);
}

function assertUnscopedReport(user) {
  if (resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
}

function rangeParams(url, fallbackFrom, fallbackTo) {
  const from = url.searchParams.get('from') ?? fallbackFrom;
  const to = url.searchParams.get('to') ?? fallbackTo;
  if (!isDate(from) || !isDate(to) || from > to) throw new AppError('invalid_input', 400);
  return { from, to };
}

export async function dashboardReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'dashboard');
  const month = url.searchParams.get('month') ?? currentMonth();
  if (!isMonth(month)) throw new AppError('invalid_input', 400);
  const scoped = resolveAssignedOnly(user);
  const limited = scoped || resolveLimitedVisibility(user);
  const data = await loadData(db, user, limited ? ['customers', 'ledger', 'income', 'expenses'] : undefined);
  const result = dashboard(data, month);
  result.revision = ctx.revision;
  result.limited = limited;
  if (can(user, 'income', 'view') && can(user, 'expenses', 'view')) {
    result.daily = dailyCashFlow(data.income, data.expenses, month);
  }
  result.pendings_by_due = result.pendings_by_due.map((group) => ({
    ...group, rows: group.rows.map((r) => redactOutstandingRow(user, r)),
  }));
  if (limited) {
    for (const key of Object.keys(result)) {
      if (key.startsWith('migration') || key.startsWith('custom_sale') || key === 'port_summary') delete result[key];
    }
  }
  if (limited || !can(user, 'pnl', 'view')) delete result.monthly_pnl;
  if (limited || !can(user, 'salaries', 'view')) delete result.salaries_paid;
  if (limited || !can(user, 'salary_liabilities', 'view')) delete result.salary_outstanding;
  if (limited || !can(user, 'stock', 'view')) delete result.stock_below_reorder;
  return json(result);
}

export async function pnlReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'pnl');
  assertUnscopedReport(user);
  const month = currentMonth();
  const { from, to } = rangeParams(url, `${month}-01`, monthEnd(month));
  const group = url.searchParams.get('group') ?? 'day';
  if (!['day', 'month', 'year'].includes(group)) throw new AppError('invalid_input', 400);
  const data = await loadData(db, user, ['ledger', 'income', 'expenses', 'pnl']);
  return json({ from, to, group, rows: groupedPnl(data, from, to, group), totals: pnlForRange(data, from, to) });
}

export async function outstandingReport(ctx) {
  const { db, user } = ctx;
  gate(user, 'customers');
  const { customers, ledger } = await loadData(db, user, ['customers', 'ledger']);
  const rawRows = customerBalances(ledger, customers);
  const pendings = pendingsByDueDate(ledger, customers);
  const rowsOut = rawRows.map((r) => redactOutstandingRow(user, r));
  const byDueOut = pendings.by_due.map((g) => ({
    ...g,
    rows: g.rows.map((r) => redactOutstandingRow(user, r)),
  }));
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  return json({
    rows: rowsOut,
    total: totalOutstanding(ledger, customers),
    by_due: byDueOut,
    summary: {
      total_billed: round2(rawRows.reduce((a, r) => a + r.bills, 0)),
      total_received: round2(rawRows.reduce((a, r) => a + r.payments, 0)),
      total_cash: round2(rawRows.reduce((a, r) => a + r.cash_received, 0)),
      total_bank: round2(rawRows.reduce((a, r) => a + r.bank_received, 0)),
      pending_count: pendings.rows.length,
    },
  });
}

export async function stockReport(ctx) {
  const { db, user } = ctx;
  gate(user, 'stock');
  assertUnscopedReport(user);
  const data = await loadData(db, user, ['stock', 'items']);
  return json({ rows: stockBalances(data.stock, data.items) });
}

export async function salaryLiabilitiesReport(ctx) {
  const { db, user } = ctx;
  gate(user, 'salary_liabilities');
  assertUnscopedReport(user);
  const [liabilities, employees] = await Promise.all([table(db, user, 'salary_liabilities'), table(db, user, 'employees')]);
  const nameOf = new Map(employees.map((e) => [e.id, e.name]));
  const rowsOut = liabilities.filter((r) => !r.voided)
    .sort((a, b) => String(b.month).localeCompare(String(a.month)))
    .map((r) => ({
      id: r.id, month: r.month, employee_id: r.employee_id, employee_name: nameOf.get(r.employee_id) ?? '',
      agreed_salary: Number(r.agreed_salary), advance_paid: Number(r.advance_paid), salary_paid: Number(r.salary_paid),
      adjustment: Number(r.adjustment), notes: r.notes, version: r.version, ...salaryLiabilityComputed(r),
    }));
  return json({ rows: rowsOut, total: totalSalaryOutstanding(liabilities) });
}

export async function reconciliationReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'reconciliation');
  assertUnscopedReport(user);
  const month = currentMonth();
  const { from, to } = rangeParams(url, `${month}-01`, monthEnd(month));
  const data = await loadData(db, user, ['income', 'expenses', 'salaries', 'reconciliation']);
  return json({ from, to, rows: reconciliationRange(data, from, to) });
}

// Recent activity across registers (derived from audit columns; no separate log table).
const AUDIT_TABLES = [
  ['income', 'income'], ['expenses', 'expenses'], ['cashbook', 'cashbook'], ['customer_ledger', 'ledger'],
  ['salary_payments', 'salaries'], ['stock_transactions', 'stock'], ['customers', 'customers'], ['items', 'items'],
  ['employees', 'employees'], ['salary_liabilities', 'salary_liabilities'], ['daily_salary_accrual', 'pnl'],
  ['daily_reconciliation', 'reconciliation'],
];

export async function auditReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'audit');
  assertUnscopedReport(user);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const users = await table(db, user, 'users');
  const nameOf = new Map(users.map((u) => [u.id, u.display_name || u.username]));
  const events = [];
  for (const [tableName, resource] of AUDIT_TABLES) {
    if (!can(user, resource, 'view')) continue;
    for (const r of await table(db, user, tableName)) {
      const label = r.description || r.customer_name || r.employee_name || r.item_code || r.code || r.date || r.month || r.id;
      if (r.voided) events.push({ resource, id: r.id, action: 'voided', actor: nameOf.get(r.voided_by) ?? '', at: r.voided_at, label });
      else if (r.updated_at && r.created_at && r.updated_at !== r.created_at) events.push({ resource, id: r.id, action: 'updated', actor: nameOf.get(r.updated_by) ?? '', at: r.updated_at, label });
      else events.push({ resource, id: r.id, action: 'created', actor: nameOf.get(r.created_by) ?? '', at: r.created_at, label });
    }
  }
  events.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  return json({ rows: events.slice(0, limit) });
}