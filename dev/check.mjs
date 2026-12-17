// Local contract checks: call the REAL functions/ modules (router/registers/reports/users/
// seed/rbac/calc/domain) against a credential-free fake database. No real Provider, gateway
// admission, or deployed-environment behavior is proven here.
//   node --test dev/check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApplication } from '../functions/router.mjs';
import { APP_VERSION } from '../functions/version.mjs';
import { seedAll, SHEET_DATA } from '../functions/seed.mjs';
import { createFakeDb } from './fake-db.mjs';
import { LIMITS } from '../functions/limiter.mjs';
import { SESSION_COOKIE } from '../functions/sessions.mjs';
import { dashboard, reconciliationForDate, salaryLiabilityComputed } from '../functions/calc.mjs';
import { permissionsFor } from '../functions/rbac.mjs';

const ORIGIN = 'https://connectel.test';
const ACCOUNTS = [
  { username: 'admin', role: 'admin', display_name: 'Owner / Admin', password: 'admin-test-password-1' },
  { username: 'accountant', role: 'accountant', display_name: 'Accountant', password: 'acct-test-password-1' },
  { username: 'cashier', role: 'cashier', display_name: 'Cashier / Entry', password: 'cash-test-password-1' },
  { username: 'viewer', role: 'viewer', display_name: 'Viewer', password: 'view-test-password-1' },
];
const PW = Object.fromEntries(ACCOUNTS.map((a) => [a.username, a.password]));

async function fixture({ enforceOrigin = true } = {}) {
  const control = { mode: 'ok', dropTable: null, rejectTable: null, writes: [] };
  const db = createFakeDb(control);
  const seeded = await seedAll(db, { accounts: ACCOUNTS });
  const handle = createApplication({ db, origin: ORIGIN, enforceOrigin });
  return { control, db, handle, seeded };
}

function ctx(path, { method = 'GET', body, cookie, origin = ORIGIN, headers = {}, logical = false } = {}) {
  const merged = { ...headers };
  if (origin !== null) merged.origin = origin;
  if (cookie) merged.cookie = cookie;
  if (body !== undefined) merged['content-type'] = 'application/json';
  const target = logical ? `${ORIGIN}/functions/v1/app${path}` : `${ORIGIN}/functions/v1/app-d${'a'.repeat(32)}${path}`;
  return { request: new Request(target, { method, headers: merged, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), requestId: 'check' };
}

async function call(handle, context) {
  const response = await handle(context);
  let body = null; try { body = await response.clone().json(); } catch { body = null; }
  return { status: response.status, body, setCookie: response.headers.get('set-cookie'), headers: response.headers };
}
const cookiePair = (r) => (r.setCookie ? r.setCookie.split(';')[0] : null);
const login = async (handle, username, password = PW[username]) => call(handle, ctx('/api/login', { method: 'POST', body: { username, password } }));
async function authed(handle, username, password = PW[username]) { const r = await login(handle, username, password); assert.equal(r.status, 200, `login ${username}`); return cookiePair(r); }
const uuid = () => crypto.randomUUID();
function review(handle, cookie, resource, id, version, decision = 'approved', note = '') {
  return call(handle, ctx('/api/cashier-reviews', { method: 'POST', cookie, body: { resource, id, version, decision, note } }));
}

// ---------- Seed fidelity ----------
test('seed: business row counts match the workbook', async () => {
  const { db, seeded } = await fixture();
  assert.equal(seeded.bootstrapped, true);
  assert.equal(seeded.credentials.length, 4);
  const expected = { customers: 9, items: 1, employees: 1, income: 9, expenses: 5, salaries: 1, stock: 1, cashbook: 1, salary_liabilities: 1, daily_salary_accrual: 3, daily_reconciliation: 1 };
  for (const [k, v] of Object.entries(expected)) assert.equal(seeded.counts[k], v, `count ${k}`);
  assert.equal(db.dump('income').length, SHEET_DATA.income.length);
  // No plaintext password anywhere in storage.
  const stored = JSON.stringify(db.dump('users'));
  for (const p of Object.values(PW)) assert.ok(!stored.includes(p), 'plaintext password must not be stored');
});

test('seed: re-running is idempotent (no duplicates)', async () => {
  const { db, handle } = await fixture();
  const cookie = await authed(handle, 'admin');
  const again = await call(handle, ctx('/api/admin/seed', { method: 'POST', cookie, body: {} }));
  assert.equal(again.status, 200);
  assert.equal(again.body.bootstrapped, false);
  assert.equal(again.body.credentials, null);
  for (const v of Object.values(again.body.counts)) assert.equal(v, 0, 'no rows recreated');
  assert.equal(db.dump('income').length, 9);
  assert.equal(db.dump('users').length, 4);
});

test('reports: dashboard KPIs reproduce the workbook (Nov 2026)', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'admin');
  const r = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }));
  assert.equal(r.status, 200);
  assert.equal(r.body.service_income, 17600);
  assert.equal(r.body.other_income, 5500);
  assert.equal(r.body.received_mtd, 23100);
  assert.equal(r.body.operating_expenses, 1450);
  assert.equal(r.body.salaries_paid, 5000);
  // Seeded ledger invoices − payments leave open dues; pendings feed the dashboard.
  assert.equal(r.body.customer_outstanding, 14200);
  assert.equal(r.body.pending_total, 14200);
  assert.equal(r.body.migration_impact, 1500);
  assert.equal(r.body.custom_sale_uplift, 1500);
  assert.equal(r.body.stock_below_reorder, 0);
  assert.equal(r.body.salary_outstanding, -8000);
  assert.ok(Array.isArray(r.body.pendings_by_due));
  assert.ok(Array.isArray(r.body.migrations));
  assert.equal(r.body.migrations[0].customer_name, 'Gamma Store');
  assert.ok(Array.isArray(r.body.custom_sales));
  assert.equal(r.body.custom_sales.length, 2);
  assert.ok(Array.isArray(r.body.received_by_collector));
});

test('isp: custom sale ignores zero list price; invoice partial payment syncs & voids in income; shifted flags persist', async () => {
  const { handle, db } = await fixture();
  const cookie = await authed(handle, 'admin');

  // Customer with agreed_bill_amount=3000 and package_list_price=0 must NOT count as uplift
  const custZero = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie,
    body: {
      code: 'C-ZERO', name: 'Zero List Co', customer_kind: 'New',
      package_speed: '10 Mbps', package_list_price: 0, agreed_bill_amount: 3000,
      service_port: 'Port 3', router_model: 'TP-Link', olt_type: 'GPON', olt_port: 'Port 2',
    },
  }));
  assert.equal(custZero.status, 201);

  const dashBefore = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }));
  assert.equal(dashBefore.body.custom_sale_uplift, 1500, 'zero list price does not inflate uplift');

  // New customer installation invoice with upfront Bank Transfer payment
  const inst = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-11-22', customer_id: custZero.body.id, entry_type: 'Invoice',
      charge_kind: 'Installation', wire_installed: true, router_installed: true,
      wire_charge: 2000, router_charge: 2500, bill_amount: 6000,
      payment_amount: 4000, payment_method: 'Bank Transfer', received_by: 'Waqas',
      due_date: '2026-12-01', invoice_ref: 'NEW-C-ZERO',
    },
  }));
  assert.equal(inst.status, 201);

  const linkedIncome = db.dump('income').filter((r) => r.ledger_entry_id === inst.body.id && !r.voided);
  assert.equal(linkedIncome.length, 1);
  assert.equal(Number(linkedIncome[0].other_amount), 4000);
  assert.equal(linkedIncome[0].payment_method, 'Bank Transfer');
  assert.equal(linkedIncome[0].received_by, 'Waqas');

  // Shifted customer entry with only_shifting flag
  const shift = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-11-23', customer_id: custZero.body.id, entry_type: 'Invoice',
      charge_kind: 'Shifting Charge', only_shifting: true, shifting_charge: 1000,
      bill_amount: 1000, payment_amount: 0, due_date: '2026-12-01',
    },
  }));
  assert.equal(shift.status, 201);

  const out = await call(handle, ctx('/api/outstanding', { cookie }));
  const row = out.body.rows.find((r) => r.customer_id === custZero.body.id);
  assert.equal(row.bills, 7000);
  assert.equal(row.payments, 4000);
  assert.equal(row.outstanding, 3000);
  assert.equal(row.wire_charges, 2000);
  assert.equal(row.router_charges, 2500);
  assert.equal(row.shifting_charges, 1000);
  assert.equal(row.only_shifting, true);
  assert.equal(row.bank_received, 4000);

  // Reducing upfront payment to 0 voids the linked income entry
  const clearedPay = await call(handle, ctx(`/api/ledger/${inst.body.id}`, {
    method: 'PATCH', cookie, body: { version: inst.body.version, payment_amount: 0 },
  }));
  assert.equal(clearedPay.status, 200);
  const voidedIncome = db.dump('income').find((r) => r.ledger_entry_id === inst.body.id);
  assert.equal(voidedIncome.voided, true);
});

test('ledger: payment auto-posts to income and voids with the ledger row', async () => {
  const { handle, db } = await fixture();
  const cookie = await authed(handle, 'admin');
  const customers = await call(handle, ctx('/api/customers', { cookie }));
  const customerId = customers.body[0].id;
  const before = db.dump('income').filter((r) => !r.voided).length;
  const created = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-11-20', customer_id: customerId, entry_type: 'Payment',
      charge_kind: 'Monthly Billing', payment_amount: 750, payment_method: 'Cash',
      received_by: 'Cashier Ali', bill_amount: 0,
    },
  }));
  assert.equal(created.status, 201);
  const linked = db.dump('income').filter((r) => r.ledger_entry_id === created.body.id && !r.voided);
  assert.equal(linked.length, 1);
  assert.equal(Number(linked[0].service_amount), 750);
  assert.equal(linked[0].payment_method, 'Cash');
  assert.equal(linked[0].received_by, 'Cashier Ali');
  assert.equal(db.dump('income').filter((r) => !r.voided).length, before + 1);
  const voided = await call(handle, ctx(`/api/ledger/${created.body.id}`, { method: 'DELETE', cookie }));
  assert.equal(voided.status, 200);
  const afterVoid = db.dump('income').find((r) => r.ledger_entry_id === created.body.id);
  assert.equal(afterVoid.voided, true);
});

test('reports: reconciliation Nov2 matches the sheet (zero differences)', async () => {
  const { db } = await fixture();
  const data = { income: db.dump('income'), expenses: db.dump('expenses'), salaries: db.dump('salary_payments'), reconciliation: db.dump('daily_reconciliation') };
  const rec = reconciliationForDate(data, '2026-11-02');
  assert.equal(rec.opening_cash, 2500);
  assert.equal(rec.cash_received, 12600);
  assert.equal(rec.expected_cash, 14600);
  assert.equal(rec.cash_difference, 0);
  assert.equal(rec.expected_bank, 73500);
  assert.equal(rec.bank_difference, 0);
  assert.equal(rec.register_cash_received, 12600);
});

test('reports: salary liability computed (Demo Employee, Cleared)', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'admin');
  const r = await call(handle, ctx('/api/salary-liabilities', { cookie }));
  assert.equal(r.status, 200);
  assert.equal(r.body.total, -8000);
  assert.equal(r.body.rows[0].total_paid, 38000);
  assert.equal(r.body.rows[0].status, 'Cleared');
  assert.equal(r.body.rows[0].employee_name, 'Demo Employee');
});

