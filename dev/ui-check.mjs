// Run with npm run test:ui. All interactions, including account setup, use
// the rendered application. The only database is dev/server.mjs's fresh fixture.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const output = await mkdtemp(join(tmpdir(), 'gid-ui-'));
console.log('Browser evidence', output);
process.env.PORT = '8000';
await import('./server.mjs');
const vite = await preview({ preview: { port: 5173, strictPort: true } });
const browser = await chromium.launch({
  channel: process.env.UI_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chrome'),
});
const base = 'http://127.0.0.1:5173/';
const day = '2031-03-16';
const month = day.slice(0, 7);
const password = 'qa-user-local-123';
const sessions = new Map();
const checks = [];
const errors = [];
const overflow = new Set();
const btn = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' }).first();
const row = (p, text) => p.locator('tbody tr').filter({ hasText: text }).first();
const dialog = (p) => p.getByRole('dialog');
const tab = (p, name) => p.getByRole('tab', { name, exact: typeof name === 'string' }).click();
const visible = (locator) => locator.first().waitFor({ state: 'visible' });
const missing = (locator) => locator.first().waitFor({ state: 'hidden' });
const main = (p) => p.locator('main');
const text = (p, name) => main(p).getByText(name, { exact: typeof name === 'string' });
const overview = (p) => p.locator('[aria-label="Financial overview"]');
const incomeCard = (p) => p.locator('[aria-label="Income summary"]');
const expensesCard = (p) => p.locator('[aria-label="Expenses summary"]');
const pnlCard = (p) => p.locator('[aria-label="Profit and loss summary"]');
const handoverQueue = (p) => p.locator('[aria-label="Pending handover approvals"]');
const screenshot = (p, name) => p.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
const CNIC_FRONT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const CNIC_BACK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwADggHBAy2v1wAAAABJRU5ErkJggg==',
  'base64',
);
function pass(message) {
  console.log('PASS', message);
  checks.push(message);
}
async function assertNoDailyTable(p) {
  assert.equal(await p.locator('table[aria-label="Daily income and expenses"]').count(), 0, 'legacy daily table should be removed from Dashboard');
}
async function checkSort(p, label) {
  const th = p.locator('th', { has: p.getByRole('button', { name: label, exact: true }) }).first();
  const trigger = th.getByRole('button', { name: label, exact: true });
  await trigger.click();
  assert.equal(await th.getAttribute('aria-sort'), 'ascending', label + ' sort asc');
  await trigger.click();
  assert.equal(await th.getAttribute('aria-sort'), 'descending', label + ' sort desc');
  await trigger.click();
  assert.equal(await th.getAttribute('aria-sort'), null, label + ' sort reset');
}
async function accountBalance(p, code) {
  const card = p.locator('[data-slot="card"]').filter({ hasText: code }).first();
  await visible(card);
  const raw = await card.locator('p.text-2xl').first().innerText();
  return Number(raw.replace(/Rs |,/g, ''));
}
async function kpiMoney(p, label) {
  const card = p.locator('[data-slot="card"]').filter({ hasText: label }).first();
  await visible(card);
  const raw = await card.locator('p').first().innerText();
  return Number(raw.replace(/Rs |,/g, ''));
}
function fmtDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}
async function setRange(p, fromDate = month + '-01', toDate = month + '-31') {
  if (toDate) await p.getByLabel('To date').fill(toDate);
  if (fromDate) await p.getByLabel('From date').fill(fromDate);
  await missing(main(p).locator('div[role=status]'));
}
async function openShift(p, targetDay = day, { expectOpening } = {}) {
  await nav(p, 'reconciliation');
  await p.getByLabel('Working date').fill(targetDay);
  const label = fmtDate(targetDay);
  await visible(main(p).getByText(new RegExp(label)).first());
  await visible(btn(p, 'Start Day'));
  await btn(p, 'Start Day').click();
  await visible(dialog(p).getByText(new RegExp(`Start Day — ${label}`)));
  if (expectOpening !== undefined) {
    await visible(dialog(p).getByText('Rs ' + expectOpening).first());
  }
  await btn(dialog(p), 'Confirm & Open Register').click();
  await missing(dialog(p));
  await visible(btn(p, 'Close Day'));
}
async function choose(p, trigger, name) {
  await trigger.click();
  await p.getByRole('option', { name, exact: typeof name === 'string' }).click();
}
async function menu(p, trigger, name) {
  await trigger.click();
  await p.getByRole('menuitem', { name, exact: typeof name === 'string' }).click();
}
async function submit(p, fields = {}) {
  for (const [id, value] of Object.entries(fields)) await p.fill('#' + id, value);
  await dialog(p).locator('button[type=submit]').click();
  await missing(dialog(p));
}
async function signIn(p, name, pw) {
  await p.fill('#username', name);
  await p.fill('#password', pw);
  await p.click('button[type=submit]');
}
async function login(name, pw = password) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: 'Asia/Karachi' });
  p.setDefaultTimeout(20000);
  sessions.set(name, p);
  p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
  p.on('response', (r) => { if (r.status() >= 500) errors.push(name + ' ' + r.status() + ' ' + r.url()); });
  await p.goto(base);
  if (name === 'admin') {
    await signIn(p, name, 'wrong-pass-123');
    await visible(p.getByText('Incorrect username or password.'));
  }
  await signIn(p, name, pw);
  await visible(overview(p));
  await assertNoDailyTable(p);
  return p;
}
async function nav(p, path) {
  if (p.viewportSize().width < 768) await btn(p, 'Open navigation').click();
  await p.locator('nav a[href="/' + path + '"]:visible').click();
  await p.waitForURL(base + path);
  await missing(dialog(p));
  await visible(main(p).locator('h1').first());
  await missing(main(p).locator('div[role=status]'));
  assert.equal(await main(p).getByText('Try again').count(), 0, path);
}
async function setPerm(p, modLabel, action, want) {
  const cb = dialog(p).getByRole('checkbox', { name: `${modLabel} ${action}`, exact: true });
  const checked = await cb.isChecked();
  if (checked !== want) await cb.click();
}
async function setFlag(p, labelText, want) {
  const cb = dialog(p).locator('label', { hasText: labelText }).getByRole('checkbox');
  const checked = await cb.isChecked();
  if (checked !== want) await cb.click();
}
async function addUser(p, username, role, linked = false) {
  await btn(p, 'Add user').click();
  await p.fill('#u-username', username);
  await p.fill('#u-password', password);
  await choose(p, p.locator('#u-role'), role);
  if (linked) await choose(p, p.locator('#u-employee'), /Field One/);
  if (username === 'scoped' || username === 'unlinked') {
    await setFlag(p, 'Assigned customers only', true);
    await setFlag(p, 'Limited data visibility', true);
    await setFlag(p, 'Mask phone numbers', true);
    for (const mod of ['Income', 'Expenses', 'Customer Ledger']) await setPerm(p, mod, 'edit', false);
    if (username === 'scoped') {
      await setPerm(p, 'Income', 'create', false);
      await setPerm(p, 'Expenses', 'create', false);
    }
  }
  if (username === 'custom') {
    const viewOnly = ['Dashboard', 'Customers', 'Customer Ledger', 'Cashbook & Journal', 'Profit & Loss', 'Audit Trail'];
    const viewCreate = ['Income', 'Expenses'];
    const none = ['Salaries', 'Employees', 'Registers & Shifts', 'Users & RBAC', 'Stock', 'Items', 'Salary Liabilities'];
    for (const m of none) await setPerm(p, m, 'view', false);
    for (const m of viewOnly) {
      await setPerm(p, m, 'view', true);
      for (const a of ['create', 'edit', 'delete']) await setPerm(p, m, a, false);
    }
    for (const m of viewCreate) {
      await setPerm(p, m, 'view', true);
      await setPerm(p, m, 'create', true);
      for (const a of ['edit', 'delete']) await setPerm(p, m, a, false);
    }
  }
  if (username === 'readonly') {
    const viewMods = ['Dashboard', 'Customers', 'Customer Ledger', 'Income', 'Expenses', 'Salaries', 'Employees', 'Registers & Shifts', 'Cashbook & Journal', 'Profit & Loss', 'Audit Trail'];
    for (const m of ['Users & RBAC', 'Stock', 'Items', 'Salary Liabilities']) await setPerm(p, m, 'view', false);
    for (const m of viewMods) {
      await setPerm(p, m, 'view', true);
      for (const a of ['create', 'edit', 'delete']) await setPerm(p, m, a, false);
    }
  }
  await submit(p);
  await visible(btn(p, 'Actions for ' + username));
}
async function expense(p, label, amount) {
  await nav(p, 'expenses');
  await btn(p, 'Add Expense').click();
  if (label === 'Counter fuel') {
    await dialog(p).locator('button[type=submit]').click();
    await visible(dialog(p).getByText('Required'));
  }
  await submit(p, { 'field-date': day, 'field-description': label, 'field-amount': amount });
  await visible(row(p, label));
}
async function income(p, label, amount) {
  await nav(p, 'income');
  await btn(p, 'Add Income').click();
  await submit(p, { 'field-date': day, 'field-customer_name': label, 'field-service_amount': amount });
  await visible(row(p, label));
}
async function reportMonth(p, targetMonth, monthLabel) {
  const m = typeof targetMonth === 'string' ? targetMonth : month;
  const lbl = typeof monthLabel === 'string' ? monthLabel : 'Mar 2031';
  if (!p.url().endsWith('/dashboard')) await nav(p, 'dashboard');
  await p.getByLabel('Reporting month').fill(m);
  await visible(overview(p).getByText(lbl));
  await assertNoDailyTable(p);
}
async function totals(p, inc, exp, netVal) {
  await visible(incomeCard(p));
  await visible(expensesCard(p));
  await visible(pnlCard(p));
  await assertNoDailyTable(p);
  await p.waitForFunction(([eInc, eExp, eNet]) => {
    const read = (label) => document.querySelector(`[aria-label="${label}"] p.text-2xl`)?.innerText?.trim() ?? '';
    return read('Income summary') === 'Rs ' + eInc
      && read('Expenses summary') === 'Rs ' + eExp
      && read('Profit and loss summary') === 'Rs ' + eNet;
  }, [inc, exp, netVal]);
}
async function decide(reviewer, label, reject = false) {
  const target = row(reviewer.locator('[aria-label="Cashier approvals"]'), label);
  await btn(target, 'Review').click();
  if (reject) await reviewer.getByLabel('Review note').fill('Check the fuel receipt');
  await btn(dialog(reviewer), reject ? 'Reject' : 'Approve').click();
  await missing(dialog(reviewer));
  await missing(target);
}

