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
import { MODULES, permissionsFor } from '../functions/rbac.mjs';

const ORIGIN = 'https://connectel.test';
const ACCOUNTS = [
  { username: 'admin', role: 'admin', display_name: 'Owner / Admin', password: 'admin-test-password-1' },
  { username: 'cashier', role: 'cashier', display_name: 'Cashier / Entry', password: 'cash-test-password-1' },
];
const PW = Object.fromEntries(ACCOUNTS.map((a) => [a.username, a.password]));
const readOnlyPerms = () => Object.fromEntries(MODULES.map((m) => [m, m === 'users' ? [] : ['view']]));
const scopedPerms = () => ({ ...permissionsFor(null), dashboard: ['view'], customers: ['view'], ledger: ['view', 'create'], income: ['view'], expenses: ['view'] });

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
async function openDay(handle, cookie, date, extra = {}) {
  const st = await call(handle, ctx(`/api/registers/status?date=${date}`, { cookie }));
  if (st.status === 200 && st.body.current_session?.status === 'open') return st.body.current_session;
  if (st.status === 200 && st.body.open_session && st.body.open_session.date !== date) {
    const prev = st.body.open_session;
    const actCash = Math.max(0, prev.expected_cash);
    const actBank = Math.max(0, prev.expected_bank);
    const needsReason = actCash !== prev.expected_cash || actBank !== prev.expected_bank;
    const cl = await call(handle, ctx('/api/registers/close', {
      method: 'POST', cookie,
      body: {
        date: prev.date, version: prev.version,
        actual_closing_cash: actCash,
        actual_closing_bank: actBank,
        ...(needsReason ? { variance_reason: 'Test close' } : {}),
      },
    }));
    assert.equal(cl.status, 200, `auto-close ${prev.date}: ${JSON.stringify(cl.body)}`);
  }
  const r = await call(handle, ctx('/api/registers/open', { method: 'POST', cookie, body: { date, ...extra } }));
  if (r.status === 409 && r.body.error === 'register_closed' && r.body.details?.session_id) {
    const rec = await call(handle, ctx(`/api/reconciliation?from=${date}&to=${date}`, { cookie }));
    const row = rec.body.rows.find((x) => x.date === date);
    const ro = await call(handle, ctx('/api/registers/reopen', {
      method: 'POST', cookie, body: { id: row.session_id, version: row.version, reason: 'Test reopen' },
    }));
    assert.equal(ro.status, 200, `auto-reopen ${date}: ${JSON.stringify(ro.body)}`);
    return row;
  }
  assert.equal(r.status, 201, `openDay ${date}: ${JSON.stringify(r.body)}`);
  return r.body.computed;
}