// ---------- Auth ----------
test('auth: login/me/logout lifecycle', async () => {
  const { handle } = await fixture();
  const bad = await login(handle, 'admin', 'wrong-password-xxx');
  assert.equal(bad.status, 401); assert.equal(bad.body.error, 'invalid_credentials');
  const ghost = await login(handle, 'ghost', 'whatever-password-1');
  assert.equal(ghost.status, 401); assert.equal(ghost.body.error, 'invalid_credentials');

  const ok = await login(handle, 'admin');
  assert.equal(ok.status, 200);
  const cookie = cookiePair(ok);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`));
  assert.match(ok.setCookie, /HttpOnly/); assert.match(ok.setCookie, /Secure/); assert.match(ok.setCookie, /SameSite=Lax/);
  assert.ok(!/Domain=/i.test(ok.setCookie));

  const me = await call(handle, ctx('/api/me', { cookie }));
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'admin');
  assert.deepEqual(me.body.permissions, permissionsFor('admin'));

  const noCookie = await call(handle, ctx('/api/me'));
  assert.equal(noCookie.status, 401); assert.equal(noCookie.body.error, 'login_required');

  const out = await call(handle, ctx('/api/logout', { method: 'POST', cookie }));
  assert.equal(out.status, 200); assert.match(out.setCookie, /Max-Age=0/);
  assert.equal((await call(handle, ctx('/api/me', { cookie }))).status, 401);
});

test('auth: deactivated account cannot log in or use existing session', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const users = await call(handle, ctx('/api/users', { cookie: admin }));
  const viewer = users.body.users.find((u) => u.username === 'viewer');
  const viewerCookie = await authed(handle, 'viewer');
  const deact = await call(handle, ctx(`/api/users/${viewer.id}`, { method: 'DELETE', cookie: admin }));
  assert.equal(deact.status, 200); assert.equal(deact.body.user.is_active, false);
  assert.equal((await call(handle, ctx('/api/me', { cookie: viewerCookie }))).status, 401, 'existing session fails closed');
  assert.equal((await login(handle, 'viewer')).status, 401, 're-login blocked');
});

test('auth: login rate limit caps attempts (incl. unknown accounts)', async () => {
  const { handle } = await fixture();
  const statuses = [];
  for (let i = 0; i < LIMITS.login.maxAttempts; i += 1) statuses.push((await login(handle, 'admin', 'bad-password-xxx')).status);
  assert.deepEqual(statuses, Array(LIMITS.login.maxAttempts).fill(401));
  const blocked = await login(handle, 'admin', PW.admin);
  assert.equal(blocked.status, 429); assert.equal(blocked.body.error, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

// ---------- RBAC (server-enforced) ----------
test('rbac: viewer reads but cannot write or manage users', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'viewer');
  assert.equal((await call(handle, ctx('/api/income', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }))).status, 200);
  const post = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(post.status, 403);
  assert.equal((await call(handle, ctx('/api/users', { cookie }))).status, 403);
});

test('rbac: cashier enters registers and sees scoped dashboard but no pnl/stock/users', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  assert.equal((await call(handle, ctx('/api/income', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/customers', { cookie }))).status, 200);
  const dash = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }));
  assert.equal(dash.status, 200);
  assert.equal(dash.body.received_mtd, 0);
  assert.equal(dash.body.pending_total, 0);
  assert.equal(dash.body.salaries_paid, undefined);
  assert.equal((await call(handle, ctx('/api/pnl', { cookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/stock', { cookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/users', { cookie }))).status, 403);
  const post = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(post.status, 201);
});

test('rbac: accountant edits registers but cannot delete or manage users', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'accountant');
  assert.equal((await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/audit', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/users', { cookie }))).status, 403);
  const list = await call(handle, ctx('/api/income', { cookie }));
  assert.deepEqual(list.body, []);
  const id = uuid();
  const created = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': id },
    body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(created.status, 201);
  const del = await call(handle, ctx(`/api/income/${id}`, { method: 'DELETE', cookie }));
  assert.equal(del.status, 403);
});

test('rbac: /api/me permissions equal the server matrix for every role', async () => {
  const { handle } = await fixture();
  for (const role of ['admin', 'accountant', 'cashier', 'viewer']) {
    const cookie = await authed(handle, role);
    const me = await call(handle, ctx('/api/me', { cookie }));
    assert.deepEqual(me.body.permissions, permissionsFor(role), `permissions ${role}`);
  }
});

// ---------- CRUD ----------
test('crud: idempotent create, replay, and conflict', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const key = uuid();
  const body = { date: '2026-11-08', customer_name: 'Test Customer', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 1200, other_amount: 0 };
  const post = (b) => call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': key }, body: b }));
  const created = await post(body);
  assert.equal(created.status, 201); assert.equal(created.body.id, key); assert.equal(created.body.version, 1);
  const replay = await post(body);
  assert.equal(replay.status, 200); assert.equal(replay.body.id, key);
  const conflict = await post({ ...body, service_amount: 999 });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.error, 'idempotency_conflict');
  const noKey = await call(handle, ctx('/api/income', { method: 'POST', cookie, body }));
  assert.equal(noKey.status, 400);
});

test('crud: versioned edit and stale-version conflict', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'accountant');
  const key = uuid();
  const created = await call(handle, ctx('/api/expenses', { method: 'POST', cookie, headers: { 'idempotency-key': key }, body: { date: '2026-11-08', description: 'Fuel', amount: 500, payment_method: 'Cash' } }));
  assert.equal(created.status, 201);
  const edit = await call(handle, ctx(`/api/expenses/${key}`, { method: 'PATCH', cookie, body: { version: 1, amount: 650 } }));
  assert.equal(edit.status, 200); assert.equal(edit.body.version, 2); assert.equal(edit.body.amount, '650');
  const stale = await call(handle, ctx(`/api/expenses/${key}`, { method: 'PATCH', cookie, body: { version: 1, amount: 700 } }));
  assert.equal(stale.status, 409); assert.equal(stale.body.error, 'write_conflict');
});

test('crud: cashier edits only own rows; accountant edits lower levels', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const accountant = await authed(handle, 'accountant');
  const adminRow = await call(handle, ctx('/api/income', { method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  const ownRow = await call(handle, ctx('/api/income', { method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 200 } }));
  assert.equal((await call(handle, ctx(`/api/income/${adminRow.body.id}`, { method: 'PATCH', cookie: cashier, body: { version: 1, service_amount: 1 } }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/income/${ownRow.body.id}`, { method: 'PATCH', cookie: cashier, body: { version: 1, service_amount: 250 } }))).status, 200);
  assert.equal((await review(handle, admin, 'income', ownRow.body.id, 2)).status, 200);
  assert.equal((await call(handle, ctx('/api/income/' + ownRow.body.id, { method: 'PATCH', cookie: accountant, body: { version: 3, service_amount: 300 } }))).status, 200);
});

test('crud: admin soft-void hides rows; idempotent; include_voided reveals', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const list = await call(handle, ctx('/api/income', { cookie: admin }));
  const id = list.body[0].id;
  const del = await call(handle, ctx(`/api/income/${id}`, { method: 'DELETE', cookie: admin }));
  assert.equal(del.status, 200); assert.equal(del.body.voided, true);
  assert.equal(db.dump('income').find((r) => r.id === id).voided, true, 'soft-void, not hard delete');
  const after = await call(handle, ctx('/api/income', { cookie: admin }));
  assert.ok(!after.body.some((r) => r.id === id));
  const withVoided = await call(handle, ctx('/api/income?include_voided=true', { cookie: admin }));
  assert.ok(withVoided.body.some((r) => r.id === id));
  assert.equal((await call(handle, ctx(`/api/income/${id}`, { method: 'DELETE', cookie: admin }))).status, 200);
});

test('crud: unique code and unique date conflicts', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const c1 = await call(handle, ctx('/api/customers', { method: 'POST', cookie: admin, body: { code: 'NEWCODE', name: 'New Customer' } }));
  assert.equal(c1.status, 201);
  const c2 = await call(handle, ctx('/api/customers', { method: 'POST', cookie: admin, body: { code: 'NEWCODE', name: 'Duplicate' } }));
  assert.equal(c2.status, 409); assert.equal(c2.body.error, 'code_taken');
  const a1 = await call(handle, ctx('/api/daily_salary_accrual', { method: 'POST', cookie: admin, body: { date: '2026-11-20', salary_expense: 1000 } }));
  assert.equal(a1.status, 201);
  const a2 = await call(handle, ctx('/api/daily_salary_accrual', { method: 'POST', cookie: admin, body: { date: '2026-11-20', salary_expense: 2000 } }));
  assert.equal(a2.status, 409); assert.equal(a2.body.error, 'date_exists');
});

test('crud: validation rejects bad input with a field hint', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const post = (body) => call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body }));
  const noDate = await post({ income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 });
  assert.equal(noDate.status, 400); assert.equal(noDate.body.field, 'date');
  const invalidDay = await post({ date: '2027-02-29', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 1 });
  assert.equal(invalidDay.status, 400);
  assert.equal(invalidDay.body.field, 'date');
  const badEnum = await post({ date: '2026-11-08', income_type: 'Bogus', payment_method: 'Cash', service_amount: 100 });
  assert.equal(badEnum.status, 400); assert.equal(badEnum.body.field, 'income_type');
  const negative = await post({ date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: -5 });
  assert.equal(negative.status, 400); assert.equal(negative.body.field, 'service_amount');
});

// ---------- Uncertain writes ----------
test('writes: uncertain outcome is not replayed or reported as success', async () => {
  const { control, db, handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const before = db.dump('income').length;
  const writesBefore = control.writes.filter((t) => t === 'income').length;

  control.dropTable = 'income';
  const dropped = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(dropped.status, 503);
  assert.equal(db.dump('income').length, before + 1, 'committed despite lost response');
  assert.equal(control.writes.filter((t) => t === 'income').length - writesBefore, 1, 'no replay');

  const saved = db.dump('income').find((r) => r.service_amount === '100' && r.date === '2026-11-08');
  assert.ok(db.dump('audit_events').some((e) => e.record_id === saved.id && e.action === 'created'));
  const writesNow = control.writes.filter((t) => t === 'income').length;
  control.rejectTable = 'income';
  const rejected = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(rejected.status, 503);
  assert.equal(db.dump('income').length, before + 1, 'rejected write not committed');
  assert.equal(control.writes.filter((t) => t === 'income').length - writesNow, 1, 'no replay on rejection');
});

// ---------- CSRF ----------
test('csrf: unsafe methods require the trusted origin', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'admin');
  const foreign = await call(handle, ctx('/api/income', { method: 'POST', cookie, origin: 'https://evil.test', headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 1 } }));
  assert.equal(foreign.status, 403); assert.equal(foreign.body.error, 'origin_forbidden');
  const noOrigin = await call(handle, ctx('/api/logout', { method: 'POST', cookie, origin: null }));
  assert.equal(noOrigin.status, 403);
  assert.equal((await call(handle, ctx('/api/me', { cookie, origin: 'https://evil.test' }))).status, 200, 'safe GET unaffected');
  assert.equal((await call(handle, ctx('/api/me', { cookie }))).status, 200, 'session intact');
});

