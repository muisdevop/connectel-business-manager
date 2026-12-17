// Report endpoints. All aggregation is pure (calc.mjs); this layer only loads rows
// and gates access by module. Money/qty arrive as text and calc parses with Number().
import { AppError, json, rows } from './http.mjs';
import { isDate } from './domain.mjs';
import { can, canSeeFinance, redactOutstandingRow, registerOwner, resolveAssignedOnly, resolveLimitedVisibility, visibleRow } from './rbac.mjs';
import {
  dashboard, dailyCashFlow, pnlForRange, groupedPnl, customerBalances, totalOutstanding, pendingsByDueDate,
  stockBalances, salaryLiabilityComputed, totalSalaryOutstanding, reconciliationRange, monthEnd, round2,
  computeAccountRegisters, computeCashierSummary,
} from './calc.mjs';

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
  const isUpperReviewer = (user.role === 'admin' || user.role === 'accountant') && !limited;
  if (isUpperReviewer && can(user, 'reconciliation', 'view')) {
    const allTransfers = rows(await db.from('register_transfers').select('*'));
    result.pending_handovers = allTransfers.filter(
      (t) => !t.voided && t.status === 'pending' && t.created_by !== user.id && visibleRow(user, 'register_transfers', t),
    ).length;
    if (can(user, 'income', 'view') && can(user, 'expenses', 'view')) {
      const names = new Map(rows(await db.from('users').select('id,username')).map((u) => [u.id, u.username]));
      const totals = new Map();
      function day(id, date) {
        const key = id + '/' + date;
        if (!totals.has(key)) {
          totals.set(key, {
            cashier: names.get(id) ?? id, date, income: 0, expenses: 0, opening: null, closing: null,
            handed_over: 0, pending_handover: 0,
          });
        }
        return totals.get(key);
      }
      const cents = (v) => Math.round(Number(v ?? 0) * 100);
      for (const r of data.income) {
        if (!r.voided && r.financial_role === 'cashier' && r.date.startsWith(month)) {
          day(r.created_by, r.date).income += cents(r.service_amount) + cents(r.other_amount);
        }
      }
      for (const r of data.expenses) {
        if (!r.voided && r.financial_role === 'cashier' && r.date.startsWith(month)) day(r.created_by, r.date).expenses += cents(r.amount);
      }
      for (const r of rows(await db.from('daily_reconciliation').select('*'))) {
        if (r.voided || !r.register_owner || r.register_owner === 'office' || !r.date.startsWith(month)) continue;
        if (!canSeeFinance(user, r)) continue;
        const summary = day(r.register_owner, r.date);
        summary.opening = (cents(r.opening_cash) + cents(r.opening_bank)) / 100;
        if (r.actual_closing_cash != null || r.actual_closing_bank != null) {
          summary.closing = (cents(r.actual_closing_cash) + cents(r.actual_closing_bank)) / 100;
        }
      }
      for (const t of allTransfers) {
        if (t.voided || t.transfer_kind !== 'cashier_handover' || !t.from_register_owner || t.from_register_owner === 'office') continue;
        if (!t.date?.startsWith(month) || !visibleRow(user, 'register_transfers', t)) continue;
        if (t.status === 'accepted') day(t.from_register_owner, t.date).handed_over += cents(t.amount);
        else if (t.status === 'pending') day(t.from_register_owner, t.date).pending_handover += cents(t.amount);
      }
      result.cashier_days = [...totals.values()].map((d) => {
        const income = d.income / 100;
        const expenses = d.expenses / 100;
        const handed_over = d.handed_over / 100;
        const pending_handover = d.pending_handover / 100;
        const base = d.closing != null ? d.closing : round2((d.opening ?? 0) + income - expenses);
        const retained = round2(base - handed_over);
        return { ...d, income, expenses, handed_over, pending_handover, retained };
      }).sort((a, b) => b.date.localeCompare(a.date) || a.cashier.localeCompare(b.cashier));
    }
  }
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
  if (!can(user, 'expenses', 'view')) {
    delete result.operating_expenses;
    delete result.cash_expenses_mtd;
    delete result.bank_expenses_mtd;
    delete result.today_expenses;
  }
  if (!can(user, 'income', 'view')) {
    delete result.today_income;
  }
  if (!can(user, 'income', 'view') || !can(user, 'expenses', 'view')) {
    delete result.operating_net;
  }
  if (limited || !can(user, 'pnl', 'view')) {
    delete result.monthly_pnl;
    delete result.cash_pnl;
  }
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
  const basis = url.searchParams.get('basis') ?? 'billed';
  if (!['cash', 'billed'].includes(basis)) throw new AppError('invalid_input', 400);
  const modules = basis === 'cash' ? ['income', 'expenses', 'salaries'] : ['ledger', 'income', 'expenses', 'pnl'];
  const data = await loadData(db, user, modules);
  const excluded = modules.filter((name) => !can(user, name, 'view'));
  return json({ from, to, group, basis, excluded, rows: groupedPnl(data, from, to, group, basis),
    totals: pnlForRange(data, from, to, basis) });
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
  const data = await reconciliationData(db, user);
  return json({ from, to, rows: reconciliationRange(data, from, to) });
}