// ---------- Seed fidelity ----------
test('seed: business row counts match the workbook', async () => {
  const { db, seeded } = await fixture();
  assert.equal(seeded.bootstrapped, true);
  assert.equal(seeded.credentials.length, 2);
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
  assert.equal(db.dump('users').length, 2);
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
  await openDay(handle, cookie, '2026-11-22');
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
  await openDay(handle, cookie, '2026-11-23');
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
  await openDay(handle, cookie, '2026-11-22');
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
  await openDay(handle, cookie, '2026-11-20');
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
  const target = users.body.users.find((u) => u.username === 'cashier');
  const targetCookie = await authed(handle, 'cashier');
  const deact = await call(handle, ctx(`/api/users/${target.id}`, { method: 'DELETE', cookie: admin }));
  assert.equal(deact.status, 200); assert.equal(deact.body.user.is_active, false);
  assert.equal((await call(handle, ctx('/api/me', { cookie: targetCookie }))).status, 401, 'existing session fails closed');
  assert.equal((await login(handle, 'cashier')).status, 401, 're-login blocked');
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
test('rbac: read-only custom user reads permitted modules but cannot write or manage users', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  assert.equal((await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'readonly', password: 'readonly-test-123', role: 'custom', permissions: readOnlyPerms() },
  }))).status, 201);
  const cookie = await authed(handle, 'readonly', 'readonly-test-123');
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
  // Billing staff share read-only customer ledger visibility for true pending balances.
  assert.equal(dash.body.pending_total, 14200);
  assert.equal(dash.body.salaries_paid, undefined);
  assert.equal((await call(handle, ctx('/api/pnl', { cookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/stock', { cookie }))).status, 403);
  assert.equal((await call(handle, ctx('/api/users', { cookie }))).status, 403);
  await openDay(handle, cookie, '2026-11-08');
  const post = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(post.status, 201);
});

test('rbac: custom editor writes own registers but cannot delete or manage users', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  assert.equal((await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'editor', password: 'editor-test-pass1', role: 'custom',
      permissions: { ...readOnlyPerms(), income: ['view', 'create', 'edit'], expenses: ['view', 'create', 'edit'], reconciliation: ['view', 'create', 'edit'] },
    },
  }))).status, 201);
  const cookie = await authed(handle, 'editor', 'editor-test-pass1');
  assert.equal((await call(handle, ctx('/api/dashboard?month=2026-11', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/audit', { cookie }))).status, 200);
  assert.equal((await call(handle, ctx('/api/users', { cookie }))).status, 403);
  const list = await call(handle, ctx('/api/income', { cookie }));
  assert.deepEqual(list.body, []);
  const id = uuid();
  await openDay(handle, cookie, '2026-11-08');
  const created = await call(handle, ctx('/api/income', { method: 'POST', cookie, headers: { 'idempotency-key': id },
    body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  assert.equal(created.status, 201);
  const del = await call(handle, ctx(`/api/income/${id}`, { method: 'DELETE', cookie }));
  assert.equal(del.status, 403);
});

test('rbac: /api/me permissions equal the server matrix for every role', async () => {
  const { handle } = await fixture();
  for (const role of ['admin', 'cashier']) {
    const cookie = await authed(handle, role);
    const me = await call(handle, ctx('/api/me', { cookie }));
    assert.deepEqual(me.body.permissions, permissionsFor(role), `permissions ${role}`);
    assert.equal(me.body.settings.allow_permanent_delete, false);
    assert.equal(me.body.settings.shift_gate_active, true);
  }
});

// ---------- CRUD ----------
test('crud: idempotent create, replay, and conflict', async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const key = uuid();
  await openDay(handle, cookie, '2026-11-08');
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
  const cookie = await authed(handle, 'admin');
  const key = uuid();
  await openDay(handle, cookie, '2026-11-08');
  const created = await call(handle, ctx('/api/expenses', { method: 'POST', cookie, headers: { 'idempotency-key': key }, body: { date: '2026-11-08', description: 'Fuel', amount: 500, payment_method: 'Cash' } }));
  assert.equal(created.status, 201);
  const edit = await call(handle, ctx(`/api/expenses/${key}`, { method: 'PATCH', cookie, body: { version: 1, amount: 650 } }));
  assert.equal(edit.status, 200); assert.equal(edit.body.version, 2); assert.equal(edit.body.amount, '650');
  const stale = await call(handle, ctx(`/api/expenses/${key}`, { method: 'PATCH', cookie, body: { version: 1, amount: 700 } }));
  assert.equal(stale.status, 409); assert.equal(stale.body.error, 'write_conflict');
});

test('crud: cashier edits only own rows; admin edits approved cashier rows', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  await openDay(handle, admin, '2026-11-08');
  await openDay(handle, cashier, '2026-11-08');
  const adminRow = await call(handle, ctx('/api/income', { method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 100 } }));
  const ownRow = await call(handle, ctx('/api/income', { method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() }, body: { date: '2026-11-08', income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 200 } }));
  assert.equal((await call(handle, ctx(`/api/income/${adminRow.body.id}`, { method: 'PATCH', cookie: cashier, body: { version: 1, service_amount: 1 } }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/income/${ownRow.body.id}`, { method: 'PATCH', cookie: cashier, body: { version: 1, service_amount: 250 } }))).status, 200);
  assert.equal((await review(handle, admin, 'income', ownRow.body.id, 2)).status, 200);
  assert.equal((await call(handle, ctx('/api/income/' + ownRow.body.id, { method: 'PATCH', cookie: cashier, body: { version: 3, service_amount: 275 } }))).status, 403);
  assert.equal((await call(handle, ctx('/api/income/' + ownRow.body.id, { method: 'PATCH', cookie: admin, body: { version: 3, service_amount: 300 } }))).status, 200);
});

test('crud: admin soft-void hides rows; idempotent; include_voided reveals', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const list = await call(handle, ctx('/api/income', { cookie: admin }));
  const id = list.body[0].id;
  await openDay(handle, admin, list.body[0].date);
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
  await openDay(handle, cookie, '2026-11-08');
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
  const shortPw = await call(handle, ctx('/api/users', { method: 'POST', cookie: admin, body: { username: 'yuser', password: 'short', role: 'custom' } }));
  assert.equal(shortPw.status, 400);

  const id = created.body.user.id;
  const upd = await call(handle, ctx(`/api/users/${id}`, { method: 'PATCH', cookie: admin, body: { version: 1, role: 'custom' } }));
  assert.equal(upd.status, 200); assert.equal(upd.body.user.role, 'custom');

  const me = await call(handle, ctx('/api/me', { cookie: admin }));
  const selfRole = await call(handle, ctx(`/api/users/${me.body.user.id}`, { method: 'PATCH', cookie: admin, body: { version: 1, role: 'cashier' } }));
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
  assert.equal((await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'staff', password: 'staff-test-pass-1', role: 'custom', permissions: { ...permissionsFor('admin'), users: ['view', 'create', 'edit'] } },
  }))).status, 201);
  const staff = await authed(handle, 'staff', 'staff-test-pass-1');
  const cashier = await authed(handle, 'cashier');

  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: staff, body: { confirm: 'CLEAR_ALL_DATA' } }))).status, 403);
  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: cashier, body: { confirm: 'CLEAR_ALL_DATA' } }))).status, 403);
  assert.equal((await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: admin, body: { confirm: 'WRONG' } }))).status, 400);

  const cleared = await call(handle, ctx('/api/admin/clear', { method: 'POST', cookie: admin, body: { confirm: 'CLEAR_ALL_DATA' } }));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.ok, true);
  assert.equal(db.dump('customers').length, 0);
  assert.equal(db.dump('customer_ledger').length, 0);
  assert.equal(db.dump('income').length, 0);
  assert.equal(db.dump('users').length, 3, 'user accounts preserved');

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

test('workflow: expenses, salaries, and strict Day Start / Close Day / custody isolation lifecycle', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const day = '2026-12-02';

  // Raw POST /api/daily_reconciliation is blocked (must use /api/registers/open)
  assert.equal((await call(handle, ctx('/api/daily_reconciliation', {
    method: 'POST', cookie: cashier, body: { date: day, opening_cash: 10000 },
  }))).status, 403);

  // Cashier cannot post before opening register
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, category: 'Maintenance', description: 'Fiber patch cords', amount: 1500, payment_method: 'Cash' },
  }))).status, 409);

  // 1. Open Cashier and Admin (Office) registers
  await openDay(handle, cashier, day);
  await openDay(handle, admin, day);
  const admOpen = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: admin }))).body.rows[0];
  const admOpeningCash = admOpen.opening_cash;

  // 2. Cashier records Cash Expense + Cash Ledger Payment + Card receipt; Admin records Bank Salary
  const exp = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, category: 'Maintenance', description: 'Fiber patch cords', amount: 1500, payment_method: 'Cash' },
  }));
  assert.equal(exp.status, 201);

  const sal = await call(handle, ctx('/api/salaries', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { payment_date: day, employee_name: 'Usman Lineman', kind: 'Monthly Salary', amount_paid: 5000, payment_method: 'Bank Transfer', period: '2026-12-01' },
  }));
  assert.equal(sal.status, 201);

  const cust = await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: { code: 'C-5001', name: 'Bilal Fiber', phone: '0300-1234567', customer_kind: 'New' },
  }));
  assert.equal(cust.status, 201);

  const ledgerPay = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: {
      customer_id: cust.body.id, date: day, entry_type: 'Payment',
      charge_kind: 'Installation', bill_amount: 0, payment_amount: 4000,
      payment_method: 'Cash', received_by: 'Cashier',
    },
  }));
  assert.equal(ledgerPay.status, 201);

  const bankInc = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: {
      date: day, income_type: 'Monthly Bill', customer_name: 'Walk-in Client',
      payment_method: 'Card', service_amount: 3000, other_amount: 0,
    },
  }));
  assert.equal(bankInc.status, 201);

  // Cashier cannot close while pending entries remain
  const cRowBefore = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: cashier }))).body.rows[0];
  const blockedClose = await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier, body: { date: day, version: cRowBefore.version, actual_closing_cash: 0, actual_closing_bank: 0 },
  }));
  assert.equal(blockedClose.status, 409);
  assert.equal(blockedClose.body.error, 'pending_entries_exist');

  // Approve all 3 cashier submissions
  for (const [resource, result] of [['ledger', ledgerPay], ['expenses', exp], ['income', bankInc]]) {
    assert.equal(result.body.approval_status, 'pending');
    assert.equal((await review(handle, admin, resource, result.body.id, 1)).status, 200);
  }

  // 3. Custody isolation: Cashier sees ONLY own entries; Office cash register is 0 received (no double-counting!)
  const midCashier = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: cashier }))).body.rows[0];
  assert.equal(midCashier.register_cash_received, 4000);
  assert.equal(midCashier.register_cash_paid, 1500);
  assert.equal(midCashier.register_bank_received, 3000);
  assert.equal(midCashier.expected_cash, 2500);
  assert.equal(midCashier.expected_bank, 3000);

  const midAdmin = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: admin }))).body.rows[0];
  assert.equal(midAdmin.register_cash_received, 0, 'cashier cash must NOT be counted in office register before handover');
  assert.equal(midAdmin.register_bank_paid, 5000);
  assert.equal(midAdmin.expected_cash, admOpeningCash);

  // Admin cannot close while Cashier is still open
  const blockedAdm = await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: admin, body: { date: day, version: midAdmin.version, actual_closing_cash: Math.max(0, midAdmin.expected_cash), actual_closing_bank: Math.max(0, midAdmin.expected_bank) },
  }));
  assert.equal(blockedAdm.status, 409);
  assert.equal(blockedAdm.body.error, 'subordinate_registers_open');

  // Close Cashier with atomic 2500 cash handover directly to Office safe, then Admin accepts & closes
  const cashSafe = db.dump('accounts').find((a) => a.code === 'CASH-OFFICE');
  const closedC = await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier,
    body: {
      date: day, version: midCashier.version,
      actual_closing_cash: 2500, actual_closing_bank: 3000,
      handover_cash: 2500, handover_cash_to_account_id: cashSafe.id,
      notes: 'Cashier balanced',
    },
  }));
  assert.equal(closedC.status, 200);
  assert.equal(closedC.body.computed.retained_cash, 0);
  assert.equal(closedC.body.transfers.length, 1);

  const ho = closedC.body.transfers[0];
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: ho.id, version: 1, decision: 'accepted' },
  }))).status, 200);

  const admAfter = (await call(handle, ctx(`/api/reconciliation?from=${day}&to=${day}`, { cookie: admin }))).body.rows[0];
  assert.equal(admAfter.expected_cash, admOpeningCash + 2500, 'accepted handover increases office expected cash');
  const closedA = await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: admin,
    body: { date: day, version: admAfter.version, actual_closing_cash: admAfter.expected_cash, actual_closing_bank: admAfter.expected_bank, notes: 'Day closed & verified' },
  }));
  assert.equal(closedA.status, 200);
  assert.equal(closedA.body.computed.cash_difference, 0);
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
  const admin = await authed(handle, 'admin');

  const emp = await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin,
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
    method: 'PATCH', cookie: admin,
    body: { version: emp.body.version, is_active: false, monthly_salary: 38000 },
  }));
  assert.equal(upd.status, 200);
  assert.equal(upd.body.is_active, false);
  assert.equal(upd.body.monthly_salary, '38000');
});

test('rbac: custom permissions grant actions without access to higher financial levels', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');

  // Create a custom user with explicit permissions (create/edit customers & ledger, edit anyone's ledger)
  const customPerms = {
    ...readOnlyPerms(),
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
  await openDay(handle, admin, '2026-12-06');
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

  // Create unlinked scoped cashier first -> must fail closed (0 visible records!)
  const unlinkedRes = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'unlinkedcol',
      password: 'collector-secret-1',
      role: 'cashier',
      display_name: 'Unlinked Collector',
      permissions: scopedPerms(),
      assigned_customers_only: true,
      limited_visibility: true,
      mask_phone: true,
    },
  }));
  assert.equal(unlinkedRes.status, 201);
  assert.equal(unlinkedRes.body.user.assigned_customers_only, true);
  assert.equal(unlinkedRes.body.user.limited_visibility, true);
  assert.equal(unlinkedRes.body.user.mask_phone, true);

  const unlinkedCookie = await authed(handle, 'unlinkedcol', 'collector-secret-1');
  assert.equal((await call(handle, ctx('/api/customers', { cookie: unlinkedCookie }))).body.length, 0);
  assert.equal((await call(handle, ctx('/api/outstanding', { cookie: unlinkedCookie }))).body.rows.length, 0);

  // Create scoped cashier A linked to empA
  const userARes = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'ali_collector',
      password: 'collector-secret-1',
      role: 'cashier',
      display_name: 'Ali Collector',
      employee_id: empA.body.id,
      permissions: scopedPerms(),
      assigned_customers_only: true,
      limited_visibility: true,
      mask_phone: true,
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

  // 3b) Admin invoice on assigned customer IS visible to Ali (read-only); other/unassigned stays hidden
  await openDay(handle, admin, '2026-12-06');
  const adminBillA = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-06', customer_id: custA1.id, entry_type: 'Invoice', charge_kind: 'Monthly Billing', bill_amount: 1500, payment_amount: 0, payment_method: 'Cash' },
  }));
  const adminBillB = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: '2026-12-06', customer_id: custB1.id, entry_type: 'Invoice', charge_kind: 'Monthly Billing', bill_amount: 2500, payment_amount: 0, payment_method: 'Cash' },
  }));
  assert.equal(adminBillA.status, 201);
  assert.equal(adminBillB.status, 201);
  assert.equal((await call(handle, ctx(`/api/ledger/${adminBillA.body.id}`, { cookie: aliCookie }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/ledger/${adminBillA.body.id}`, { method: 'PATCH', cookie: aliCookie, body: { version: 1, bill_amount: 100 } }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/ledger/${adminBillB.body.id}`, { cookie: aliCookie }))).status, 403);
  const custA1BillsBefore = aliOut.body.rows.find((r) => r.customer_id === custA1.id).bills;
  const aliOutAfterBill = await call(handle, ctx('/api/outstanding', { cookie: aliCookie }));
  assert.equal(aliOutAfterBill.body.rows.find((r) => r.customer_id === custA1.id).bills, custA1BillsBefore + 1500);
  assert.equal(aliOutAfterBill.body.rows.some((r) => r.customer_id === custB1.id), false);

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
  assert.equal(allowedPay.body.approval_status, 'pending');
  assert.equal((await review(handle, admin, 'ledger', allowedPay.body.id, 1)).status, 200);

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
  const allRanks = ['admin', 'accountant', 'cashier', 'collector', 'viewer'];
  const admin = await authed(handle, 'admin');
  const createRo = await call(handle, ctx('/api/users', { cookie: admin, method: 'POST',
    body: { username: 'readonly', role: 'custom', password: 'readonly-test-123', permissions: readOnlyPerms() } }));
  assert.equal(createRo.status, 201);
  const date = '2028-02-29';
  // Synthetic rows include retired financial_role values to ensure historical isolation persists.
  for (const role of allRanks) {
    for (const table of ['income', 'expenses']) {
      const data = table === 'income' ? { service_amount: '10.12', other_amount: '0.18' } : { amount: '11.05' };
      await db.from(table).insertIfAbsent({
        id: uuid(), created_by: uuid(), financial_role: role, date, payment_method: 'Cash', ...data,
      }, { onConflict: 'id' }).select('id');
    }
  }
  const ids = db.dump('expenses').filter((r) => r.date === date).map((r) => r.id);
  const adminGet = (path) => call(handle, ctx('/api/' + path, { cookie: admin }));
  const adminNov = (await adminGet('dashboard?month=2026-11')).body;
  const adminOut = (await adminGet('outstanding')).body;
  const adminLed = (await adminGet('ledger')).body;

  for (const [label, cookie, minRank] of [
    ['admin', admin, 0],
    ['cashier', await authed(handle, 'cashier'), 2],
  ]) {
    const get = (path) => call(handle, ctx('/api/' + path, { cookie }));
    const dash = await get('dashboard?month=2028-02');
    assert.equal(dash.status, 200, label);
    assert.equal(dash.body.daily.length, 29);
    const count = allRanks.length - minRank;
    const income = count * 1030 / 100;
    const expenses = count * 1105 / 100;
    assert.deepEqual(dash.body.daily[28], { date, income, expenses, net: Math.round((income - expenses) * 100) / 100 });
    assert.equal(dash.body.operating_expenses, expenses);
    assert.equal(dash.body.received_mtd, income);
    const list = await get('expenses?from=' + date + '&to=' + date);
    assert.deepEqual(list.body.map((r) => r.id).sort(), ids.slice(minRank).sort());
    for (const [i, id] of ids.entries()) assert.equal((await get('expenses/' + id)).status, i < minRank ? 403 : 200);
    if (label === 'cashier') {
      const november = await get('dashboard?month=2026-11');
      assert.equal(november.body.pending_total, adminNov.pending_total, 'cashier pending_total');
      assert.equal(november.body.billed_mtd, adminNov.billed_mtd, 'cashier billed_mtd');
      assert.equal(november.body.received_mtd, 0, 'cashier received_mtd');
      assert.equal(november.body.operating_expenses, 0, 'cashier operating_expenses');
      assert.equal((await get('outstanding')).body.summary.total_billed, adminOut.summary.total_billed);
      assert.equal((await get('customers')).body.length, 9);
      assert.equal((await get('ledger')).body.length, adminLed.length, 'cashier sees shared ledger');
      assert.equal((await call(handle, ctx('/api/ledger/' + adminLed[0].id, {
        cookie, method: 'PATCH', body: { version: 1, notes: 'tamper' },
      }))).status, 403, 'cashier cannot edit admin ledger row');
    }
  }

  // Custom read-only user sees no financial rows from any standard/legacy role and no shared ledger.
  const roCookie = await authed(handle, 'readonly', 'readonly-test-123');
  const roGet = (path) => call(handle, ctx('/api/' + path, { cookie: roCookie }));
  assert.deepEqual((await roGet('expenses?from=' + date + '&to=' + date)).body, []);
  for (const id of ids) assert.equal((await roGet('expenses/' + id)).status, 403);
  assert.equal((await roGet('employees')).body[0].monthly_salary, null);
  assert.equal((await roGet('salary-liabilities')).body.total, 0);
  assert.deepEqual((await roGet('reconciliation?from=2026-11-01&to=2026-11-30')).body.rows, []);
  assert.equal((await roGet('pnl?from=2026-11-01&to=2026-11-30&basis=cash')).body.totals.profit, 0);
  assert.equal((await roGet('pnl?from=2026-11-01&to=2026-11-30&basis=billed')).body.totals.profit, 0);
  for (const key of ['ledger', 'salaries', 'daily_salary_accrual', 'stock', 'daily_reconciliation']) {
    assert.deepEqual((await roGet(key)).body, [], 'readonly ' + key);
  }
  assert.deepEqual((await roGet('cashbook')).body.rows, []);
});

test('dashboard: a pending refresh wakes on writes, edits and voids update daily net and exclude other months', { timeout: 9000 }, async () => {
  const { handle } = await fixture();
  const cookie = await authed(handle, 'cashier');
  const admin = await authed(handle, 'admin');
  await openDay(handle, cookie, '2027-01-01');
  await openDay(handle, admin, '2027-01-01');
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
  const mgrRes = await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST',
    body: { username: 'mgr', role: 'admin', password: 'mgr-test-password1', display_name: 'Co-Admin' },
  }));
  assert.equal(mgrRes.status, 201);
  const mgr = await authed(handle, 'mgr', 'mgr-test-password1');
  const cashier = await authed(handle, 'cashier');
  const target = db.dump('users').find((u) => u.username === 'mgr');
  await openDay(handle, mgr, '2027-01-02');
  await openDay(handle, cashier, '2027-01-02');
  const key = uuid();
  const body = { date: '2027-01-02', amount: 800, description: 'Private expense', payment_method: 'Cash' };
  const create = (cookie) => call(handle, ctx('/api/expenses', {
    method: 'POST', cookie, headers: { 'idempotency-key': key }, body,
  }));
  assert.equal((await create(mgr)).status, 201);
  const dash = await call(handle, ctx('/api/dashboard', { cookie: mgr }));
  const pending = call(handle, ctx('/api/dashboard?since=' + dash.body.revision, { cookie: mgr }));
  await new Promise((resolve) => setImmediate(resolve));
  const changed = await call(handle, ctx('/api/users/' + target.id, {
    cookie: admin, method: 'PATCH',
    body: { version: target.version, role: 'cashier', permissions: { ...permissionsFor('cashier'), dashboard: [] } },
  }));
  assert.equal(changed.status, 200);
  assert.equal((await pending).status, 403);
  assert.equal((await create(cashier)).status, 409);
  for (const cookie of [cashier, mgr]) {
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
  await openDay(handle, peer, '2028-03-01');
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
  await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST',
    body: { username: 'aud_cashier', role: 'cashier', password: 'aud-cashier-1234', permissions: { ...permissionsFor('cashier'), audit: ['view'] } },
  }));
  const audCashier = await authed(handle, 'aud_cashier', 'aud-cashier-1234');
  const cashier = await authed(handle, 'cashier');
  const id = uuid();
  await openDay(handle, cashier, '2027-02-01');
  await openDay(handle, admin, '2027-02-01');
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
  const scoped = (await audit(audCashier)).body;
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
    cookie, method: 'POST', body: { username: 'audited', role: 'custom', password: 'no-log-credential-01' },
  }));
  const path = '/api/users/' + newUser.body.user.id;
  assert.equal((await call(handle, ctx(path, { cookie, method: 'PATCH',
    body: { version: 1, password: 'no-log-credential-02', role: 'cashier' } }))).status, 200);
  assert.equal((await call(handle, ctx(path, { cookie, method: 'DELETE' }))).status, 200);
  const audit = (await call(handle, ctx('/api/audit?q=audited', { cookie }))).body;
  assert.deepEqual(audit.rows.map((e) => e.action), ['deactivated', 'updated', 'created']);
  assert.deepEqual(audit.rows[1].changes.role, { before: 'custom', after: 'cashier' });
  assert.equal(audit.rows[1].changes.password_reset.after, true);
  const id = uuid();
  await openDay(handle, cookie, '2027-02-01');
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
    const d = body.date || body.payment_date;
    if (d && resource !== 'daily_salary_accrual') await openDay(handle, cookie, d);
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
  await openDay(handle, cookie, date);
  assert.equal((await call(handle, ctx('/api/ledger/' + invoice.id, { cookie, method: 'DELETE' }))).status, 200);
  assert.equal((await get(range + '&basis=cash')).body.totals.profit, -230.8);
  assert.equal((await get(range)).body.totals.profit, -289.95);
  assert.ok(db.dump('audit_events').some((e) => e.record_id === synced.id && e.action === 'voided'));
});

test('approval: status is server-owned, ledger posting is atomic and counted once for the cashier', async () => {
  const { db, handle, control } = await fixture();
  const admin = await authed(handle, 'admin');
  await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST',
    body: { username: 'admin2', role: 'admin', password: 'admin2-test-pass1', display_name: 'Co-Admin' },
  }));
  const admin2 = await authed(handle, 'admin2', 'admin2-test-pass1');
  const cashier = await authed(handle, 'cashier');
  const customer_id = db.dump('customers')[0].id;
  await openDay(handle, cashier, '2030-01-10');
  await openDay(handle, admin, '2030-01-10');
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
  await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST',
    body: { username: 'ro_app', role: 'custom', password: 'ro-app-password-1', permissions: readOnlyPerms() },
  }));
  const readonly = await authed(handle, 'ro_app', 'ro-app-password-1');
  for (const cookie of [cashier, readonly]) assert.equal((await review(handle, cookie, 'ledger', id, 1)).status, 403);
  assert.equal((await call(handle, ctx('/api/cashier-reviews', { cookie: readonly }))).status, 403);
  const queue = (cookie) => call(handle, ctx('/api/cashier-reviews', { cookie }));
  for (const cookie of [admin, admin2]) assert.deepEqual((await queue(cookie)).body.map((s) => s.row.id), [id]);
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
  const approval = await review(handle, admin2, 'ledger', id, 3);
  assert.equal(approval.status, 200);
  assert.equal(approval.body.reviewed_by, db.dump('users').find((u) => u.username === 'admin2').id);
  assert.equal(db.dump('audit_events').find((e) => e.record_id === id && e.action === 'approved').actor_role, 'admin');
  for (const cookie of [admin, admin2]) assert.deepEqual((await queue(cookie)).body, []);
  assert.equal((await review(handle, admin, 'ledger', id, 3)).status, 409);
  assert.equal(linked().length, 1);
  assert.equal(linked()[0].created_by, create.body.created_by);
  assert.equal(linked()[0].financial_role, 'cashier');
  assert.equal((await report()).cashier_days[0].income, 500);
  assert.equal((await report()).received_mtd, 500);
  assert.equal((await call(handle, ctx('/api/ledger/' + id, { cookie: admin, method: 'DELETE' }))).status, 200);
  assert.equal((await report()).received_mtd, 0);
});

test('cashier registers: date key is per cashier, posted totals stay isolated and only admins can configure types', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  await call(handle, ctx('/api/users', { cookie: admin, method: 'POST', body: {
    username: 'cust_reg', role: 'custom', password: 'cust-reg-pass-12', permissions: { ...permissionsFor('cashier') } } }));
  const customReg = await authed(handle, 'cust_reg', 'cust-reg-pass-12');
  const cashier = await authed(handle, 'cashier');
  await call(handle, ctx('/api/users', { cookie: admin, method: 'POST', body: {
    username: 'peer', role: 'cashier', password: 'cashier-test-123' } }));
  const peer = await authed(handle, 'peer', 'cashier-test-123');
  const date = '2029-04-21';
  // Spoofing opening_cash is rejected 403 opening_locked for cashier
  assert.equal((await call(handle, ctx('/api/registers/open', { cookie: cashier, method: 'POST',
    body: { date, opening_cash: 100 } }))).status, 403);
  const first = await call(handle, ctx('/api/registers/open', { cookie: cashier, method: 'POST', body: { date } }));
  assert.equal(first.status, 201);
  assert.equal(first.body.session.cash_received, '0');
  assert.equal((await call(handle, ctx('/api/registers/open', { cookie: cashier, method: 'POST', body: { date } }))).status, 409);
  assert.equal((await call(handle, ctx('/api/registers/open', { cookie: peer, method: 'POST', body: { date } }))).status, 201);
  assert.equal((await call(handle, ctx('/api/registers/open', { cookie: admin, method: 'POST', body: { date } }))).status, 201);
  assert.equal((await call(handle, ctx('/api/registers/open', { cookie: customReg, method: 'POST', body: { date } }))).status, 201);
  assert.equal((await call(handle, ctx('/api/daily_reconciliation/' + first.body.session.id, { cookie: peer }))).status, 403);
  const options = (cookie) => call(handle, ctx('/api/settings/customer-options', { method: 'PUT', cookie,
    body: { income_types: ['Distributor', 'Static IP'], distributors: ['North Fiber'] } }));
  assert.equal((await options(customReg)).status, 403);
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
  assert.equal((await register(admin)).register_cash_received, 0, 'cashier cash stays out of office register until handed over');
  assert.equal((await register(customReg)).register_cash_received, 0, 'cashier cash stays out of custom register until handed over');
});

test('approval: reviewer access follows register permissions, with no self-review after promotion', async () => {
  const { db, handle } = await fixture();
  const admin = await authed(handle, 'admin');
  await call(handle, ctx('/api/users', {
    cookie: admin, method: 'POST',
    body: { username: 'admin2', role: 'admin', password: 'admin2-test-pass1' },
  }));
  const admin2 = await authed(handle, 'admin2', 'admin2-test-pass1');
  const cashier = await authed(handle, 'cashier');
  const id = uuid();
  await openDay(handle, cashier, '2031-01-01');
  const sub = await call(handle, ctx('/api/expenses', {
    cookie: cashier, method: 'POST', headers: { 'idempotency-key': id },
    body: { date: '2031-01-01', description: 'Fiber splice', amount: 200, payment_method: 'Cash' },
  }));
  assert.equal(sub.status, 201);
  const change = (username, permissions) => {
    const u = db.dump('users').find((r) => r.username === username);
    return call(handle, ctx('/api/users/' + u.id, { cookie: admin, method: 'PATCH',
      body: { version: u.version, role: 'admin', permissions, edit_own_only: false } }));
  };
  const permissions = permissionsFor('admin');
  assert.equal((await change('admin2', { ...permissions, expenses: ['view'] })).status, 200);
  assert.equal((await change('cashier', permissions)).status, 200);
  for (const cookie of [cashier, admin2]) {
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
  await openDay(handle, admin, '2026-11-15');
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

  // Breakdowns by income type & expense category match totals and sort descending
  assert.ok(Array.isArray(nov2.body.income_by_type) && nov2.body.income_by_type.length > 0);
  assert.ok(Array.isArray(nov2.body.expenses_by_category) && nov2.body.expenses_by_category.length > 0);
  assert.equal(Math.round(nov2.body.income_by_type.reduce((a, r) => a + r.total, 0) * 100) / 100, 23100);
  assert.equal(Math.round(nov2.body.expenses_by_category.reduce((a, r) => a + r.total, 0) * 100) / 100, 2000);
  for (let i = 1; i < nov2.body.income_by_type.length; i += 1) {
    assert.ok(nov2.body.income_by_type[i - 1].total >= nov2.body.income_by_type[i].total);
  }
  for (let i = 1; i < nov2.body.expenses_by_category.length; i += 1) {
    assert.ok(nov2.body.expenses_by_category[i - 1].total >= nov2.body.expenses_by_category[i].total);
  }
  const uncat = nov2.body.expenses_by_category.find((r) => r.name === 'Uncategorized');
  assert.ok(uncat && uncat.bank >= 550);

  // Today metrics in current Asia/Karachi month
  const todayDate = nov2.body.today_date;
  const todayMonth = todayDate.slice(0, 7);
  await openDay(handle, admin, todayDate);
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

  // Cashier sees empty breakdown for admin-only Nov 2026 rows
  assert.deepEqual(cashierDash.body.income_by_type, []);
  assert.deepEqual(cashierDash.body.expenses_by_category, []);

  // Custom user without expenses:view -> expense KPIs, expenses_by_category & operating_net omitted
  const noExpUser = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'incomeonly', password: 'incomeonly-pass-1', role: 'custom',
      permissions: { ...readOnlyPerms(), expenses: [], pnl: [] },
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
  assert.equal(gated.body.expenses_by_category, undefined);
  assert.ok(Array.isArray(gated.body.income_by_type));
  assert.equal(typeof gated.body.today_income, 'number');

  // Custom user without income:view -> income_by_type omitted
  assert.equal((await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'expenseonly', password: 'expenseonly-pass1', role: 'custom',
      permissions: { ...readOnlyPerms(), income: [], pnl: [] },
    },
  }))).status, 201);
  const noIncCookie = await authed(handle, 'expenseonly', 'expenseonly-pass1');
  const gatedInc = await call(handle, ctx('/api/dashboard?month=2026-11', { cookie: noIncCookie }));
  assert.equal(gatedInc.status, 200);
  assert.equal(gatedInc.body.income_by_type, undefined);
  assert.ok(Array.isArray(gatedInc.body.expenses_by_category));
});

// ---------- Req 2: Row Creator Attribution & Audit Role Filter ----------
test('attribution & audit: rows include creator/reviewer metadata without leaking secrets; audit filters by actor_role', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'aud_cashier', role: 'cashier', password: 'aud-cashier-1234', permissions: { ...permissionsFor('cashier'), audit: ['view'] } },
  }));
  const audCashier = await authed(handle, 'aud_cashier', 'aud-cashier-1234');

  const key = uuid();
  await openDay(handle, cashier, '2026-11-18');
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
  const queue = await call(handle, ctx('/api/cashier-reviews', { cookie: admin }));
  assert.equal(queue.status, 200);
  assert.equal(queue.body[0].row.created_by_name, 'Cashier / Entry');
  assert.equal(queue.body[0].row.created_by_role, 'cashier');

  // Approve by admin -> reviewed_by_name populated on review response, getOne, and list
  const approved = await review(handle, admin, 'expenses', key, 1, 'approved');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.reviewed_by_name, 'Owner / Admin');
  assert.equal(approved.body.created_by_role, 'cashier');

  const one = await call(handle, ctx(`/api/expenses/${key}`, { cookie: admin }));
  assert.equal(one.body.created_by_name, 'Cashier / Entry');
  assert.equal(one.body.reviewed_by_name, 'Owner / Admin');

  const list = await call(handle, ctx('/api/expenses?from=2026-11-18&to=2026-11-18', { cookie: admin }));
  assert.equal(list.body[0].created_by_username, 'cashier');
  assert.equal(list.body[0].reviewed_by_name, 'Owner / Admin');

  // Audit actor_role filter + validation + RBAC rank bounds
  const cashierEvents = await call(handle, ctx('/api/audit?actor_role=cashier', { cookie: admin }));
  assert.equal(cashierEvents.status, 200);
  assert.ok(cashierEvents.body.total >= 1);
  assert.ok(cashierEvents.body.rows.every((e) => e.actor_role === 'cashier'));

  const ownEvents = await call(handle, ctx('/api/audit?actor_role=cashier', { cookie: audCashier }));
  assert.equal(ownEvents.status, 200);
  assert.ok(ownEvents.body.rows.every((e) => e.actor_role === 'cashier'));

  // Cashier with audit:view asking for admin events must be bounded by RBAC rank (0 results)
  const adminByCashier = await call(handle, ctx('/api/audit?actor_role=admin', { cookie: audCashier }));
  assert.equal(adminByCashier.status, 200);
  assert.equal(adminByCashier.body.total, 0);
  assert.deepEqual(adminByCashier.body.rows, []);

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
      username: 'maskedviewer', password: 'masked-viewer-12', role: 'custom',
      permissions: readOnlyPerms(),
      mask_phone: true, limited_visibility: false, assigned_customers_only: false,
    },
  }));
  assert.equal(maskedUser.status, 201);
  const maskedCookie = await authed(handle, 'maskedviewer', 'masked-viewer-12');
  const maskedOne = await call(handle, ctx(`/api/customers/${created.body.id}`, { cookie: maskedCookie }));
  assert.equal(maskedOne.body.cnic, '*****-*****67-8');

  // Scoped custom user (limited_visibility=true, assigned_customers_only=true) gets stripped CNIC/images and 403 on image PUT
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
      username: 'col_cnic', password: 'collector-cnic-1', role: 'custom',
      employee_id: emp.body.id,
      assigned_customers_only: true, limited_visibility: true, mask_phone: true,
      permissions: { ...scopedPerms(), customers: ['view', 'edit'] },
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

// ---------- Req 4: Strict 3-Tier Custody, Double-Entry Journal, Variance, Float, Account Routing & Trial Balance ----------
test('account registers: CRUD, contra conservation (zero P&L impact), 2-tier handover & double-entry invariants', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'admin2', role: 'admin', password: 'admin2-test-pass1', display_name: 'Co-Admin' },
  }));
  const admin2 = await authed(handle, 'admin2', 'admin2-test-pass1');
  await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'custom_acct', role: 'custom', password: 'custom-acct-1234', permissions: permissionsFor('cashier') },
  }));
  const customUser = await authed(handle, 'custom_acct', 'custom-acct-1234');

  // 1. Default 2 system accounts exist; cashier/custom cannot see opening balances or create accounts; system account cannot be voided
  const acctsAdmin = await call(handle, ctx('/api/accounts', { cookie: admin }));
  assert.equal(acctsAdmin.status, 200);
  const cashSafe = acctsAdmin.body.find((a) => a.code === 'CASH-OFFICE');
  const bankMain = acctsAdmin.body.find((a) => a.code === 'BANK-MAIN');
  assert.ok(cashSafe && bankMain && cashSafe.is_system && bankMain.is_system);
  assert.equal((await call(handle, ctx(`/api/accounts/${cashSafe.id}`, { method: 'DELETE', cookie: admin }))).status, 403);

  const acctsCashier = await call(handle, ctx('/api/accounts', { cookie: cashier }));
  assert.equal(acctsCashier.body[0].opening_balance, null);
  assert.equal((await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: cashier, body: { code: 'WALLET-X', name: 'Unauthorized', account_type: 'wallet', opening_balance: 0 },
  }))).status, 403);
  assert.equal((await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: customUser, body: { code: 'WALLET-Y', name: 'Unauthorized', account_type: 'wallet', opening_balance: 0 },
  }))).status, 403);

  const wallet = await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: admin,
    body: { code: 'JAZZCASH-1', name: 'JazzCash Merchant', account_type: 'wallet', opening_balance: 5000, opening_date: '2026-11-01' },
  }));
  assert.equal(wallet.status, 201);
  assert.equal((await call(handle, ctx(`/api/accounts/${wallet.body.id}`, {
    method: 'PATCH', cookie: customUser, body: { version: 1, opening_balance: 9999 },
  }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/accounts/${wallet.body.id}`, { method: 'DELETE', cookie: customUser }))).status, 403);

  // 2. Contra transfer conservation, strict open-register gate, and zero P&L impact
  const contraDay = '2026-11-10';
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, transfer_kind: 'contra', channel: 'Cash', amount: 4000, from_account_id: cashSafe.id, to_account_id: bankMain.id },
  }))).status, 409, 'contra requires open register for admin');
  await openDay(handle, admin, contraDay);

  // Direct account_id routing into JAZZCASH-1 + mismatch guard
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, income_type: 'Monthly Bill', payment_method: 'Cash', account_id: wallet.body.id, service_amount: 500 },
  }))).status, 400, 'Cash method cannot post into wallet account');
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, income_type: 'Monthly Bill', payment_method: 'Bank Transfer', account_id: wallet.body.id, service_amount: 1200 },
  }))).status, 201);

  const pnlBefore = (await call(handle, ctx('/api/pnl?from=2026-11-01&to=2026-11-30&basis=cash', { cookie: admin }))).body.totals;
  const regBefore = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  const cashBefore = regBefore.accounts.find((a) => a.id === cashSafe.id).balance;
  const bankBefore = regBefore.accounts.find((a) => a.id === bankMain.id).balance;
  const walletBefore = regBefore.accounts.find((a) => a.id === wallet.body.id).balance;
  assert.equal(walletBefore, 6200, '5000 opening + 1200 direct income routed into JAZZCASH-1');
  const totalBefore = regBefore.consolidated_totals.grand_total_funds;

  // Same-account contra & phantom upper_handover without from_account_id rejected
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, transfer_kind: 'contra', channel: 'Cash', amount: 1000, from_account_id: cashSafe.id, to_account_id: cashSafe.id },
  }))).status, 400);
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, transfer_kind: 'upper_handover', channel: 'Cash', amount: 99999, to_account_id: bankMain.id },
  }))).status, 400, 'phantom un-sourced upper_handover blocked');
  // Over-balance contra blocked server-side
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, transfer_kind: 'contra', channel: 'Cash', amount: cashBefore + 1, from_account_id: cashSafe.id, to_account_id: bankMain.id },
  }))).status, 400);

  const contra = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: contraDay, transfer_kind: 'contra', channel: 'Cash', amount: 4000, from_account_id: cashSafe.id, to_account_id: bankMain.id, reference: 'DEP-01' },
  }));
  assert.equal(contra.status, 201);
  assert.equal(contra.body.status, 'accepted');

  const regAfterContra = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  assert.equal(regAfterContra.accounts.find((a) => a.id === cashSafe.id).balance, cashBefore - 4000);
  assert.equal(regAfterContra.accounts.find((a) => a.id === bankMain.id).balance, bankBefore + 4000);
  assert.equal(regAfterContra.consolidated_totals.grand_total_funds, totalBefore, 'total funds strictly conserved across contra');
  assert.deepEqual((await call(handle, ctx('/api/pnl?from=2026-11-01&to=2026-11-30&basis=cash', { cookie: admin }))).body.totals, pnlBefore);

  // 3. Full 2-tier chain: Admin -> Cashier (float) -> Cashier ops -> Variance -> Handover -> Admin
  const day = '2031-03-20';
  const admin2User = db.dump('users').find((u) => u.username === 'admin2');
  const cashUser = db.dump('users').find((u) => u.role === 'cashier');

  await openDay(handle, admin, day);
  await openDay(handle, cashier, day);

  // Opening a second day while first is open is blocked 409 previous_register_open
  assert.equal((await call(handle, ctx('/api/registers/open', {
    method: 'POST', cookie: cashier, body: { date: '2031-03-21' },
  }))).status, 409);

  // Admin sends 1000 opening float directly to Cashier
  const ffCash = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: day, transfer_kind: 'float_funding', channel: 'Cash', amount: 1000, from_account_id: cashSafe.id, to_user_id: cashUser.id },
  }));
  assert.equal(ffCash.status, 201);
  assert.equal(ffCash.body.status, 'pending');
  // While pending: GL 1090 Funds in Transit = 1000, grand total strictly invariant!
  const midTransit = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  assert.equal(midTransit.consolidated_totals.in_transit, 1000);
  assert.equal(midTransit.consolidated_totals.grand_total_funds, totalBefore);
  // Another custom user cannot accept Cashier's float
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: customUser, body: { id: ffCash.body.id, version: 1, decision: 'accepted' },
  }))).status, 403);
  // Cashier accepts 1000 float
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: cashier, body: { id: ffCash.body.id, version: 1, decision: 'accepted' },
  }))).status, 200);

  // Cashier receives 5000 cash (approved), pays 500 cash expense (approved) -> expected = 1000 + 5000 - 500 = 5500
  const inc = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 5000, other_amount: 0 },
  }));
  const exp = await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, description: 'Stationery', amount: 500, payment_method: 'Cash' },
  }));
  assert.equal((await review(handle, admin, 'income', inc.body.id, 1)).status, 200);
  assert.equal((await review(handle, admin2, 'expenses', exp.body.id, 1)).status, 200);

  // Cannot submit cashier_handover before closing shift
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 1000, to_account_id: cashSafe.id },
  }))).status, 409);

  // Cashier closes with Rs 50 shortage (5450 counted vs 5500 expected) using PKR denominations
  const cStatus = (await call(handle, ctx(`/api/registers/status?date=${day}`, { cookie: cashier }))).body;
  assert.equal(cStatus.current_session.expected_cash, 5500);
  // Missing variance reason -> 400
  assert.equal((await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier,
    body: { date: day, version: cStatus.current_session.version, actual_closing_cash: 5450, actual_closing_bank: 0 },
  }))).status, 400);
  // Valid close with atomic 4450 handover directly to Office safe (addressed to admin2) -> retained float = 1000
  const cClose = await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier,
    body: {
      date: day, version: cStatus.current_session.version,
      actual_closing_cash: 5450, actual_closing_bank: 0,
      variance_reason: 'Missing Rs 50 note',
      denominations: { '5000': 1, '100': 4, '50': 1 },
      handover_cash: 4450, handover_cash_to_account_id: cashSafe.id, handover_cash_to_user_id: admin2User.id, handover_reference: 'BAG-1',
    },
  }));
  assert.equal(cClose.status, 200);
  assert.equal(cClose.body.computed.cash_difference, -50);
  assert.equal(cClose.body.computed.retained_cash, 1000);
  assert.ok(cClose.body.variance_entry, 'Cash Short & Over variance journal entry posted');

  // Posting on closed shift is blocked 409; raw PATCH blocked 403; cashier reopen blocked 403; over-handover blocked 400
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 10 },
  }))).status, 409);
  assert.equal((await call(handle, ctx(`/api/daily_reconciliation/${cClose.body.session.id}`, {
    method: 'PATCH', cookie: cashier, body: { version: cClose.body.session.version, actual_closing_cash: 9999 },
  }))).status, 403);
  assert.equal((await call(handle, ctx('/api/registers/reopen', {
    method: 'POST', cookie: cashier, body: { id: cClose.body.session.id, version: cClose.body.session.version, reason: 'Try' },
  }))).status, 403);
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 1001, to_account_id: cashSafe.id },
  }))).status, 400, 'server rejects handover exceeding retained balance');

  // Reject -> edit -> resubmit -> wrong recipient blocked -> right recipient (admin2) accepts
  const hoId = cClose.body.transfers[0].id;
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: hoId, version: 1, decision: 'accepted' },
  }))).status, 403, 'wrong recipient cannot accept handover');
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin2, body: { id: hoId, version: 1, decision: 'rejected', note: 'Recount' },
  }))).status, 200);
  // Resubmit 4450
  assert.equal((await call(handle, ctx(`/api/register_transfers/${hoId}`, {
    method: 'PATCH', cookie: cashier, body: { version: 2, amount: 4450 },
  }))).status, 200);
  // admin2 accepts 4450
  const acc = await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin2, body: { id: hoId, version: 3, decision: 'accepted', note: 'Verified' },
  }));
  assert.equal(acc.status, 200);
  // Duplicate accept 409; locked edit/void 403
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin2, body: { id: hoId, version: 4, decision: 'accepted' },
  }))).status, 409);
  assert.equal((await call(handle, ctx(`/api/register_transfers/${hoId}`, {
    method: 'PATCH', cookie: cashier, body: { version: 4, amount: 100 },
  }))).status, 403);

  // Admin pays 450 cash expense -> strict conservation: totalBefore + 5000 - 500 - 50 (short) - 450 = totalBefore + 4000
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: day, description: 'Office tea', amount: 450, payment_method: 'Cash' },
  }))).status, 201);
  const regFinal = (await call(handle, ctx('/api/account-registers', { cookie: admin }))).body;
  assert.equal(regFinal.consolidated_totals.grand_total_funds, totalBefore + 4000);
  assert.equal(regFinal.consolidated_totals.in_transit, 0);
  assert.equal(regFinal.consolidated_totals.cashiers_cash, 1000);
  assert.equal(regFinal.accounts.find((a) => a.id === cashSafe.id).balance, cashBefore - 4000 - 1000 + 4450 - 450);

  // Cross-month carry-forward (2031-03-20 -> 2031-04-01)
  const cNext = await openDay(handle, cashier, '2031-04-01');
  assert.equal(cNext.opening_cash, 1000, 'cashier retained float carried across month boundary');

  // Close admin 2031-03-20, then test overnight handover (cashier sends 200 dated 2031-03-20, admin accepts on 2031-03-21)
  const admSt = (await call(handle, ctx(`/api/registers/status?date=${day}`, { cookie: admin }))).body;
  assert.equal((await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: admin,
    body: { date: day, version: admSt.current_session.version, actual_closing_cash: admSt.current_session.expected_cash, actual_closing_bank: admSt.current_session.expected_bank },
  }))).status, 200);
  const nightHo = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: day, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 200, to_account_id: cashSafe.id, reference: 'NIGHT-1' },
  }));
  assert.equal(nightHo.status, 201);
  // Accepting into closed 2031-03-20 is rejected 409
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: nightHo.body.id, version: 1, decision: 'accepted', settlement_date: day },
  }))).status, 409);
  await openDay(handle, admin, '2031-03-21');
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: nightHo.body.id, version: 1, decision: 'accepted', settlement_date: '2031-03-21' },
  }))).status, 200);

  // Manual journal entry: unbalanced rejected 400; balanced posted & reversed; Trial Balance matches
  assert.equal((await call(handle, ctx('/api/journal', {
    method: 'POST', cookie: admin,
    body: { date: '2031-03-21', description: 'Bad', lines: [{ gl_code: '1500', debit: 100, credit: 0 }, { gl_code: '3100', debit: 0, credit: 90 }] },
  }))).status, 400);
  const jeOk = await call(handle, ctx('/api/journal', {
    method: 'POST', cookie: admin,
    body: { date: '2031-03-21', description: 'Router purchase by owner capital', lines: [{ gl_code: '1500', debit: 3000, credit: 0 }, { gl_code: '3100', debit: 0, credit: 3000 }] },
  }));
  assert.equal(jeOk.status, 201);
  assert.equal((await call(handle, ctx(`/api/journal/${jeOk.body.id}/reverse`, {
    method: 'POST', cookie: admin, body: { reason: 'Duplicate entry', date: '2031-03-21' },
  }))).status, 200);

  const tbAdmin = (await call(handle, ctx('/api/trial-balance?as_of=2031-04-30', { cookie: admin }))).body;
  assert.equal(tbAdmin.totals.is_balanced, true, 'admin trial balance balanced');
  assert.equal(tbAdmin.totals.net_debit, tbAdmin.totals.net_credit);
  assert.equal(tbAdmin.rows.find((r) => r.gl_code === '5200').net_debit, 50, 'Cash Short & Over (Loss) = 50');
  assert.equal((await call(handle, ctx('/api/trial-balance?as_of=2031-04-30', { cookie: cashier }))).status, 403);

  // Cashier cashbook: can read own drawer ledger, forbidden from CASH-OFFICE
  const cbCashier = await call(handle, ctx('/api/cashbook?from=2031-03-01&to=2031-03-31', { cookie: cashier }));
  assert.equal(cbCashier.status, 200);
  assert.ok(cbCashier.body.rows.length >= 4);
  assert.equal((await call(handle, ctx('/api/cashbook?gl_code=CASH-OFFICE', { cookie: cashier }))).status, 403);

  // Supervisor reopen reverses variance JE
  assert.equal((await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier, body: { date: '2031-04-01', version: cNext.version, actual_closing_cash: 1000, actual_closing_bank: 0 },
  }))).status, 200);
  assert.equal((await call(handle, ctx('/api/registers/reopen', {
    method: 'POST', cookie: admin, body: { id: cClose.body.session.id, version: cClose.body.session.version, reason: 'Recount found note' },
  }))).status, 200);
  const tbAfterReopen = (await call(handle, ctx('/api/trial-balance?as_of=2031-04-30', { cookie: admin }))).body;
  assert.equal(tbAfterReopen.totals.is_balanced, true);
  assert.equal(tbAfterReopen.rows.find((r) => r.gl_code === '5200').net_debit, 0, 'variance reversed on reopen');
});

