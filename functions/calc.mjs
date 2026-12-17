// Pure accounting computations, faithful to the workbook formulas.
// No DB / no framework imports: unit-testable on Node. All functions ignore voided rows.
// Money is Rs (PKR), rounded to 2 decimals. Dates are ISO 'YYYY-MM-DD' strings.

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const active = (rows) => (rows ?? []).filter((r) => r && !r.voided);
const sum = (rows, field) => round2(rows.reduce((acc, r) => acc + num(r[field]), 0));
export const inRange = (date, from, to) => typeof date === 'string' && date >= from && date <= to;
export const pkToday = (nowMs = Date.now()) => new Date(nowMs + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);

// ---- Customer outstanding (Customer Ledger -> Outstanding Summary) ----
export function customerBalances(ledgerRows, customers) {
  const byCustomer = new Map();
  for (const row of active(ledgerRows)) {
    if (!byCustomer.has(row.customer_id)) byCustomer.set(row.customer_id, []);
    byCustomer.get(row.customer_id).push(row);
  }
  return active(customers).map((c) => {
    const rows = byCustomer.get(c.id) ?? [];
    const bills = sum(rows, 'bill_amount');
    const payments = sum(rows, 'payment_amount');
    const wire_charges = sum(rows, 'wire_charge');
    const router_charges = sum(rows, 'router_charge');
    const shifting_charges = sum(rows, 'shifting_charge');
    const paymentRows = rows
      .filter((r) => num(r.payment_amount) > 0)
      .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
    const cash_received = round2(paymentRows
      .filter((r) => (r.payment_method || 'Cash') === 'Cash')
      .reduce((acc, r) => acc + num(r.payment_amount), 0));
    const bank_received = round2(paymentRows
      .filter((r) => (r.payment_method || 'Cash') !== 'Cash')
      .reduce((acc, r) => acc + num(r.payment_amount), 0));
    const latestPay = paymentRows[0] ?? null;
    return {
      customer_id: c.id,
      assigned_employee_id: c.assigned_employee_id ?? null,
      code: c.code,
      name: c.name,
      phone: c.phone ?? '',
      cnic: c.cnic ?? '',
      address: c.address ?? '',
      customer_kind: c.customer_kind ?? 'Existing',
      is_active: c.is_active !== false,
      distributor: c.distributor ?? '',
      recharge_date: c.recharge_date ?? null,
      recharge_status: c.recharge_status || 'On Time',
      recharge_days: Number(c.recharge_days) || 0,
      package_speed: c.package_speed ?? '',
      package_list_price: num(c.package_list_price),
      agreed_bill_amount: num(c.agreed_bill_amount),
      service_port: c.service_port ?? 'Unassigned',
      router_model: c.router_model ?? '',
      olt_type: c.olt_type ?? 'Unassigned',
      olt_port: c.olt_port ?? 'Unassigned',
      bills,
      payments,
      outstanding: round2(bills - payments),
      wire_charges,
      router_charges,
      shifting_charges,
      wire_installed: rows.some((r) => Boolean(r.wire_installed) || num(r.wire_charge) > 0),
      router_installed: rows.some((r) => Boolean(r.router_installed) || num(r.router_charge) > 0),
      only_shifting: rows.some((r) => Boolean(r.only_shifting)),
      cash_received,
      bank_received,
      last_payment_date: latestPay?.date ?? null,
      last_payment_method: latestPay?.payment_method ?? '',
      last_received_by: latestPay?.received_by ?? '',
      agreed_billing_date: c.agreed_billing_date ?? null,
      due_date: c.agreed_billing_date ?? null,
      installation_date: c.installation_date ?? null,
    };
  });
}

// Outstanding balances grouped by agreed billing date for the pendings board.
export function pendingsByDueDate(ledgerRows, customers) {
  const rows = customerBalances(ledgerRows, customers)
    .filter((r) => r.outstanding > 0)
    .sort((a, b) => String(a.agreed_billing_date ?? '9999').localeCompare(String(b.agreed_billing_date ?? '9999'))
      || b.outstanding - a.outstanding);
  const groups = new Map();
  for (const row of rows) {
    const billingDate = row.agreed_billing_date ?? null;
    const key = billingDate || 'No billing date';
    if (!groups.has(key)) groups.set(key, { due_date: billingDate, label: key, rows: [], total: 0 });
    const g = groups.get(key);
    g.rows.push(row);
    g.total = round2(g.total + row.outstanding);
  }
  return { rows, by_due: [...groups.values()], total: round2(rows.reduce((a, r) => a + r.outstanding, 0)) };
}

export function customSalesList(customers) {
  return active(customers)
    .map((c) => {
      const list = num(c.package_list_price);
      const agreed = num(c.agreed_bill_amount);
      const uplift = list > 0 && agreed > list ? round2(agreed - list) : 0;
      return {
        customer_id: c.id,
        code: c.code ?? '',
        name: c.name ?? '',
        package_speed: c.package_speed ?? '',
        package_list_price: list,
        agreed_bill_amount: agreed,
        uplift,
      };
    })
    .filter((r) => r.uplift > 0)
    .sort((a, b) => b.uplift - a.uplift);
}