async function run() {
  const admin = await login('admin', 'admin-local-123');
  await nav(admin, 'employees');
  await btn(admin, 'Add employee').click();
  await submit(admin, { 'emp-code': 'QA01', 'emp-name': 'Field One', 'emp-salary': '45678' });
  await visible(row(admin, 'Field One'));
  await nav(admin, 'customers');
  await btn(admin, 'Add customer').click();
  // Verify collapsible Pakistani CNIC section, validation, auto-expand on invalid submit, auto-formatting, and Front/Back upload
  const cnicSummary = dialog(admin).locator('summary').filter({ hasText: 'Pakistani CNIC & Identity Images' });
  await visible(cnicSummary);
  await missing(dialog(admin).getByLabel('CNIC Number'));
  await screenshot(admin, 'admin-add-customer-cnic-collapsed');
  await cnicSummary.click();
  const cnicInput = dialog(admin).getByLabel('CNIC Number');
  await visible(cnicInput);
  await cnicInput.fill('35202123');
  await cnicInput.blur();
  await visible(dialog(admin).getByText(/Enter a 13-digit Pakistani CNIC/));
  // Collapse while invalid, then submit with required fields filled -> auto-expands and keeps dialog open
  await dialog(admin).locator('#c-code').fill('QA02');
  await dialog(admin).locator('#c-name').fill('Test Fibre');
  await cnicSummary.click();
  await missing(cnicInput);
  await dialog(admin).locator('button[type=submit]').click();
  await visible(cnicInput);
  await cnicInput.fill('3520212345671');
  assert.equal(await cnicInput.inputValue(), '35202-1234567-1');
  await dialog(admin).locator('input[aria-label="Upload CNIC Front"]').setInputFiles({
    name: 'cnic-front.png', mimeType: 'image/png', buffer: CNIC_FRONT_PNG,
  });
  await dialog(admin).locator('input[aria-label="Upload CNIC Back"]').setInputFiles({
    name: 'cnic-back.png', mimeType: 'image/png', buffer: CNIC_BACK_PNG,
  });
  await visible(dialog(admin).getByText('Front & Back', { exact: true }));
  await submit(admin, { 'c-code': 'QA02', 'c-name': 'Test Fibre', 'c-phone': '03001234567', 'c-agreed': '750',
    'c-abd': day, 'c-rdate': day, 'c-pkg': '20 Mbps', 'c-router': 'Private model', 'c-notes': 'Owner note' });
  await visible(row(admin, 'Test Fibre'));
  await visible(row(admin, 'Test Fibre').locator(':text("35202-1234567-1"):visible'));
  await visible(row(admin, 'Test Fibre').locator(':text("Front & Back"):visible'));
  const blockedProfile = await row(admin, 'Alpha Traders').locator('a').first().getAttribute('href');
  // Verify Admin Customer Profile collapsible CNIC card, Front/Back zoom preview modal, and Edit CNIC auto-open
  await row(admin, 'Test Fibre').locator('a').first().click();
  await visible(text(admin, 'CNIC & Identity Documents'));
  await visible(text(admin, '35202-1234567-1'));
  const cnicCardToggle = main(admin).getByRole('button', { name: /CNIC & Identity Documents/ });
  assert.equal(await cnicCardToggle.getAttribute('aria-expanded'), 'false');
  await missing(admin.locator('img[alt="CNIC Front — Test Fibre"]'));
  await screenshot(admin, 'admin-cnic-profile-collapsed');
  await cnicCardToggle.click();
  assert.equal(await cnicCardToggle.getAttribute('aria-expanded'), 'true');
  await visible(admin.locator('img[alt="CNIC Front — Test Fibre"]'));
  await visible(admin.locator('img[alt="CNIC Back — Test Fibre"]'));
  await btn(admin, 'Enlarge CNIC Front for Test Fibre').click();
  await visible(dialog(admin).getByRole('tab', { name: 'CNIC Back' }));
  await dialog(admin).getByRole('tab', { name: 'CNIC Back' }).click();
  await screenshot(admin, 'admin-cnic-preview');
  await admin.keyboard.press('Escape');
  await missing(dialog(admin));
  await btn(admin, 'Edit CNIC').click();
  await visible(dialog(admin).getByLabel('CNIC Number'));
  await btn(dialog(admin), 'Cancel').click();
  await missing(dialog(admin));
  await btn(admin, 'Edit').click();
  await missing(dialog(admin).getByLabel('CNIC Number'));
  await btn(dialog(admin), 'Cancel').click();
  await missing(dialog(admin));
  pass('Collapsible Pakistani CNIC sections, validation, auto-expand, Front/Back image upload and profile preview work end-to-end');
  await nav(admin, 'employees');
  await btn(row(admin, 'Field One'), '0 customers').click();
  await dialog(admin).getByText('Test Fibre').click();
  await btn(admin, 'Save Assignments (1)').click();
  await missing(dialog(admin));
  await visible(btn(row(admin, 'Field One'), '1 customer'));
  pass('Admin creates an employee and customer and assigns one account');
  await nav(admin, 'users');
  // Verify only 3 roles exist in Users (Admin, Cashier, Custom)
  await btn(admin, 'Add user').click();
  await admin.locator('#u-role').click();
  const roleOpts = await admin.getByRole('option').allInnerTexts();
  assert.deepEqual(roleOpts, ['Admin / Owner', 'Cashier / Entry', 'Custom Permissions']);
  await admin.keyboard.press('Escape');
  await btn(dialog(admin), 'Cancel').click();
  await missing(dialog(admin));
  await addUser(admin, 'scoped', /Cashier/, true);
  await addUser(admin, 'peer', /Cashier/);
  await addUser(admin, 'custom', /Custom Permissions/);
  await addUser(admin, 'readonly', /Custom Permissions/);
  await addUser(admin, 'unlinked', /Cashier/);
  pass('Users exposes only Admin, Cashier, and Custom; Admin creates scoped, peer, custom, read-only, and unlinked accounts');
  const [cashier, peer, scoped, readonly, custom, unlinked] = await Promise.all([
    login('cashier', 'cash-local-123'), login('peer'),
    login('scoped'), login('readonly'), login('custom'), login('unlinked'),
  ]);
  pass('Invalid credentials rejected and seven isolated sign-ins across active roles');
  await nav(unlinked, 'customers');
  await visible(text(unlinked, 'No customers yet'));
  await nav(scoped, 'customers');
  await visible(row(scoped, 'Test Fibre'));
  assert.equal(await scoped.locator('tbody tr').count(), 1);
  assert.doesNotMatch(await main(scoped).innerText(), /Alpha Traders|03001234567|35202-1234567-1|Front & Back|Owner note|Private model/);
  await row(scoped, 'Test Fibre').locator('a').first().click();
  await visible(text(scoped, 'Back to Customers'));
  assert.doesNotMatch(await main(scoped).innerText(), /03001234567|35202-1234567-1|CNIC & Identity Documents|Owner note|Private model/);
  assert.equal(await main(scoped).locator('img').count(), 0);
  assert.match(await main(scoped).innerText(), /\*+4567/);
  await screenshot(scoped, 'scoped-profile');
  await scoped.goto(new URL(blockedProfile, base).href);
  await visible(text(scoped, /permission|not found/i));
  pass('Scoped cashier assignment, masked phone, CNIC & image redaction, direct unassigned URL rejection and empty scope');
  // Verify strict Start Day gate before any register is opened
  await nav(scoped, 'ledger');
  await visible(row(scoped, 'Test Fibre'));
  await btn(scoped, 'Receive payment').click();
  await scoped.fill('#qp-date', day);
  await visible(dialog(scoped).getByText(/not open yet/i));
  await scoped.fill('#qp-amount', '110');
  await scoped.fill('#qp-ref', 'BLOCKED-01');
  await dialog(scoped).locator('button[type=submit]').click();
  await visible(dialog(scoped).getByText(/not open/i).first());
  await btn(dialog(scoped), 'Cancel').click();
  await missing(dialog(scoped));
  // Open independent registers for Admin, Cashier and Peer
  await Promise.all([admin, cashier, peer].map((p) => openShift(p, day)));
  pass('Strict Start Day gate blocks entries before opening; Admin and Cashiers open independent shifts');
  await Promise.all([admin, cashier, peer, readonly, custom].map(reportMonth));
  await btn(scoped, 'Receive payment').click();
  await submit(scoped, { 'qp-date': day, 'qp-amount': '110', 'qp-ref': 'FIELD-01' });
  await decide(admin, 'Test Fibre');
  await nav(scoped, 'income');
  await visible(row(scoped, 'FIELD-01'));
  await Promise.all([admin, cashier, peer].map((p) => totals(p, '110', '0', '110')));
  await totals(readonly, '0', '0', '0');
  await totals(custom, '0', '0', '0');
  await reportMonth(scoped);
  await totals(scoped, '110', '0', '110');
  pass('Scoped cashier payment approves, syncs to income, and updates open dashboards without a reload');
  await nav(admin, 'income');
  await btn(admin, 'Income settings').click();
  for (const [placeholder, value] of [['e.g. Static IP rental', 'Business fiber'], ['e.g. North Zone Fiber', 'North Zone']]) {
    const input = admin.getByPlaceholder(placeholder);
    await input.fill(value);
    await input.press('Enter');
  }
  await btn(admin, 'Save income settings').click();
  await missing(dialog(admin));
  await reportMonth(admin);
  await expense(cashier, 'Counter fuel', '20');
  await totals(peer, '110', '0', '110');
  await decide(admin, 'Counter fuel', true);
  await btn(cashier, 'Refresh submissions').click();
  await visible(text(cashier, /Check the fuel receipt/));
  await btn(row(cashier, 'Counter fuel'), 'Correct').click();
  await submit(cashier, { 'field-amount': '25' });
  await visible(row(cashier, 'Counter fuel').getByText('Rs 25'));
  await nav(cashier, 'income');
  await btn(cashier, 'Add Income').click();
  await choose(cashier, cashier.locator('#field-income_type'), 'Business fiber');
  await choose(cashier, cashier.locator('#field-income_type'), 'Distributor');
  await cashier.fill('#field-service_amount', '200');
  await dialog(cashier).locator('button[type=submit]').click();
  await visible(dialog(cashier).getByText('Select a distributor'));
  await choose(cashier, cashier.locator('#field-distributor'), 'North Zone');
  await submit(cashier, { 'field-date': day, 'field-customer_name': 'Counter receipt' });
  await btn(row(cashier, 'Counter receipt'), 'Edit').click();
  await submit(cashier, { 'field-service_amount': '220' });
  await visible(row(admin, 'Counter receipt').getByText('Rs 220'));
  await totals(admin, '110', '0', '110');
  await screenshot(admin, 'cashier-review');
  await decide(admin, 'Counter fuel');
  await decide(admin, 'Counter receipt');
  await totals(peer, '330', '25', '305');
  pass('Custom ISP types, distributor required, rejection, correction and approval before live dashboard posting');
  await expense(peer, 'Peer fuel', '5');
  await income(peer, 'Peer receipt', '10');
  await decide(admin, 'Peer fuel');
  await decide(admin, 'Peer receipt');
  await totals(admin, '340', '30', '310');
  pass('Admin approves cashier and peer submissions with one posting across sessions');
  await nav(cashier, 'expenses');
  await visible(row(cashier, 'Peer fuel'));
  assert.equal(await btn(cashier, 'Edit Peer fuel').count(), 0);
  await btn(cashier, 'My entries').click();
  await missing(row(cashier, 'Peer fuel'));
  await visible(row(cashier, 'Counter fuel'));
  await nav(cashier, 'income');
  await visible(row(cashier, 'Peer receipt'));
  assert.equal(await btn(row(cashier, 'Peer receipt'), 'Income row actions').count(), 0);
  await choose(cashier, cashier.getByLabel('Filter income type'), 'Distributor');
  await missing(row(cashier, 'Peer receipt'));
  await choose(cashier, cashier.getByLabel('Filter income type'), 'All income types');
  await visible(row(cashier, 'Peer receipt'));
  await choose(cashier, cashier.getByLabel('Filter distributor'), 'North Zone');
  await visible(row(cashier, 'Counter receipt'));
  await missing(row(cashier, 'Peer receipt'));
  await screenshot(cashier, 'distributor-receipts');
  await choose(cashier, cashier.getByLabel('Filter distributor'), 'All distributors');
  await visible(row(cashier, 'Peer receipt'));
  pass('Cashier filters posted ISP receipts by income type and distributor');
  await btn(cashier, 'My entries').click();
  await missing(row(cashier, 'Peer receipt'));
  await visible(row(cashier, 'Counter receipt').getByText('North Zone'));
  assert.equal(await btn(row(cashier, 'Counter receipt'), 'Income row actions').count(), 0);
  await screenshot(cashier, 'cashier-mine');
  pass('Cashier validation, create, edit, peer read-only controls and My entries in both registers');
  await runReports({ admin, cashier, peer, scoped, readonly, custom });
}