test('recharge: atomic 4-mode billing (bill_pending, bill_and_paid, payment_only, date_only) & shared pending visibility', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'rch_ro', role: 'custom', password: 'rch-ro-pass-1234', permissions: readOnlyPerms() },
  }));
  const readonly = await authed(handle, 'rch_ro', 'rch-ro-pass-1234');

  const emp = (await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin, body: { code: 'R-EMP', name: 'Field Rep', monthly_salary: 20000 },
  }))).body;
  const scopedUser = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'rch_scoped', role: 'cashier', password: 'collector-test-123', employee_id: emp.id,
      assigned_customers_only: true, limited_visibility: true, mask_phone: true,
    },
  }));
  assert.equal(scopedUser.status, 201);
  const scopedCashier = await authed(handle, 'rch_scoped', 'collector-test-123');
  const otherScoped = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'rch_other', role: 'cashier', password: 'collector-test-123', assigned_customers_only: true },
  }));
  assert.equal(otherScoped.status, 201);
  const unassignedCashier = await authed(handle, 'rch_other', 'collector-test-123');

  const cust = (await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: { code: 'RCH-01', name: 'Usama Client', agreed_bill_amount: 3000, agreed_billing_date: '2032-05-01', assigned_employee_id: emp.id },
  }))).body;
  const d = '2032-05-01';

  // 1) Register closed: bill_pending fails 409 and MUST NOT mutate customer.recharge_date or version
  const blocked = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { version: cust.version, recharge_date: d, recharge_status: 'On Time', recharge_days: 0, billing_mode: 'bill_pending', bill_amount: 3000 },
  }));
  assert.equal(blocked.status, 409);
  const custAfterBlocked = (await call(handle, ctx(`/api/customers/${cust.id}`, { cookie: admin }))).body;
  assert.equal(custAfterBlocked.version, cust.version);
  assert.equal(custAfterBlocked.recharge_date, null);

  // 2) date_only succeeds even with closed register, creates 0 ledger entries
  const dateOnly = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin,
    body: { version: cust.version, recharge_date: '2032-04-01', recharge_status: 'On Time', recharge_days: 0, billing_mode: 'date_only' },
  }));
  assert.equal(dateOnly.status, 200);
  assert.equal(dateOnly.body.ledger_entries.length, 0);
  assert.equal(dateOnly.body.customer.recharge_date, '2032-04-01');
  let ver = dateOnly.body.customer.version;

  // 3) Open Admin register -> bill_pending (Rs 3000) + advance_cycle
  await openDay(handle, admin, d);
  const incomeBefore = db.dump('income').length;
  const r1 = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { version: ver, recharge_date: d, recharge_status: 'On Time', recharge_days: 0, advance_cycle: true, billing_mode: 'bill_pending', bill_amount: 3000, invoice_ref: 'INV-R1' },
  }));
  assert.equal(r1.status, 200);
  assert.equal(r1.body.ledger_entries.length, 1);
  assert.equal(r1.body.ledger_entries[0].entry_type, 'Invoice');
  assert.equal(r1.body.customer.agreed_billing_date, '2032-06-01');
  assert.equal(db.dump('income').length, incomeBefore, 'bill_pending must not post income');
  ver = r1.body.customer.version;

  // Shared pending visibility: cashier & assigned scoped cashier see Rs 3000 pending; unassigned & custom readonly see 0
  const outOf = async (c) => (await call(handle, ctx('/api/outstanding', { cookie: c }))).body.rows.find((r) => r.customer_id === cust.id);
  assert.equal((await outOf(admin)).outstanding, 3000);
  assert.equal((await outOf(cashier)).outstanding, 3000);
  assert.equal((await outOf(scopedCashier)).outstanding, 3000);
  assert.equal(await outOf(unassignedCashier), undefined);
  assert.equal((await outOf(readonly)).outstanding, 0);
  // Cashier cannot edit admin's invoice
  assert.equal((await call(handle, ctx(`/api/ledger/${r1.body.ledger_entries[0].id}`, {
    method: 'PATCH', cookie: cashier, body: { version: 1, bill_amount: 10 },
  }))).status, 403);
  assert.equal((await call(handle, ctx('/api/pnl?from=2032-05-01&to=2032-05-31&basis=billed', { cookie: readonly }))).body.totals.profit, 0);

  // 4) bill_and_paid (partial: bill 2000, paid 800 -> +1200 pending = 4200; income stays hidden from cashier)
  const r2 = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { version: ver, recharge_date: d, recharge_status: 'Advance', recharge_days: 2, billing_mode: 'bill_and_paid', bill_amount: 2000, payment_amount: 800, payment_method: 'Cash', received_by: 'Owner' },
  }));
  assert.equal(r2.status, 200);
  assert.equal(r2.body.ledger_entries.length, 2);
  assert.equal((await outOf(admin)).outstanding, 4200);
  assert.equal((await outOf(cashier)).outstanding, 4200);
  assert.equal((await outOf(scopedCashier)).outstanding, 4200);
  assert.equal((await call(handle, ctx('/api/income?from=2032-05-01&to=2032-05-31', { cookie: cashier }))).body.length, 0, 'admin payment income stays hidden from cashier');
  ver = r2.body.customer.version;

  // 5) payment_only (500 -> pending drops to 3700 for everyone)
  const r3 = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { version: ver, recharge_date: d, recharge_status: 'Late', recharge_days: 1, billing_mode: 'payment_only', payment_amount: 500, payment_method: 'Cash', received_by: 'Owner' },
  }));
  assert.equal(r3.status, 200);
  assert.equal(r3.body.ledger_entries.length, 1);
  assert.equal((await outOf(cashier)).outstanding, 3700);
  assert.equal((await outOf(scopedCashier)).outstanding, 3700);

  // Stale version conflict rejected
  const stale = await call(handle, ctx(`/api/customers/${cust.id}/recharge`, {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { version: ver, recharge_date: d, recharge_status: 'On Time', recharge_days: 0, billing_mode: 'date_only' },
  }));
  assert.equal(stale.status, 409);

  // Trial balance remains balanced (Dr = Cr)
  const tb = (await call(handle, ctx('/api/trial-balance?as_of=2032-05-31', { cookie: admin }))).body;
  assert.equal(tb.totals.is_balanced, true);
});

