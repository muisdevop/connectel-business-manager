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
  }).sort((a, b) =>
    String(a.code ?? a.name ?? '').localeCompare(String(b.code ?? b.name ?? ''), undefined, { numeric: true, sensitivity: 'base' })
    || String(a.customer_id ?? '').localeCompare(String(b.customer_id ?? '')));
}

// Outstanding balances grouped by agreed billing date for the pendings board.
export function pendingsByDueDate(ledgerRows, customers) {
  const rows = customerBalances(ledgerRows, customers)
    .filter((r) => r.outstanding > 0)
    .sort((a, b) => String(a.agreed_billing_date ?? '9999').localeCompare(String(b.agreed_billing_date ?? '9999'))
      || b.outstanding - a.outstanding
      || String(a.code ?? a.name ?? '').localeCompare(String(b.code ?? b.name ?? ''), undefined, { numeric: true, sensitivity: 'base' })
      || String(a.customer_id ?? '').localeCompare(String(b.customer_id ?? '')));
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
  const incomeByType = new Map();
  for (const r of income) {
    const amt = incomeAmount(r);
    if (amt <= 0) continue;
    const isCash = (r.payment_method || 'Cash') === 'Cash';
    const key = (r.received_by || 'Unassigned').trim() || 'Unassigned';
    if (!collectors.has(key)) collectors.set(key, { name: key, cash: 0, bank: 0, total: 0, count: 0 });
    const entry = collectors.get(key);
    if (isCash) entry.cash = round2(entry.cash + amt);
    else entry.bank = round2(entry.bank + amt);
    entry.total = round2(entry.total + amt);
    entry.count += 1;

    const typeKey = (r.income_type || 'Other').trim() || 'Other';
    if (!incomeByType.has(typeKey)) incomeByType.set(typeKey, { name: typeKey, cash: 0, bank: 0, total: 0, count: 0 });
    const tEntry = incomeByType.get(typeKey);
    if (isCash) tEntry.cash = round2(tEntry.cash + amt);
    else tEntry.bank = round2(tEntry.bank + amt);
    tEntry.total = round2(tEntry.total + amt);
    tEntry.count += 1;
  }

  const expensesByCategory = new Map();
  for (const r of expenses) {
    const amt = num(r.amount);
    if (amt <= 0) continue;
    const isCash = (r.payment_method || 'Cash') === 'Cash';
    const catKey = (r.category || 'Uncategorized').trim() || 'Uncategorized';
    if (!expensesByCategory.has(catKey)) expensesByCategory.set(catKey, { name: catKey, cash: 0, bank: 0, total: 0, count: 0 });
    const cEntry = expensesByCategory.get(catKey);
    if (isCash) cEntry.cash = round2(cEntry.cash + amt);
    else cEntry.bank = round2(cEntry.bank + amt);
    cEntry.total = round2(cEntry.total + amt);
    cEntry.count += 1;
  }

  const sortBreakdown = (map, grandTotal) => [...map.values()]
    .map((item) => ({ ...item, share: grandTotal > 0 ? round2((item.total / grandTotal) * 100) : 0 }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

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
    income_by_type: sortBreakdown(incomeByType, received),
    expenses_by_category: sortBreakdown(expensesByCategory, operating_expenses),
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

// ---- Daily cash & bank reconciliation (strict custody isolation, zero double-counting) ----
const isCash = (r) => (r?.payment_method || 'Cash') === 'Cash';
const isBank = (r) => Boolean(r?.payment_method) && r.payment_method !== 'Cash';
const toCents = (v) => Math.round(num(v) * 100);
const fromCents = (c) => round2(c / 100);

function sessionIsClosed(rec) {
  if (!rec) return false;
  if (rec.status === 'closed') return true;
  if (rec.status === 'open') return false;
  return rec.actual_closing_cash != null || rec.actual_closing_bank != null;
}

function directEntryFilters(owner, ownerRole) {
  const roleOf = (r) => r.financial_role || 'admin';
  if (owner === 'office') {
    return {
      cash: (r) => isCash(r) && roleOf(r) === 'admin',
      // Accountant non-cash entries post directly into company bank/wallet accounts.
      bank: (r) => isBank(r) && (roleOf(r) === 'admin' || roleOf(r) === 'accountant'),
      bankActivity: () => false,
    };
  }
  if (ownerRole === 'accountant') {
    return {
      cash: (r) => isCash(r) && r.created_by === owner && roleOf(r) === 'accountant',
      // Accountant holds physical Cash custody only; bank/wallet flows live in app.accounts.
      bank: () => false,
      bankActivity: (r) => isBank(r) && r.created_by === owner && roleOf(r) === 'accountant',
    };
  }
  // Cashier / custom / collector: strict personal custody across both channels.
  return {
    cash: (r) => isCash(r) && r.created_by === owner && (!r.financial_role || r.financial_role === ownerRole),
    bank: (r) => isBank(r) && r.created_by === owner && (!r.financial_role || r.financial_role === ownerRole),
    bankActivity: () => false,
  };
}

function dayTransferFlows(transfers, accounts, owner, ownerRole, date) {
  const accountById = new Map(active(accounts).map((a) => [a.id, a]));
  let transfers_cash_in = 0;
  let transfers_bank_in = 0;
  let operating_cash_out = 0;
  let operating_bank_out = 0;
  let handover_cash_accepted = 0;
  let handover_bank_accepted = 0;
  let handover_cash_pending = 0;
  let handover_bank_pending = 0;
  let pending_in_cash = 0;
  let pending_in_bank = 0;

  for (const t of active(transfers)) {
    const amt = round2(num(t.amount));
    if (amt <= 0) continue;
    const isCashCh = (t.channel || 'Cash') === 'Cash';
    const settleDate = t.settlement_date || t.date;
    const fromOwner = t.from_register_owner || 'office';
    const toOwner = t.to_register_owner || 'office';

    // Internal office-to-office contra / upper_handover transfers
    if (owner === 'office' && fromOwner === 'office' && toOwner === 'office'
        && (t.transfer_kind === 'contra' || t.transfer_kind === 'upper_handover')) {
      const fromAcct = t.from_account_id ? accountById.get(t.from_account_id) : null;
      const toAcct = t.to_account_id ? accountById.get(t.to_account_id) : null;
      if ((t.status === 'accepted' || t.status === 'pending') && t.date === date && fromAcct) {
        if (fromAcct.account_type === 'cash') operating_cash_out = round2(operating_cash_out + amt);
        else operating_bank_out = round2(operating_bank_out + amt);
      }
      if (t.status === 'accepted' && settleDate === date && toAcct) {
        if (toAcct.account_type === 'cash') transfers_cash_in = round2(transfers_cash_in + amt);
        else transfers_bank_in = round2(transfers_bank_in + amt);
      }
      if (t.status === 'pending' && t.date <= date && toAcct) {
        if (toAcct.account_type === 'cash') pending_in_cash = round2(pending_in_cash + amt);
        else pending_in_bank = round2(pending_in_bank + amt);
      }
      continue;
    }

    // Incoming accepted (moves into drawer/safe on settlement_date)
    if (t.status === 'accepted' && toOwner === owner && settleDate === date) {
      let intoCash = isCashCh;
      if (owner === 'office' && t.to_account_id) {
        const toAcct = accountById.get(t.to_account_id);
        if (toAcct) intoCash = toAcct.account_type === 'cash';
      }
      if (intoCash) transfers_cash_in = round2(transfers_cash_in + amt);
      else if (ownerRole !== 'accountant') transfers_bank_in = round2(transfers_bank_in + amt);
    }

    // Incoming pending (in transit toward this owner)
    if (t.status === 'pending' && toOwner === owner && t.date <= date) {
      let intoCash = isCashCh;
      if (owner === 'office' && t.to_account_id) {
        const toAcct = accountById.get(t.to_account_id);
        if (toAcct) intoCash = toAcct.account_type === 'cash';
      }
      if (intoCash) pending_in_cash = round2(pending_in_cash + amt);
      else if (ownerRole !== 'accountant') pending_in_bank = round2(pending_in_bank + amt);
    }

    // Outgoing transfers from this owner
    if (fromOwner === owner && t.date === date) {
      if (t.transfer_kind === 'float_funding') {
        if (t.status === 'accepted' || t.status === 'pending') {
          let fromCash = isCashCh;
          if (owner === 'office' && t.from_account_id) {
            const fromAcct = accountById.get(t.from_account_id);
            if (fromAcct) fromCash = fromAcct.account_type === 'cash';
          }
          if (fromCash) operating_cash_out = round2(operating_cash_out + amt);
          else operating_bank_out = round2(operating_bank_out + amt);
        }
      } else if (t.transfer_kind === 'cashier_handover' || t.transfer_kind === 'accountant_handover' || t.transfer_kind === 'collector_settlement') {
        if (t.status === 'accepted') {
          if (isCashCh) handover_cash_accepted = round2(handover_cash_accepted + amt);
          else handover_bank_accepted = round2(handover_bank_accepted + amt);
        } else if (t.status === 'pending') {
          if (isCashCh) handover_cash_pending = round2(handover_cash_pending + amt);
          else handover_bank_pending = round2(handover_bank_pending + amt);
        }
      }
    }
  }

  return {
    transfers_cash_in, transfers_bank_in,
    operating_cash_out, operating_bank_out,
    handover_cash_accepted, handover_bank_accepted,
    handover_cash_pending, handover_bank_pending,
    pending_in_cash, pending_in_bank,
  };
}

function manualJournalNetForDate(data, owner, ownerRole, date) {
  const entries = data.journalEntries;
  const lines = data.journalLines;
  if (!entries?.length || !lines?.length) return { cash: 0, bank: 0 };
  const manualIds = new Set(entries.filter((e) => e.source_type === 'manual').map((e) => e.id));
  const dayEntryIds = new Set(
    entries
      .filter((e) => e.date === date && (e.source_type === 'manual' || (e.source_type === 'reversal' && manualIds.has(e.reverses_entry_id))))
      .map((e) => e.id),
  );
  if (dayEntryIds.size === 0) return { cash: 0, bank: 0 };
  let cashC = 0;
  let bankC = 0;
  for (const l of lines) {
    if (!dayEntryIds.has(l.entry_id)) continue;
    if (l.custody_owner !== owner) continue;
    const net = toCents(l.debit) - toCents(l.credit);
    if (l.channel === 'Cash') cashC += net;
    else if (l.channel === 'Bank' && ownerRole !== 'accountant') bankC += net;
  }
  return { cash: fromCents(cashC), bank: fromCents(bankC) };
}

function newAccountOpeningsOnDate(accounts, date) {
  let cash = 0;
  let bank = 0;
  for (const a of active(accounts)) {
    const ob = round2(num(a.opening_balance));
    if (ob <= 0) continue;
    if (a.opening_date === date) {
      if (a.account_type === 'cash') cash = round2(cash + ob);
      else bank = round2(bank + ob);
    }
  }
  return { cash, bank };
}

export function reconciliationForDate(data, date, options = {}) {
  const owner = options.registerOwner ?? data.registerOwner ?? 'office';
  const rec = active(data.reconciliation).find((r) => r.date === date && (r.register_owner ?? 'office') === owner) ?? null;
  const ownerRole = options.ownerRole ?? data.ownerRole ?? rec?.owner_role ?? (owner === 'office' ? 'admin' : 'cashier');

  const income = active(data.income).filter((r) => r.date === date);
  const expenses = active(data.expenses).filter((r) => r.date === date);
  const salaries = active(data.salaries).filter((r) => r.payment_date === date);
  const incomeTotal = (r) => num(r.service_amount) + num(r.other_amount);
  const f = directEntryFilters(owner, ownerRole);

  const reg_cash_received = round2(income.filter(f.cash).reduce((a, r) => a + incomeTotal(r), 0));
  const reg_bank_received = round2(income.filter(f.bank).reduce((a, r) => a + incomeTotal(r), 0));
  const reg_cash_paid = round2(
    expenses.filter(f.cash).reduce((a, r) => a + num(r.amount), 0)
    + salaries.filter(f.cash).reduce((a, r) => a + num(r.amount_paid), 0));
  const reg_bank_paid = round2(
    expenses.filter(f.bank).reduce((a, r) => a + num(r.amount), 0)
    + salaries.filter(f.bank).reduce((a, r) => a + num(r.amount_paid), 0));

  const bank_activity_received = ownerRole === 'accountant'
    ? round2(income.filter(f.bankActivity).reduce((a, r) => a + incomeTotal(r), 0))
    : 0;
  const bank_activity_paid = ownerRole === 'accountant'
    ? round2(
      expenses.filter(f.bankActivity).reduce((a, r) => a + num(r.amount), 0)
      + salaries.filter(f.bankActivity).reduce((a, r) => a + num(r.amount_paid), 0))
    : 0;

  const closed = sessionIsClosed(rec);
  const status = !rec ? 'not_started' : closed ? 'closed' : 'open';
  const opening_cash = rec ? num(rec.opening_cash) : 0;
  const opening_bank = ownerRole === 'accountant' ? 0 : (rec ? num(rec.opening_bank) : 0);
  // Closed rows preserve the server-frozen movement figures captured at close time (and legacy workbook snapshot).
  // Open rows and dates without a session always compute live strictly from posted entries.
  const cash_received = closed ? num(rec.cash_received) : reg_cash_received;
  const cash_paid = closed ? num(rec.cash_paid) : reg_cash_paid;
  const bank_received = ownerRole === 'accountant' ? 0 : (closed ? num(rec.bank_received) : reg_bank_received);
  const bank_paid = ownerRole === 'accountant' ? 0 : (closed ? num(rec.bank_paid) : reg_bank_paid);

  const tx = dayTransferFlows(data.transfers, data.accounts, owner, ownerRole, date);
  const acctOpen = owner === 'office' ? newAccountOpeningsOnDate(data.accounts, date) : { cash: 0, bank: 0 };
  const mj = manualJournalNetForDate(data, owner, ownerRole, date);

  const transfers_cash_in = round2(tx.transfers_cash_in + acctOpen.cash);
  const transfers_bank_in = ownerRole === 'accountant' ? 0 : round2(tx.transfers_bank_in + acctOpen.bank);

  const expected_cash = round2(opening_cash + cash_received - cash_paid + transfers_cash_in - tx.operating_cash_out + mj.cash);
  const expected_bank = ownerRole === 'accountant'
    ? 0
    : round2(opening_bank + bank_received - bank_paid + transfers_bank_in - tx.operating_bank_out + mj.bank);

  const actual_cash = closed && rec?.actual_closing_cash != null ? num(rec.actual_closing_cash) : null;
  const actual_bank = closed && ownerRole !== 'accountant' && rec?.actual_closing_bank != null ? num(rec.actual_closing_bank) : null;

  const retained_cash = round2((actual_cash ?? expected_cash) - tx.handover_cash_accepted - tx.handover_cash_pending);
  const retained_bank = ownerRole === 'accountant'
    ? 0
    : round2((actual_bank ?? expected_bank) - tx.handover_bank_accepted - tx.handover_bank_pending);

  return {
    date,
    register_owner: owner,
    owner_role: ownerRole,
    status,
    session_id: rec?.id ?? null,
    version: rec?.version ?? null,
    opening_cash, cash_received, cash_paid, expected_cash,
    actual_closing_cash: actual_cash,
    cash_difference: actual_cash == null ? null : round2(actual_cash - expected_cash),
    opening_bank, bank_received, bank_paid, expected_bank,
    actual_closing_bank: actual_bank,
    bank_difference: actual_bank == null ? null : round2(actual_bank - expected_bank),
    register_cash_received: reg_cash_received,
    register_cash_paid: reg_cash_paid,
    register_bank_received: reg_bank_received,
    register_bank_paid: reg_bank_paid,
    bank_activity_received,
    bank_activity_paid,
    transfers_cash_in,
    transfers_bank_in,
    operating_cash_out: tx.operating_cash_out,
    operating_bank_out: tx.operating_bank_out,
    handover_cash_accepted: tx.handover_cash_accepted,
    handover_bank_accepted: tx.handover_bank_accepted,
    handover_cash_pending: tx.handover_cash_pending,
    handover_bank_pending: tx.handover_bank_pending,
    pending_in_cash: tx.pending_in_cash,
    pending_in_bank: tx.pending_in_bank,
    // Backward-compatible summary fields
    transfers_cash_out: round2(tx.operating_cash_out + tx.handover_cash_accepted),
    transfers_bank_out: round2(tx.operating_bank_out + tx.handover_bank_accepted),
    pending_handovers_cash: tx.handover_cash_pending,
    pending_handovers_bank: tx.handover_bank_pending,
    journal_cash_net: mj.cash,
    journal_bank_net: mj.bank,
    capital_cash_in: acctOpen.cash,
    capital_bank_in: acctOpen.bank,
    retained_cash,
    retained_bank,
    checked_by: rec?.checked_by ?? '',
    notes: rec?.notes ?? '',
    opened_at: rec?.opened_at ?? null,
    opened_by: rec?.opened_by ?? null,
    opening_override_reason: rec?.opening_override_reason ?? null,
    closed_at: rec?.closed_at ?? null,
    closed_by: rec?.closed_by ?? null,
    variance_reason: rec?.variance_reason ?? null,
    denominations: rec?.denominations ?? null,
    reopened_at: rec?.reopened_at ?? null,
    reopened_by: rec?.reopened_by ?? null,
    reopen_reason: rec?.reopen_reason ?? null,
    reopen_count: Number(rec?.reopen_count ?? 0),
    has_record: Boolean(rec),
  };
}

export function computeExpectedOpening(data, owner, ownerRole, date) {
  const closedBefore = active(data.reconciliation)
    .filter((r) => (r.register_owner ?? 'office') === owner && sessionIsClosed(r) && r.date < date)
    .sort((a, b) => b.date.localeCompare(a.date));

  if (closedBefore.length > 0) {
    const prev = closedBefore[0];
    const prevRep = reconciliationForDate(data, prev.date, { registerOwner: owner, ownerRole });
    let cash = prevRep.retained_cash;
    let bank = ownerRole === 'accountant' ? 0 : prevRep.retained_bank;
    if (owner === 'office') {
      // Account for any legacy/seeded office movements strictly between prev.date and date
      // (in strict operation every intervening active date is opened and closed so this is 0).
      const betweenDates = new Set();
      for (const r of active(data.income)) if (r.date > prev.date && r.date < date) betweenDates.add(r.date);
      for (const r of active(data.expenses)) if (r.date > prev.date && r.date < date) betweenDates.add(r.date);
      for (const r of active(data.salaries)) if (r.payment_date > prev.date && r.payment_date < date) betweenDates.add(r.payment_date);
      for (const t of active(data.transfers)) {
        const sd = t.settlement_date || t.date;
        if (t.date > prev.date && t.date < date) betweenDates.add(t.date);
        if (sd > prev.date && sd < date) betweenDates.add(sd);
      }
      for (const a of active(data.accounts)) if (a.opening_date && a.opening_date > prev.date && a.opening_date < date) betweenDates.add(a.opening_date);
      for (const d of [...betweenDates].sort()) {
        const rep = reconciliationForDate(data, d, { registerOwner: owner, ownerRole });
        if (!rep.has_record) {
          cash = round2(cash + rep.expected_cash);
          bank = round2(bank + rep.expected_bank);
        }
      }
    }
    return {
      cash: round2(cash),
      bank: ownerRole === 'accountant' ? 0 : round2(bank),
      source_date: prev.date,
      source_label: `Carried from closed shift ${prev.date}`,
    };
  }

  if (owner === 'office') {
    let cash = 0;
    let bank = 0;
    for (const a of active(data.accounts)) {
      const ob = round2(num(a.opening_balance));
      if (ob <= 0) continue;
      if (!a.opening_date || a.opening_date < date) {
        if (a.account_type === 'cash') cash = round2(cash + ob);
        else bank = round2(bank + ob);
      }
    }
    const priorDates = new Set();
    for (const r of active(data.income)) if (r.date < date) priorDates.add(r.date);
    for (const r of active(data.expenses)) if (r.date < date) priorDates.add(r.date);
    for (const r of active(data.salaries)) if (r.payment_date < date) priorDates.add(r.payment_date);
    for (const t of active(data.transfers)) {
      if (t.date < date) priorDates.add(t.date);
      if (t.settlement_date && t.settlement_date < date) priorDates.add(t.settlement_date);
    }
    for (const d of [...priorDates].sort()) {
      const rep = reconciliationForDate(data, d, { registerOwner: owner, ownerRole });
      if (!rep.has_record) {
        cash = round2(cash + rep.expected_cash - rep.capital_cash_in);
        bank = round2(bank + rep.expected_bank - rep.capital_bank_in);
      }
    }
    return {
      cash: round2(cash),
      bank: round2(bank),
      source_date: null,
      source_label: cash === 0 && bank === 0 ? 'First office shift' : 'Computed from account opening balances',
    };
  }

  return { cash: 0, bank: 0, source_date: null, source_label: 'First shift (starts at Rs 0; use Opening Float to fund)' };
}

export function reconciliationRange(data, from, to, options = {}) {
  return eachDay(from, to)
    .map((date) => reconciliationForDate(data, date, options))
    .filter((r) => r.has_record || r.cash_received || r.cash_paid || r.bank_received || r.bank_paid
      || r.bank_activity_received || r.bank_activity_paid
      || r.transfers_cash_in || r.operating_cash_out || r.transfers_bank_in || r.operating_bank_out
      || r.handover_cash_accepted || r.handover_cash_pending || r.handover_bank_accepted || r.handover_bank_pending
      || r.pending_in_cash || r.pending_in_bank || r.journal_cash_net || r.journal_bank_net);
}

// ---- Account Registers & Chronological Running Ledgers (single source of truth: journal_lines) ----
export function computeAccountRegistersFromJournal({
  accounts = [], journalEntries = [], journalLines = [], transfers = [], userMap = null, from = null, to = null,
}) {
  const acctList = active(accounts).slice().sort((a, b) => String(a.code ?? '').localeCompare(String(b.code ?? '')));
  const entryById = new Map((journalEntries ?? []).map((e) => [e.id, e]));
  const linesByAccount = new Map(acctList.map((a) => [a.id, []]));
  const pendingInByAccount = new Map(acctList.map((a) => [a.id, 0]));
  const pendingOutByAccount = new Map(acctList.map((a) => [a.id, 0]));

  for (const t of active(transfers)) {
    if (t.status !== 'pending') continue;
    const amt = round2(num(t.amount));
    if (amt <= 0) continue;
    if (t.to_account_id && pendingInByAccount.has(t.to_account_id)) {
      pendingInByAccount.set(t.to_account_id, round2(pendingInByAccount.get(t.to_account_id) + amt));
    }
    if (t.from_account_id && pendingOutByAccount.has(t.from_account_id)) {
      pendingOutByAccount.set(t.from_account_id, round2(pendingOutByAccount.get(t.from_account_id) + amt));
    }
  }

  for (const l of (journalLines ?? [])) {
    if (!l.account_id || !linesByAccount.has(l.account_id)) continue;
    const e = entryById.get(l.entry_id);
    if (!e) continue;
    linesByAccount.get(l.account_id).push({ line: l, entry: e });
  }

  let cash_balance = 0;
  let bank_balance = 0;
  let wallet_balance = 0;
  let pending_handovers_total = 0;

  const accountSummaries = acctList.map((acct) => {
    const items = linesByAccount.get(acct.id) ?? [];
    items.sort((a, b) => String(a.entry.date).localeCompare(String(b.entry.date))
      || String(a.entry.created_at).localeCompare(String(b.entry.created_at))
      || String(a.entry.id).localeCompare(String(b.entry.id))
      || (a.line.line_no - b.line.line_no));

    let runningC = 0;
    let totalInC = 0;
    let totalOutC = 0;
    let periodOpeningC = 0;
    const ledger = [];
    for (const { line, entry } of items) {
      if (to && entry.date > to) continue;
      const drC = toCents(line.debit);
      const crC = toCents(line.credit);
      runningC += drC - crC;
      if (from && entry.date < from) {
        periodOpeningC = runningC;
        continue;
      }
      totalInC += drC;
      totalOutC += crC;
      const creator = entry.created_by ? userMap?.get(entry.created_by) : null;
      ledger.push({
        id: line.id,
        entry_id: entry.id,
        voucher_no: entry.voucher_no,
        date: entry.date,
        created_at: entry.created_at ?? '',
        source: entry.source_type,
        description: entry.description,
        reference: entry.reference || '',
        memo: line.memo || '',
        channel: line.channel || (acct.account_type === 'cash' ? 'Cash' : 'Bank'),
        inflow: fromCents(drC),
        outflow: fromCents(crC),
        running_balance: fromCents(runningC),
        is_reversed: Boolean(entry.is_reversed),
        actor_name: creator?.display_name || creator?.username || '',
        actor_role: entry.financial_role || creator?.role || '',
      });
    }

    const balance = fromCents(runningC);
    const pending_in = pendingInByAccount.get(acct.id) ?? 0;
    const pending_out = pendingOutByAccount.get(acct.id) ?? 0;
    pending_handovers_total = round2(pending_handovers_total + pending_in);
    if (acct.account_type === 'cash') cash_balance = round2(cash_balance + balance);
    else if (acct.account_type === 'bank') bank_balance = round2(bank_balance + balance);
    else wallet_balance = round2(wallet_balance + balance);

    return {
      id: acct.id,
      code: acct.code,
      name: acct.name,
      account_type: acct.account_type,
      is_system: Boolean(acct.is_system),
      is_active: acct.is_active !== false,
      opening_date: acct.opening_date ?? null,
      notes: acct.notes ?? '',
      version: acct.version ?? 1,
      opening_balance: round2(num(acct.opening_balance)),
      period_opening: fromCents(periodOpeningC),
      total_in: fromCents(totalInC),
      total_out: fromCents(totalOutC),
      balance,
      pending_in,
      pending_out,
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

// Compute live custody balance (Cash / Bank) directly from journal_lines.
export function computeCustodyBalancesFromJournal(journalEntries = [], journalLines = [], asOf = null) {
  const entryById = new Map((journalEntries ?? []).map((e) => [e.id, e]));
  const byOwner = new Map();
  let inTransitC = 0;

  for (const l of (journalLines ?? [])) {
    const e = entryById.get(l.entry_id);
    if (!e) continue;
    if (asOf && e.date > asOf) continue;
    const net = toCents(l.debit) - toCents(l.credit);
    if (l.gl_code === '1090') {
      inTransitC += net;
      continue;
    }
    if (!l.custody_owner || l.custody_owner === 'office') continue;
    if (!byOwner.has(l.custody_owner)) byOwner.set(l.custody_owner, { cashC: 0, bankC: 0 });
    const b = byOwner.get(l.custody_owner);
    if (l.channel === 'Cash') b.cashC += net;
    else if (l.channel === 'Bank') b.bankC += net;
  }

  const out = new Map();
  for (const [k, v] of byOwner.entries()) {
    out.set(k, { cash: fromCents(v.cashC), bank: fromCents(v.bankC) });
  }
  return { byOwner: out, in_transit: fromCents(inTransitC) };
}

// ---- Per-custodian shift summary (Cashier, Accountant, Collector) ----
export function computeCustodianSummary({
  ownerId, ownerRole, name = '', username = '', data, date = null, glBalance = { cash: 0, bank: 0 },
}) {
  const myRecs = active(data.reconciliation).filter((r) => (r.register_owner ?? 'office') === ownerId);
  const myTransfersOut = active(data.transfers).filter((t) => t.from_register_owner === ownerId);
  const openRec = myRecs.find((r) => !sessionIsClosed(r)) ?? null;
  const targetDate = date || openRec?.date || myRecs.slice().sort((a, b) => b.date.localeCompare(a.date))[0]?.date || null;

  const rep = targetDate
    ? reconciliationForDate(data, targetDate, { registerOwner: ownerId, ownerRole })
    : null;
  const expectedOpening = targetDate && (!rep || !rep.has_record)
    ? computeExpectedOpening(data, ownerId, ownerRole, targetDate)
    : null;

  const total_handed_over_cash = round2(myTransfersOut
    .filter((t) => t.status === 'accepted' && (t.channel || 'Cash') === 'Cash' && ['cashier_handover', 'accountant_handover', 'collector_settlement'].includes(t.transfer_kind))
    .reduce((a, t) => a + num(t.amount), 0));
  const total_handed_over_bank = round2(myTransfersOut
    .filter((t) => t.status === 'accepted' && (t.channel || 'Cash') !== 'Cash' && ['cashier_handover', 'accountant_handover', 'collector_settlement'].includes(t.transfer_kind))
    .reduce((a, t) => a + num(t.amount), 0));
  const total_pending_cash = round2(myTransfersOut
    .filter((t) => t.status === 'pending' && (t.channel || 'Cash') === 'Cash')
    .reduce((a, t) => a + num(t.amount), 0));
  const total_pending_bank = round2(myTransfersOut
    .filter((t) => t.status === 'pending' && (t.channel || 'Cash') !== 'Cash')
    .reduce((a, t) => a + num(t.amount), 0));

  return {
    owner_id: ownerId,
    cashier_id: ownerId,
    owner_role: ownerRole,
    name: name || username || ownerId,
    cashier_name: name || username || ownerId,
    username: username || '',
    cashier_username: username || '',
    date: targetDate,
    last_date: targetDate,
    status: rep?.status ?? 'not_started',
    session_id: rep?.session_id ?? null,
    version: rep?.version ?? null,
    open_date: openRec?.date ?? null,
    opening_cash: rep?.has_record ? rep.opening_cash : (expectedOpening?.cash ?? 0),
    opening_bank: rep?.has_record ? rep.opening_bank : (expectedOpening?.bank ?? 0),
    income_cash: rep?.cash_received ?? 0,
    income_bank: rep?.bank_received ?? 0,
    expenses_cash: rep?.cash_paid ?? 0,
    expenses_bank: rep?.bank_paid ?? 0,
    bank_activity_received: rep?.bank_activity_received ?? 0,
    bank_activity_paid: rep?.bank_activity_paid ?? 0,
    transfers_cash_in: rep?.transfers_cash_in ?? 0,
    transfers_bank_in: rep?.transfers_bank_in ?? 0,
    operating_cash_out: rep?.operating_cash_out ?? 0,
    operating_bank_out: rep?.operating_bank_out ?? 0,
    expected_cash: rep?.expected_cash ?? (expectedOpening?.cash ?? 0),
    expected_bank: rep?.expected_bank ?? (expectedOpening?.bank ?? 0),
    closing_cash: rep?.actual_closing_cash ?? null,
    closing_bank: rep?.actual_closing_bank ?? null,
    cash_difference: rep?.cash_difference ?? null,
    bank_difference: rep?.bank_difference ?? null,
    handed_over_cash: rep?.handover_cash_accepted ?? 0,
    handed_over_bank: rep?.handover_bank_accepted ?? 0,
    pending_handover_cash: rep?.handover_cash_pending ?? 0,
    pending_handover_bank: rep?.handover_bank_pending ?? 0,
    retained_cash: rep?.has_record ? rep.retained_cash : (expectedOpening?.cash ?? glBalance.cash),
    retained_bank: rep?.has_record ? rep.retained_bank : (expectedOpening?.bank ?? glBalance.bank),
    gl_cash_balance: glBalance.cash,
    gl_bank_balance: glBalance.bank,
    reopen_count: rep?.reopen_count ?? 0,
    variance_reason: rep?.variance_reason ?? null,
    total_handed_over_cash,
    total_handed_over_bank,
    total_pending_cash,
    total_pending_bank,
  };
}