export async function reconciliationData(db, user) {
  const [data, transfers, accounts] = await Promise.all([
    loadData(db, user, ['income', 'expenses', 'salaries', 'reconciliation']),
    table(db, user, 'register_transfers'),
    rows(await db.from('accounts').select('*')),
  ]);
  if (user.role === 'cashier') {
    for (const key of ['income', 'expenses', 'salaries']) data[key] = data[key].filter((r) => r.created_by === user.id);
  }
  data.transfers = transfers;
  data.accounts = accounts;
  data.registerOwner = registerOwner(user);
  return data;
}

function enrichTransferRow(t, accountMap, userMap) {
  const { fingerprint, financial_role, ...rest } = t;
  const creator = t.created_by ? userMap.get(t.created_by) : null;
  const reviewer = t.reviewed_by ? userMap.get(t.reviewed_by) : null;
  const recipient = t.to_user_id ? userMap.get(t.to_user_id) : null;
  const fromAcct = t.from_account_id ? accountMap.get(t.from_account_id) : null;
  const toAcct = t.to_account_id ? accountMap.get(t.to_account_id) : null;
  return {
    ...rest,
    from_account_name: fromAcct?.name ?? '',
    from_account_code: fromAcct?.code ?? '',
    to_account_name: toAcct?.name ?? '',
    to_account_code: toAcct?.code ?? '',
    to_user_name: recipient ? (recipient.display_name || recipient.username) : '',
    created_by_name: creator?.display_name || creator?.username || '',
    created_by_username: creator?.username || '',
    created_by_role: financial_role || creator?.role || '',
    ...(t.reviewed_by ? { reviewed_by_name: reviewer?.display_name || reviewer?.username || '' } : {}),
  };
}

export async function accountRegistersReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'reconciliation');
  assertUnscopedReport(user);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const dateParam = url.searchParams.get('date');
  if ((from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to) || (dateParam && !isDate(dateParam))) {
    throw new AppError('invalid_input', 400);
  }

  const [allUsers, rawAccounts, transfers] = await Promise.all([
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
    rows(await db.from('accounts').select('*')),
    table(db, user, 'register_transfers'),
  ]);
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const accountMap = new Map(rawAccounts.map((a) => [a.id, a]));
  const upper_users = allUsers
    .filter((u) => u.is_active !== false && (u.role === 'admin' || u.role === 'accountant'))
    .map((u) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role }));

  const activeTransfers = transfers.filter((t) => !t.voided);
  const enrichedTransfers = activeTransfers
    .map((t) => enrichTransferRow(t, accountMap, userMap))
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))
      || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));

  if (user.role === 'cashier') {
    const [income, expenses, reconciliation] = await Promise.all([
      can(user, 'income', 'view') ? table(db, user, 'income') : [],
      can(user, 'expenses', 'view') ? table(db, user, 'expenses') : [],
      table(db, user, 'daily_reconciliation'),
    ]);
    const targetAccounts = rawAccounts
      .filter((a) => !a.voided && a.is_active !== false)
      .sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')))
      .map((a) => ({ id: a.id, code: a.code, name: a.name, account_type: a.account_type, is_active: true }));
    const cashier_summary = computeCashierSummary({
      cashierId: user.id,
      cashierName: user.display_name || user.username,
      cashierUsername: user.username,
      income,
      expenses,
      reconciliation,
      transfers: activeTransfers,
      date: dateParam,
    });
    return json({
      role_view: 'cashier',
      accounts: targetAccounts,
      transfers: enrichedTransfers,
      cashier_summary,
      upper_users,
    });
  }

  const [income, expenses, salaries, allReconciliation] = await Promise.all([
    can(user, 'income', 'view') ? table(db, user, 'income') : [],
    can(user, 'expenses', 'view') ? table(db, user, 'expenses') : [],
    can(user, 'salaries', 'view') ? table(db, user, 'salary_payments') : [],
    rows(await db.from('daily_reconciliation').select('*')),
  ]);

  const { accounts, totals } = computeAccountRegisters(
    { accounts: rawAccounts, income, expenses, salaries, transfers: activeTransfers },
    { from, to, userMap },
  );

  const pending_handovers = activeTransfers
    .filter((t) => t.status === 'pending')
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? ''))
      || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
    .map((t) => enrichTransferRow(t, accountMap, userMap));

  const visibleCashierRecs = allReconciliation.filter(
    (r) => !r.voided && r.register_owner && r.register_owner !== 'office' && canSeeFinance(user, r),
  );
  const cashierIds = new Set();
  for (const u of allUsers) {
    if (u.role === 'cashier' && u.is_active !== false && canSeeFinance(user, { financial_role: 'cashier', created_by: u.id })) {
      cashierIds.add(u.id);
    }
  }
  for (const r of visibleCashierRecs) cashierIds.add(r.register_owner);
  for (const t of activeTransfers) {
    if (t.from_register_owner && t.from_register_owner !== 'office') cashierIds.add(t.from_register_owner);
  }

  const cashier_registers = [...cashierIds].map((cid) => {
    const u = userMap.get(cid);
    return computeCashierSummary({
      cashierId: cid,
      cashierName: u?.display_name || u?.username || cid,
      cashierUsername: u?.username || '',
      income,
      expenses,
      reconciliation: visibleCashierRecs,
      transfers: activeTransfers,
      date: dateParam,
    });
  }).sort((a, b) => a.cashier_name.localeCompare(b.cashier_name));

  return json({
    role_view: 'office',
    accounts,
    totals,
    pending_handovers,
    transfers: enrichedTransfers,
    cashier_registers,
    upper_users,
  });
}