test('income: selecting a customer syncs a Payment to customer_ledger, approval, idempotency, RBAC and void', async () => {
  const { handle, db, control } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const cashierUser = db.dump('users').find((u) => u.username === 'cashier');
  const d = '2032-06-10';
  // Editing notes on a legacy/seeded unlinked income row that already had customer_id does NOT duplicate a ledger payment
  const legacyAlpha = db.dump('income').find((r) => r.customer_name === 'Alpha Traders' && !r.ledger_entry_id && !r.voided);
  assert.ok(legacyAlpha, 'seeded unlinked Alpha Traders income exists');
  const alphaId = legacyAlpha.customer_id;
  const alphaLedBefore = db.dump('customer_ledger').filter((r) => r.customer_id === alphaId && !r.voided).length;
  await openDay(handle, admin, legacyAlpha.date);
  const legacyEdit = await call(handle, ctx(`/api/income/${legacyAlpha.id}`, {
    method: 'PATCH', cookie: admin, body: { version: legacyAlpha.version, notes: 'Note typo fix' },
  }));
  assert.equal(legacyEdit.status, 200);
  assert.equal(legacyEdit.body.ledger_entry_id, null);
  assert.equal(db.dump('customer_ledger').filter((r) => r.customer_id === alphaId && !r.voided).length, alphaLedBefore);

  await openDay(handle, admin, d);
  await openDay(handle, cashier, d);

  const cust = (await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin,
    body: { code: 'INC-C1', name: 'Income Sync Client', agreed_bill_amount: 3000, agreed_billing_date: '2032-06-15' },
  }))).body;
  const outOf = async (cookie) => (await call(handle, ctx('/api/outstanding', { cookie }))).body.rows.find((r) => r.customer_id === cust.id);

  // Create Rs 3,000 invoice first
  const inv = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: d, customer_id: cust.id, entry_type: 'Invoice', charge_kind: 'Monthly Billing', bill_amount: 3000, payment_amount: 0, payment_method: 'Cash' },
  }));
  assert.equal(inv.status, 201);
  assert.equal((await outOf(admin)).outstanding, 3000);

  // Unknown customer_id rejected 400 with field: customer_id
  const badCust = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: d, income_type: 'Monthly Bill', customer_id: uuid(), service_amount: 500, payment_method: 'Cash' },
  }));
  assert.equal(badCust.status, 400);
  assert.equal(badCust.body.field, 'customer_id');

  // Custom user with income:create but without ledger:create can post unlinked income, blocked 403 when linking customer
  const noLedRes = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: {
      username: 'inc_noled', password: 'income-noled-123', role: 'custom',
      permissions: { ...readOnlyPerms(), income: ['view', 'create'], ledger: ['view'], reconciliation: ['view', 'create', 'edit'] },
    },
  }));
  assert.equal(noLedRes.status, 201);
  const noLedCookie = await authed(handle, 'inc_noled', 'income-noled-123');
  await openDay(handle, noLedCookie, d);
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: noLedCookie, headers: { 'idempotency-key': uuid() },
    body: { date: d, income_type: 'Other', service_amount: 50, payment_method: 'Cash', customer_name: 'Walk-in' },
  }))).status, 201);
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: noLedCookie, headers: { 'idempotency-key': uuid() },
    body: { date: d, income_type: 'Monthly Bill', customer_id: cust.id, service_amount: 50, payment_method: 'Cash' },
  }))).status, 403);

  // Admin posts income with customer_id (blank customer_name auto-filled); idempotent replay returns 200 without duplicating ledger row
  const incKey = uuid();
  const incBody = {
    date: d, income_type: 'Monthly Bill', customer_id: cust.id,
    service_amount: 1000, other_amount: 200, payment_method: 'Cash', receipt_ref: 'RCP-SYNC-1', notes: 'Paid at counter',
  };
  const inc1 = await call(handle, ctx('/api/income', { method: 'POST', cookie: admin, headers: { 'idempotency-key': incKey }, body: incBody }));
  assert.equal(inc1.status, 201);
  assert.equal(inc1.body.version, 1);
  assert.equal(inc1.body.customer_name, 'Income Sync Client');
  assert.ok(inc1.body.ledger_entry_id, 'income.ledger_entry_id must be linked');

  const replay = await call(handle, ctx('/api/income', { method: 'POST', cookie: admin, headers: { 'idempotency-key': incKey }, body: incBody }));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.ledger_entry_id, inc1.body.ledger_entry_id);

  const ledgerPayments = db.dump('customer_ledger').filter((r) => r.customer_id === cust.id && r.entry_type === 'Payment' && !r.voided);
  assert.equal(ledgerPayments.length, 1);
  assert.equal(ledgerPayments[0].id, inc1.body.ledger_entry_id);
  assert.equal(ledgerPayments[0].payment_amount, '1200');
  assert.equal(ledgerPayments[0].bill_amount, '0');
  assert.equal(ledgerPayments[0].charge_kind, 'Monthly Billing');
  assert.equal(ledgerPayments[0].invoice_ref, 'RCP-SYNC-1');
  assert.equal(ledgerPayments[0].notes, 'Income: Paid at counter');

  // Outstanding drops 3000 -> 1800 for admin & cashier while admin's income row remains hidden from cashier
  assert.equal((await outOf(admin)).outstanding, 1800);
  assert.equal((await outOf(cashier)).outstanding, 1800);
  assert.equal((await call(handle, ctx(`/api/income?from=${d}&to=${d}`, { cookie: cashier }))).body.length, 0);

  // Journal credits GL 1200 (Accounts Receivable), not 4010/4020, and P&L does not double-count billed revenue
  const incJe = (await call(handle, ctx(`/api/journal?from=${d}&to=${d}&source_type=income`, { cookie: admin }))).body.rows.find((e) => e.source_id === inc1.body.id);
  assert.ok(incJe, 'income journal entry exists');
  assert.ok(incJe.lines.some((l) => l.gl_code === '1200' && l.credit === 1200), 'credits 1200 AR');
  assert.equal(incJe.lines.some((l) => l.gl_code === '4010' || l.gl_code === '4020'), false);
  const pnlBilled = (await call(handle, ctx(`/api/pnl?from=${d}&to=${d}&basis=billed`, { cookie: admin }))).body.totals;
  assert.equal(pnlBilled.billed, 3000);
  assert.equal(pnlBilled.other, 0);
  const pnlCash = (await call(handle, ctx(`/api/pnl?from=${d}&to=${d}&basis=cash`, { cookie: admin }))).body.totals;
  assert.equal(pnlCash.billed, 1050); // 1000 + 50 from walk-in
  assert.equal(pnlCash.other, 200);

  // Direct PATCH/DELETE on linked income is rejected 403 (must edit/void from ledger)
  assert.equal((await call(handle, ctx(`/api/income/${inc1.body.id}`, { method: 'PATCH', cookie: admin, body: { version: 1, service_amount: 900 } }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/income/${inc1.body.id}`, { method: 'DELETE', cookie: admin }))).status, 403);

  // Cashier submits customer-linked income -> pending only, 1 review item, no ledger row until approved
  const cKey = uuid();
  const cInc = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': cKey },
    body: { date: d, income_type: 'Recharge', customer_id: cust.id, service_amount: 800, payment_method: 'Cash' },
  }));
  assert.equal(cInc.status, 201);
  assert.equal(cInc.body.approval_status, 'pending');
  assert.equal(cInc.body.ledger_entry_id, null);
  assert.equal((await outOf(admin)).outstanding, 1800);
  const q = (await call(handle, ctx('/api/cashier-reviews', { cookie: admin }))).body;
  assert.equal(q.filter((item) => item.subscriber === 'Income Sync Client').length, 1);

  // Cashier edits pending amount to 500 before approval
  const cEdit = await call(handle, ctx(`/api/income/${cKey}`, {
    method: 'PATCH', cookie: cashier, body: { version: 1, service_amount: 500 },
  }));
  assert.equal(cEdit.status, 200);
  assert.equal(cEdit.body.ledger_entry_id, null);

  // Atomic rollback if customer_ledger insert fails during approval
  control.rejectTable = 'customer_ledger';
  assert.equal((await review(handle, admin, 'income', cKey, 2)).status, 503);
  control.rejectTable = null;
  assert.equal(db.dump('income').find((r) => r.id === cKey).approval_status, 'pending');
  assert.equal(db.dump('income').find((r) => r.id === cKey).ledger_entry_id, null);

  // Admin approves -> linked ledger Payment (500) created for cashier, outstanding drops to 1300
  const approved = await review(handle, admin, 'income', cKey, 2);
  assert.equal(approved.status, 200);
  assert.ok(approved.body.ledger_entry_id);
  const cLed = db.dump('customer_ledger').find((r) => r.id === approved.body.ledger_entry_id);
  assert.equal(cLed.payment_amount, '500');
  assert.equal(cLed.charge_kind, 'Recharge');
  assert.equal(cLed.created_by, cashierUser.id);
  assert.equal(cLed.financial_role, 'cashier');
  assert.equal(cLed.approval_status, 'approved');
  assert.equal((await outOf(admin)).outstanding, 1300);

  // Voiding the linked ledger row voids the income row too and restores outstanding to 1800
  assert.equal((await call(handle, ctx(`/api/ledger/${cLed.id}`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal(db.dump('income').find((r) => r.id === cKey).voided, true);
  assert.equal((await outOf(admin)).outstanding, 1800);

  // Editing an unlinked manual income (customer_id: null) to link a customer syncs to ledger & reclassifies JE to 1200 AR
  const manualKey = uuid();
  const manual = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': manualKey },
    body: { date: d, income_type: 'Other', service_amount: 0, other_amount: 300, payment_method: 'Cash' },
  }));
  assert.equal(manual.status, 201);
  assert.equal(manual.body.ledger_entry_id, null);
  const linkedEdit = await call(handle, ctx(`/api/income/${manualKey}`, {
    method: 'PATCH', cookie: admin, body: { version: 1, customer_id: cust.id },
  }));
  assert.equal(linkedEdit.status, 200);
  assert.ok(linkedEdit.body.ledger_entry_id);
  assert.equal((await outOf(admin)).outstanding, 1500);
  const activeManualJe = (await call(handle, ctx(`/api/journal?from=${d}&to=${d}&source_type=income&include_reversed=false`, { cookie: admin }))).body.rows.find((e) => e.source_id === manualKey);
  assert.ok(activeManualJe.lines.some((l) => l.gl_code === '1200' && l.credit === 300));

  // Trial balance remains strictly balanced (Dr = Cr)
  const tb = (await call(handle, ctx(`/api/trial-balance?as_of=${d}`, { cookie: admin }))).body;
  assert.equal(tb.totals.is_balanced, true);
});

test('roles: retired roles rejected on create/update/login/session/reactivation; legacy rows stay isolated; retired transfers blocked', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');

  const usersList = (await call(handle, ctx('/api/users', { cookie: admin }))).body;
  assert.deepEqual(usersList.roles, ['admin', 'cashier', 'custom']);

  // Creating users with retired roles fails 400 invalid_role
  for (const retired of ['accountant', 'collector', 'viewer']) {
    const res = await call(handle, ctx('/api/users', {
      method: 'POST', cookie: admin,
      body: { username: `bad_${retired}`, password: 'password-123456', role: retired },
    }));
    assert.equal(res.status, 400, retired);
    assert.equal(res.body.error, 'invalid_role');
  }

  // Create a cashier, log in, then simulate pre-migration legacy role & deactivation in DB
  const tmp = await call(handle, ctx('/api/users', {
    method: 'POST', cookie: admin,
    body: { username: 'legacy_acct', password: 'legacy-pass-1234', role: 'cashier' },
  }));
  assert.equal(tmp.status, 201);
  const legacyId = tmp.body.user.id;
  const legacyCookie = await authed(handle, 'legacy_acct', 'legacy-pass-1234');
  // Updating to a retired role via API is rejected
  assert.equal((await call(handle, ctx(`/api/users/${legacyId}`, {
    method: 'PATCH', cookie: admin, body: { version: 1, role: 'accountant' },
  }))).status, 400);

  await db.from('users').update({ role: 'accountant' }).eq('id', legacyId);
  // Existing session fails closed & fresh login rejected
  assert.equal((await call(handle, ctx('/api/me', { cookie: legacyCookie }))).status, 401);
  assert.equal((await login(handle, 'legacy_acct', 'legacy-pass-1234')).status, 401);

  // Deactivated legacy account cannot be reactivated without reassigning role
  await db.from('users').update({ is_active: false }).eq('id', legacyId);
  const badReact = await call(handle, ctx(`/api/users/${legacyId}`, {
    method: 'PATCH', cookie: admin, body: { version: 1, is_active: true },
  }));
  assert.equal(badReact.status, 400);
  assert.equal(badReact.body.error, 'invalid_role');
  const goodReact = await call(handle, ctx(`/api/users/${legacyId}`, {
    method: 'PATCH', cookie: admin, body: { version: 1, role: 'cashier', is_active: true },
  }));
  assert.equal(goodReact.status, 200);
  assert.equal((await login(handle, 'legacy_acct', 'legacy-pass-1234')).status, 200);

  // Legacy accountant expense stays invisible to cashier
  const legExpId = uuid();
  await db.from('expenses').insertIfAbsent({
    id: legExpId, created_by: legacyId, financial_role: 'accountant', date: '2033-01-05',
    description: 'Legacy acct expense', amount: '900', payment_method: 'Cash', voided: false,
  }, { onConflict: 'id' }).select('id');
  assert.equal((await call(handle, ctx(`/api/expenses/${legExpId}`, { cookie: cashier }))).status, 403);
  assert.equal((await call(handle, ctx(`/api/expenses/${legExpId}`, { cookie: admin }))).status, 200);

  // Retired transfer kinds rejected 403
  const cashSafe = db.dump('accounts').find((a) => a.code === 'CASH-OFFICE');
  await openDay(handle, admin, '2033-01-05');
  for (const kind of ['accountant_handover', 'collector_settlement']) {
    const r = await call(handle, ctx('/api/register_transfers', {
      method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
      body: { date: '2033-01-05', transfer_kind: kind, channel: 'Cash', amount: 10, to_account_id: cashSafe.id },
    }));
    assert.equal(r.status, 403, kind);
  }
});

test('settings: admin-only system settings, /api/me exposure, validation & audit log', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');

  assert.equal((await call(handle, ctx('/api/settings/system', { cookie: cashier }))).status, 403);
  assert.equal((await call(handle, ctx('/api/settings/system', { method: 'PUT', cookie: cashier, body: { allow_permanent_delete: true } }))).status, 403);

  const initial = await call(handle, ctx('/api/settings/system', { cookie: admin }));
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body, {
    allow_permanent_delete: false,
    shift_gate_paused: false,
    shift_gate_paused_until: null,
    shift_gate_active: true,
  });

  // Invalid inputs rejected
  assert.equal((await call(handle, ctx('/api/settings/system', { method: 'PUT', cookie: admin, body: { allow_permanent_delete: 'yes' } }))).status, 400);
  assert.equal((await call(handle, ctx('/api/settings/system', { method: 'PUT', cookie: admin, body: { shift_gate_paused_until: 'not-a-date' } }))).status, 400);

  // Enable permanent delete & pause shifts with end date -> /api/me reflects for cashier too
  const updated = await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin,
    body: { allow_permanent_delete: true, shift_gate_paused: true, shift_gate_paused_until: '2099-12-31' },
  }));
  assert.equal(updated.status, 200);
  assert.equal(updated.body.allow_permanent_delete, true);
  assert.equal(updated.body.shift_gate_paused, true);
  assert.equal(updated.body.shift_gate_paused_until, '2099-12-31');
  assert.equal(updated.body.shift_gate_active, false);

  const meCashier = (await call(handle, ctx('/api/me', { cookie: cashier }))).body;
  assert.equal(meCashier.settings.shift_gate_active, false);

  // Turning pause OFF clears shift_gate_paused_until
  const resumed = await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin,
    body: { shift_gate_paused: false },
  }));
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.shift_gate_paused_until, null);
  assert.equal(resumed.body.shift_gate_active, true);
  assert.equal(resumed.body.allow_permanent_delete, true);

  // Audit event written
  assert.ok(db.dump('audit_events').some((e) => e.resource === 'settings' && e.label === 'System settings'));
});

test('permanent delete: off by default, admin-only, purges active/voided rows, mirrors & journals, protects masters & invoices', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const d = '2033-02-10';
  await openDay(handle, admin, d);

  // Create active and voided expenses
  const expActiveId = uuid();
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': expActiveId },
    body: { date: d, description: 'Temp expense active', amount: 250, payment_method: 'Cash' },
  }))).status, 201);
  const expVoidedId = uuid();
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': expVoidedId },
    body: { date: d, description: 'Temp expense voided', amount: 150, payment_method: 'Cash' },
  }))).status, 201);
  assert.equal((await call(handle, ctx(`/api/expenses/${expVoidedId}`, { method: 'DELETE', cookie: admin }))).status, 200);

  // Off by default -> 403 permanent_delete_disabled; cashier -> 403 forbidden
  const disabled = await call(handle, ctx(`/api/expenses/${expActiveId}?permanent=true`, { method: 'DELETE', cookie: admin }));
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.error, 'permanent_delete_disabled');
  assert.equal((await call(handle, ctx(`/api/expenses/${expActiveId}?permanent=true`, { method: 'DELETE', cookie: cashier }))).status, 403);

  // Enable permanent delete
  assert.equal((await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin, body: { allow_permanent_delete: true },
  }))).status, 200);
  // Cashier still blocked 403
  assert.equal((await call(handle, ctx(`/api/expenses/${expActiveId}?permanent=true`, { method: 'DELETE', cookie: cashier }))).status, 403);

  // Delete active & voided expenses -> rows and journals purged, audit 'deleted' recorded with snapshot
  assert.equal((await call(handle, ctx(`/api/expenses/${expActiveId}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/expenses/${expVoidedId}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal(db.dump('expenses').some((r) => r.id === expActiveId || r.id === expVoidedId), false);
  assert.equal(db.dump('journal_entries').some((e) => e.source_id === expActiveId || e.source_id === expVoidedId), false);
  const delAudit = db.dump('audit_events').find((e) => e.record_id === expActiveId && e.action === 'deleted');
  assert.ok(delAudit && delAudit.changes.description.before === 'Temp expense active' && delAudit.changes.description.after === null);

  // Delete income linked to pure Payment ledger row -> deletes BOTH rows and their journals
  const cust = (await call(handle, ctx('/api/customers', {
    method: 'POST', cookie: admin, body: { code: 'PD-C1', name: 'Purge Client' },
  }))).body;
  const incKey = uuid();
  const incRes = await call(handle, ctx('/api/income', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': incKey },
    body: { date: d, income_type: 'Monthly Bill', customer_id: cust.id, service_amount: 600, payment_method: 'Cash' },
  }));
  assert.equal(incRes.status, 201);
  const ledPayId = incRes.body.ledger_entry_id;
  assert.ok(ledPayId);

  // Customer cannot be permanently deleted while ledger/income exist (409 kind: customer)
  const blockedCust = await call(handle, ctx(`/api/customers/${cust.id}?permanent=true`, { method: 'DELETE', cookie: admin }));
  assert.equal(blockedCust.status, 409);
  assert.equal(blockedCust.body.error, 'linked_records_exist');
  assert.equal(blockedCust.body.details.kind, 'customer');

  assert.equal((await call(handle, ctx(`/api/income/${incKey}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal(db.dump('income').some((r) => r.id === incKey), false);
  assert.equal(db.dump('customer_ledger').some((r) => r.id === ledPayId), false);

  // Combined Invoice + Payment: deleting from income side is blocked 409 kind: invoice; deleting from ledger purges both
  const invId = uuid();
  const invRes = await call(handle, ctx('/api/ledger', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': invId },
    body: { date: d, customer_id: cust.id, entry_type: 'Invoice', charge_kind: 'Installation', bill_amount: 1000, payment_amount: 400, payment_method: 'Cash' },
  }));
  assert.equal(invRes.status, 201);
  const mirrorInc = db.dump('income').find((r) => r.ledger_entry_id === invId);
  assert.ok(mirrorInc);
  const blockedInvInc = await call(handle, ctx(`/api/income/${mirrorInc.id}?permanent=true`, { method: 'DELETE', cookie: admin }));
  assert.equal(blockedInvInc.status, 409);
  assert.equal(blockedInvInc.body.details.kind, 'invoice');
  assert.equal((await call(handle, ctx(`/api/ledger/${invId}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal(db.dump('customer_ledger').some((r) => r.id === invId), false);
  assert.equal(db.dump('income').some((r) => r.id === mirrorInc.id), false);

  // Now customer has 0 linked rows -> permanent delete succeeds
  assert.equal((await call(handle, ctx(`/api/customers/${cust.id}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);

  // System account & daily_reconciliation remain blocked
  const cashSafe = db.dump('accounts').find((a) => a.code === 'CASH-OFFICE');
  assert.equal((await call(handle, ctx(`/api/accounts/${cashSafe.id}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 403);
  const rec = db.dump('daily_reconciliation')[0];
  assert.equal((await call(handle, ctx(`/api/daily_reconciliation/${rec.id}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 403);

  // Custom wallet with a transaction cannot be deleted (409 kind: account); unused wallet can
  const unusedWallet = (await call(handle, ctx('/api/accounts', {
    method: 'POST', cookie: admin, body: { code: 'TMP-WAL', name: 'Temp Wallet', account_type: 'wallet', opening_balance: 100 },
  }))).body;
  assert.equal((await call(handle, ctx(`/api/accounts/${unusedWallet.id}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);

  // Unlinked employee can be deleted; linked employee is blocked
  const emp = (await call(handle, ctx('/api/employees', {
    method: 'POST', cookie: admin, body: { code: 'TMP-EMP', name: 'Temp Emp' },
  }))).body;
  const salKey = uuid();
  assert.equal((await call(handle, ctx('/api/salaries', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': salKey },
    body: { payment_date: d, employee_id: emp.id, employee_name: 'Temp Emp', kind: 'Advance', amount_paid: 100, payment_method: 'Cash' },
  }))).status, 201);
  const blockedEmp = await call(handle, ctx(`/api/employees/${emp.id}?permanent=true`, { method: 'DELETE', cookie: admin }));
  assert.equal(blockedEmp.status, 409);
  assert.equal(blockedEmp.body.details.kind, 'employee');
  assert.equal((await call(handle, ctx(`/api/salaries/${salKey}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/employees/${emp.id}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);

  // Admin cannot permanently delete a non-voided cashier row from a closed cashier shift while gate is active
  await openDay(handle, cashier, d);
  const cExpId = uuid();
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': cExpId },
    body: { date: d, description: 'Cashier closed exp', amount: 50, payment_method: 'Cash' },
  }))).status, 201);
  assert.equal((await review(handle, admin, 'expenses', cExpId, 1)).status, 200);
  const cSt = (await call(handle, ctx(`/api/registers/status?date=${d}`, { cookie: cashier }))).body.current_session;
  assert.equal((await call(handle, ctx('/api/registers/close', {
    method: 'POST', cookie: cashier,
    body: { date: d, version: cSt.version, actual_closing_cash: 0, actual_closing_bank: 0, variance_reason: 'Float offset' },
  }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/expenses/${cExpId}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 409);

  // No orphan journal lines & Trial Balance strictly balanced (Dr = Cr)
  const jeIds = new Set(db.dump('journal_entries').map((e) => e.id));
  assert.equal(db.dump('journal_lines').every((l) => jeIds.has(l.entry_id)), true, 'no orphan journal lines');
  const tb = (await call(handle, ctx('/api/trial-balance?as_of=2033-12-31', { cookie: admin }))).body;
  assert.equal(tb.totals.is_balanced, true, 'trial balance remains balanced after permanent deletes');
});

test('shift gate pause: allows posting/editing/voiding/deleting & handovers without open/closed shift; expires after paused_until', async () => {
  const { handle, db } = await fixture();
  const admin = await authed(handle, 'admin');
  const cashier = await authed(handle, 'cashier');
  const d = '2033-03-15';
  const cashSafe = db.dump('accounts').find((a) => a.code === 'CASH-OFFICE');

  // Blocked before pause (neither admin nor cashier opened shift)
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: d, description: 'Blocked before pause', amount: 100, payment_method: 'Cash' },
  }))).status, 409);

  // Pause indefinitely + enable permanent delete
  assert.equal((await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin, body: { shift_gate_paused: true, allow_permanent_delete: true },
  }))).status, 200);
  const st = (await call(handle, ctx(`/api/registers/status?date=${d}`, { cookie: admin }))).body;
  assert.equal(st.shift_gate_active, false);

  // Admin can post, edit, void, and permanently delete without opening a shift
  const expId = uuid();
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': expId },
    body: { date: d, description: 'Paused exp', amount: 100, payment_method: 'Cash' },
  }))).status, 201);
  assert.equal((await call(handle, ctx(`/api/expenses/${expId}`, {
    method: 'PATCH', cookie: admin, body: { version: 1, amount: 120 },
  }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/expenses/${expId}`, { method: 'DELETE', cookie: admin }))).status, 200);
  assert.equal((await call(handle, ctx(`/api/expenses/${expId}?permanent=true`, { method: 'DELETE', cookie: admin }))).status, 200);

  // Cashier posts income without open shift, Admin approves, Cashier submits handover WITHOUT closing using GL drawer balance
  const cIncId = uuid();
  assert.equal((await call(handle, ctx('/api/income', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': cIncId },
    body: { date: d, income_type: 'Monthly Bill', payment_method: 'Cash', service_amount: 500 },
  }))).status, 201);
  assert.equal((await review(handle, admin, 'income', cIncId, 1)).status, 200);
  // Over-balance still blocked even when paused
  assert.equal((await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: d, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 501, to_account_id: cashSafe.id },
  }))).status, 400);
  const ho = await call(handle, ctx('/api/register_transfers', {
    method: 'POST', cookie: cashier, headers: { 'idempotency-key': uuid() },
    body: { date: d, transfer_kind: 'cashier_handover', channel: 'Cash', amount: 300, to_account_id: cashSafe.id },
  }));
  assert.equal(ho.status, 201);
  // Admin accepts handover without opening shift
  assert.equal((await call(handle, ctx('/api/register-transfers/review', {
    method: 'POST', cookie: admin, body: { id: ho.body.id, version: 1, decision: 'accepted', settlement_date: d },
  }))).status, 200);

  // Past shift_gate_paused_until auto-resumes enforcement
  const expired = await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin, body: { shift_gate_paused: true, shift_gate_paused_until: '2020-01-01' },
  }));
  assert.equal(expired.status, 200);
  assert.equal(expired.body.shift_gate_active, true);
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: d, description: 'Blocked after expiry', amount: 100, payment_method: 'Cash' },
  }))).status, 409);

  // Future date pauses again; turning OFF immediately re-enforces
  assert.equal((await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin, body: { shift_gate_paused: true, shift_gate_paused_until: '2099-12-31' },
  }))).body.shift_gate_active, false);
  assert.equal((await call(handle, ctx('/api/settings/system', {
    method: 'PUT', cookie: admin, body: { shift_gate_paused: false },
  }))).body.shift_gate_active, true);
  assert.equal((await call(handle, ctx('/api/expenses', {
    method: 'POST', cookie: admin, headers: { 'idempotency-key': uuid() },
    body: { date: d, description: 'Blocked after turn off', amount: 100, payment_method: 'Cash' },
  }))).status, 409);
});