// ---------- User administration ----------
test('users: admin creates/updates/deactivates; self-guards hold', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const created = await call(handle, ctx('/api/users', { method: 'POST', cookie: admin, body: { username: 'newcashier', password: 'newcashier-password-1', role: 'cashier', display_name: 'New Cashier' } }));
  assert.equal(created.status, 201); assert.equal(created.body.user.role, 'cashier');
  assert.ok(!('password_hash' in created.body.user));
  const dup = await call(handle, ctx('/api/users', { method: 'POST', cookie: admin, body: { username: 'newcashier', password: 'newcashier-password-1', role: 'cashier' } }));
  assert.equal(dup.status, 409); assert.equal(dup.body.error, 'username_taken');
  const badRole = await call(handle, ctx('/api/users', { method: 'POST', cookie: admin, body: { username: 'xuser', password: 'xuser-password-123', role: 'superuser' } }));
  assert.equal(badRole.status, 400);
  const shortPw = await call(handle, ctx('/api/users', { method: 'POST', cookie: admin, body: { username: 'yuser', password: 'short', role: 'viewer' } }));
  assert.equal(shortPw.status, 400);

  const id = created.body.user.id;
  const upd = await call(handle, ctx(`/api/users/${id}`, { method: 'PATCH', cookie: admin, body: { version: 1, role: 'accountant' } }));
  assert.equal(upd.status, 200); assert.equal(upd.body.user.role, 'accountant');

  const me = await call(handle, ctx('/api/me', { cookie: admin }));
  const selfRole = await call(handle, ctx(`/api/users/${me.body.user.id}`, { method: 'PATCH', cookie: admin, body: { version: 1, role: 'viewer' } }));
  assert.equal(selfRole.status, 403); assert.equal(selfRole.body.error, 'cannot_modify_self');
  const selfDeact = await call(handle, ctx(`/api/users/${me.body.user.id}`, { method: 'DELETE', cookie: admin }));
  assert.equal(selfDeact.status, 403);
});

test('routing: logical path, unknown path, wrong method', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'admin');
  const health = await call(handle, ctx('/api/health', { logical: true }));
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.version, APP_VERSION);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, pkg.version);
  const meta = await call(handle, ctx('/api/meta', { cookie }));
  assert.equal(meta.status, 200);
  assert.equal(meta.body.app_version, APP_VERSION);
  assert.equal((await call(handle, ctx('/api/unknown', { cookie }))).status, 404);
  assert.equal((await call(handle, ctx('/api/income', { method: 'DELETE', cookie }))).status, 405);
  assert.equal((await call(handle, ctx('/api/dashboard', { method: 'POST', cookie, body: {} }))).status, 405);
  assert.equal((await call(handle, ctx('/api/login', { method: 'POST' }))).status, 400);
});

test('admin: temporary clear endpoint wipes business tables and keeps users/session', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const acct = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');

  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: acct, body: { confirm: 'CLEAR_ALL_DATA' } }))).status, 403);
  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: cashier, body: { confirm: 'CLEAR_ALL_DATA' } }))).status, 403);
  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: admin, body: { confirm: 'WRONG' } }))).status, 400);

  const cleared = await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: admin, body: { confirm: 'CLEAR_ALL_DATA' } }));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.ok, true);
  assert.equal(db.dump('customers').length, 0);
  assert.equal(db.dump('customer_ledger').length, 0);
  assert.equal(db.dump('income').length, 0);
  assert.equal(db.dump('users').length, 4, 'user accounts preserved');

  const me = await call(handle, ctx('/api/me', { cookie: admin }));
  assert.equal(me.status, 200, 'active admin session preserved');

  const dash = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: admin }));
  assert.equal(dash.status, 200);
  assert.equal(dash.body.received_mtd, 0);
  assert.equal(dash.body.pending_total, 0);
  assert.equal(dash.body.customer_counts.total, 0);

  // Also ensure cleared customer codes can be reused cleanly.
  const recreated = await call(handle, ctx('/api/customers', { method: 'POST', cookie: admin, body: { code: '1001_alpha', name: 'Fresh Customer' } }));
  assert.equal(recreated.status, 201);
});

test('workflow: expenses, salaries, and Day Start / Daily Cash In / Day Closing lifecycle', async () => {
  const { handle } = await fixture();
  const cashier = await authed(handle, 'cashier');
  const accountant = await authed(handle, 'accountant');

  // 1. Cashier records Day Start with opening cash & bank and null physical closing.
  const dayKey = uuid();
  const dayStart = await call(handle, ctx('/api/daily_reconciliation', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': dayKey },
    body: {
      date: '2026-12-02',
      opening_cash: 10000, cash_received: 0, cash_paid: 0, actual_closing_cash: null,
      opening_bank: 25000, bank_received: 0, bank_paid: 0, actual_closing_bank: null,
      notes: 'Morning Day Start',
    },
  }));
  assert.equal(dayStart.status, 201);

  // 2. Cashier records Cash Expense + Daily Cash In; Accountant records Bank Salary + Card receipt.
  const exp = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-02', category: 'Maintenance', description: 'Fiber patch cords', amount: 1500, payment_method: 'Cash' },
  }));
  assert.equal(exp.status, 201);

  const sal = await call(handle, ctx('/api/salaries', {
    method: 'POST', cookie: accountant, headers: { 'idempotency-key': uuid() },
    body: { payment_date: '2026-12-02', employee_name: 'Usman Lineman', kind: 'Monthly Salary', amount_paid: 5000, payment_method: 'Bank Transfer', period: '2026-12-01' },
  }));
  assert.equal(sal.status, 201);

  const cust = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: accountant, headers: { 'idempotency-key': uuid() },
    body: { code: 'C-5001', name: 'Bilal Fiber', phone: '0300-1234567', customer_kind: 'New' },
  }));
  assert.equal(cust.status, 201);

  // Customer Ledger Cash Payment auto-syncs to Income for Daily Cash In.
  const ledgerPay = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: {
      customer_id: cust.body.id, date: '2026-12-02', entry_type: 'Payment',
      charge_kind: 'Installation', invoice_amount: 0, payment_amount: 4000,
      payment_method: 'Cash', received_by: 'Cashier',
    },
  }));
  assert.equal(ledgerPay.status, 201);

  // Non-cash (Card / Bank) direct receipt counts under Account / Bank In.
  const bankInc = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-12-02', income_type: 'Monthly Bill', customer_name: 'Walk-in Client',
      payment_method: 'Card', service_amount: 3000, other_amount: 0,
    },
  }));
  assert.equal(bankInc.status, 201);

  const admin = await authed(handle, 'admin');
  for (const [resource, result] of [['ledger', ledgerPay], ['expenses', exp], ['income', bankInc]]) {
    assert.equal(result.body.approval_status, 'pending');
    assert.equal((await review(handle, admin, resource, result.body.id, 1)).status, 200);
  }
  // 3. Live reconciliation report reflects Cash In, Non-Cash In, Expense Out, Salary Out.
  const midRec = await call(handle, ctx('/api/reconciliation?from=2026-12-02&to=2026-12-02', { cookie: cashier }));
  assert.equal(midRec.status, 200);
  assert.equal(midRec.body.rows[0].register_bank_paid, 0, 'salary is above the cashier level');
  const midRow = (await call(handle, ctx('/api/reconciliation?from=2026-12-02&to=2026-12-02', { cookie: accountant }))).body.rows[0];
  assert.equal(midRow.register_cash_received, 4000);
  assert.equal(midRow.register_bank_received, 3000);
  assert.equal(midRow.register_cash_paid, 1500);
  assert.equal(midRow.register_bank_paid, 5000);
  assert.equal(midRow.actual_closing_cash, null);

  // The accountant closes the office day independently of the cashier.
  const office = await call(handle, ctx('/api/daily_reconciliation', { cookie: accountant, method: 'POST',
    body: { date: '2026-12-02', opening_cash: 10000, opening_bank: 25000 } }));
  assert.equal(office.status, 201);
  const closed = await call(handle, ctx(`/api/daily_reconciliation/${office.body.id}`, {
    method: 'PATCH', cookie: accountant,
    body: {
      version: office.body.version,
      cash_received: midRow.register_cash_received,
      cash_paid: midRow.register_cash_paid,
      bank_received: midRow.register_bank_received,
      bank_paid: midRow.register_bank_paid,
      actual_closing_cash: 12500, // 10000 + 4000 - 1500
      actual_closing_bank: 23000, // 25000 + 3000 - 5000
      notes: 'Day closed & verified',
    },
  }));
  assert.equal(closed.status, 200);

  const finalRec = await call(handle, ctx('/api/reconciliation?from=2026-12-02&to=2026-12-02', { cookie: accountant }));
  const lower = await call(handle, ctx('/api/reconciliation?from=2026-12-02&to=2026-12-02', { cookie: cashier }));
  assert.equal(lower.body.rows[0].has_record, true);
  assert.equal(lower.body.rows[0].actual_closing_bank, null);
  assert.equal(finalRec.status, 200);
  assert.equal(finalRec.body.rows[0].expected_cash, 12500);
  assert.equal(finalRec.body.rows[0].cash_difference, 0);
  assert.equal(finalRec.body.rows[0].expected_bank, 23000);
  assert.equal(finalRec.body.rows[0].bank_difference, 0);
});

test('customers: active/inactive, distributor tag, recharge system, custom ports & removed fields', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');

  // Customize Service Ports, OLT Types, OLT Ports & Distributors
  const optsRes = await call(handle, ctx('/api/settings/customer-options', {
    method: 'PUT', cookie: admin,
    body: {
      service_ports: ['Unassigned', 'Port 1', 'Port 5', 'VLAN-202'],
      olt_types: ['Unassigned', 'GPON', 'EPON', 'XGPON'],
      olt_ports: ['Unassigned', 'Port 1', 'OLT2-P4'],
      distributors: ['Direct ConnecTEL', 'Gulberg Dealer'],
    },
  }));
  assert.equal(optsRes.status, 200);
  assert.ok(optsRes.body.service_ports.includes('VLAN-202'));
  assert.ok(optsRes.body.distributors.includes('Gulberg Dealer'));

  const meta = await call(handle, ctx('/api/meta', { cookie: admin }));
  assert.equal(meta.status, 200);
  assert.ok(meta.body.service_ports.includes('Port 5'));
  assert.ok(meta.body.olt_types.includes('XGPON'));
  assert.equal('followup_statuses' in meta.body, false, 'followup_statuses removed from meta');

  // Create customer with custom port, distributor, recharge advance & active flag
  const cust = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: {
      code: 'C-RCH-1', name: 'Recharge Client', phone: '0321-5550101',
      customer_kind: 'New', is_active: true, distributor: 'Gulberg Dealer',
      package_speed: '20 Mbps', package_list_price: 5000, agreed_bill_amount: 5500,
      installation_date: '2026-12-01', agreed_billing_date: '2026-12-06',
      recharge_date: '2026-12-04', recharge_status: 'Advance', recharge_days: 2,
      service_port: 'VLAN-202', router_model: 'Huawei AX3', olt_type: 'XGPON', olt_port: 'OLT2-P4',
    },
  }));
  assert.equal(cust.status, 201);
  assert.equal(cust.body.is_active, true);
  assert.equal(cust.body.distributor, 'Gulberg Dealer');
  assert.equal(cust.body.recharge_status, 'Advance');
  assert.equal(cust.body.recharge_days, 2);
  assert.equal(cust.body.service_port, 'VLAN-202');

  // Toggle Inactive & switch recharge to Late
  const upd = await call(handle, ctx(`/api/customers/${cust.body.id}`, {
    method: 'PATCH', cookie: admin,
    body: { version: cust.body.version, is_active: false, recharge_status: 'Late', recharge_days: 4, recharge_date: '2026-12-10' },
  }));
  assert.equal(upd.status, 200);
  assert.equal(upd.body.is_active, false);
  assert.equal(upd.body.recharge_status, 'Late');
  assert.equal(upd.body.recharge_days, 4);

  const out = await call(handle, ctx('/api/outstanding', { cookie: admin }));
  const row = out.body.rows.find((r) => r.customer_id === cust.body.id);
  assert.equal(row.is_active, false);
  assert.equal(row.distributor, 'Gulberg Dealer');
  assert.equal(row.recharge_status, 'Late');
  assert.equal('followup_status' in row, false, 'followup_status removed from outstanding');
});

