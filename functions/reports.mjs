// Report endpoints. All aggregation is pure (calc.mjs); this layer only loads rows
// and gates access by module. Money/qty arrive as text and calc parses with Number().
import { AppError, json, rows } from './http.mjs';
import { isDate } from './domain.mjs';
import { can, canSeeFinance, redactOutstandingRow, registerOwner, resolveAssignedOnly, resolveLimitedVisibility, visibleRow } from './rbac.mjs';
import {
  dashboard, dailyCashFlow, pnlForRange, groupedPnl, customerBalances, totalOutstanding, pendingsByDueDate,
  stockBalances, salaryLiabilityComputed, totalSalaryOutstanding, reconciliationForDate, reconciliationRange,
  monthEnd, pkToday, round2, computeAccountRegistersFromJournal, computeCustodianSummary, computeCustodyBalancesFromJournal,
} from './calc.mjs';
import { canUserReviewTransfer, isSessionClosed, loadFullAccountingData } from './register-sessions.mjs';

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
  // Keep invoice-basis monthly P&L strictly scoped by financial rank even though
  // billing staff share customer_ledger rows for pending-balance visibility.
  result.monthly_pnl = pnlForRange(
    { ...data, ledger: data.ledger.filter((r) => canSeeFinance(user, r)) },
    `${month}-01`,
    monthEnd(month),
  ).profit;
  result.revision = ctx.revision;
  const isUpperReviewer = (user.role === 'admin' || user.role === 'accountant') && !limited;
  const allTransfers = rows(await db.from('register_transfers').select('*'));
  if (!limited && can(user, 'reconciliation', 'view')) {
    result.pending_handovers = allTransfers.filter((t) => canUserReviewTransfer(user, t)).length;
  }
  if (isUpperReviewer && can(user, 'reconciliation', 'view')) {
    if (can(user, 'income', 'view') && can(user, 'expenses', 'view')) {
      const fullData = await loadFullAccountingData(db);
      const gl = computeCustodyBalancesFromJournal(fullData.journalEntries, fullData.journalLines);
      const buildRoleDays = (role) => {
        const pairs = new Set();
        for (const r of fullData.income) {
          if (r.financial_role === role && r.date.startsWith(month)) pairs.add(`${r.created_by}/${r.date}`);
        }
        for (const r of fullData.expenses) {
          if (r.financial_role === role && r.date.startsWith(month)) pairs.add(`${r.created_by}/${r.date}`);
        }
        for (const r of fullData.reconciliation) {
          if ((r.register_owner ?? 'office') === 'office' || !r.date.startsWith(month)) continue;
          const rRole = r.owner_role || fullData.userMap.get(r.register_owner)?.role;
          if (rRole === role) pairs.add(`${r.register_owner}/${r.date}`);
        }
        for (const t of fullData.transfers) {
          if (!t.date?.startsWith(month) || !t.from_register_owner || t.from_register_owner === 'office') continue;
          const fRole = fullData.userMap.get(t.from_register_owner)?.role;
          if (fRole === role) pairs.add(`${t.from_register_owner}/${t.date}`);
        }
        return [...pairs].map((key) => {
          const [uid, date] = key.split('/');
          const u = fullData.userMap.get(uid);
          const rep = reconciliationForDate(fullData, date, { registerOwner: uid, ownerRole: role });
          const opening = rep.has_record ? round2(rep.opening_cash + rep.opening_bank) : null;
          const closing = rep.actual_closing_cash != null || rep.actual_closing_bank != null
            ? round2((rep.actual_closing_cash ?? 0) + (rep.actual_closing_bank ?? 0)) : null;
          const handed_over = round2(rep.handover_cash_accepted + rep.handover_bank_accepted);
          const pending_handover = round2(rep.handover_cash_pending + rep.handover_bank_pending);
          const variance = closing == null ? null : round2((rep.cash_difference ?? 0) + (rep.bank_difference ?? 0));
          return {
            cashier: u?.username ?? uid,
            display_name: u?.display_name || u?.username || uid,
            role,
            date,
            status: rep.status,
            opening,
            income: round2(rep.cash_received + rep.bank_received),
            expenses: round2(rep.cash_paid + rep.bank_paid),
            transfers_in: round2(rep.transfers_cash_in + rep.transfers_bank_in),
            expected: round2(rep.expected_cash + rep.expected_bank),
            closing,
            variance,
            handed_over,
            pending_handover,
            retained: round2(rep.retained_cash + rep.retained_bank),
            gl_balance: round2((gl.byOwner.get(uid)?.cash ?? 0) + (gl.byOwner.get(uid)?.bank ?? 0)),
          };
        }).sort((a, b) => b.date.localeCompare(a.date) || a.cashier.localeCompare(b.cashier));
      };
      result.cashier_days = buildRoleDays('cashier');
      if (user.role === 'admin') {
        result.accountant_days = buildRoleDays('accountant');
      }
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
  data.ledger = data.ledger.filter((r) => canSeeFinance(user, r));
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
  const full = await loadFullAccountingData(db);
  const owner = registerOwner(user);
  const ownerRole = user.role === 'admin' ? 'admin' : user.role;
  const visibleRecs = full.reconciliation.filter((r) => visibleRow(user, 'daily_reconciliation', r));
  const visibleTransfers = full.transfers.filter((t) => visibleRow(user, 'register_transfers', t));
  const visJ = visibleJournalForUser(user, full.journalEntries, full.journalLines);
  const safeAccounts = user.role === 'admin'
    ? full.accounts
    : full.accounts.map((a) => ({ id: a.id, account_type: a.account_type, voided: a.voided, opening_balance: 0, opening_date: null }));
  return {
    income: full.income.filter((r) => visibleRow(user, 'income', r)),
    expenses: full.expenses.filter((r) => visibleRow(user, 'expenses', r)),
    salaries: full.salaries.filter((r) => visibleRow(user, 'salary_payments', r)),
    reconciliation: visibleRecs,
    transfers: visibleTransfers,
    accounts: safeAccounts,
    journalEntries: visJ.entries,
    journalLines: visJ.lines,
    registerOwner: owner,
    ownerRole,
  };
}

function ownerDisplay(owner, accountId, accountMap, userMap) {
  if (accountId) {
    const a = accountMap.get(accountId);
    if (a) return `${a.code} — ${a.name}`;
  }
  if (!owner || owner === 'office') return 'Office Treasury';
  const u = userMap.get(owner);
  if (!u) return owner;
  const name = u.display_name || u.username;
  if (u.role === 'accountant') return `${name} (Accountant Register)`;
  if (u.role === 'cashier') return `${name} (Cashier Drawer)`;
  if (u.role === 'collector') return `${name} (Collector Clearing)`;
  return name;
}

function enrichTransferRow(t, accountMap, userMap, viewerUser = null) {
  const { fingerprint, financial_role, ...rest } = t;
  const creator = t.created_by ? userMap.get(t.created_by) : null;
  const reviewer = t.reviewed_by ? userMap.get(t.reviewed_by) : null;
  const recipient = t.to_user_id ? userMap.get(t.to_user_id) : null;
  const sender = t.from_user_id ? userMap.get(t.from_user_id) : (t.from_register_owner && t.from_register_owner !== 'office' ? userMap.get(t.from_register_owner) : creator);
  const fromAcct = t.from_account_id ? accountMap.get(t.from_account_id) : null;
  const toAcct = t.to_account_id ? accountMap.get(t.to_account_id) : null;
  return {
    ...rest,
    from_account_name: fromAcct?.name ?? '',
    from_account_code: fromAcct?.code ?? '',
    to_account_name: toAcct?.name ?? '',
    to_account_code: toAcct?.code ?? '',
    from_label: ownerDisplay(t.from_register_owner, t.from_account_id, accountMap, userMap),
    to_label: ownerDisplay(t.to_register_owner, t.to_account_id, accountMap, userMap),
    from_user_name: sender ? (sender.display_name || sender.username) : '',
    to_user_name: recipient ? (recipient.display_name || recipient.username) : '',
    to_user_role: recipient?.role ?? '',
    created_by_name: creator?.display_name || creator?.username || '',
    created_by_username: creator?.username || '',
    created_by_role: financial_role || creator?.role || '',
    can_review: viewerUser ? canUserReviewTransfer(viewerUser, t) : false,
    ...(t.reviewed_by ? { reviewed_by_name: reviewer?.display_name || reviewer?.username || '' } : {}),
  };
}

function visibleJournalForUser(user, entries, lines) {
  if (user.role === 'admin') return { entries, lines };
  const linesByEntry = new Map();
  for (const l of lines) {
    if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
    linesByEntry.get(l.entry_id).push(l);
  }
  const okEntries = entries.filter((e) => {
    const eLines = linesByEntry.get(e.id) ?? [];
    if (user.role === 'cashier' || user.role === 'custom') {
      return e.register_owner === user.id || eLines.some((l) => l.custody_owner === user.id);
    }
    return canSeeFinance(user, e) || e.register_owner === user.id || eLines.some((l) => l.custody_owner === user.id);
  });
  const okIds = new Set(okEntries.map((e) => e.id));
  return { entries: okEntries, lines: lines.filter((l) => okIds.has(l.entry_id)) };
}

export async function accountRegistersReport(ctx) {
  const { db, user, url } = ctx;
  gate(user, 'reconciliation');
  assertUnscopedReport(user);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const dateParam = url.searchParams.get('date') || pkToday();
  if ((from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to) || (dateParam && !isDate(dateParam))) {
    throw new AppError('invalid_input', 400);
  }

  const full = await loadFullAccountingData(db);
  const { userMap, users: allUsers } = full;
  const accountMap = new Map(full.accounts.map((a) => [a.id, a]));
  const mapUser = (u) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role });
  const upper_users = allUsers.filter((u) => u.is_active !== false && ['admin', 'accountant'].includes(u.role)).map(mapUser);
  const admin_users = allUsers.filter((u) => u.is_active !== false && u.role === 'admin').map(mapUser);
  const accountant_users = allUsers.filter((u) => u.is_active !== false && u.role === 'accountant').map(mapUser);
  const cashier_users = allUsers.filter((u) => u.is_active !== false && u.role === 'cashier').map(mapUser);
  const collector_users = allUsers.filter((u) => u.is_active !== false && ['collector', 'custom'].includes(u.role)).map(mapUser);

  const visibleTransfers = full.transfers.filter((t) => visibleRow(user, 'register_transfers', t));
  const enrichedTransfers = visibleTransfers
    .map((t) => enrichTransferRow(t, accountMap, userMap, user))
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))
      || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));

  const pending_handovers = enrichedTransfers.filter((t) => t.can_review)
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? ''))
      || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));

  const targetAccounts = full.accounts
    .filter((a) => !a.voided && a.is_active !== false)
    .sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, account_type: a.account_type, is_active: true }));

  const visJ = visibleJournalForUser(user, full.journalEntries, full.journalLines);
  const gl = computeCustodyBalancesFromJournal(visJ.entries, visJ.lines, to || null);

  if (user.role === 'cashier' || user.role === 'custom') {
    const cashier_summary = computeCustodianSummary({
      ownerId: user.id,
      ownerRole: user.role,
      name: user.display_name || user.username,
      username: user.username,
      data: full,
      date: dateParam,
      glBalance: gl.byOwner.get(user.id) ?? { cash: 0, bank: 0 },
    });
    return json({
      role_view: 'cashier',
      date: dateParam,
      accounts: targetAccounts,
      target_accounts: targetAccounts,
      transfers: enrichedTransfers,
      pending_handovers,
      cashier_summary,
      upper_users,
      admin_users,
      accountant_users,
      cashier_users: [],
      collector_users: [],
    });
  }

  // Accountant sees non-cash treasury accounts (plus balances of visible entries); Admin sees all treasury accounts.
  const visibleTreasuryAccts = user.role === 'admin'
    ? full.accounts
    : full.accounts.filter((a) => a.account_type !== 'cash');

  const { accounts, totals } = computeAccountRegistersFromJournal({
    accounts: visibleTreasuryAccts,
    journalEntries: visJ.entries,
    journalLines: visJ.lines,
    transfers: visibleTransfers,
    userMap,
    from,
    to,
  });

  const buildCustodians = (role) => {
    const ids = new Set();
    for (const u of allUsers) if (u.role === role && u.is_active !== false) ids.add(u.id);
    for (const r of full.reconciliation) {
      if ((r.register_owner ?? 'office') === 'office') continue;
      if ((r.owner_role || userMap.get(r.register_owner)?.role) === role) ids.add(r.register_owner);
    }
    return [...ids].map((uid) => {
      const u = userMap.get(uid);
      return computeCustodianSummary({
        ownerId: uid,
        ownerRole: role,
        name: u?.display_name || u?.username || uid,
        username: u?.username || '',
        data: full,
        date: dateParam,
        glBalance: gl.byOwner.get(uid) ?? { cash: 0, bank: 0 },
      });
    }).sort((a, b) => a.name.localeCompare(b.name));
  };

  const cashier_registers = user.role === 'viewer' ? [] : buildCustodians('cashier');
  const accountant_registers = user.role === 'admin'
    ? buildCustodians('accountant')
    : user.role === 'accountant'
      ? [computeCustodianSummary({
        ownerId: user.id,
        ownerRole: 'accountant',
        name: user.display_name || user.username,
        username: user.username,
        data: full,
        date: dateParam,
        glBalance: gl.byOwner.get(user.id) ?? { cash: 0, bank: 0 },
      })]
      : [];
  const collector_registers = user.role === 'viewer' ? [] : buildCustodians('collector');

  const fullGl = user.role === 'admin'
    ? computeCustodyBalancesFromJournal(full.journalEntries, full.journalLines, to || null)
    : gl;
  let accountants_cash = 0;
  let cashiers_cash = 0;
  let cashiers_bank = 0;
  let collectors_clearing = 0;
  for (const [uid, b] of fullGl.byOwner.entries()) {
    const r = userMap.get(uid)?.role;
    if (r === 'accountant') accountants_cash = round2(accountants_cash + b.cash);
    else if (r === 'cashier' || r === 'custom') {
      cashiers_cash = round2(cashiers_cash + b.cash);
      cashiers_bank = round2(cashiers_bank + b.bank);
    } else if (r === 'collector') {
      collectors_clearing = round2(collectors_clearing + b.cash + b.bank);
    }
  }
  const in_transit = user.role === 'admin' ? fullGl.in_transit : round2(
    visibleTransfers.filter((t) => t.status === 'pending').reduce((a, t) => a + (Number(t.amount) || 0), 0),
  );
  const consolidated_totals = {
    office_cash: totals.cash_balance,
    office_bank: totals.bank_balance,
    office_wallet: totals.wallet_balance,
    office_total: totals.total_balance,
    accountants_cash,
    cashiers_cash,
    cashiers_bank,
    collectors_clearing,
    in_transit,
    grand_total_funds: round2(totals.total_balance + accountants_cash + cashiers_cash + cashiers_bank + collectors_clearing + in_transit),
  };

  // Shift history across visible owners for team monitoring
  const team_shifts = full.reconciliation
    .filter((r) => {
      if (from && r.date < from) return false;
      if (to && r.date > to) return false;
      if (user.role === 'admin') return true;
      if (user.role === 'accountant') {
        const rr = r.owner_role || (r.register_owner === 'office' ? 'admin' : userMap.get(r.register_owner)?.role);
        return r.register_owner === user.id || rr === 'cashier';
      }
      return false;
    })
    .map((r) => {
      const owner = r.register_owner || 'office';
      const role = r.owner_role || (owner === 'office' ? 'admin' : userMap.get(owner)?.role || 'cashier');
      const u = owner === 'office' ? null : userMap.get(owner);
      const rep = reconciliationForDate(full, r.date, { registerOwner: owner, ownerRole: role });
      return {
        ...rep,
        owner_name: owner === 'office' ? 'Office Treasury' : (u?.display_name || u?.username || owner),
        owner_username: u?.username || '',
        can_reopen: isSessionClosed(r) && (user.role === 'admin' || (user.role === 'accountant' && role === 'cashier')),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.owner_name.localeCompare(b.owner_name));

  return json({
    role_view: user.role === 'accountant' ? 'accountant' : 'office',
    date: dateParam,
    accounts,
    target_accounts: targetAccounts,
    totals: { ...totals, pending_handovers_total: in_transit },
    consolidated_totals,
    pending_handovers,
    transfers: enrichedTransfers,
    cashier_registers,
    accountant_registers,
    collector_registers,
    accountant_summary: user.role === 'accountant' ? accountant_registers[0] ?? null : null,
    office_summary: user.role === 'admin' ? reconciliationForDate(full, dateParam, { registerOwner: 'office', ownerRole: 'admin' }) : null,
    team_shifts,
    upper_users,
    admin_users,
    accountant_users,
    cashier_users,
    collector_users,
  });
}