export function customSaleUplift(customers) {
  return round2(customSalesList(customers).reduce((acc, r) => acc + r.uplift, 0));
}

export function migrationImpact(ledgerRows, from, to, customers = []) {
  const byCustomer = new Map((customers ?? []).map((c) => [c.id, c]));
  const rows = active(ledgerRows)
    .filter((r) => r.charge_kind === 'Package Migration' && inRange(r.date, from, to))
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  const mapped = rows.map((r) => {
    const cust = byCustomer.get(r.customer_id);
    return {
      id: r.id,
      date: r.date,
      customer_id: r.customer_id,
      customer_code: cust?.code ?? '',
      customer_name: cust?.name ?? '',
      package_from: r.package_from ?? '',
      package_to: r.package_to ?? '',
      amount_impact: num(r.amount_impact),
      notes: r.notes ?? '',
    };
  });
  const upgrades = mapped.filter((r) => r.amount_impact > 0);
  const downgrades = mapped.filter((r) => r.amount_impact < 0);
  return {
    count: mapped.length,
    impact: round2(mapped.reduce((acc, r) => acc + r.amount_impact, 0)),
    upgrade_count: upgrades.length,
    upgrade_impact: round2(upgrades.reduce((acc, r) => acc + r.amount_impact, 0)),
    downgrade_count: downgrades.length,
    downgrade_impact: round2(downgrades.reduce((acc, r) => acc + r.amount_impact, 0)),
    rows: mapped,
  };
}

export function totalOutstanding(ledgerRows, customers) {
  return round2(customerBalances(ledgerRows, customers).reduce((a, r) => a + r.outstanding, 0));
}

// ---- Stock balance + reorder alert (Stock -> Stock Summary) ----
export function stockAlert(remaining, reorderLevel) {
  if (remaining < 0) return 'NEGATIVE STOCK';
  if (remaining <= num(reorderLevel)) return 'REORDER';
  return 'OK';
}

export function stockBalances(stockRows, items) {
  const tx = active(stockRows);
  return active(items).map((item) => {
    const rows = tx.filter((r) => r.item_id === item.id);
    const total_in = sum(rows, 'qty_in');
    const total_out = sum(rows, 'qty_out');
    const remaining = round2(total_in - total_out);
    return {
      item_id: item.id, code: item.code, name: item.name, unit: item.unit ?? '',
      total_in, total_out, remaining, reorder_level: num(item.reorder_level),
      alert: stockAlert(remaining, item.reorder_level),
    };
  });
}

// ---- Salary liability (per employee-month) ----
export function salaryLiabilityComputed(row) {
  const total_paid = round2(num(row.advance_paid) + num(row.salary_paid) + num(row.adjustment));
  const outstanding = round2(num(row.agreed_salary) - total_paid);
  return { total_paid, outstanding, status: outstanding <= 0 ? 'Cleared' : 'Pending' };
}

export function totalSalaryOutstanding(liabilityRows) {
  return round2(active(liabilityRows).reduce((a, r) => a + salaryLiabilityComputed(r).outstanding, 0));
}

// ---- Profit & Loss ----
// The workbook recognizes invoices and manual other income. A payment mirrored
// from the ledger settles a bill and must not add its charges a second time.
function pnlEntries(data, basis, add) {
  if (basis === 'billed') {
    for (const r of active(data.ledger)) if (r.entry_type === 'Invoice') add(r.date, 'billed', r.bill_amount);
    for (const r of active(data.accruals)) add(r.date, 'salary', r.salary_expense);
  } else {
    for (const r of active(data.salaries)) add(r.payment_date, 'salary', r.amount_paid);
  }
  for (const r of active(data.income)) {
    if (basis === 'cash') add(r.date, 'billed', r.service_amount);
    if (basis === 'cash' || !r.ledger_entry_id) add(r.date, 'other', r.other_amount);
  }
  for (const r of active(data.expenses)) add(r.date, 'opex', r.amount);
}

const emptyPnl = () => ({ billed: 0, other: 0, opex: 0, salary: 0 });
function pnlAmounts({ billed, other, opex, salary }) {
  return { billed: billed / 100, other: other / 100, opex: opex / 100, salary: salary / 100,
    profit: (billed + other - opex - salary) / 100 };
}

export function pnlForRange(data, from, to, basis = 'billed') {
  const totals = emptyPnl();
  pnlEntries(data, basis, (date, key, amount) => {
    if (inRange(date, from, to)) totals[key] += Math.round(num(amount) * 100);
  });
  return pnlAmounts(totals);
}