test('employees: extended fields create, update, active/inactive toggle', async () => {
  const { handle } = await fixture();
  const accountant = await authed(handle, 'accountant');

  const emp = await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: accountant,
    body: {
      code: 'EMP-10', name: 'Tariq Mahmood', phone: '0301-9988776',
      role_title: 'Fiber Splicer', monthly_salary: 35000, joining_date: '2026-10-01', is_active: true,
    },
  }));
  assert.equal(emp.status, 201);
  assert.equal(emp.body.role_title, 'Fiber Splicer');
  assert.equal(emp.body.monthly_salary, '35000');
  assert.equal(emp.body.is_active, true);

  const upd = await call(handle, ctx(`/api/employees/${emp.body.id}`, {
    method: 'PATCH', cookie: accountant,
    body: { version: emp.body.version, is_active: false, monthly_salary: 38000 },
  }));
  assert.equal(upd.status, 200);
  assert.equal(upd.body.is_active, false);
  assert.equal(upd.body.monthly_salary, '38000');
});

test('rbac: custom permissions grant actions without access to higher financial levels', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');

  // Create a 'viewer' labeled user with explicit custom permissions (create/edit customers & ledger, edit anyone's ledger)
  const customPerms = {
    ...permissionsFor('viewer'),
    customers: ['view', 'create', 'edit'],
    ledger: ['view', 'create', 'edit'],
    expenses: [],
    users: [],
  };
  const created = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'fieldops',
      password: 'fieldops-secret-12',
      role: 'custom',
      display_name: 'Field Ops Lead',
      permissions: customPerms,
      edit_own_only: false,
    },
  }));
  assert.equal(created.status, 201);
  assert.equal(created.body.user.role, 'custom');
  assert.equal(created.body.user.edit_own_only, false);

  const customCookie = await authed(handle, 'fieldops', 'fieldops-secret-12');
  const me = await call(handle, ctx('/api/me', { cookie: customCookie }));
  assert.deepEqual(me.body.permissions.customers, ['view', 'create', 'edit']);
  assert.deepEqual(me.body.permissions.expenses, []);

  // Custom permissions allow customer creation.
  const newCust = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: customCookie,
    body: { code: 'C-PERM-1', name: 'Perm Client' },
  }));
  assert.equal(newCust.status, 201);

  // Admin creates a ledger row, custom user cannot view or change it even with edit permission
  const adminLed = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-06', customer_id: newCust.body.id, entry_type: 'Invoice', charge_kind: 'Monthly Billing', bill_amount: 2000, payment_amount: 0 },
  }));
  assert.equal(adminLed.status, 201);
  const editOther = await call(handle, ctx(`/api/ledger/${adminLed.body.id}`, {
    method: 'PATCH', cookie: customCookie,
    body: { version: adminLed.body.version, bill_amount: 2200 },
  }));
  assert.equal(editOther.status, 403);
  assert.equal((await call(handle, ctx(`/api/ledger/${adminLed.body.id}`, { cookie: customCookie }))).status, 403);

  // Blocked by missing permission: expenses & voiding
  assert.equal((await call(handle, ctx('/api/expenses', { cookie: customCookie }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/customers/${newCust.body.id}`, { method: 'DELETE', cookie: customCookie }))).status, 403);

  // Turning edit_own_only=true blocks editing admin's row even with edit permission!
  const restrict = await call(handle, ctx(`/api/users/${created.body.user.id}`, {
    method: 'PATCH', cookie: admin,
    body: { version: created.body.user.version, edit_own_only: true },
  }));
  assert.equal(restrict.status, 200);
  const blockedOther = await call(handle, ctx(`/api/ledger/${adminLed.body.id}`, {
    method: 'PATCH', cookie: customCookie,
    body: { version: adminLed.body.version, bill_amount: 2500 },
  }));
  assert.equal(blockedOther.status, 403);
});

test('collection scope: employee customer assignment + collector visibility, masking & fail-closed boundaries', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');

  // Create two collectors (Employee A & Employee B)
  const empA = await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin,
    body: { code: 'COL-A', name: 'Collector Ali', role_title: 'Field Collector', is_active: true },
  }));
  assert.equal(empA.status, 201);
  const empB = await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin,
    body: { code: 'COL-B', name: 'Collector Bilal', role_title: 'Field Collector', is_active: true },
  }));
  assert.equal(empB.status, 201);

  const custs = (await call(handle, ctx('/api/customers', { cookie: admin }))).body;
  assert.ok(custs.length >= 4);
  const custA1 = custs[0];
  const custA2 = custs[1];
  const custB1 = custs[2];
  const custUnassigned = custs[3];

  // Assign custA1 & custA2 to empA via bulk assignment endpoint (replace: true)
  const bulkA = await call(handle, ctx('/api/customers/assign', {
    method: 'POST', cookie: admin,
    body: { employee_id: empA.body.id, customer_ids: [custA1.id, custA2.id], replace: true },
  }));
  assert.equal(bulkA.status, 200);
  assert.equal(bulkA.body.updated, 2);

  // Assign custB1 to empB
  const bulkB = await call(handle, ctx('/api/customers/assign', {
    method: 'POST', cookie: admin,
    body: { employee_id: empB.body.id, customer_ids: [custB1.id], replace: true },
  }));
  assert.equal(bulkB.status, 200);

  // Create unlinked scoped collector first -> must fail closed (0 visible records!)
  const unlinkedRes = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'unlinkedcol',
      password: 'collector-secret-1',
      role: 'collector',
      display_name: 'Unlinked Collector',
    },
  }));
  assert.equal(unlinkedRes.status, 201);
  assert.equal(unlinkedRes.body.user.assigned_customers_only, true);
  assert.equal(unlinkedRes.body.user.limited_visibility, true);
  assert.equal(unlinkedRes.body.user.mask_phone, true);

  const unlinkedCookie = await authed(handle, 'unlinkedcol', 'collector-secret-1');
  assert.equal((await call(handle, ctx('/api/customers', { cookie: unlinkedCookie }))).body.length, 0);
  assert.equal((await call(handle, ctx('/api/outstanding', { cookie: unlinkedCookie }))).body.rows.length, 0);

  // Create Collector A linked to empA using collector preset
  const userARes = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'ali_collector',
      password: 'collector-secret-1',
      role: 'collector',
      display_name: 'Ali Collector',
      employee_id: empA.body.id,
    },
  }));
  assert.equal(userARes.status, 201);
  assert.equal(userARes.body.user.employee_id, empA.body.id);

  const aliCookie = await authed(handle, 'ali_collector', 'collector-secret-1');

  // 1) Customers list: ONLY custA1 & custA2 returned, with masked phone and stripped technical/cost fields
  const aliCusts = await call(handle, ctx('/api/customers', { cookie: aliCookie }));
  assert.equal(aliCusts.status, 200);
  assert.deepEqual(aliCusts.body.map((c) => c.id).sort(), [custA1.id, custA2.id].sort());
  const sampleCust = aliCusts.body.find((c) => c.id === custA1.id);
  assert.match(sampleCust.phone, /^\*+\d{4}$/, 'phone masked except last 4 chars');
  assert.equal(sampleCust.router_model, '');
  assert.equal(sampleCust.olt_type, '');
  assert.equal(sampleCust.olt_port, '');
  assert.equal(sampleCust.service_port, '');
  assert.equal(sampleCust.distributor, '');
  assert.equal(sampleCust.package_list_price, '0');
  assert.equal(sampleCust.installation_date, null);

  // 2) Direct customer get by ID for unassigned / other collector's customer is blocked 403!
  assert.equal((await call(handle, ctx(`/api/customers/${custA1.id}`, { cookie: aliCookie }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/customers/${custB1.id}`, { cookie: aliCookie }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/customers/${custUnassigned.id}`, { cookie: aliCookie }))).status, 403);

  // 3) Outstanding report scoped & redacted
  const aliOut = await call(handle, ctx('/api/outstanding', { cookie: aliCookie }));
  assert.equal(aliOut.status, 200);
  assert.equal(aliOut.body.rows.length, 2);
  assert.ok(aliOut.body.rows.every((r) => [custA1.id, custA2.id].includes(r.customer_id)));
  assert.match(aliOut.body.rows[0].phone, /^\*+\d{4}$/);
  assert.equal(aliOut.body.rows[0].router_model, '');
  assert.equal(aliOut.body.rows[0].wire_charges, 0);

  // 4) Ledger & Income scoped + collector cannot log payment on unassigned/other collector's customer
  const blockedPay = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: aliCookie, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-06', customer_id: custB1.id, entry_type: 'Payment', charge_kind: 'Monthly Billing', payment_amount: 500, payment_method: 'Cash' },
  }));
  assert.equal(blockedPay.status, 403);

  const allowedPay = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: aliCookie, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-06', customer_id: custA1.id, entry_type: 'Payment', charge_kind: 'Monthly Billing', payment_amount: 1000, payment_method: 'Cash', received_by: 'Ali Collector' },
  }));
  assert.equal(allowedPay.status, 201);

  const aliLedger = await call(handle, ctx('/api/ledger', { cookie: aliCookie }));
  assert.equal(aliLedger.status, 200);
  assert.ok(aliLedger.body.every((l) => [custA1.id, custA2.id].includes(l.customer_id)));
  assert.ok(aliLedger.body.every((l) => l.wire_charge === '0' && l.router_charge === '0'));

  const aliIncome = await call(handle, ctx('/api/income', { cookie: aliCookie }));
  assert.equal(aliIncome.status, 200);
  assert.ok(aliIncome.body.every((inc) => [custA1.id, custA2.id].includes(inc.customer_id)));

  // 5) Company-wide reports & bulk assignment blocked for collector
  const scopedDash = await call(handle, ctx('/api/dashboard?month=2026-12', { cookie: aliCookie }));
  assert.equal(scopedDash.status, 200);
  assert.equal(scopedDash.body.customer_counts.total, 2);
  assert.equal(scopedDash.body.received_mtd, 1000);
  assert.equal(scopedDash.body.daily[5].income, 1000);
  assert.equal(scopedDash.body.port_summary, undefined);
  assert.equal(scopedDash.body.custom_sales, undefined);
  assert.equal((await call(handle, ctx('/api/pnl', { cookie: aliCookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/employees', { cookie: aliCookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/customers/assign', {
    method: 'POST', cookie: aliCookie, body: { employee_id: empA.body.id, customer_ids: [custB1.id], replace: false },
  }))).status, 403);

  // 6) Reassigning custA2 away from empA immediately removes Ali's access to custA2 (replace: true)
  const shrink = await call(handle, ctx('/api/customers/assign', {
    method: 'POST', cookie: admin,
    body: { employee_id: empA.body.id, customer_ids: [custA1.id], replace: true },
  }));
  assert.equal(shrink.status, 200);
  const aliAfter = await call(handle, ctx('/api/customers', { cookie: aliCookie }));
  assert.deepEqual(aliAfter.body.map((c) => c.id), [custA1.id]);
});

test('dashboard & options: separate GPON and EPON OLT ports track independent stats & settings', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');

  // 1) Customize separate GPON vs EPON port lists
  const optsRes = await call(handle, ctx('/api/settings/customer-options', {
    method: 'PUT', cookie: admin,
    body: {
      service_ports: ['Unassigned', 'Port 1', 'Port 2', 'Port 3', 'Port 4'],
      olt_types: ['Unassigned', 'GPON', 'EPON'],
      olt_ports_by_type: {
        GPON: ['Unassigned', 'Port 1', 'Port 2', 'GPON-0/8'],
        EPON: ['Unassigned', 'Port 1', 'EPON-0/4'],
      },
    },
  }));
  assert.equal(optsRes.status, 200);
  assert.deepEqual(optsRes.body.olt_ports_by_type.GPON, ['Unassigned', 'Port 1', 'Port 2', 'GPON-0/8']);
  assert.deepEqual(optsRes.body.olt_ports_by_type.EPON, ['Unassigned', 'Port 1', 'EPON-0/4']);
  assert.ok(!optsRes.body.olt_ports_by_type.EPON.includes('GPON-0/8'), 'GPON custom port does not leak into EPON');

  // 2) Verify dashboard keeps GPON Port 1 and EPON Port 1 completely separate
  const dash = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: admin }));
  assert.equal(dash.status, 200);
  const ps = dash.body.port_summary;
  assert.ok(Array.isArray(ps.service_port_stats) && ps.service_port_stats.length > 0);
  assert.ok(Array.isArray(ps.olt_type_stats) && ps.olt_type_stats.length >= 2);

  const gpon = ps.olt_type_stats.find((g) => g.olt_type === 'GPON');
  const epon = ps.olt_type_stats.find((g) => g.olt_type === 'EPON');
  assert.ok(gpon && epon, 'GPON and EPON stats returned separately');
  assert.equal(gpon.split_capacity, 128);
  assert.equal(epon.split_capacity, 64);

  const gponP1 = gpon.ports.find((p) => p.olt_port === 'Port 1');
  const eponP1 = epon.ports.find((p) => p.olt_port === 'Port 1');
  assert.ok(gponP1 && eponP1);
  assert.equal(gponP1.active_count, 3, 'GPON Port 1 has 3 seeded customers');
  assert.equal(eponP1.active_count, 1, 'EPON Port 1 has 1 seeded customer (not merged with GPON)');
  assert.equal(ps.olt_ports_by_type.GPON['Port 1'], 3);
  assert.equal(ps.olt_ports_by_type.EPON['Port 1'], 1);
  assert.equal(ps.port_totals.gpon_active, gpon.active_count);
  assert.equal(ps.port_totals.epon_active, epon.active_count);
});
test('finance: every rank sees peers and lower entries only, across registers, reports and direct reads', async () => {
  const { handle, db } = await fixture();
  const roles = ['admin', 'accountant', 'cashier', 'collector', 'viewer'];
  const admin = await authed(handle, 'admin');
  const create = await call(handle, ctx('/api/users', { cookie: admin, method: 'POST',
    body: { username: 'collector', role: 'collector', password: 'collector-test-123' } }));
  assert.equal(create.status, 201);
  const date = '2028-02-29';
  // Synthetic peers also exercise rows from read-only accounts with prior write permission.
  for (const role of roles) {
    for (const table of ['income', 'expenses']) {
      const data = table === 'income' ? { service_amount: '10.12', other_amount: '0.18' } : { amount: '11.05' };
      await db.from(table).insertIfAbsent({
        id: uuid(), created_by: uuid(), financial_role: role, date, payment_method: 'Cash', ...data,
      }, { onConflict: 'id' }).select('id');
    }
  }
  const ids = db.dump('expenses').filter((r) => r.date === date).map((r) => r.id);
  for (const [rank, role] of roles.entries()) {
    const cookie = role === 'admin' ? admin : await authed(handle, role, role === 'collector' ? 'collector-test-123' : PW[role]);
    const get = (path) => call(handle, ctx('/api/' + path, { cookie }));
    const dash = await get('dashboard?month=2028-02');
    assert.equal(dash.status, 200, role);
    assert.equal(dash.body.daily.length, 29);
    const count = roles.length - rank;
    const income = role === 'collector' ? 0 : count * 1030 / 100; // no assigned customers
    const expenses = count * 1105 / 100;
    assert.deepEqual(dash.body.daily[28], { date, income, expenses, net: Math.round((income - expenses) * 100) / 100 });
    assert.equal(dash.body.operating_expenses, expenses);
    assert.equal(dash.body.received_mtd, income);
    const list = await get('expenses?from=' + date + '&to=' + date);
    assert.deepEqual(list.body.map((r) => r.id).sort(), ids.slice(rank).sort());
    for (const [i, id] of ids.entries()) assert.equal((await get('expenses/' + id)).status, i < rank ? 403 : 200);
    if (role !== 'admin') {
      const november = await get('dashboard?month=2026-11');
      assert.equal(november.body.pending_total, 0);
      assert.equal(november.body.billed_mtd, 0);
      assert.equal(november.body.operating_expenses, 0);
      assert.equal((await get('outstanding')).body.summary.total_billed, 0);
      assert.equal((await get('customers')).body.length, role === 'collector' ? 0 : 9);
    }
    if (['accountant', 'viewer'].includes(role)) {
      assert.equal((await get('employees')).body[0].monthly_salary, null);
      assert.equal((await get('salary-liabilities')).body.total, 0);
      assert.deepEqual((await get('reconciliation?from=2026-11-01&to=2026-11-30')).body.rows, []);
      assert.equal((await get('pnl?from=2026-11-01&to=2026-11-30')).body.totals.profit, 0);
      const audit = await get('audit');
      assert.ok(!audit.body.rows.some((r) => ids.slice(0, rank).includes(r.record_id)));
      for (const key of ['ledger', 'salaries', 'daily_salary_accrual', 'cashbook', 'stock', 'daily_reconciliation']) {
        assert.deepEqual((await get(key)).body, [], role + ' ' + key);
      }
    }
  }
});

test('dashboard: a pending refresh wakes on writes, edits and voids update daily net and exclude other months', { timeout: 9000 }, async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const admin = await authed(handle, 'admin');
  const path = '/api/dashboard?month=2027-01';
  const dashboard = async (who = cookie) => (await call(handle, ctx(path, { cookie: who }))).body;
  const before = await dashboard();
  const pending = call(handle, ctx(path + '&since=' + before.revision, { cookie }));
  await new Promise((resolve) => setImmediate(resolve));
  const key = uuid();
  const body = { date: '2027-01-01', description: 'Transport', amount: 50.99, payment_method: 'Cash' };
  const add = await call(handle, ctx('/api/expenses', { cookie, method: 'POST', headers: { 'idempotency-key': key }, body }));
  assert.equal(add.status, 201);
  const refreshed = await pending;
  assert.equal(refreshed.body.daily[0].net, 0);
  assert.ok(refreshed.body.revision > before.revision);
  assert.equal((await call(handle, ctx('/api/expenses/' + key, { cookie, method: 'PATCH', body: { version: 1, amount: 7.01 } }))).status, 200);
  assert.equal((await dashboard(admin)).daily[0].net, 0);
  assert.equal((await review(handle, admin, 'expenses', key, 2)).status, 200);
  assert.equal((await dashboard(admin)).daily[0].net, -7.01);
  assert.equal((await call(handle, ctx('/api/expenses/' + key, { cookie: admin, method: 'DELETE' }))).status, 200);
  assert.equal((await dashboard(admin)).daily[0].net, 0);
  assert.equal((await dashboard()).daily[0].net, 0);
  assert.equal((await call(handle, ctx('/api/dashboard?month=2027-13', { cookie }))).status, 400);
});

test('finance: role changes cannot expose prior work, and a waiting dashboard rechecks permission', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  const target = db.dump('users').find((u) => u.role === 'accountant');
  const key = uuid();
  const body = { date: '2027-01-02', amount: 800, description: 'Private expense', payment_method: 'Cash' };
  const create = (cookie) => call(handle, ctx('/api/expenses', {
    method: 'POST', cookie, headers: { 'idempotency-key': key }, body,
  }));
  assert.equal((await create(accountant)).status, 201);
  const dash = await call(handle, ctx('/api/dashboard', { cookie: accountant }));
  const pending = call(handle, ctx('/api/dashboard?since=' + dash.body.revision, { cookie: accountant }));
  await new Promise((resolve) => setImmediate(resolve));
  const changed = await call(handle, ctx('/api/users/' + target.id, {
    cookie: admin, method: 'PATCH',
    body: { version: target.version, role: 'cashier', permissions: { ...permissionsFor('cashier'), dashboard: [] } },
  }));
  assert.equal(changed.status, 200);
  assert.equal((await pending).status, 403);
  assert.equal((await create(cashier)).status, 409);
  for (const cookie of [cashier, accountant]) {
    assert.equal((await call(handle, ctx('/api/expenses/' + key, { cookie }))).status, 403);
  }
  assert.equal((await call(handle, ctx('/api/expenses/' + key, { cookie: admin }))).status, 200);
});

test('finance: a cashier can read a peer receipt, but only the creator edits it', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const user = await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST', body: { username: 'peer', role: 'cashier', password: 'cashier-test-123' },
  }));
  const peer = await authed(handle, 'peer', 'cashier-test-123');
  const key = uuid();
  const response = await call(handle, ctx('/api/income', {
    cookie: peer, method: 'POST', headers: { 'idempotency-key': key },
    body: { date: '2028-03-01', income_type: 'Monthly Bill', service_amount: 123, payment_method: 'Cash' },
  }));
  assert.equal(response.status, 201);
  assert.equal(response.body.created_by, user.body.user.id);
  const item = '/api/income/' + key;
  assert.equal((await call(handle, ctx(item, { cookie: cashier }))).status, 403);
  const edit = (cookie) => call(handle, ctx(item, { cookie, method: 'PATCH', body: { version: 1, service_amount: 125 } }));
  assert.equal((await edit(cashier)).status, 403);
  assert.equal((await edit(peer)).status, 200);
  assert.equal((await review(handle, admin, 'income', key, 1)).status, 409);
  assert.equal((await review(handle, admin, 'income', key, 2)).status, 200);
  assert.equal((await call(handle, ctx(item, { cookie: cashier }))).status, 200);
  assert.equal((await edit(peer)).status, 403);
  const list = await call(handle, ctx('/api/income?from=2028-03-01', { cookie: cashier }));
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].service_amount, '125');
  assert.equal((await call(handle, ctx('/api/dashboard?month=2028-02', { cookie: cashier }))).body.received_mtd, 0);
});

test('audit: preserve each revision, reject stale writes and replays, keep history after clearing', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  const id = uuid();
  const create = () => call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': id },
    body: { date: '2027-02-01', description: 'Van repair', amount: 125, payment_method: 'Cash' },
  }));
  const audit = (cookie, args = '') => call(handle, ctx('/api/audit?resource=expenses&q=' + id + args, { cookie }));
  assert.equal((await create()).status, 201);
  assert.equal((await create()).status, 200);
  const edit = (cookie, version, amount) => call(handle, ctx('/api/expenses/' + id, {
    method: 'PATCH', cookie, body: { version, amount },
  }));
  assert.equal((await edit(cashier, 1, 145)).status, 200);
  assert.equal((await edit(cashier, 1, 195)).status, 409);
  assert.equal((await review(handle, admin, 'expenses', id, 2)).status, 200);
  assert.equal((await edit(admin, 3, 160)).status, 200);
  assert.equal((await call(handle, ctx('/api/expenses/' + id, { cookie: admin, method: 'DELETE' }))).status, 200);
  const history = (await audit(admin)).body;
  assert.equal(history.total, 5);
  assert.deepEqual(history.rows.map((e) => e.action), ['voided', 'updated', 'approved', 'updated', 'created']);
  assert.deepEqual(history.rows[1].changes.amount, { before: '145', after: '160' });
  assert.equal(history.rows[3].actor, 'cashier');
  assert.equal(history.rows[3].version, 2);
  assert.equal((await audit(cashier)).status, 403);
  const scoped = (await audit(accountant)).body;
  assert.equal(scoped.total, 2);
  assert.ok(!JSON.stringify(scoped).includes('160'));
  const page = await audit(admin, '&action=updated&limit=1&offset=1');
  assert.equal(page.body.total, 2);
  assert.equal(page.body.rows[0].actor, 'cashier');
  assert.equal((await audit(admin, '&from=2027-03-03&to=2027-02-01')).status, 400);
  assert.equal((await audit(admin, '&limit=-1')).status, 400);
  assert.equal((await call(handle, ctx('/api/admin/clear', {
    method: 'POST', cookie: admin, body: { confirm: 'CLEAR_ALL_DATA' },
  }))).status, 200);
  assert.equal((await audit(admin)).body.total, 5);
  assert.ok(db.dump('audit_events').some((e) => e.action === 'cleared'));
});

test('audit: credential-free user changes, session activities, and rollback when history fails', async () => {
  const { handle, db, control } = await fixture();
  const cookie = await authed(handle, 'admin');
  const newUser = await call(handle, ctx('/api/users', {
    cookie, method: 'POST', body: { username: 'audited', role: 'viewer', password: 'no-log-credential-01' },
  }));
  const path = '/api/users/' + newUser.body.user.id;
  assert.equal((await call(handle, ctx(path, { cookie, method: 'PATCH',
    body: { version: 1, password: 'no-log-credential-02', role: 'cashier' } }))).status, 200);
  assert.equal((await call(handle, ctx(path, { cookie, method: 'DELETE' }))).status, 200);
  const audit = (await call(handle, ctx('/api/audit?q=audited', { cookie }))).body;
  assert.deepEqual(audit.rows.map((e) => e.action), ['deactivated', 'updated', 'created']);
  assert.deepEqual(audit.rows[1].changes.role, { before: 'viewer', after: 'cashier' });
  assert.equal(audit.rows[1].changes.password_reset.after, true);
  const id = uuid();
  control.rejectTable = 'audit_events';
  const failed = await call(handle, ctx('/api/expenses', { cookie, method: 'POST', headers: { 'idempotency-key': id },
    body: { description: 'Failed audit', date: '2027-02-01', amount: 123, payment_method: 'Cash' } }));
  assert.equal(failed.status, 503);
  assert.ok(!db.dump('expenses').some((r) => r.id === id));
  assert.equal((await login(handle, 'admin', 'no-log-credential-wrong')).status, 401);
  assert.equal((await call(handle, ctx('/api/logout', { method: 'POST', cookie }))).status, 200);
  const events = db.dump('audit_events');
  assert.ok(events.some((e) => e.action === 'login_failed' && e.actor_id === null));
  assert.ok(events.some((e) => e.action === 'login') && events.some((e) => e.action === 'logout'));
  assert.doesNotMatch(JSON.stringify(events), /no-log-credential|password_hash|password_salt|token_digest|fingerprint/);
});

test('P&L: separate cash and billed results, linked charges, salary basis, partial periods and voids', async () => {
  const { handle, db } = await fixture();
  const cookie = await authed(handle, 'admin');
  const create = async (resource, body) => {
    const r = await call(handle, ctx('/api/' + resource, { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  const date = '2027-12-31';
  const invoice = await create('ledger', { date, customer_id: db.dump('customers')[0].id, entry_type: 'Invoice',
    charge_kind: 'Installation', payment_method: 'Cash', bill_amount: 300, payment_amount: 150 });
  const synced = db.dump('income').find((r) => r.ledger_entry_id === invoice.id);
  assert.ok(db.dump('audit_events').some((e) => e.record_id === synced.id && e.action === 'created'));
  await create('income', { date, payment_method: 'Cash', income_type: 'Other', service_amount: 14.15, other_amount: 20.30 });
  await create('expenses', { date, description: 'Rental', amount: 220.25, payment_method: 'Card' });
  await create('daily_salary_accrual', { date, salary_expense: 80 });
  await create('salaries', { payment_date: date, period: '2027-12-01', employee_name: 'Demo', kind: 'Monthly Salary', amount_paid: 35, payment_method: 'Cash' });
  await create('expenses', { date: '2028-01-01', description: 'Office', amount: 10, payment_method: 'Cash' });
  const get = (args) => call(handle, ctx('/api/pnl?' + args, { cookie }));
  const range = 'from=2027-12-31&to=2028-01-01';
  const cash = (await get(range + '&basis=cash&group=month')).body;
  assert.deepEqual(cash.totals, { billed: 14.15, other: 170.3, opex: 230.25, salary: 35, profit: -80.8 });
  assert.deepEqual(cash.rows.map((r) => r.period), ['2027-12', '2028-01']);
  const billed = (await get(range + '&basis=billed&group=year')).body;
  assert.deepEqual(billed.totals, { billed: 300, other: 20.3, opex: 230.25, salary: 80, profit: 10.05 });
  assert.deepEqual(billed.rows.map((r) => r.profit), [20.05, -10]);
  assert.equal((await get(range + '&basis=bad')).status, 400);
  assert.equal((await get('from=2027-02-29&to=2027-03-01')).status, 400);
  assert.equal((await call(handle, ctx('/api/ledger/' + invoice.id, { cookie, method: 'DELETE' }))).status, 200);
  assert.equal((await get(range + '&basis=cash')).body.totals.profit, -230.8);
  assert.equal((await get(range)).body.totals.profit, -289.95);
  assert.ok(db.dump('audit_events').some((e) => e.record_id === synced.id && e.action === 'voided'));
});

test('approval: status is server-owned, ledger posting is atomic and counted once for the cashier', async () => {
  const { db, handle, control } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  const customer_id = db.dump('customers')[0].id;
  const id = uuid();
  const create = await call(handle, ctx('/api/ledger', { cookie: cashier, method: 'POST', headers: { 'idempotency-key': id },
    body: { customer_id, date: '2030-01-10', entry_type: 'Invoice', bill_amount: 700, payment_amount: 400,
      payment_method: 'Cash', approval_status: 'approved', reviewed_by: uuid() } }));
  assert.equal(create.body.approval_status, 'pending');
  assert.equal(create.body.reviewed_by, null);
  const report = async () => (await call(handle, ctx('/api/dashboard?month=2030-01', { cookie: admin }))).body;
  const linked = () => db.dump('income').filter((r) => r.ledger_entry_id === id);
  assert.equal(linked().length, 0);
  assert.equal((await report()).received_mtd, 0);
  assert.deepEqual((await call(handle, ctx('/api/ledger?from=2030-01-01', { cookie: admin }))).body, []);
  const viewer = await authed(handle, 'viewer');
  for (const cookie of [cashier, viewer]) assert.equal((await review(handle, cookie, 'ledger', id, 1)).status, 403);
  assert.equal((await call(handle, ctx('/api/cashier-reviews', { cookie: viewer }))).status, 403);
  const queue = (cookie) => call(handle, ctx('/api/cashier-reviews', { cookie }));
  for (const cookie of [admin, accountant]) assert.deepEqual((await queue(cookie)).body.map((s) => s.row.id), [id]);
  assert.equal((await review(handle, admin, 'ledger', id, 1, 'rejected')).status, 400);
  assert.equal((await review(handle, admin, 'ledger', id, 1, 'rejected', 'Check amount')).status, 200);
  assert.equal((await report()).received_mtd, 0);
  const correction = await call(handle, ctx('/api/ledger/' + id, { cookie: cashier, method: 'PATCH',
    body: { version: 2, payment_amount: 500, approval_status: 'approved' } }));
  assert.equal(correction.body.approval_status, 'pending');
  control.rejectTable = 'income';
  assert.equal((await review(handle, admin, 'ledger', id, 3)).status, 503);
  control.rejectTable = null;
  assert.equal(db.dump('customer_ledger').find((r) => r.id === id).approval_status, 'pending');
  const approval = await review(handle, accountant, 'ledger', id, 3);
  assert.equal(approval.status, 200);
  assert.equal(approval.body.reviewed_by, db.dump('users').find((u) => u.role === 'accountant').id);
  assert.equal(db.dump('audit_events').find((e) => e.record_id === id && e.action === 'approved').actor_role, 'accountant');
  for (const cookie of [admin, accountant]) assert.deepEqual((await queue(cookie)).body, []);
  assert.equal((await review(handle, admin, 'ledger', id, 3)).status, 409);
  assert.equal(linked().length, 1);
  assert.equal(linked()[0].created_by, create.body.created_by);
  assert.equal(linked()[0].financial_role, 'cashier');
  assert.equal((await report()).cashier_days[0].income, 500);
  assert.equal((await report()).received_mtd, 500);
  assert.equal((await call(handle, ctx('/api/ledger/' + id, { cookie: admin, method: 'DELETE' }))).status, 200);
  assert.equal((await report()).received_mtd, 0);
});

test('cashier registers: date key is per cashier, posted totals stay separate and only admins can configure types', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  await call(handle, ctx('/api/users', { cookie: admin, method: 'POST', body: {
    username: 'peer', role: 'cashier', password: 'cashier-test-123' } }));
  const peer = await authed(handle, 'peer', 'cashier-test-123');
  const date = '2029-04-21';
  const start = (cookie) => call(handle, ctx('/api/daily_reconciliation', { cookie, method: 'POST',
    body: { date, opening_cash: 100, cash_received: 999, register_owner: 'office' } }));
  const first = await start(cashier);
  assert.equal(first.status, 201);
  assert.equal(first.body.cash_received, '0');
  assert.equal((await start(cashier)).status, 409);
  assert.equal((await start(peer)).status, 201);
  assert.equal((await start(admin)).status, 201);
  assert.equal((await call(handle, ctx('/api/daily_reconciliation/' + first.body.id, { cookie: peer }))).status, 403);
  const options = (cookie) => call(handle, ctx('/api/settings/customer-options', { method: 'PUT', cookie,
    body: { income_types: ['Distributor', 'Static IP'], distributors: ['North Fiber'] } }));
  assert.equal((await options(accountant)).status, 403);
  assert.equal((await options(admin)).status, 200);
  const add = (income_type, distributor = '') => call(handle, ctx('/api/income', { method: 'POST', cookie: cashier,
    headers: { 'idempotency-key': uuid() }, body: { date, payment_method: 'Cash', income_type, distributor, service_amount: 100 } }));
  assert.equal((await add('Distributor')).status, 400);
  assert.equal((await add('Distributor', 'Unknown')).status, 400);
  assert.equal((await add('Static IP')).status, 201);
  const receipt = await add('Distributor', 'North Fiber');
  assert.equal(receipt.status, 201);
  assert.equal((await review(handle, admin, 'income', receipt.body.id, 1)).status, 200);
  const register = async (cookie) => (await call(handle, ctx('/api/reconciliation?from=' + date + '&to=' + date, { cookie }))).body.rows[0];
  assert.equal((await register(cashier)).register_cash_received, 100);
  assert.equal((await register(peer)).register_cash_received, 0);
  assert.equal((await register(admin)).register_cash_received, 100);
});

test('approval: reviewer access follows register permissions, with no self-review after promotion', async () => {
  const { db, handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  const id = uuid();
  const sub = await call(handle, ctx('/api/expenses', {
    cookie: cashier, method: 'POST', headers: { 'idempotency-key': id },
    body: { date: '2031-01-01', description: 'Fiber splice', amount: 200, payment_method: 'Cash' },
  }));
  assert.equal(sub.status, 201);
  const change = (role, permissions) => {
    const u = db.dump('users').find((r) => r.username === role);
    return call(handle, ctx('/api/users/' + u.id, { cookie: admin, method: 'PATCH',
      body: { version: u.version, role: 'accountant', permissions, edit_own_only: false } }));
  };
  const permissions = permissionsFor('accountant');
  assert.equal((await change('accountant', { ...permissions, expenses: ['view'] })).status, 200);
  assert.equal((await change('cashier', permissions)).status, 200);
  for (const cookie of [cashier, accountant]) {
    const queue = await call(handle, ctx('/api/cashier-reviews', { cookie }));
    assert.equal(queue.status, 200);
    assert.deepEqual(queue.body, []);
    assert.equal((await review(handle, cookie, 'expenses', id, 1)).status, 403);
  }
  assert.equal((await review(handle, admin, 'expenses', id, 1)).status, 200);
});

// ---------- Req 1: Dashboard KPI Cards ----------
test('dashboard: cash/bank expense split, today metrics, operating_net, cash_pnl & RBAC gating', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');

  // Seeded Nov 2026: received=23100, opex=1450 (all Cash), salaries=5000
  const nov = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: admin }));
  assert.equal(nov.status, 200);
  assert.equal(nov.body.cash_expenses_mtd, 1450);
  assert.equal(nov.body.bank_expenses_mtd, 0);
  assert.equal(nov.body.operating_net, 21650);
  assert.equal(nov.body.cash_pnl, 16650);
  assert.match(nov.body.today_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(nov.body.today_income, 0);
  assert.equal(nov.body.today_expenses, 0);

  // Add a Bank Transfer expense in Nov 2026 and verify split + net + cash_pnl
  const bankExp = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-11-15', description: 'Upstream fiber', amount: 550, payment_method: 'Bank Transfer' },
  }));
  assert.equal(bankExp.status, 201);
  const nov2 = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: admin }));
  assert.equal(nov2.body.cash_expenses_mtd, 1450);
  assert.equal(nov2.body.bank_expenses_mtd, 550);
  assert.equal(nov2.body.operating_expenses, 2000);
  assert.equal(nov2.body.operating_net, 21100);
  assert.equal(nov2.body.cash_pnl, 16100);

  // Today metrics in current Asia/Karachi month
  const todayDate = nov2.body.today_date;
  const todayMonth = todayDate.slice(0, 7);
  await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: todayDate, income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 1200, other_amount: 300 },
  }));
  await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: todayDate, description: 'Tea', amount: 250, payment_method: 'Cash' },
  }));
  const cur = await call(handle, ctx(`/api/dashboard?month=${todayMonth}`, { cookie: admin }));
  assert.equal(cur.body.today_income, 1500);
  assert.equal(cur.body.today_expenses, 250);
  assert.equal(cur.body.operating_net, 1250);

  // Cashier has no pnl:view -> cash_pnl and monthly_pnl omitted
  const cashierDash = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: cashier }));
  assert.equal(cashierDash.status, 200);
  assert.equal(cashierDash.body.cash_pnl, undefined);
  assert.equal(cashierDash.body.monthly_pnl, undefined);
  assert.equal(typeof cashierDash.body.operating_net, 'number');

  // Custom user without expenses:view -> expense KPIs & operating_net omitted
  const noExpUser = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'incomeonly', password: 'incomeonly-pass-1', role: 'custom',
      permissions: { ...permissionsFor('viewer'), expenses: [], pnl: [] },
    },
  }));
  assert.equal(noExpUser.status, 201);
  const noExpCookie = await authed(handle, 'incomeonly', 'incomeonly-pass-1');
  const gated = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: noExpCookie }));
  assert.equal(gated.status, 200);
  assert.equal(gated.body.operating_expenses, undefined);
  assert.equal(gated.body.cash_expenses_mtd, undefined);
  assert.equal(gated.body.bank_expenses_mtd, undefined);
  assert.equal(gated.body.today_expenses, undefined);
  assert.equal(gated.body.operating_net, undefined);
  assert.equal(gated.body.cash_pnl, undefined);
  assert.equal(typeof gated.body.today_income, 'number');
});

// ---------- Req 2: Row Creator Attribution & Audit Role Filter ----------
test('attribution & audit: rows include creator/reviewer metadata without leaking secrets; audit filters by actor_role', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');

  const key = uuid();
  const created = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': key },
    body: { date: '2026-11-18', description: 'Tape & ties', amount: 400, payment_method: 'Cash' },
  }));
  assert.equal(created.status, 201);
  assert.equal(created.body.created_by_name, 'Cashier / Entry');
  assert.equal(created.body.created_by_username, 'cashier');
  assert.equal(created.body.created_by_role, 'cashier');
  assert.equal('financial_role' in created.body, false);
  assert.equal('password_hash' in created.body, false);

  // Review queue includes enriched row
  const queue = await call(handle, ctx('/api/cashier-reviews', { cookie: accountant }));
  assert.equal(queue.status, 200);
  assert.equal(queue.body[0].row.created_by_name, 'Cashier / Entry');
  assert.equal(queue.body[0].row.created_by_role, 'cashier');

  // Approve by accountant -> reviewed_by_name populated on review response, getOne, and list
  const approved = await review(handle, accountant, 'expenses', key, 1, 'approved');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.reviewed_by_name, 'Accountant');
  assert.equal(approved.body.created_by_role, 'cashier');

  const one = await call(handle, ctx(`/api/expenses/${key}`, { cookie: admin }));
  assert.equal(one.body.created_by_name, 'Cashier / Entry');
  assert.equal(one.body.reviewed_by_name, 'Accountant');

  const list = await call(handle, ctx('/api/expenses?from=2026-11-18&to=2026-11-18', { cookie: admin }));
  assert.equal(list.body[0].created_by_username, 'cashier');
  assert.equal(list.body[0].reviewed_by_name, 'Accountant');

  // Audit actor_role filter + validation + RBAC rank bounds
  const cashierEvents = await call(handle, ctx('/api/audit?actor_role=cashier', { cookie: admin }));
  assert.equal(cashierEvents.status, 200);
  assert.ok(cashierEvents.body.total >= 1);
  assert.ok(cashierEvents.body.rows.every((e) => e.actor_role === 'cashier'));

  const acctEvents = await call(handle, ctx('/api/audit?actor_role=accountant', { cookie: accountant }));
  assert.equal(acctEvents.status, 200);
  assert.ok(acctEvents.body.rows.every((e) => e.actor_role === 'accountant'));

  // Accountant asking for admin events must be bounded by RBAC rank (0 results)
  const adminByAcct = await call(handle, ctx('/api/audit?actor_role=admin', { cookie: accountant }));
  assert.equal(adminByAcct.status, 200);
  assert.equal(adminByAcct.body.total, 0);
  assert.deepEqual(adminByAcct.body.rows, []);

  // Invalid actor_role rejected 400
  const badRole = await call(handle, ctx('/api/audit?actor_role=superadmin', { cookie: admin }));
  assert.equal(badRole.status, 400);
});

// ---------- Req 3: Pakistani CNIC + Front/Back Images ----------
test('customers: CNIC validation/formatting, masking/redaction, and CNIC image upload/stripping/audit', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');

  // Invalid CNIC rejected with field: 'cnic'
  const badCnic = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: { code: 'CNIC-BAD', name: 'Bad CNIC', cnic: '12345-6789' },
  }));
  assert.equal(badCnic.status, 400);
  assert.equal(badCnic.body.field, 'cnic');

  // 13 bare digits auto-formatted to XXXXX-XXXXXXX-X
  const created = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: { code: 'CNIC-OK', name: 'Zainab Bibi', phone: '0300-7778899', cnic: '3520212345678' },
  }));
  assert.equal(created.status, 201);
  assert.equal(created.body.cnic, '35202-1234567-8');
  assert.equal(created.body.has_cnic_front, false);
  assert.equal(created.body.has_cnic_back, false);
  assert.equal('cnic_front_image' in created.body, false);

  // Invalid image data URI rejected
  const badImg = await call(handle, ctx(`/api/customers/${created.body.id}/cnic-images`, {
    method: 'PUT', cookie: admin,
    body: { version: created.body.version, cnic_front_image: 'data:text/html;base64,PHNjcmlwdD4=' },
  }));
  assert.equal(badImg.status, 400);
  assert.equal(badImg.body.field, 'cnic_front_image');

  // Upload valid front + back PNG base64 images
  const frontPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const backWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
  const uploaded = await call(handle, ctx(`/api/customers/${created.body.id}/cnic-images`, {
    method: 'PUT', cookie: admin,
    body: { version: created.body.version, cnic_front_image: frontPng, cnic_back_image: backWebp },
  }));
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.body.version, 2);
  assert.equal(uploaded.body.has_cnic_front, true);
  assert.equal(uploaded.body.has_cnic_back, true);
  assert.equal(uploaded.body.cnic_front_image, frontPng);
  assert.equal(uploaded.body.cnic_back_image, backWebp);

  // Stale version rejected 409
  const stale = await call(handle, ctx(`/api/customers/${created.body.id}/cnic-images`, {
    method: 'PUT', cookie: admin,
    body: { version: 1, cnic_front_image: '' },
  }));
  assert.equal(stale.status, 409);

  // Bulk list strips raw images and exposes has_cnic_front/back; getOne returns full images
  const list = await call(handle, ctx('/api/customers', { cookie: admin }));
  const listed = list.body.find((c) => c.id === created.body.id);
  assert.equal(listed.has_cnic_front, true);
  assert.equal(listed.has_cnic_back, true);
  assert.equal('cnic_front_image' in listed, false);
  assert.equal('cnic_back_image' in listed, false);

  const single = await call(handle, ctx(`/api/customers/${created.body.id}`, { cookie: admin }));
  assert.equal(single.body.cnic_front_image, frontPng);
  assert.equal(single.body.cnic_back_image, backWebp);

  // Audit event records booleans ONLY (never base64 data)
  const auditEvents = db.dump('audit_events').filter((e) => e.record_id === created.body.id);
  const imgAudit = auditEvents.find((e) => e.changes?.cnic_front_updated);
  assert.ok(imgAudit, 'CNIC image audit recorded');
  assert.deepEqual(imgAudit.changes.cnic_front_updated, { before: false, after: true });
  assert.deepEqual(imgAudit.changes.cnic_back_updated, { before: false, after: true });
  assert.ok(!JSON.stringify(auditEvents).includes('iVBORw0KGgo'), 'base64 image never stored in audit_events');

  // User with mask_phone=true & limited_visibility=false sees masked CNIC *****-*****67-8
  const maskedUser = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'maskedviewer', password: 'masked-viewer-12', role: 'viewer',
      mask_phone: true, limited_visibility: false, assigned_customers_only: false,
    },
  }));
  assert.equal(maskedUser.status, 201);
  const maskedCookie = await authed(handle, 'maskedviewer', 'masked-viewer-12');
  const maskedOne = await call(handle, ctx(`/api/customers/${created.body.id}`, { cookie: maskedCookie }));
  assert.equal(maskedOne.body.cnic, '*****-*****67-8');

  // Collector (limited_visibility=true, assigned_customers_only=true) gets stripped CNIC/images and 403 on image PUT
  const emp = await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin,
    body: { code: 'EMP-CNIC', name: 'Collector CNIC' },
  }));
  await call(handle, ctx('/api/customers/assign', {
    method: 'POST', cookie: admin,
    body: { employee_id: emp.body.id, customer_ids: [created.body.id], replace: true },
  }));
  await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'col_cnic', password: 'collector-cnic-1', role: 'collector',
      employee_id: emp.body.id,
      permissions: { ...permissionsFor('collector'), customers: ['view', 'edit'] },
    },
  }));
  const colCookie = await authed(handle, 'col_cnic', 'collector-cnic-1');
  const colOne = await call(handle, ctx(`/api/customers/${created.body.id}`, { cookie: colCookie }));
  assert.equal(colOne.status, 200);
  assert.equal(colOne.body.cnic, '');
  assert.equal(colOne.body.cnic_front_image, '');
  assert.equal(colOne.body.cnic_back_image, '');
  assert.equal(colOne.body.has_cnic_front, false);
  assert.equal(colOne.body.has_cnic_back, false);
  const colPut = await call(handle, ctx(`/api/customers/${created.body.id}/cnic-images`, {
    method: 'PUT', cookie: colCookie,
    body: { version: 2, cnic_front_image: '' },
  }));
  assert.equal(colPut.status, 403);
});

// ---------- Req 4: Account Registers, Contra Conservation & Cashier Handover Lifecycle ----------
test('account registers: CRUD, contra conservation (zero P&L impact), cashier handover lifecycle & retained float', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const accountant = await authed(handle, 'accountant');
  const cashier = await authed(handle, 'cashier');
  const viewer = await authed(handle, 'viewer');

  // 1. Default 2 seeded accounts exist; cashier & viewer can read; cashier cannot see opening_balance or create
  const acctsAdmin = await call(handle, ctx('/api/accounts', { cookie: admin }));
  assert.equal(acctsAdmin.status, 200);
  const cashSafe = acctsAdmin.body.find((a) => a.code === 'CASH-OFFICE');
  const bankMain = acctsAdmin.body.find((a) => a.code === 'BANK-MAIN');
  assert.ok(cashSafe && bankMain, 'default accounts seeded');

  const acctsCashier = await call(handle, ctx('/api/accounts', { cookie: cashier }));
  assert.equal(acctsCashier.status, 200);
  assert.equal(acctsCashier.body.length, 2);
  assert.equal(acctsCashier.body[0].opening_balance, null, 'cashier cannot view office opening balances');
  assert.equal((await call(handle, ctx('/api/accounts', { cookie: viewer }))).status, 200);
  assert.equal((await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: cashier,
    body: { code: 'WALLET-X', name: 'Unauthorized', account_type: 'wallet', opening_balance: 0 },
  }))).status, 403);

  // Accountant creates a wallet account; admin can update opening balance & void
  const wallet = await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: accountant,
    body: { code: 'JAZZCASH-1', name: 'JazzCash Merchant', account_type: 'wallet', opening_balance: 5000 },
  }));
  assert.equal(wallet.status, 201);
  assert.equal((await call(handle, ctx(`/api/accounts/${wallet.body.id}`, { method: 'DELETE', cookie: accountant }))).status, 403);

  // 2. Contra transfer conservation & zero P&L impact
  const pnlBefore = (await call(handle, ctx('/api/pnl?from=2026-11-01&to=2026-11-30&basis=cash', { cookie: admin }))).body.totals;
  const regBefore = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  const cashBefore = regBefore.accounts.find((a) => a.id === cashSafe.id).balance;
  const bankBefore = regBefore.accounts.find((a) => a.id === bankMain.id).balance;
  const totalBefore = regBefore.totals.total_balance;

  // Same-account contra rejected 400
  const badContra = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-11-10', transfer_kind: 'contra', channel: 'Cash', amount: 1000,
      from_account_id: cashSafe.id, to_account_id: cashSafe.id,
    },
  }));
  assert.equal(badContra.status, 400);
  assert.equal(badContra.body.field, 'from_account_id');

  const contra = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: {
      date: '2026-11-10', transfer_kind: 'contra', channel: 'Cash', amount: 4000,
      from_account_id: cashSafe.id, to_account_id: bankMain.id, reference: 'DEP-01',
    },
  }));
  assert.equal(contra.status, 201);
  assert.equal(contra.body.status, 'accepted');

  const regAfterContra = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  assert.equal(regAfterContra.accounts.find((a) => a.id === cashSafe.id).balance, cashBefore - 4000);
  assert.equal(regAfterContra.accounts.find((a) => a.id === bankMain.id).balance, bankBefore + 4000);
  assert.equal(regAfterContra.totals.total_balance, totalBefore, 'total balance strictly conserved across contra');
  const pnlAfterContra = (await call(handle, ctx('/api/pnl?from=2026-11-01&to=2026-11-30&basis=cash', { cookie: admin }))).body.totals;
  assert.deepEqual(pnlAfterContra, pnlBefore, 'contra transfer has ZERO P&L impact');

  // 3. Cashier closing -> handover -> pending -> reject -> edit/resubmit -> accept -> duplicate 409 -> retained float
  const day = '2026-12-10';
  const adminUser = db.dump('users').find((u) => u.role === 'admin');
  const acctUser = db.dump('users').find((u) => u.role === 'accountant');

  // Cashier opens drawer with 1000, receives 5000 cash (approved), pays 500 cash expense (approved)
  const inc = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 5000, other_amount: 0 },
  }));
  const exp = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, description: 'Stationery', amount: 500, payment_method: 'Cash' },
  }));
  assert.equal((await review(handle, admin, 'income', inc.body.id, 1)).status, 200);
  assert.equal((await review(handle, admin, 'expenses', exp.body.id, 1)).status, 200);

  const cashierRec = await call(handle, ctx('/api/daily_reconciliation', {
    method: 'POST', cookie: cashier,
    body: { date: day, opening_cash: 1000, actual_closing_cash: 5500, opening_bank: 0, actual_closing_bank: 0 },
  }));
  assert.equal(cashierRec.status, 201);

  // Cashier cannot create a contra transfer
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, transfer_kind: 'contra', channel: 'Cash', amount: 1000, from_account_id: cashSafe.id, to_account_id: bankMain.id },
  }))).status, 403);

  // Cashier submits handover of 4500 Cash to Office Cash Safe (server forces pending!)
  const hoId = uuid();
  const handover = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': hoId },
    body: {
      date: day, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 4000,
      to_account_id: cashSafe.id, to_user_id: acctUser.id, status: 'accepted', reference: 'HO-1',
    },
  }));
  assert.equal(handover.status, 201);
  assert.equal(handover.body.status, 'pending');
  assert.equal(handover.body.to_register_owner, 'office');

  // While pending: office cash safe balance is unchanged; pending_handovers count = 1
  const regPending = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  assert.equal(regPending.accounts.find((a) => a.id === cashSafe.id).balance, cashBefore - 4000);
  assert.equal(regPending.pending_handovers.length, 1);
  const dashPending = (await call(handle, ctx('/api/dashboard?month=2026-12', { cookie: admin }))).body;
  assert.equal(dashPending.pending_handovers, 1);

  // Cashier self-accept returns 403
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: cashier,
    body: { id: hoId, version: 1, decision: 'accepted' },
  }))).status, 403);

  // Reject without note returns 400
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: accountant,
    body: { id: hoId, version: 1, decision: 'rejected', note: '' },
  }))).status, 400);

  // Reject with note -> status = rejected
  const rej = await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: accountant,
    body: { id: hoId, version: 1, decision: 'rejected', note: 'Counted 4500 not 4000' },
  }));
  assert.equal(rej.status, 200);
  assert.equal(rej.body.status, 'rejected');

  // Cashier edits rejected handover to 4500 -> resets status to pending
  const resub = await call(handle, ctx(`/api/register_transfers/${hoId}`, {
    method: 'PATCH', cookie: cashier,
    body: { version: 2, amount: 4500 },
  }));
  assert.equal(resub.status, 200);
  assert.equal(resub.body.status, 'pending');
  assert.equal(resub.body.amount, '4500');

  // Accountant accepts handover (version 3) -> status = accepted, office safe +4500
  const acc = await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: accountant,
    body: { id: hoId, version: 3, decision: 'accepted', note: 'Verified cash' },
  }));
  assert.equal(acc.status, 200);
  assert.equal(acc.body.status, 'accepted');
  assert.equal(acc.body.reviewed_by_name, 'Accountant');

  // Duplicate accept returns 409
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin,
    body: { id: hoId, version: 3, decision: 'accepted' },
  }))).status, 409);
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin,
    body: { id: hoId, version: 4, decision: 'accepted' },
  }))).status, 409);

  // Cashier cannot edit or void accepted handover (403 approved_locked)
  assert.equal((await call(handle, ctx(`/api/register_transfers/${hoId}`, {
    method: 'PATCH', cookie: cashier, body: { version: 4, amount: 100 },
  }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/register_transfers/${hoId}`, {
    method: 'DELETE', cookie: cashier,
  }))).status, 403);

  // Verify office account balance increased by 4500, ledger has running balance, and cashier retained float = 1000
  const regAccepted = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  const safeAfter = regAccepted.accounts.find((a) => a.id === cashSafe.id);
  assert.equal(safeAfter.balance, cashBefore - 4000 + 4500);
  assert.ok(safeAfter.ledger.length >= 2);
  assert.equal(safeAfter.ledger[safeAfter.ledger.length - 1].running_balance, safeAfter.balance);

  const cashierRecReport = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: cashier }))).body.rows[0];
  assert.equal(cashierRecReport.expected_cash, 5500);
  assert.equal(cashierRecReport.transfers_cash_out, 4500);
  assert.equal(cashierRecReport.retained_cash, 1000);

  // Cashier account-registers view hides confidential office balances and shows retained float
  const cashierView = (await call(handle, ctx('/api/account-registers', { cookie: cashier }))).body;
  assert.equal(cashierView.role_view, 'cashier');
  assert.equal('balance' in cashierView.accounts[0], false, 'cashier never sees office account balances');
  assert.equal(cashierView.cashier_summary.handed_over_cash, 4500);
  assert.equal(cashierView.cashier_summary.retained_cash, 1000);

  // Dashboard cashier_days reflects handed_over & retained
  const dashDec = (await call(handle, ctx('/api/dashboard?month=2026-12', { cookie: admin }))).body;
  assert.equal(dashDec.pending_handovers, 0);
  const cDay = dashDec.cashier_days.find((d) => d.date === day);
  assert.equal(cDay.handed_over, 4500);
  assert.equal(cDay.pending_handover, 0);
  assert.equal(cDay.retained, 1000);

  // Cashier can void own pending transfer
  const tempId = uuid();
  const tempHo = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': tempId },
    body: { date: day, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 200, to_account_id: cashSafe.id },
  }));
  assert.equal(tempHo.status, 201);
  assert.equal((await call(handle, ctx(`/api/register_transfers/${tempId}`, { method: 'DELETE', cookie: cashier }))).status, 200);

  // Upper handover targeted to another upper user starts pending; self-accept 403; target accepts
  const upperId = uuid();
  const upperHo = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: accountant, headers: { 'idempotency-key': upperId },
    body: {
      date: day, transfer_kind: 'upper_handover', channel: 'Cash', amount: 1000,
      from_account_id: cashSafe.id, to_account_id: bankMain.id, to_user_id: adminUser.id,
    },
  }));
  assert.equal(upperHo.status, 201);
  assert.equal(upperHo.body.status, 'pending');
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: accountant, body: { id: upperId, version: 1, decision: 'accepted' },
  }))).status, 403, 'self-accept blocked');
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: upperId, version: 1, decision: 'accepted' },
  }))).status, 200);
});