test('customers & outstanding: deterministic numeric code order stays stable after updates', async () => {
  const { handle } = await fixture();
  const admin = await authed(handle, 'admin');
  for (const code of ['ORD-10', 'ORD-2', 'ORD-1']) {
    const r = await call(handle, ctx('/api/customers', {
      method: 'POST', cookie: admin, body: { code, name: `Client ${code}` },
    }));
    assert.equal(r.status, 201);
  }
  const codesOf = (list) => list.map((r) => r.code).filter((c) => String(c).startsWith('ORD-'));
  const custList1 = (await call(handle, ctx('/api/customers', { cookie: admin }))).body;
  const outList1 = (await call(handle, ctx('/api/outstanding', { cookie: admin }))).body.rows;
  assert.deepEqual(codesOf(custList1), ['ORD-1', 'ORD-2', 'ORD-10']);
  assert.deepEqual(codesOf(outList1), ['ORD-1', 'ORD-2', 'ORD-10']);

  const first = custList1.find((c) => c.code === 'ORD-1');
  assert.equal((await call(handle, ctx(`/api/customers/${first.id}`, {
    method: 'PATCH', cookie: admin, body: { version: first.version, notes: 'Updated note' },
  }))).status, 200);
  const custList2 = (await call(handle, ctx('/api/customers', { cookie: admin }))).body;
  const outList2 = (await call(handle, ctx('/api/outstanding', { cookie: admin }))).body.rows;
  assert.deepEqual(codesOf(custList2), ['ORD-1', 'ORD-2', 'ORD-10']);
  assert.deepEqual(codesOf(outList2), ['ORD-1', 'ORD-2', 'ORD-10']);
});