export function eachDay(from, to) {
  const days = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    days.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

export function groupedPnl(data, from, to, group, basis = 'billed') {
  const periodOf = (date) => date.slice(0, group === 'year' ? 4 : group === 'month' ? 7 : 10);
  const buckets = new Map();
  const cursor = new Date(from);
  if (group !== 'day') cursor.setUTCDate(1);
  if (group === 'year') cursor.setUTCMonth(0);
  while (cursor <= Date.parse(to)) {
    buckets.set(periodOf(cursor.toISOString()), emptyPnl());
    if (group === 'year') cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
    else if (group === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  pnlEntries(data, basis, (date, key, amount) => {
    if (inRange(date, from, to)) buckets.get(periodOf(date))[key] += Math.round(num(amount) * 100);
  });
  return [...buckets].map(([period, totals]) => ({
    period, ...(group === 'day' ? { date: period } : {}), ...pnlAmounts(totals),
  }));
}

export function dailyPnl(data, from, to) {
  return groupedPnl(data, from, to, 'day').map(({ period, ...row }) => row);
}

// Income already includes ledger receipts. Salary payments are a separate register.
export function dailyCashFlow(income, expenses, month) {
  const days = new Map(eachDay(`${month}-01`, monthEnd(month)).map((date) =>
    [date, { date, income: 0, expenses: 0, net: 0 }]));
  for (const row of active(income)) {
    const day = days.get(row.date);
    if (day) day.income = round2(day.income + num(row.service_amount) + num(row.other_amount));
  }
  for (const row of active(expenses)) {
    const day = days.get(row.date);
    if (day) day.expenses = round2(day.expenses + num(row.amount));
  }
  for (const day of days.values()) day.net = round2(day.income - day.expenses);
  return [...days.values()];
}

// ---- Dashboard KPIs for a reporting month ('YYYY-MM') ----
export function dashboard(data, month, todayDate = pkToday()) {
  const from = `${month}-01`;
  const to = monthEnd(month);
  const income = active(data.income).filter((r) => inRange(r.date, from, to));
  const expenses = active(data.expenses).filter((r) => inRange(r.date, from, to));
  const salaries = active(data.salaries).filter((r) => inRange(r.payment_date, from, to));
  const ledgerMonth = active(data.ledger).filter((r) => inRange(r.date, from, to));
  const stock = stockBalances(data.stock, data.items);
  const pendings = pendingsByDueDate(data.ledger, data.customers);
  const migrations = migrationImpact(data.ledger, from, to, data.customers);
  const customSales = customSalesList(data.customers);
  const allActiveCustomers = active(data.customers);
  const enabledCustomers = allActiveCustomers.filter((c) => c.is_active !== false);
  const received = round2(sum(income, 'service_amount') + sum(income, 'other_amount'));
  const incomeAmount = (r) => num(r.service_amount) + num(r.other_amount);
  const cash_received_mtd = round2(income
    .filter((r) => (r.payment_method || 'Cash') === 'Cash')
    .reduce((acc, r) => acc + incomeAmount(r), 0));
  const bank_received_mtd = round2(income
    .filter((r) => (r.payment_method || 'Cash') !== 'Cash')
    .reduce((acc, r) => acc + incomeAmount(r), 0));
  const operating_expenses = sum(expenses, 'amount');
  const cash_expenses_mtd = round2(expenses
    .filter((r) => (r.payment_method || 'Cash') === 'Cash')
    .reduce((acc, r) => acc + num(r.amount), 0));
  const bank_expenses_mtd = round2(expenses
    .filter((r) => (r.payment_method || 'Cash') !== 'Cash')
    .reduce((acc, r) => acc + num(r.amount), 0));
  const salaries_paid = sum(salaries, 'amount_paid');
  const todayInMonth = inRange(todayDate, from, to);
  const today_income = todayInMonth
    ? round2(income.filter((r) => r.date === todayDate).reduce((acc, r) => acc + incomeAmount(r), 0))
    : 0;
  const today_expenses = todayInMonth
    ? round2(expenses.filter((r) => r.date === todayDate).reduce((acc, r) => acc + num(r.amount), 0))
    : 0;
  const operating_net = round2(received - operating_expenses);
  const cash_pnl = round2(received - operating_expenses - salaries_paid);

  const collectors = new Map();
  for (const r of income) {
    const amt = incomeAmount(r);
    if (amt <= 0) continue;
    const key = (r.received_by || 'Unassigned').trim() || 'Unassigned';
    if (!collectors.has(key)) collectors.set(key, { name: key, cash: 0, bank: 0, total: 0, count: 0 });
    const entry = collectors.get(key);
    if ((r.payment_method || 'Cash') === 'Cash') entry.cash = round2(entry.cash + amt);
    else entry.bank = round2(entry.bank + amt);
    entry.total = round2(entry.total + amt);
    entry.count += 1;
  }

  const balanceByCustomer = new Map(
    customerBalances(data.ledger, data.customers).map((b) => [b.customer_id, b]),
  );

  const sortPortNames = (a, b) => {
    if (a === 'Unassigned') return 1;
    if (b === 'Unassigned') return -1;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  };

  const ponSplitCapacity = (oltType) => {
    const key = String(oltType || '').toUpperCase();
    if (key.includes('XGPON') || key.includes('XGSPON') || key.includes('GPON')) return 128;
    if (key.includes('EPON')) return 64;
    return null;
  };

  const service_ports = {};
  const olt_types = {};
  const olt_ports_by_type = {};
  const serviceMap = new Map();
  const oltGroupMap = new Map();

  for (const c of allActiveCustomers) {
    const enabled = c.is_active !== false;
    const agreed = enabled ? num(c.agreed_bill_amount) : 0;
    const outstandingAmt = Math.max(0, num(balanceByCustomer.get(c.id)?.outstanding));
    const sp = (c.service_port || '').trim() || 'Unassigned';
    const olt = (c.olt_type || '').trim() || 'Unassigned';
    const op = (c.olt_port || '').trim() || 'Unassigned';

    if (enabled) {
      service_ports[sp] = (service_ports[sp] ?? 0) + 1;
      olt_types[olt] = (olt_types[olt] ?? 0) + 1;
      if (!olt_ports_by_type[olt]) olt_ports_by_type[olt] = {};
      olt_ports_by_type[olt][op] = (olt_ports_by_type[olt][op] ?? 0) + 1;
    }

    if (!serviceMap.has(sp)) {
      serviceMap.set(sp, { port: sp, active_count: 0, inactive_count: 0, agreed_bill: 0, outstanding: 0 });
    }
    const spStat = serviceMap.get(sp);
    if (enabled) spStat.active_count += 1;
    else spStat.inactive_count += 1;
    spStat.agreed_bill = round2(spStat.agreed_bill + agreed);
    spStat.outstanding = round2(spStat.outstanding + outstandingAmt);

    if (!oltGroupMap.has(olt)) {
      oltGroupMap.set(olt, {
        olt_type: olt,
        active_count: 0,
        inactive_count: 0,
        agreed_bill: 0,
        outstanding: 0,
        split_capacity: ponSplitCapacity(olt),
        portsMap: new Map(),
      });
    }
    const grp = oltGroupMap.get(olt);
    if (enabled) grp.active_count += 1;
    else grp.inactive_count += 1;
    grp.agreed_bill = round2(grp.agreed_bill + agreed);
    grp.outstanding = round2(grp.outstanding + outstandingAmt);

    if (!grp.portsMap.has(op)) {
      grp.portsMap.set(op, {
        olt_type: olt,
        olt_port: op,
        active_count: 0,
        inactive_count: 0,
        agreed_bill: 0,
        outstanding: 0,
        split_capacity: ponSplitCapacity(olt),
      });
    }
    const portStat = grp.portsMap.get(op);
    if (enabled) portStat.active_count += 1;
    else portStat.inactive_count += 1;
    portStat.agreed_bill = round2(portStat.agreed_bill + agreed);
    portStat.outstanding = round2(portStat.outstanding + outstandingAmt);
  }

  const service_port_stats = [...serviceMap.values()].sort((a, b) => sortPortNames(a.port, b.port));
  const oltOrder = (a, b) => {
    if (a === 'Unassigned') return 1;
    if (b === 'Unassigned') return -1;
    if (a === 'GPON' && b !== 'GPON') return -1;
    if (b === 'GPON' && a !== 'GPON') return 1;
    if (a === 'EPON' && b !== 'EPON') return -1;
    if (b === 'EPON' && a !== 'EPON') return 1;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  };
  const olt_type_stats = [...oltGroupMap.values()]
    .sort((a, b) => oltOrder(a.olt_type, b.olt_type))
    .map(({ portsMap, ...grp }) => {
      const ports = [...portsMap.values()].sort((a, b) => sortPortNames(a.olt_port, b.olt_port));
      const ports_in_use = ports.filter((p) => p.olt_port !== 'Unassigned' && p.active_count > 0).length;
      return { ...grp, ports_in_use, ports };
    });

  const service_assigned = enabledCustomers.filter((c) => ((c.service_port || '').trim() || 'Unassigned') !== 'Unassigned').length;
  const olt_assigned = enabledCustomers.filter((c) => ((c.olt_type || '').trim() || 'Unassigned') !== 'Unassigned').length;
  const gponStats = olt_type_stats.find((g) => g.olt_type === 'GPON') ?? null;
  const eponStats = olt_type_stats.find((g) => g.olt_type === 'EPON') ?? null;
  const port_totals = {
    total_active: enabledCustomers.length,
    service_assigned,
    service_unassigned: enabledCustomers.length - service_assigned,
    olt_assigned,
    olt_unassigned: enabledCustomers.length - olt_assigned,
    gpon_active: gponStats?.active_count ?? 0,
    gpon_ports_in_use: gponStats?.ports_in_use ?? 0,
    gpon_agreed_bill: gponStats?.agreed_bill ?? 0,
    epon_active: eponStats?.active_count ?? 0,
    epon_ports_in_use: eponStats?.ports_in_use ?? 0,
    epon_agreed_bill: eponStats?.agreed_bill ?? 0,
  };

  return {
    month,
    service_income: sum(income, 'service_amount'),
    other_income: sum(income, 'other_amount'),
    received_mtd: received,
    cash_received_mtd,
    bank_received_mtd,
    received_by_collector: [...collectors.values()].sort((a, b) => b.total - a.total),
    pending_total: pendings.total,
    billed_mtd: sum(ledgerMonth.filter((r) => r.entry_type === 'Invoice'), 'bill_amount'),
    collected_mtd: sum(ledgerMonth, 'payment_amount'),
    operating_expenses,
    cash_expenses_mtd,
    bank_expenses_mtd,
    today_date: todayDate,
    today_income,
    today_expenses,
    operating_net,
    salaries_paid,
    cash_pnl,
    monthly_pnl: pnlForRange(data, from, to).profit,
    customer_outstanding: pendings.total,
    migration_impact: migrations.impact,
    migration_count: migrations.count,
    migration_upgrade_count: migrations.upgrade_count,
    migration_upgrade_impact: migrations.upgrade_impact,
    migration_downgrade_count: migrations.downgrade_count,
    migration_downgrade_impact: migrations.downgrade_impact,
    migrations: migrations.rows,
    custom_sale_uplift: round2(customSales.reduce((acc, r) => acc + r.uplift, 0)),
    custom_sales: customSales,
    customer_counts: {
      total: enabledCustomers.length,
      inactive: allActiveCustomers.length - enabledCustomers.length,
      existing: enabledCustomers.filter((c) => (c.customer_kind || 'Existing') === 'Existing').length,
      new: enabledCustomers.filter((c) => c.customer_kind === 'New').length,
      shifted: enabledCustomers.filter((c) => c.customer_kind === 'Shifted').length,
      pending_customers: pendings.rows.length,
      recharge_advance: enabledCustomers.filter((c) => c.recharge_status === 'Advance').length,
      recharge_late: enabledCustomers.filter((c) => c.recharge_status === 'Late').length,
    },
    port_summary: {
      service_ports,
      olt_types,
      olt_ports_by_type,
      service_port_stats,
      olt_type_stats,
      port_totals,
    },
    pendings_by_due: pendings.by_due.slice(0, 50),
    stock_below_reorder: stock.filter((s) => s.alert !== 'OK').length,
    salary_outstanding: totalSalaryOutstanding(data.liabilities),
  };
}

export function monthEnd(month) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0)); // day 0 of next month = last day of this month
  return d.toISOString().slice(0, 10);
}