const routes = ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'employees', 'salaries', 'reconciliation', 'accounts', 'transfers', 'cashbook', 'pnl', 'audit', 'users', 'settings'];
const allowed = {
  admin: routes,
  readonly: ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'employees', 'salaries', 'reconciliation', 'transfers', 'cashbook', 'pnl', 'audit'],
  cashier: ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'reconciliation', 'transfers', 'cashbook'],
  scoped: ['dashboard', 'customers', 'ledger', 'income', 'expenses'],
  custom: ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'cashbook', 'pnl', 'audit'],
};
const writes = {
  customers: 'Add customer', ledger: 'Add charge', income: 'Add Income', expenses: 'Add Expense',
  employees: 'Add employee', salaries: 'Add Salary Payment', users: 'Add user',
};
const editors = {
  admin: Object.keys(writes),
  cashier: ['ledger', 'income', 'expenses'], scoped: ['ledger'], readonly: [], custom: ['income', 'expenses'],
};

async function routesFor(name, p, width) {
  await p.setViewportSize({ width, height: 920 });
  for (const path of routes) {
    const permitted = allowed[name].includes(path);
    assert.equal(await p.locator('aside nav a[href="/' + path + '"]').count(), Number(permitted), name + ' nav ' + path);
    if (!permitted) {
      await p.goto(base + path);
      await visible(text(p, 'Access restricted'));
      assert.equal(await main(p).locator('table').count(), 0);
      continue;
    }
    await nav(p, path);
    if (path === 'dashboard') {
      await visible(overview(p));
      await assertNoDailyTable(p);
    }
    if (path === 'pnl') await visible(main(p).locator('tfoot'));
    if (path === 'audit') await visible(main(p).locator('summary').or(text(p, 'No matching events')));
    if (path === 'employees') {
      await visible(row(p, 'Field One'));
      assert.equal((await row(p, 'Field One').innerText()).includes('45,678'), name === 'admin');
    }
    if (path === 'income' || path === 'expenses') {
      const content = await main(p).innerText();
      const labels = path === 'income' ? ['Owner receipt', 'Counter receipt', 'Custom receipt']
        : ['Counter fuel', 'Custom rental'];
      const visibleNames = { admin: labels,
        cashier: labels.filter((v) => v.startsWith('Counter')), custom: labels.filter((v) => v.startsWith('Custom')),
        readonly: [], scoped: path === 'expenses' ? ['Counter fuel'] : [] };
      for (const label of labels) assert.equal(content.includes(label), visibleNames[name].includes(label), name + ' ' + label);
    }
    if (writes[path]) {
      assert.equal(await btn(p, writes[path]).isVisible(), editors[name].includes(path), name + ' ' + path + ' action');
    }
    if (name === 'readonly') {
      assert.equal(await main(p).getByRole('button', { name: /^(Edit|Void|Delete permanently|Receive(?: |$)|Record |Start Day|Close Day|Add |Reopen|Hand Over|Issue Opening Float|Contra Transfer|Manual Journal Entry|Reverse Entry)/ }).count(), 0, path);
    }
    const initialOverflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (initialOverflow > 1) overflow.add(name + ' ' + width + ' ' + path + ' initial +' + initialOverflow);
    if (path === 'ledger') {
      for (const section of [/New Customers/, /Shifted Customers/, /Pending \(/, 'All Entries']) await tab(p, section);
    }
    if (path === 'income') await tab(p, /Pendings Date by Date/);
    if (path === 'customers' && name !== 'scoped') await tab(p, /Ports & OLT/);
    if (path === 'reconciliation' || path === 'cashbook') {
      for (const trigger of await main(p).getByRole('tab').all()) await trigger.click();
    }
    if (path === 'pnl') {
      await tab(p, 'Daily salary accruals');
      assert.equal(await btn(p, 'Add daily accrual').isVisible(), name === 'admin');
    }
    if (width === 390 && name === 'admin' && path === 'reconciliation') await screenshot(p, 'mobile-closing');
    const excess = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (excess > 1) {
      overflow.add(name + ' ' + width + ' ' + path + ' +' + excess);
      if (name === 'admin') await screenshot(p, 'overflow-' + path);
    }
  }
  pass(name + ' ' + width + 'px navigation, controls, tabs and forbidden links across ' + routes.length + ' routes');
}

async function routeMatrix(pages) {
  for (const width of [1440, 390]) {
    const results = await Promise.allSettled(Object.keys(allowed).map((name) => routesFor(name, pages[name], width)));
    for (const r of results) if (r.status === 'rejected') console.error(r.reason);
    assert.ok(results.every((r) => r.status === 'fulfilled'));
  }
  assert.deepEqual([...overflow], [], 'Horizontal page overflow');
  for (const p of Object.values(pages)) await p.setViewportSize({ width: 1440, height: 960 });
}

async function checkProfit(p, values) {
  await visible(p.locator('tfoot td:last-child').getByText('Rs ' + values.at(-1), { exact: true }));
  const cells = await p.locator('tfoot td').allInnerTexts();
  assert.deepEqual(cells.slice(1).map((s) => Number(s.replace(/Rs |,/g, ''))), values);
  const download = p.waitForEvent('download');
  await btn(p, 'Export CSV').click();
  const csv = await readFile(await (await download).path(), 'utf8');
  assert.equal(csv.trim().split('\n').at(-1), 'Total,' + values.join(','));
}

async function profits({ admin, custom, readonly }) {
  await Promise.all([
    [admin, [480,0,1058,50,-628]],
    [custom, [40,0,8,0,32]], [readonly, [0,0,0,0,0]],
  ].map(async ([p, values]) => {
    await nav(p, 'pnl');
    await p.getByLabel('From date').fill(month + '-01');
    await visible(text(p, /Choose a valid start/));
    assert.ok(await btn(p, 'Export CSV').isDisabled());
    await p.getByLabel('To date').fill(month + '-31');
    await visible(row(p, '16-03-2031'));
    await checkProfit(p, values);
    assert.equal(await p.locator('tbody tr').count(), 31);
  }));
  await visible(text(custom, /Partial report.*salaries/));
  await screenshot(admin, 'cash-loss');
  pass('Cash profit and loss, all 31 days, invalid dates, partial salary warning and downloads for every permitted role');
  await choose(admin, admin.getByLabel('Accounting basis'), 'Invoice basis');
  await choose(admin, admin.getByLabel('Group by', { exact: true }), 'Month');
  await visible(row(admin, 'Mar 2031'));
  await checkProfit(admin, [500,0,1058,0,-558]);
  await tab(admin, 'Daily salary accruals');
  await btn(admin, 'Add daily accrual').click();
  await submit(admin, { 'field-date': day, 'field-salary_expense': '44' });
  await visible(row(admin, '16-03-2031'));
  await tab(admin, 'Report');
  await checkProfit(admin, [500,0,1058,44,-602]);
  await screenshot(admin, 'invoice-loss');
  await choose(admin, admin.getByLabel('Group by', { exact: true }), 'Year');
  await visible(row(admin, /^2031/));
  await checkProfit(admin, [500,0,1058,44,-602]);
  pass('Invoice P&L counts the unpaid invoice once and applies the accrual across month and year groupings');
}


async function audit({ admin, custom, readonly }) {
  await nav(admin, 'expenses');
  await btn(admin, 'Void Owner rental').click();
  await btn(dialog(admin), 'Cancel').click();
  await btn(admin, 'Void Owner rental').click();
  await btn(dialog(admin), 'Void Expense').click();
  await missing(row(admin, 'Owner rental'));
  await admin.getByLabel('Show voided').click();
  await visible(row(admin, 'Owner rental'));
  await reportMonth(admin);
  await totals(admin, '480', '38', '392');
  await visible(pnlCard(admin).getByText(/Operating net: Rs 442/));
  await nav(admin, 'pnl');
  await admin.getByLabel('To date').fill(month + '-31');
  await admin.getByLabel('From date').fill(month + '-01');
  await checkProfit(admin, [480,0,38,50,392]);
  pass('Admin cancels then confirms a void. Dashboard and P&L exclude the voided expense');
  await Promise.all([admin, custom, readonly].map((p) => nav(p, 'audit')));
  await visible(text(readonly, 'No matching events'));
  await visible(text(custom, 'Custom rental'));
  await visible(text(admin, 'Sign-in failed'));
  await visible(text(admin, 'Assignment changed'));
  await visible(text(admin, 'Voided'));
  assert.doesNotMatch(await main(custom).innerText(), /Counter fuel|Owner rental/);
  assert.doesNotMatch(await main(admin).textContent(), /wrong-pass-123|qa-user-local-123|password_hash|admin-local-123/);
  // Test Audit role filter
  await choose(admin, admin.getByLabel('Filter by role'), 'Cashier / Entry');
  await visible(text(admin, 'Counter fuel'));
  await missing(text(admin, 'Owner rental'));
  await btn(admin, 'Reset').click();
  await admin.getByLabel('Search audit history').fill('Counter fuel');
  await visible(text(admin, /1–4 of 4 events/));
  await visible(text(admin, 'Rejected'));
  await visible(text(admin, 'Approved'));
  await choose(admin, admin.getByLabel('All actions'), 'Updated');
  await visible(text(admin, /1–1 of 1 events/));
  await admin.locator('summary').filter({ hasText: 'Updated' }).click();
  const expanded = admin.locator('details[open]');
  for (const value of ['Before', 'After', '20', '25']) await visible(expanded.getByText(value, { exact: true }));
  assert.match(await expanded.innerText(), /Version 3/);
  await screenshot(admin, 'audit-update');
  await btn(admin, 'Reset').click();
  await visible(text(admin, 'Sign-in failed'));
  await choose(admin, admin.getByLabel('All actions'), 'Voided');
  await visible(text(admin, 'Owner rental'));
  pass('Audit shows the actor, role filter, before and after values, version, assignments, failed login and void within role limits');
}


async function closing(cashier, peer) {
  // Cashier closes 2031-03-16 via 4-step wizard using the PKR denomination counter (0 + 220 - 25 = 195)
  await nav(cashier, 'reconciliation');
  await cashier.getByLabel('Working date').fill(day);
  await visible(text(cashier, /Counter fuel/));
  assert.equal(await btn(cashier, 'Edit Day Start').count(), 0);
  await btn(cashier, 'Close Day').click();
  await visible(dialog(cashier).getByText(/All checks passed/));
  await btn(dialog(cashier), 'Continue').click();
  assert.equal(await cashier.inputValue('#cd-cash'), '195');
  await dialog(cashier).getByLabel(/PKR denomination counter/).click();
  await cashier.fill('#denom-100', '1');
  await cashier.fill('#denom-50', '1');
  await cashier.fill('#denom-20', '2');
  await cashier.fill('#denom-coins', '5');
  assert.equal(await cashier.inputValue('#cd-cash'), '195');
  await btn(dialog(cashier), 'Continue').click();
  await visible(dialog(cashier).getByText(/zero variance/i));
  await btn(dialog(cashier), 'Continue').click();
  await cashier.fill('#cd-notes', 'QA balanced');
  await btn(dialog(cashier), 'Confirm & Lock Shift').click();
  await missing(dialog(cashier));
  await visible(main(cashier).getByText('Locked', { exact: true }));
  assert.equal(await btn(cashier, 'Close Day').count(), 0);
  assert.equal(await btn(cashier, 'Update Closing').count(), 0);
  await screenshot(cashier, 'cashier-closing');

  // Peer closes 2031-03-16 independently (0 + 10 - 5 = 5)
  await nav(peer, 'reconciliation');
  await peer.getByLabel('Working date').fill(day);
  await visible(text(peer, /Peer fuel/));
  assert.doesNotMatch(await main(peer).innerText(), /Counter fuel|QA balanced/);
  await btn(peer, 'Close Day').click();
  await visible(dialog(peer).getByText(/All checks passed/));
  await btn(dialog(peer), 'Continue').click();
  assert.equal(await peer.inputValue('#cd-cash'), '5');
  await btn(dialog(peer), 'Continue').click();
  await btn(dialog(peer), 'Continue').click();
  await btn(dialog(peer), 'Confirm & Lock Shift').click();
  await missing(dialog(peer));
  await visible(main(peer).getByText('Locked', { exact: true }));
  await screenshot(peer, 'peer-closing');
  await setRange(peer);
  await visible(text(peer, /Shift History \(1\)/));
  await visible(row(peer, '16-03-2031'));
  assert.equal(await btn(peer, 'Edit snapshot ' + day).count(), 0);
  pass('Two cashiers independently close and lock shifts via 4-step wizard (with PKR denomination counter) using only their own approved entries');
}
async function customerChecks(pages) {
  const { admin, scoped } = pages;
  await nav(admin, 'customers');
  await btn(admin, 'Customize Ports & Tags').click();
  const port = dialog(admin).getByPlaceholder('e.g. Port 5 or Switch-2 P1');
  await port.fill('QA uplink');
  await port.press('Enter');
  await submit(admin);
  await btn(admin, 'Customize Ports & Tags').click();
  await visible(dialog(admin).getByText('QA uplink', { exact: true }));
  await btn(dialog(admin), 'Cancel').click();
  // Test Record Recharge: default "Bill as Pending" (no income mirror), then "Payment only" (creates mirrored receipt)
  await menu(admin, btn(row(admin, 'Test Fibre'), 'Customer actions'), 'Record recharge');
  await admin.fill('#rec-date', day);
  await admin.fill('#rec-bill', '300');
  await admin.fill('#rec-ref', 'RCH-PEND-01');
  await screenshot(admin, 'admin-recharge-dialog');
  await btn(dialog(admin), 'Save & Bill as Pending').click();
  await missing(dialog(admin));
  await nav(admin, 'income');
  assert.equal(await row(admin, 'RCH-PEND-01').count(), 0, 'Bill as Pending must not post income');
  await nav(admin, 'customers');
  await menu(admin, btn(row(admin, 'Test Fibre'), 'Customer actions'), 'Record recharge');
  await dialog(admin).getByLabel(/Payment only/).click();
  await submit(admin, { 'rec-date': day, 'rec-amt': '345', 'rec-by': 'Owner recharge' });
  await nav(admin, 'income');
  await visible(row(admin, 'Owner recharge').getByText('Rs 345'));
  assert.equal(await btn(row(admin, 'Owner recharge'), 'Income row actions').count(), 0);
  // Cashier must see Test Fibre in Pending (300 + 500 - 345 - 110 = 345) while Admin's income stays hidden
  await nav(pages.cashier, 'ledger');
  await tab(pages.cashier, /Pending \(/);
  await visible(row(pages.cashier, 'Test Fibre'));
  await Promise.all(Object.keys(allowed).map(async (name) => {
    const p = pages[name];
    await nav(p, 'customers');
    await p.getByLabel('Search customers').fill('Test Fibre');
    await row(p, 'Test Fibre').locator('a').first().click();
    await visible(text(p, 'Back to Customers'));
    const shared = ['admin', 'cashier', 'scoped'].includes(name);
    const count = shared ? 4 : 0;
    assert.equal(await main(p).locator('tbody tr').count(), count, name + ' profile ledger');
    const records = await main(p).innerText();
    assert.equal(records.includes('Rs 300'), shared, name + ' pending recharge bill');
    assert.equal(records.includes('Rs 345'), shared, name + ' recharge payment');
    assert.equal(records.includes('Rs 500'), shared, name + ' invoice');
    assert.equal(records.includes('Rs 110'), shared, name + ' payment');
    if (name === 'cashier') {
      assert.equal(await btn(row(p, 'Owner recharge'), 'Edit ledger entry').count(), 0, 'cashier cannot edit admin ledger row');
      assert.equal(await btn(row(p, 'QA-INVOICE'), 'Void ledger entry').count(), 0, 'cashier cannot void admin ledger row');
    }
  }));
  await btn(row(admin, 'Owner recharge'), 'Void ledger entry').click();
  await btn(dialog(admin), 'Void Entry').click();
  await missing(row(admin, 'Owner recharge'));
  await nav(admin, 'income');
  await visible(row(admin, 'FIELD-01'));
  assert.equal(await row(admin, 'Owner recharge').count(), 0);
  pass('Port settings persist. Each profile shows the permitted ledger and voiding a recharge removes its mirrored receipt');

  // Add Income with a customer selected posts a Payment to Customer Ledger and updates pending balance
  await btn(admin, 'Add Income').click();
  await choose(admin, admin.locator('#field-customer_id'), /Test Fibre/);
  await submit(admin, { 'field-date': day, 'field-service_amount': '190', 'field-receipt_ref': 'INC-SYNC-01' });
  await visible(row(admin, 'INC-SYNC-01').getByText('Rs 190'));
  assert.equal(await btn(row(admin, 'INC-SYNC-01'), 'Income row actions').count(), 0);
  await row(admin, 'INC-SYNC-01').getByRole('link', { name: 'Ledger', exact: true }).click();
  await visible(text(admin, 'Back to Customers'));
  const pendingKpi = main(admin).locator('[data-slot="card"]').filter({ hasText: 'Pending Balance (Baqi)' }).first();
  await visible(pendingKpi.getByText('Rs 500', { exact: true }));
  await visible(row(admin, 'Rs 190'));
  await btn(row(admin, 'Rs 190'), 'Void ledger entry').click();
  await btn(dialog(admin), 'Void Entry').click();
  await missing(row(admin, 'Rs 190'));
  await visible(pendingKpi.getByText('Rs 690', { exact: true }));
  await nav(admin, 'income');
  assert.equal(await row(admin, 'INC-SYNC-01').count(), 0);
  pass('Add Income with a customer selected posts to Customer Ledger, updates pending balance, and voids cleanly from ledger');

  await nav(admin, 'employees');
  await btn(row(admin, 'Field One'), '1 customer').click();
  await btn(dialog(admin), 'Select visible').click();
  await btn(dialog(admin), 'Save Assignments (10)').click();
  await missing(dialog(admin));
  await btn(row(admin, 'Field One'), '10 customers').click();
  await btn(dialog(admin), 'Clear').click();
  await btn(dialog(admin), 'Save Assignments (0)').click();
  await missing(dialog(admin));
  await nav(scoped, 'customers');
  await visible(text(scoped, 'No customers yet'));
  await nav(scoped, 'income');
  await visible(text(scoped, 'No receivings found'));
  assert.doesNotMatch(await main(scoped).innerText(), /Test Fibre|FIELD-01/);
  await nav(admin, 'audit');
  await visible(text(admin, /1–50 of /));
  await btn(admin, 'Next').click();
  await visible(text(admin, /51–/));
  await visible(text(admin, 'Sign-in failed'));
  await btn(admin, 'Previous').click();
  await visible(text(admin, /1–50 of /));
  pass('Removing assignments removes scoped cashier access. Audit pagination preserves the oldest events');
}


async function sessionChecks(admin) {
  const unlinked = sessions.get('unlinked');
  await nav(unlinked, 'dashboard');
  await nav(admin, 'users');
  const actions = btn(admin, 'Actions for unlinked');
  await menu(admin, actions, 'Deactivate');
  await btn(dialog(admin), 'Deactivate').click();
  await visible(row(admin, 'unlinked').getByText('Inactive', { exact: true }));
  await unlinked.reload();
  await visible(unlinked.locator('#username'));
  await menu(admin, actions, 'Reactivate');
  await visible(row(admin, 'unlinked').getByText('Active', { exact: true }));
  await signIn(unlinked, 'unlinked', password);
  await visible(overview(unlinked));
  await assertNoDailyTable(unlinked);
  pass('Deactivation invalidates an existing scoped session and reactivation permits a fresh login');
  await Promise.all([...sessions.values()].map(async (p) => {
    await btn(p, 'Sign out').click();
    await visible(p.locator('#username'));
    await p.reload();
    await visible(p.locator('#username'));
  }));
  pass('All seven sessions sign out and remain signed out after reload');
}


async function tableFilterSortChecks(admin) {
  // Income: user & role filters, sorting (aria-sort), and search
  await nav(admin, 'income');
  await visible(row(admin, 'Owner receipt'));
  await visible(row(admin, 'Counter receipt'));
  await checkSort(admin, 'Total (Rs)');
  await choose(admin, admin.getByLabel('Filter by role'), 'Cashier / Entry');
  await visible(row(admin, 'Counter receipt'));
  await missing(row(admin, 'Owner receipt'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await visible(row(admin, 'Owner receipt'));
  await choose(admin, admin.getByLabel('Filter by user'), 'Owner / Admin');
  await visible(row(admin, 'Owner receipt'));
  await missing(row(admin, 'Counter receipt'));
  await choose(admin, admin.getByLabel('Filter by user'), 'All users');
  await admin.getByLabel('Search income and pendings').fill('Counter receipt');
  await visible(row(admin, 'Counter receipt'));
  await missing(row(admin, 'Owner receipt'));
  await admin.getByLabel('Search income and pendings').fill('');
  await visible(row(admin, 'Owner receipt'));

  // Expenses: user & role filters, sorting, and search
  await nav(admin, 'expenses');
  await visible(row(admin, 'Owner rental'));
  await visible(row(admin, 'Counter fuel'));
  await checkSort(admin, 'Amount');
  await choose(admin, admin.getByLabel('Filter by role'), 'Cashier / Entry');
  await visible(row(admin, 'Counter fuel'));
  await missing(row(admin, 'Owner rental'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await choose(admin, admin.getByLabel('Filter by user'), 'Owner / Admin');
  await visible(row(admin, 'Owner rental'));
  await missing(row(admin, 'Counter fuel'));
  await choose(admin, admin.getByLabel('Filter by user'), 'All users');
  await admin.getByLabel('Search expenses').fill('Counter fuel');
  await visible(row(admin, 'Counter fuel'));
  await missing(row(admin, 'Owner rental'));
  await admin.getByLabel('Search expenses').fill('');

  // Customer Ledger (All Entries): user & role filters, sorting, and search
  await nav(admin, 'ledger');
  await tab(admin, 'All Entries');
  await visible(row(admin, 'Rs 500'));
  await visible(row(admin, 'Rs 110'));
  await checkSort(admin, 'Bill (Rs)');
  await choose(admin, admin.getByLabel('Filter by role'), 'Admin / Owner');
  await visible(row(admin, 'Rs 500'));
  await missing(row(admin, 'Rs 110'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await choose(admin, admin.getByLabel('Filter by user'), 'scoped');
  await visible(row(admin, 'Rs 110'));
  await missing(row(admin, 'Rs 500'));
  await choose(admin, admin.getByLabel('Filter by user'), 'All users');
  await admin.getByLabel('Search ledger').fill('QA-INVOICE');
  await visible(row(admin, 'Rs 500'));
  await missing(row(admin, 'Rs 110'));
  await admin.getByLabel('Search ledger').fill('');

  // Customers: user & role filters, sorting, and CNIC search
  await nav(admin, 'customers');
  await visible(row(admin, 'Test Fibre'));
  await checkSort(admin, 'Client Name & Phone');
  await choose(admin, admin.getByLabel('Filter by role'), 'Admin / Owner');
  await visible(row(admin, 'Test Fibre'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await choose(admin, admin.getByLabel('Filter by user'), 'Owner / Admin');
  await visible(row(admin, 'Test Fibre'));
  await choose(admin, admin.getByLabel('Filter by user'), 'All users');
  await admin.getByLabel('Search customers').fill('35202-1234567-1');
  await visible(row(admin, 'Test Fibre'));
  assert.equal(await admin.locator('tbody tr').count(), 1);
  await admin.getByLabel('Search customers').fill('');
  pass('Entry tables support user & role filters, aria-sort sorting, and search across Income, Expenses, Ledger and Customers');
}

async function accountRegisterFlow({ admin, cashier, peer }) {
  // 1. Admin creates a new wallet account on Cash & Bank Accounts (/accounts) and records consolidated totals
  await nav(admin, 'accounts');
  await setRange(admin);
  const cashBefore = await accountBalance(admin, 'CASH-OFFICE');
  const bankBefore = await accountBalance(admin, 'BANK-MAIN');
  await btn(admin, 'Add Account').click();
  await choose(admin, admin.locator('#acc-type'), 'Mobile Wallet (JazzCash, Easypaisa)');
  await submit(admin, {
    'acc-code': 'WALLET-QA',
    'acc-name': 'QA EasyPaisa Wallet',
    'acc-ob': '500',
    'acc-od': day,
    'acc-notes': 'QA wallet register',
  });
  await visible(main(admin).getByText('WALLET-QA'));
  assert.equal(await accountBalance(admin, 'WALLET-QA'), 500);
  const grandBefore = await kpiMoney(admin, 'Total Company Funds');
  assert.equal(await main(admin).getByText(/Accountant Registers|Collector Clearing/).count(), 0);
  await screenshot(admin, 'admin-accounts');

  // 2. Cashier submits handover directly to Admin (CASH-OFFICE) on Handovers & Transfers (/transfers), testing over-handover guard first
  await nav(cashier, 'transfers');
  await setRange(cashier);
  await btn(cashier, 'Hand Over Closed Shift').click();
  await cashier.fill('#tx-date', day);
  await cashier.fill('#tx-amount', '500');
  await dialog(cashier).locator('button[type=submit]').click();
  await visible(dialog(cashier).getByRole('alert'));
  await submit(cashier, {
    'tx-date': day,
    'tx-amount': '150',
    'tx-ref': 'BAG-QA-01',
    'tx-notes': 'Evening handover to admin',
  });
  await visible(row(cashier, 'BAG-QA-01').getByText('Pending'));

  // 3. Admin rejects BAG-QA-01 -> Cashier fixes -> Admin accepts directly into open office shift
  await reportMonth(admin);
  await visible(row(handoverQueue(admin), 'BAG-QA-01'));
  await btn(row(handoverQueue(admin), 'BAG-QA-01'), 'Reject').click();
  await admin.fill('#handover-review-note', 'Recount bag slip');
  await btn(dialog(admin), 'Reject Handover').click();
  await missing(dialog(admin));
  await missing(handoverQueue(admin));

  await btn(cashier, 'Refresh').click();
  await visible(row(cashier, 'BAG-QA-01').getByText('Rejected'));
  await visible(row(cashier, 'BAG-QA-01').getByText('Recount bag slip'));
  await btn(row(cashier, 'BAG-QA-01'), 'Fix').click();
  await submit(cashier, { 'tx-amount': '120' });
  await visible(row(cashier, 'BAG-QA-01').getByText('Pending'));

  await visible(row(handoverQueue(admin), 'BAG-QA-01').getByText('120'));
  await screenshot(admin, 'dashboard-handover-approvals');
  await btn(row(handoverQueue(admin), 'BAG-QA-01'), 'Accept').click();
  assert.equal(await admin.inputValue('#handover-settle-date'), day);
  await btn(dialog(admin), 'Accept Handover').click();
  await missing(dialog(admin));
  await missing(handoverQueue(admin));

  // Verify cashier retained float decreased (195 -> 75)
  await nav(cashier, 'reconciliation');
  await cashier.getByLabel('Working date').fill(day);
  await visible(text(cashier, 'Rs 75'));

  // 4. Contra transfer (CASH-OFFICE -> BANK-MAIN Rs 100); retired Settle Collector button absent
  await nav(admin, 'transfers');
  await setRange(admin);
  assert.equal(await btn(admin, 'Settle Collector').count(), 0);
  await btn(admin, 'Contra Transfer').click();
  await choose(admin, admin.locator('#tx-c-from'), /CASH-OFFICE/);
  await choose(admin, admin.locator('#tx-c-to'), /BANK-MAIN/);
  await submit(admin, {
    'tx-date': day,
    'tx-amount': '100',
    'tx-ref': 'CONTRA-QA-01',
    'tx-notes': 'Bank deposit from office safe',
  });
  await visible(row(admin, 'CONTRA-QA-01'));
  await screenshot(admin, 'admin-transfers');

  // Verify exact balance changes and strict conservation of Total Company Funds (zero double-counting)
  await nav(admin, 'accounts');
  await setRange(admin);
  assert.equal(await accountBalance(admin, 'CASH-OFFICE'), cashBefore + 120 - 100);
  assert.equal(await accountBalance(admin, 'BANK-MAIN'), bankBefore + 100);
  assert.equal(await kpiMoney(admin, 'Total Company Funds'), grandBefore);
  assert.equal(await kpiMoney(admin, 'Funds in Transit'), 0);
  await screenshot(admin, 'account-registers-contra');

  // 5. Verify Cashbook Ledger, General Journal & Trial Balance (Dr = Cr)
  await nav(admin, 'cashbook');
  await setRange(admin);
  await visible(row(admin, 'CONTRA-QA-01'));
  await choose(admin, admin.getByLabel('Select cashbook register'), /CASH-OFFICE/);
  await visible(row(admin, 'BAG-QA-01'));
  await visible(row(admin, 'CONTRA-QA-01'));
  await tab(admin, /General Journal/);
  await visible(text(admin, /All balanced/));
  await screenshot(admin, 'admin-journal');
  await tab(admin, /Trial Balance/);
  await admin.fill('#tb-asof', month + '-31');
  await visible(text(admin, /Trial Balance Matched \(Dr = Cr\)/));
  await screenshot(admin, 'admin-trial-balance');

  // 6. Verify Admin Reopen on closed shift and re-close
  await nav(admin, 'reconciliation');
  await admin.getByLabel('Working date').fill(day);
  const peerTeamRow = row(admin.locator('[aria-label="Team registers table"]'), 'peer');
  await visible(btn(peerTeamRow, 'Reopen'));
  await screenshot(admin, 'admin-registers');
  await btn(peerTeamRow, 'Reopen').click();
  await admin.fill('#ro-reason', 'QA audit recount check');
  await btn(dialog(admin), 'Reopen Shift').click();
  await missing(dialog(admin));
  await visible(peerTeamRow.getByText('Open', { exact: true }));
  await nav(peer, 'reconciliation');
  await peer.getByLabel('Working date').fill(day);
  await btn(peer, 'Refresh').click();
  await visible(btn(peer, 'Close Day'));
  await btn(peer, 'Close Day').click();
  await btn(dialog(peer), 'Continue').click();
  await btn(dialog(peer), 'Continue').click();
  await btn(dialog(peer), 'Continue').click();
  await btn(dialog(peer), 'Confirm & Lock Shift').click();
  await missing(dialog(peer));

  // 7. Verify P&L is 100% unchanged after direct handover and contra transfer
  await nav(admin, 'pnl');
  await setRange(admin);
  await checkProfit(admin, [480, 0, 38, 50, 392]);

  // 8. Verify Audit Trail records Cash & bank accounts, Handovers & transfers, and Reopened shift
  await nav(admin, 'audit');
  await choose(admin, admin.getByRole('combobox', { name: 'All modules' }), 'Cash & bank accounts');
  await visible(text(admin, 'QA EasyPaisa Wallet'));
  await choose(admin, admin.getByRole('combobox', { name: 'All modules' }), 'Handovers & transfers');
  await choose(admin, admin.getByRole('combobox', { name: 'All actions' }), 'Accepted');
  await visible(text(admin, /Accepted/).first());
  await choose(admin, admin.getByRole('combobox', { name: 'All modules' }), 'Registers & shifts');
  await choose(admin, admin.getByRole('combobox', { name: 'All actions' }), 'Reopened');
  await visible(text(admin, /Reopened/).first());
  await btn(admin, 'Reset').click();
  pass('2-tier custody (Cashier -> Admin), contra transfer, conservation of funds, Trial Balance, Admin reopen and zero P&L impact verified');
}

async function paginationAndScrollChecks(admin) {
  // Seed 18 extra active customers via the authenticated admin API so we have 28 total (2 pages @ 25, 3 pages @ 10)
  const created = await admin.evaluate(async () => {
    let ok = 0;
    for (let i = 1; i <= 18; i++) {
      const code = `PG-${String(i).padStart(2, '0')}`;
      const res = await fetch('/functions/v1/app/api/customers', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({
          code,
          name: `Page Client ${String(i).padStart(2, '0')}`,
          phone: `0311${String(1000000 + i)}`,
          customer_kind: 'Existing',
          package_speed: '20 Mbps',
          agreed_bill_amount: 1500,
          is_active: true,
        }),
      });
      if (!res.ok) throw new Error(`Seed customer ${code} failed: ${res.status} ${await res.text()}`);
      ok++;
    }
    return ok;
  });
  assert.equal(created, 18);

  // Customers page: default 25 per page, switch to 10, navigate to page 2, verify persistence across reload & Ports tab
  await nav(admin, 'customers');
  await visible(text(admin, /Showing 1–25 of 28 customers/));
  assert.equal(await main(admin).locator('tbody tr').count(), 25);

  await choose(admin, admin.getByLabel('Per page'), '10');
  await visible(text(admin, /Showing 1–10 of 28 customers/));
  assert.equal(await main(admin).locator('tbody tr').count(), 10);

  await admin.getByRole('button', { name: 'Next page' }).click();
  await visible(text(admin, /Showing 11–20 of 28 customers/));
  assert.equal(await admin.getByRole('button', { name: 'Page 2' }).getAttribute('aria-current'), 'page');
  await screenshot(admin, 'admin-customers-paginated');

  await admin.reload();
  await visible(text(admin, /Showing 1–10 of 28 customers/));
  assert.equal(await main(admin).locator('tbody tr').count(), 10);

  await tab(admin, /Ports & OLT/);
  await visible(text(admin, /Showing 1–10 of 28 customers/));
  assert.equal(await main(admin).locator('tbody tr').count(), 10);
  await tab(admin, /All Customers/);
  await admin.getByRole('button', { name: 'Page 2' }).click();
  await visible(text(admin, /Showing 11–20 of 28 customers/));

  // Verify scrolling down and billing via Record recharge keeps both Page 2 and scroll position
  await admin.setViewportSize({ width: 1440, height: 560 });
  const targetName = await main(admin).locator('tbody tr').last().locator('td').nth(2).locator('a').first().innerText();
  const yBeforeCust = await admin.evaluate(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    return window.scrollY;
  });
  assert.ok(yBeforeCust > 200, `Expected scrollable Customers page, got scrollY=${yBeforeCust}`);

  await menu(admin, btn(main(admin).locator('tbody tr').last(), 'Customer actions'), 'Record recharge');
  await admin.fill('#rec-date', day);
  await admin.fill('#rec-bill', '1750');
  await btn(dialog(admin), 'Save & Bill as Pending').click();
  await missing(dialog(admin));
  await visible(admin.getByText(/Recharge billed/));
  await admin.waitForFunction(() => {
    const refreshBtn = document.querySelector('button[aria-label="Refresh"]');
    return refreshBtn && !refreshBtn.hasAttribute('disabled');
  });
  await visible(row(admin, targetName.trim()).getByText('Rs 1,750'));
  await admin.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))));
  const yAfterCust = await admin.evaluate(() => window.scrollY);
  await visible(text(admin, /Showing 11–20 of 28 customers/));
  assert.ok(Math.abs(yAfterCust - yBeforeCust) < 100 && yAfterCust > 150, `Customers scroll jumped on recharge: before=${yBeforeCust}, after=${yAfterCust}`);
  await screenshot(admin, 'admin-customers-billed-scroll-kept');

  // Customer Ledger: inherits 10 per page, verify + Bill on Page 2 keeps both Page 2 and scroll position (gate is paused)
  await nav(admin, 'ledger');
  await visible(text(admin, /Showing 1–10 of \d+ customers/));
  await admin.getByRole('button', { name: 'Page 2' }).click();
  const page2Range = await main(admin).getByText(/Showing 11–20 of \d+ customers/).innerText();
  const yBeforeLed = await admin.evaluate(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    return window.scrollY;
  });
  assert.ok(yBeforeLed > 200, `Expected scrollable Ledger page, got scrollY=${yBeforeLed}`);

  const ledgerLastRow = main(admin).locator('tbody tr').last();
  const ledgerTargetName = (await ledgerLastRow.locator('td').first().locator('a').first().innerText()).trim();
  await btn(ledgerLastRow, '+ Bill').click();
  await visible(admin.getByText(new RegExp(`Billed ${ledgerTargetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)));
  await admin.waitForFunction(() => {
    const refreshBtn = document.querySelector('button[aria-label="Refresh"]');
    return refreshBtn && !refreshBtn.hasAttribute('disabled');
  });
  await visible(row(admin, ledgerTargetName));
  await admin.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))));
  const yAfterLed = await admin.evaluate(() => window.scrollY);
  await visible(text(admin, page2Range));
  assert.ok(Math.abs(yAfterLed - yBeforeLed) < 100 && yAfterLed > 150, `Ledger scroll jumped on + Bill: before=${yBeforeLed}, after=${yAfterLed}`);
  await screenshot(admin, 'admin-ledger-paginated');

  // Searching resets back to page 1
  await admin.getByLabel('Search ledger').fill('Page Client 18');
  await visible(text(admin, /Showing 1–1 of 1 customers/));
  await admin.getByLabel('Search ledger').fill('');

  // Restore viewport and clear stored page size preference
  await admin.evaluate(() => window.localStorage.removeItem('connectel:customers_page_size'));
  await admin.setViewportSize({ width: 1440, height: 960 });
  pass('Client list pagination persists per-page choice and billing/recharging preserves page and scroll position');
}

async function spaRoutingChecks(admin) {
  await nav(admin, 'customers');
  assert.equal(new URL(admin.url()).pathname, '/customers');
  assert.equal(new URL(admin.url()).hash, '');
  assert.match(await admin.title(), /^Customers \| ConnecTEL/);
  await admin.evaluate(() => { window.__spaAlive = 'yes'; });

  await nav(admin, 'ledger');
  assert.equal(new URL(admin.url()).pathname, '/ledger');
  assert.match(await admin.title(), /^Customer Ledger \| ConnecTEL/);
  assert.equal(await admin.evaluate(() => window.__spaAlive), 'yes', 'Sidebar navigation must not reload the document');

  await admin.goBack();
  await admin.waitForURL(base + 'customers');
  await visible(main(admin).locator('h1').filter({ hasText: 'Customers' }));
  assert.equal(await admin.evaluate(() => window.__spaAlive), 'yes', 'Browser Back must stay inside SPA');

  await admin.goForward();
  await admin.waitForURL(base + 'ledger');
  await visible(main(admin).locator('h1').filter({ hasText: 'Customer Ledger' }));
  assert.equal(await admin.evaluate(() => window.__spaAlive), 'yes', 'Browser Forward must stay inside SPA');

  const reloadRes = await admin.reload();
  assert.equal(reloadRes.status(), 200);
  assert.equal(new URL(admin.url()).pathname, '/ledger');
  await visible(main(admin).locator('h1').filter({ hasText: 'Customer Ledger' }));

  await admin.goto(base + '#/settings');
  await admin.waitForURL(base + 'settings');
  assert.equal(new URL(admin.url()).hash, '');
  await visible(main(admin).locator('h1').filter({ hasText: 'Settings' }));
  pass('SPA History API routing uses clean URLs, preserves document across nav/back/forward, updates title, reloads deep links, and migrates legacy #/ URLs');
}

async function settingsAndPermanentDeleteChecks({ admin, cashier }) {
  // Cashier cannot access Settings
  assert.equal(await cashier.locator('aside nav a[href="/settings"]').count(), 0);
  await cashier.goto(base + 'settings');
  await visible(text(cashier, 'Access restricted'));
  await nav(cashier, 'dashboard');

  // Off by default: Delete permanently is hidden on Expenses
  await nav(admin, 'expenses');
  assert.equal(await main(admin).getByRole('button', { name: /^Delete permanently/ }).count(), 0);

  // Admin opens Settings, toggles Permanent Delete ON and pauses Start / Close Day
  await nav(admin, 'settings');
  await screenshot(admin, 'admin-settings-default');
  await admin.locator('#setting-allow-delete').click();
  await admin.locator('#setting-pause-shifts').click();
  await admin.fill('#setting-pause-until', '2099-12-31');
  await btn(admin, 'Save Settings').click();
  await visible(admin.getByText('Settings saved.'));
  await screenshot(admin, 'admin-settings-enabled');

  // Header shift pill hidden & paused banner shown on Registers & Shifts
  await missing(admin.locator('header a[href^="/reconciliation"]'));
  await nav(admin, 'reconciliation');
  await visible(text(admin, /Start \/ Close Day is temporarily paused/));
  await screenshot(admin, 'admin-reconciliation-paused');

  // Admin posts an expense on an unopened date (2031-05-10) with no gate notice, then permanently deletes it + already-voided Owner rental
  const pausedDay = '2031-05-10';
  await nav(admin, 'expenses');
  await btn(admin, 'Add Expense').click();
  await admin.fill('#field-date', pausedDay);
  assert.equal(await dialog(admin).getByText(/not open/i).count(), 0);
  await submit(admin, { 'field-date': pausedDay, 'field-description': 'Paused temp expense', 'field-amount': '77' });
  await visible(row(admin, 'Paused temp expense'));
  await screenshot(admin, 'admin-expenses-delete-enabled');
  await btn(admin, 'Delete permanently Paused temp expense').click();
  await btn(dialog(admin), 'Delete permanently').click();
  await missing(dialog(admin));
  await missing(row(admin, 'Paused temp expense'));

  await admin.getByLabel('Show voided').click();
  await visible(row(admin, 'Owner rental'));
  await btn(admin, 'Delete permanently Owner rental').click();
  await btn(dialog(admin), 'Delete permanently').click();
  await missing(dialog(admin));
  await missing(row(admin, 'Owner rental'));

  // Cashier sees no header pill and can submit handover without closing shift; Admin accepts without open shift
  await cashier.reload();
  await visible(overview(cashier));
  assert.equal(await cashier.locator('header a[href^="/reconciliation"]').count(), 0);
  await nav(cashier, 'transfers');
  await visible(btn(cashier, 'Hand Over Funds'));
  await btn(cashier, 'Hand Over Funds').click();
  await submit(cashier, { 'tx-date': pausedDay, 'tx-amount': '10', 'tx-ref': 'PAUSED-HO-01' });
  await reportMonth(admin, '2031-05', 'May 2031');
  await visible(row(handoverQueue(admin), 'PAUSED-HO-01'));
  await btn(row(handoverQueue(admin), 'PAUSED-HO-01'), 'Accept').click();
  await visible(dialog(admin).getByText(/currently paused/i));
  await btn(dialog(admin), 'Accept Handover').click();
  await missing(dialog(admin));
  await missing(handoverQueue(admin));

  // Audit Trail logs Deleted snapshots
  await nav(admin, 'audit');
  await choose(admin, admin.getByRole('combobox', { name: 'All actions' }), 'Deleted');
  await visible(text(admin, 'Paused temp expense'));
  await visible(text(admin, 'Owner rental'));
  await btn(admin, 'Reset').click();

  // Verify client list pagination and scroll/page preservation while shift gate is paused
  await paginationAndScrollChecks(admin);

  // Turn both toggles back OFF and verify header pill returns
  await nav(admin, 'settings');
  await admin.locator('#setting-allow-delete').click();
  await admin.locator('#setting-pause-shifts').click();
  await btn(admin, 'Save Settings').click();
  await visible(admin.getByText('Settings saved.'));
  await visible(admin.locator('header a[href^="/reconciliation"]'));
  pass('Settings toggles for Permanent Delete and temporary Start/Close Day pause work end-to-end with audit trail');
  await spaRoutingChecks(admin);
}

async function runReports(pages) {
  const { admin, cashier, peer, scoped, readonly, custom } = pages;
  await Promise.all([
    closing(cashier, peer),
    ...[[admin,'Owner','1020','100'], [custom,'Custom','8','40']]
      .map(async ([p, name, cost, received]) => {
        await expense(p, name + ' rental', cost);
        await income(p, name + ' receipt', received);
      }),
  ]);
  await nav(admin, 'salaries');
  await btn(admin, 'Add Salary Payment').click();
  await submit(admin, { 'field-payment_date': day, 'field-employee_name': 'QA payroll',
    'field-amount_paid': '50', 'field-period': month + '-01' });
  await visible(row(admin, 'QA payroll'));
  await nav(admin, 'ledger');
  await visible(row(admin, 'Test Fibre'));
  await btn(admin, 'Add charge').click();
  await choose(admin, admin.locator('#le-customer'), /Test Fibre/);
  await submit(admin, { 'le-date': day, 'le-bill': '500', 'le-paid': '0', 'le-ref': 'QA-INVOICE' });
  await visible(row(admin, 'Test Fibre').getByText(/Rs 500/));
  pass('Admin enters a salary payment and a separate unpaid invoice');
  await Promise.all([
    [admin,'480','1,058','-628','Operating net: Rs -578'],
    [custom,'40','8','32',null], [readonly,'0','0','0',null],
    [scoped,'110','30','80',null], [cashier,'340','30','310',null],
  ].map(async ([p, inc, exp, netVal, opNetHint]) => {
    await reportMonth(p);
    await totals(p, inc, exp, netVal);
    if (opNetHint) await visible(pnlCard(p).getByText(new RegExp(opNetHint)));
    await screenshot(p, [...sessions].find(([, page]) => page === p)[0] + '-dashboard');
  }));
  pass('Dashboard Financial Overview cards (Income, Expenses, Profit/Loss) match role visibility across five sessions with legacy daily table removed');
  // Verify Income & Expense Breakdown cards, Donut/Bar toggle, and Daily trend chart
  const breakdown = admin.locator('[aria-label="Income and expense breakdown"]');
  await visible(breakdown);
  await visible(breakdown.locator('[aria-label="Income by type"]').getByText('Distributor'));
  await visible(breakdown.locator('[aria-label="Income by type"]').getByText('Rs 220'));
  await visible(breakdown.locator('[aria-label="Income by Type donut chart"]'));
  await visible(breakdown.locator('[aria-label="Expenses by category"]').getByText('Uncategorized'));
  await visible(breakdown.locator('[aria-label="Daily income vs expenses"]'));
  await breakdown.scrollIntoViewIfNeeded();
  await screenshot(admin, 'admin-dashboard-breakdown-donut');
  await btn(breakdown, 'Bar').click();
  await visible(breakdown.locator('[aria-label="Income by Type bar chart"]'));
  await visible(breakdown.locator('[aria-label="Expenses by Category bar chart"]'));
  await screenshot(admin, 'admin-dashboard-breakdown-bar');
  await btn(breakdown, 'Donut').click();
  pass('Dashboard Income by Type, Expenses by Category, Donut/Bar chart toggle, and Daily trend graph render with live totals');
  const cashierDays = admin.locator('[aria-label="Cashier day totals"]');
  await visible(row(cashierDays, 'cashier').getByText('Rs 195'));
  await visible(row(cashierDays, 'peer').getByText('Rs 5'));
  assert.deepEqual((await cashierDays.locator('tfoot td').allInnerTexts()).slice(1,4), ['Rs 340','Rs 30','Rs 310']);
  assert.equal(await admin.locator('[aria-label="Accountant register totals"]').count(), 0);
  await screenshot(admin, 'cashier-days');
  pass('Admin sees personal closing counts and cashier-only income, expenses and net');
  await tableFilterSortChecks(admin);
  await profits(pages);
  await audit(pages);
  await accountRegisterFlow(pages);
  await reportMonth(admin, '2031-04', 'Apr 2031');
  // Open cashier's next shift on 2031-04-02 and verify retained Rs 75 carried forward automatically
  await openShift(cashier, '2031-04-02', { expectOpening: '75' });
  await nav(cashier, 'ledger');
  await visible(row(cashier, 'Alpha Traders'));
  await btn(cashier, 'Receive payment').click();
  await choose(cashier, cashier.locator('#qp-customer'), /Alpha Traders/);
  await submit(cashier, { 'qp-date': '2031-04-02', 'qp-amount': '175', 'qp-ref': 'DESK-01' });
  await visible(text(cashier, 'Pending approval'));
  await nav(cashier, 'income');
  assert.equal(await row(cashier, 'DESK-01').count(), 0);
  await visible(row(admin.locator('[aria-label="Cashier approvals"]'), 'Alpha Traders'));
  await decide(admin, 'Alpha Traders');
  await totals(admin, '175', '0', '175');
  await btn(cashier, 'Refresh').click();
  await visible(row(cashier, 'DESK-01'));
  assert.equal(await cashier.locator('tbody tr').filter({ hasText: 'DESK-01' }).count(), 1);
  pass('Admin approval of a cashier subscriber payment posts one receipt and updates the admin dashboard');
  await customerChecks(pages);
  await routeMatrix(pages);
  await settingsAndPermanentDeleteChecks(pages);
  await sessionChecks(admin);
}


try {
  await run();
  assert.deepEqual(errors, []);
  console.log('PASS all role checks');
} catch (error) {
  console.error(error, errors);
  process.exitCode = 1;
  await Promise.all([...sessions].map(async ([name, p]) => {
    if (!p.isClosed()) {
      await screenshot(p, 'failure-' + name);
      await writeFile(join(output, name + '.txt'), await p.locator('body').innerText());
    }
  }));
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify({ checks, errors, overflow: [...overflow] }, null, 2));
  await browser.close();
  await vite.close();
  process.exit(process.exitCode || 0);
}