// ---- Daily cash & bank reconciliation ----
const isCash = (r) => r.payment_method === 'Cash';
const isBank = (r) => Boolean(r.payment_method) && r.payment_method !== 'Cash';

export function reconciliationForDate(data, date, options = {}) {
  const income = active(data.income).filter((r) => r.date === date);
  const expenses = active(data.expenses).filter((r) => r.date === date);
  const salaries = active(data.salaries).filter((r) => r.payment_date === date);
  const incomeTotal = (r) => num(r.service_amount) + num(r.other_amount);
  // Register-derived movement (the formula-driven cross-check).
  const reg_cash_received = round2(income.filter(isCash).reduce((a, r) => a + incomeTotal(r), 0));
  const reg_bank_received = round2(income.filter(isBank).reduce((a, r) => a + incomeTotal(r), 0));
  const reg_cash_paid = round2(
    expenses.filter(isCash).reduce((a, r) => a + num(r.amount), 0)
    + salaries.filter(isCash).reduce((a, r) => a + num(r.amount_paid), 0));
  const reg_bank_paid = round2(
    expenses.filter(isBank).reduce((a, r) => a + num(r.amount), 0)
    + salaries.filter(isBank).reduce((a, r) => a + num(r.amount_paid), 0));

  const rec = active(data.reconciliation).find((r) => r.date === date) ?? null;
  // A stored cashbook snapshot uses its own manual figures (faithful to the sheet);
  // a date without a snapshot falls back to register-derived movement.
  const opening_cash = rec ? num(rec.opening_cash) : 0;
  const opening_bank = rec ? num(rec.opening_bank) : 0;
  const cash_received = rec ? num(rec.cash_received) : reg_cash_received;
  const cash_paid = rec ? num(rec.cash_paid) : reg_cash_paid;
  const bank_received = rec ? num(rec.bank_received) : reg_bank_received;
  const bank_paid = rec ? num(rec.bank_paid) : reg_bank_paid;
  const expected_cash = round2(opening_cash + cash_received - cash_paid);
  const expected_bank = round2(opening_bank + bank_received - bank_paid);
  const actual_cash = rec && rec.actual_closing_cash != null ? num(rec.actual_closing_cash) : null;
  const actual_bank = rec && rec.actual_closing_bank != null ? num(rec.actual_closing_bank) : null;

  const owner = options.registerOwner ?? data.registerOwner ?? 'office';
  const accountById = new Map(active(data.accounts).map((a) => [a.id, a]));
  const dayTransfers = active(data.transfers).filter((t) => t.date === date);
  let transfers_cash_in = 0;
  let transfers_cash_out = 0;
  let transfers_bank_in = 0;
  let transfers_bank_out = 0;
  let pending_handovers_cash = 0;
  let pending_handovers_bank = 0;

  for (const t of dayTransfers) {
    const amt = num(t.amount);
    if (amt <= 0) continue;
    const isCashChannel = (t.channel || 'Cash') === 'Cash';
    if (owner === 'office') {
      const toOffice = (t.to_register_owner ?? 'office') === 'office';
      if (t.status === 'pending' && t.transfer_kind === 'cashier_handover' && toOffice) {
        if (isCashChannel) pending_handovers_cash = round2(pending_handovers_cash + amt);
        else pending_handovers_bank = round2(pending_handovers_bank + amt);
      } else if (t.status === 'accepted') {
        if (t.transfer_kind === 'cashier_handover' && toOffice) {
          if (isCashChannel) transfers_cash_in = round2(transfers_cash_in + amt);
          else transfers_bank_in = round2(transfers_bank_in + amt);
        } else if (t.transfer_kind === 'contra' || t.transfer_kind === 'upper_handover') {
          const fromAcct = t.from_account_id ? accountById.get(t.from_account_id) : null;
          const toAcct = t.to_account_id ? accountById.get(t.to_account_id) : null;
          if (fromAcct) {
            if (fromAcct.account_type === 'cash') transfers_cash_out = round2(transfers_cash_out + amt);
            else transfers_bank_out = round2(transfers_bank_out + amt);
          }
          if (toAcct) {
            if (toAcct.account_type === 'cash') transfers_cash_in = round2(transfers_cash_in + amt);
            else transfers_bank_in = round2(transfers_bank_in + amt);
          }
        }
      }
    } else {
      if (t.from_register_owner === owner) {
        if (t.status === 'accepted') {
          if (isCashChannel) transfers_cash_out = round2(transfers_cash_out + amt);
          else transfers_bank_out = round2(transfers_bank_out + amt);
        } else if (t.status === 'pending') {
          if (isCashChannel) pending_handovers_cash = round2(pending_handovers_cash + amt);
          else pending_handovers_bank = round2(pending_handovers_bank + amt);
        }
      }
      if (t.to_register_owner === owner && t.status === 'accepted') {
        if (isCashChannel) transfers_cash_in = round2(transfers_cash_in + amt);
        else transfers_bank_in = round2(transfers_bank_in + amt);
      }
    }
  }

  const retained_cash = round2((actual_cash ?? expected_cash) + transfers_cash_in - transfers_cash_out);
  const retained_bank = round2((actual_bank ?? expected_bank) + transfers_bank_in - transfers_bank_out);

  return {
    date, opening_cash, cash_received, cash_paid, expected_cash,
    actual_closing_cash: actual_cash, cash_difference: actual_cash == null ? null : round2(actual_cash - expected_cash),
    opening_bank, bank_received, bank_paid, expected_bank,
    actual_closing_bank: actual_bank, bank_difference: actual_bank == null ? null : round2(actual_bank - expected_bank),
    register_cash_received: reg_cash_received, register_cash_paid: reg_cash_paid,
    register_bank_received: reg_bank_received, register_bank_paid: reg_bank_paid,
    transfers_cash_in, transfers_cash_out, transfers_bank_in, transfers_bank_out,
    pending_handovers_cash, pending_handovers_bank,
    retained_cash, retained_bank,
    checked_by: rec?.checked_by ?? '', has_record: Boolean(rec),
  };
}

export function reconciliationRange(data, from, to, options = {}) {
  return eachDay(from, to)
    .map((date) => reconciliationForDate(data, date, options))
    .filter((r) => r.has_record || r.cash_received || r.cash_paid || r.bank_received || r.bank_paid
      || r.transfers_cash_in || r.transfers_cash_out || r.transfers_bank_in || r.transfers_bank_out
      || r.pending_handovers_cash || r.pending_handovers_bank);
}

// ---- Office Account Registers & Chronological Running Ledgers ----
export function computeAccountRegisters(data, { from = null, to = null, userMap = null } = {}) {
  const accounts = active(data.accounts)
    .slice()
    .sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')));
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const primaryCash = accounts.find((a) => a.code === 'CASH-OFFICE' && a.is_active !== false)
    ?? accounts.find((a) => a.account_type === 'cash' && a.is_active !== false)
    ?? accounts.find((a) => a.account_type === 'cash')
    ?? null;
  const primaryBank = accounts.find((a) => a.code === 'BANK-MAIN' && a.is_active !== false)
    ?? accounts.find((a) => a.account_type === 'bank' && a.is_active !== false)
    ?? accounts.find((a) => a.account_type !== 'cash')
    ?? null;

  const entriesByAccount = new Map(accounts.map((a) => [a.id, []]));
  const pendingInByAccount = new Map(accounts.map((a) => [a.id, 0]));
  const actorMeta = (row) => {
    const u = row?.created_by ? userMap?.get(row.created_by) : null;
    return {
      actor_name: u?.display_name || u?.username || row?.received_by || row?.approved_by || row?.paid_by || '',
      actor_role: row?.financial_role || u?.role || '',
    };
  };

  // Direct office inflows (exclude cashier drawer receipts; those arrive via accepted cashier_handover)
  for (const r of active(data.income)) {
    if (r.financial_role === 'cashier') continue;
    const amt = round2(num(r.service_amount) + num(r.other_amount));
    if (amt <= 0) continue;
    const target = isCash(r) ? primaryCash : primaryBank;
    if (!target) continue;
    entriesByAccount.get(target.id).push({
      id: `inc:${r.id}`,
      date: r.date,
      created_at: r.created_at ?? '',
      source: 'income',
      description: r.customer_name ? `${r.income_type || 'Income'} — ${r.customer_name}` : (r.income_type || 'Income'),
      reference: r.receipt_ref || '',
      channel: r.payment_method || 'Cash',
      inflow: amt,
      outflow: 0,
      ...actorMeta(r),
    });
  }

  // Direct office operating expense payouts
  for (const r of active(data.expenses)) {
    if (r.financial_role === 'cashier') continue;
    const amt = round2(num(r.amount));
    if (amt <= 0) continue;
    const target = isCash(r) ? primaryCash : primaryBank;
    if (!target) continue;
    entriesByAccount.get(target.id).push({
      id: `exp:${r.id}`,
      date: r.date,
      created_at: r.created_at ?? '',
      source: 'expense',
      description: r.description || r.category || 'Expense',
      reference: r.voucher_ref || '',
      channel: r.payment_method || 'Cash',
      inflow: 0,
      outflow: amt,
      ...actorMeta(r),
    });
  }

  // Direct office salary payouts
  for (const r of active(data.salaries)) {
    if (r.financial_role === 'cashier') continue;
    const amt = round2(num(r.amount_paid));
    if (amt <= 0) continue;
    const target = isCash(r) ? primaryCash : primaryBank;
    if (!target) continue;
    entriesByAccount.get(target.id).push({
      id: `sal:${r.id}`,
      date: r.payment_date,
      created_at: r.created_at ?? '',
      source: 'salary',
      description: `${r.kind || 'Salary'} — ${r.employee_name || 'Staff'}`,
      reference: r.period || '',
      channel: r.payment_method || 'Cash',
      inflow: 0,
      outflow: amt,
      ...actorMeta(r),
    });
  }

  // Transfers: only accepted transfers affect balances; pending handovers tracked separately
  for (const t of active(data.transfers)) {
    const amt = round2(num(t.amount));
    if (amt <= 0) continue;
    if (t.status === 'pending' && t.to_account_id && pendingInByAccount.has(t.to_account_id)) {
      pendingInByAccount.set(t.to_account_id, round2(pendingInByAccount.get(t.to_account_id) + amt));
    }
    if (t.status !== 'accepted') continue;
    const meta = actorMeta(t);
    if (t.from_account_id && entriesByAccount.has(t.from_account_id)) {
      const toName = accountById.get(t.to_account_id)?.name || 'Target Account';
      entriesByAccount.get(t.from_account_id).push({
        id: `txout:${t.id}`,
        date: t.date,
        created_at: t.reviewed_at || t.created_at || '',
        source: 'transfer_out',
        transfer_kind: t.transfer_kind,
        description: t.transfer_kind === 'contra' ? `Contra to ${toName}` : `Handover to ${toName}`,
        reference: t.reference || '',
        channel: t.channel || 'Cash',
        inflow: 0,
        outflow: amt,
        ...meta,
      });
    }
    if (t.to_account_id && entriesByAccount.has(t.to_account_id)) {
      const fromName = t.from_account_id
        ? (accountById.get(t.from_account_id)?.name || 'Source Account')
        : (meta.actor_name || 'Cashier');
      entriesByAccount.get(t.to_account_id).push({
        id: `txin:${t.id}`,
        date: t.date,
        created_at: t.reviewed_at || t.created_at || '',
        source: 'transfer_in',
        transfer_kind: t.transfer_kind,
        description: t.transfer_kind === 'cashier_handover'
          ? `Cashier handover from ${fromName}`
          : t.transfer_kind === 'contra'
            ? `Contra from ${fromName}`
            : `Handover from ${fromName}`,
        reference: t.reference || '',
        channel: t.channel || 'Cash',
        inflow: amt,
        outflow: 0,
        ...meta,
      });
    }
  }

  let cash_balance = 0;
  let bank_balance = 0;
  let wallet_balance = 0;
  let pending_handovers_total = 0;

  const accountSummaries = accounts.map((acct) => {
    const opening_balance = round2(num(acct.opening_balance));
    const list = entriesByAccount.get(acct.id) ?? [];
    list.sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? ''))
      || String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
      || String(a.id).localeCompare(String(b.id)));

    let running = opening_balance;
    let total_in = 0;
    let total_out = 0;
    const ledger = [];
    for (const entry of list) {
      if (to && entry.date > to) continue;
      running = round2(running + entry.inflow - entry.outflow);
      total_in = round2(total_in + entry.inflow);
      total_out = round2(total_out + entry.outflow);
      if (!from || entry.date >= from) {
        ledger.push({ ...entry, running_balance: running });
      }
    }
    const pending_in = pendingInByAccount.get(acct.id) ?? 0;
    pending_handovers_total = round2(pending_handovers_total + pending_in);
    if (acct.account_type === 'cash') cash_balance = round2(cash_balance + running);
    else if (acct.account_type === 'bank') bank_balance = round2(bank_balance + running);
    else wallet_balance = round2(wallet_balance + running);

    return {
      id: acct.id,
      code: acct.code,
      name: acct.name,
      account_type: acct.account_type,
      is_active: acct.is_active !== false,
      notes: acct.notes ?? '',
      version: acct.version ?? 1,
      opening_balance,
      total_in,
      total_out,
      balance: running,
      pending_in,
      ledger,
    };
  });

  return {
    accounts: accountSummaries,
    totals: {
      cash_balance,
      bank_balance,
      wallet_balance,
      total_balance: round2(cash_balance + bank_balance + wallet_balance),
      pending_handovers_total,
    },
  };
}

// ---- Per-cashier drawer closing, handover, and retained float summary ----
export function computeCashierSummary({ cashierId, cashierName = '', cashierUsername = '', income = [], expenses = [], reconciliation = [], transfers = [], date = null }) {
  const myIncome = active(income).filter((r) => r.created_by === cashierId && r.financial_role === 'cashier');
  const myExpenses = active(expenses).filter((r) => r.created_by === cashierId && r.financial_role === 'cashier');
  const myRecs = active(reconciliation).filter((r) => r.register_owner === cashierId);
  const myTransfers = active(transfers).filter((t) => t.from_register_owner === cashierId);

  const dateSet = new Set();
  for (const r of myIncome) if (r.date) dateSet.add(r.date);
  for (const r of myExpenses) if (r.date) dateSet.add(r.date);
  for (const r of myRecs) if (r.date) dateSet.add(r.date);
  for (const t of myTransfers) if (t.date) dateSet.add(t.date);
  const sortedDates = [...dateSet].sort();
  const targetDate = date || (sortedDates.length ? sortedDates[sortedDates.length - 1] : null);

  let prevRetainedCash = 0;
  let prevRetainedBank = 0;
  let dayMetrics = null;

  const evalDates = targetDate && !dateSet.has(targetDate) ? [...sortedDates, targetDate].sort() : sortedDates;
  for (const d of evalDates) {
    if (targetDate && d > targetDate) break;
    const rec = myRecs.find((r) => r.date === d) ?? null;
    const incD = myIncome.filter((r) => r.date === d);
    const expD = myExpenses.filter((r) => r.date === d);
    const txD = myTransfers.filter((t) => t.date === d);
    const opening_cash = rec ? num(rec.opening_cash) : prevRetainedCash;
    const opening_bank = rec ? num(rec.opening_bank) : prevRetainedBank;
    const income_cash = round2(incD.filter(isCash).reduce((a, r) => a + num(r.service_amount) + num(r.other_amount), 0));
    const income_bank = round2(incD.filter(isBank).reduce((a, r) => a + num(r.service_amount) + num(r.other_amount), 0));
    const expenses_cash = round2(expD.filter(isCash).reduce((a, r) => a + num(r.amount), 0));
    const expenses_bank = round2(expD.filter(isBank).reduce((a, r) => a + num(r.amount), 0));
    const closing_cash = rec && rec.actual_closing_cash != null ? num(rec.actual_closing_cash) : null;
    const closing_bank = rec && rec.actual_closing_bank != null ? num(rec.actual_closing_bank) : null;
    const handed_over_cash = round2(txD.filter((t) => t.status === 'accepted' && (t.channel || 'Cash') === 'Cash').reduce((a, t) => a + num(t.amount), 0));
    const handed_over_bank = round2(txD.filter((t) => t.status === 'accepted' && (t.channel || 'Cash') !== 'Cash').reduce((a, t) => a + num(t.amount), 0));
    const pending_handover_cash = round2(txD.filter((t) => t.status === 'pending' && (t.channel || 'Cash') === 'Cash').reduce((a, t) => a + num(t.amount), 0));
    const pending_handover_bank = round2(txD.filter((t) => t.status === 'pending' && (t.channel || 'Cash') !== 'Cash').reduce((a, t) => a + num(t.amount), 0));
    const retained_cash = round2((closing_cash ?? round2(opening_cash + income_cash - expenses_cash)) - handed_over_cash);
    const retained_bank = round2((closing_bank ?? round2(opening_bank + income_bank - expenses_bank)) - handed_over_bank);
    prevRetainedCash = retained_cash;
    prevRetainedBank = retained_bank;
    if (d === targetDate) {
      dayMetrics = {
        opening_cash, opening_bank, income_cash, income_bank, expenses_cash, expenses_bank,
        closing_cash, closing_bank, handed_over_cash, handed_over_bank,
        pending_handover_cash, pending_handover_bank, retained_cash, retained_bank,
      };
    }
  }

  const total_handed_over_cash = round2(myTransfers.filter((t) => t.status === 'accepted' && (t.channel || 'Cash') === 'Cash').reduce((a, t) => a + num(t.amount), 0));
  const total_handed_over_bank = round2(myTransfers.filter((t) => t.status === 'accepted' && (t.channel || 'Cash') !== 'Cash').reduce((a, t) => a + num(t.amount), 0));
  const total_pending_cash = round2(myTransfers.filter((t) => t.status === 'pending' && (t.channel || 'Cash') === 'Cash').reduce((a, t) => a + num(t.amount), 0));
  const total_pending_bank = round2(myTransfers.filter((t) => t.status === 'pending' && (t.channel || 'Cash') !== 'Cash').reduce((a, t) => a + num(t.amount), 0));

  return {
    cashier_id: cashierId,
    cashier_name: cashierName || cashierUsername || cashierId,
    cashier_username: cashierUsername || '',
    last_date: targetDate,
    ...(dayMetrics ?? {
      opening_cash: 0, opening_bank: 0, income_cash: 0, income_bank: 0, expenses_cash: 0, expenses_bank: 0,
      closing_cash: null, closing_bank: null, handed_over_cash: 0, handed_over_bank: 0,
      pending_handover_cash: 0, pending_handover_bank: 0, retained_cash: 0, retained_bank: 0,
    }),
    total_handed_over_cash,
    total_handed_over_bank,
    total_pending_cash,
    total_pending_bank,
  };
}