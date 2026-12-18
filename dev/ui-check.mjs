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
  await p.locator('nav a[href="#/' + path + '"]:visible').click();
  await p.waitForURL(base + '#/' + path);
  await missing(dialog(p));
  await visible(main(p).locator('h1').first());
  await missing(main(p).locator('div[role=status]'));
  assert.equal(await main(p).getByText('Try again').count(), 0, path);
}
async function addUser(p, username, role, linked = false) {
  await btn(p, 'Add user').click();
  await p.fill('#u-username', username);
  await p.fill('#u-password', password);
  await choose(p, p.locator('#u-role'), role);
  if (linked) await choose(p, p.locator('#u-employee'), /Field One/);
  if (username === 'custom') {
    for (const name of ['Employees view', 'Salaries view', 'Registers & Shifts view', 'Income create', 'Expenses create']) {
      await p.getByRole('checkbox', { name, exact: true }).click();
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
  await addUser(admin, 'collector', /Collector.*Field Staff/, true);
  await addUser(admin, 'peer', /Cashier/);
  await addUser(admin, 'custom', /Custom Permissions/);
  await addUser(admin, 'unlinked', /Collector.*Field Staff/);
  pass('Admin creates linked and unlinked collectors, custom and peer cashier via Users');
  const [accountant, cashier, peer, collector, viewer, custom, unlinked] = await Promise.all([
    login('accountant', 'acct-local-123'), login('cashier', 'cash-local-123'), login('peer'),
    login('collector'), login('viewer', 'view-local-123'), login('custom'), login('unlinked'),
  ]);
  pass('Invalid credentials rejected and eight isolated sign-ins across all roles');
  await nav(unlinked, 'customers');
  await visible(text(unlinked, 'No customers yet'));
  await nav(collector, 'customers');
  await visible(row(collector, 'Test Fibre'));
  assert.equal(await collector.locator('tbody tr').count(), 1);
  assert.doesNotMatch(await main(collector).innerText(), /Alpha Traders|03001234567|35202-1234567-1|Front & Back|Owner note|Private model/);
  await row(collector, 'Test Fibre').locator('a').first().click();
  await visible(text(collector, 'Back to Customers'));
  assert.doesNotMatch(await main(collector).innerText(), /03001234567|35202-1234567-1|CNIC & Identity Documents|Owner note|Private model/);
  assert.equal(await main(collector).locator('img').count(), 0);
  assert.match(await main(collector).innerText(), /\*+4567/);
  await screenshot(collector, 'collector-profile');
  await collector.goto(base + blockedProfile);
  await visible(text(collector, /permission|not found/i));
  pass('Collector assignment, masked phone, CNIC & image redaction, direct unassigned URL rejection and empty scope');
  // Verify strict Start Day gate before any register is opened
  await nav(collector, 'ledger');
  await visible(row(collector, 'Test Fibre'));
  await btn(collector, 'Receive payment').click();
  await collector.fill('#qp-date', day);
  await visible(dialog(collector).getByText(/not open yet/i));
  await collector.fill('#qp-amount', '110');
  await collector.fill('#qp-ref', 'BLOCKED-01');
  await dialog(collector).locator('button[type=submit]').click();
  await visible(dialog(collector).getByText(/not open/i).first());
  await btn(dialog(collector), 'Cancel').click();
  await missing(dialog(collector));
  // Open independent registers for Admin, Accountant, Cashier and Peer
  await Promise.all([admin, accountant, cashier, peer].map((p) => openShift(p, day)));
  pass('Strict Start Day gate blocks entries before opening; Admin, Accountant and Cashiers open independent shifts');
  await Promise.all([admin, accountant, cashier, peer, viewer, custom].map(reportMonth));
  await btn(collector, 'Receive payment').click();
  await submit(collector, { 'qp-date': day, 'qp-amount': '110', 'qp-ref': 'FIELD-01' });
  await nav(collector, 'income');
  await visible(row(collector, 'FIELD-01'));
  await Promise.all([admin, accountant, cashier, peer].map((p) => totals(p, '110', '0', '110')));
  await totals(viewer, '0', '0', '0');
  await totals(custom, '0', '0', '0');
  await reportMonth(collector);
  await totals(collector, '110', '0', '110');
  pass('Collector payment syncs to income and open dashboards without a reload');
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
  await decide(accountant, 'Counter fuel', true);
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
  await visible(row(accountant, 'Counter receipt').getByText('Rs 220'));
  await screenshot(accountant, 'accountant-review');
  await decide(accountant, 'Counter fuel');
  await missing(row(admin.locator('[aria-label="Cashier approvals"]'), 'Counter fuel'));
  await decide(admin, 'Counter receipt');
  await totals(peer, '330', '25', '305');
  pass('Custom ISP types, distributor required, rejection, correction and approval before live dashboard posting');
  await expense(peer, 'Peer fuel', '5');
  await income(peer, 'Peer receipt', '10');
  await decide(admin, 'Peer fuel');
  await decide(accountant, 'Peer receipt');
  await totals(accountant, '340', '30', '310');
  pass('Admin and Accountant can each finalize a submission independently, with one posting across sessions');
  await totals(admin, '340', '30', '310');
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
  await runReports({ admin, accountant, cashier, peer, collector, viewer, custom });
}

const routes = ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'employees', 'salaries', 'reconciliation', 'accounts', 'transfers', 'cashbook', 'pnl', 'audit', 'users'];
const allowed = {
  admin: routes,
  accountant: routes.slice(0, -1),
  viewer: routes.slice(0, -1),
  cashier: ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'reconciliation', 'transfers', 'cashbook'],
  collector: ['dashboard', 'customers', 'ledger', 'income', 'expenses'],
  custom: ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'cashbook', 'pnl', 'audit'],
};
const writes = {
  customers: 'Add customer', ledger: 'Add charge', income: 'Add Income', expenses: 'Add Expense',
  employees: 'Add employee', salaries: 'Add Salary Payment', users: 'Add user',
};
const editors = {
  admin: Object.keys(writes), accountant: Object.keys(writes).filter((k) => k !== 'users'),
  cashier: ['ledger', 'income', 'expenses'], collector: ['ledger'], viewer: [], custom: ['income', 'expenses'],
};

async function routesFor(name, p, width) {
  await p.setViewportSize({ width, height: 920 });
  for (const path of routes) {
    const permitted = allowed[name].includes(path);
    assert.equal(await p.locator('aside nav a[href="#/' + path + '"]').count(), Number(permitted), name + ' nav ' + path);
    if (!permitted) {
      await p.goto(base + '#/' + path);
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
      const labels = path === 'income' ? ['Owner receipt', 'Accounts receipt', 'Counter receipt', 'Custom receipt']
        : ['Accounts rental', 'Counter fuel', 'Custom rental'];
      const visibleNames = { admin: labels, accountant: labels.filter((v) => /^(Counter|Accounts)/.test(v)),
        cashier: labels.filter((v) => v.startsWith('Counter')), custom: labels.filter((v) => v.startsWith('Custom')),
        viewer: [], collector: [] };
      for (const label of labels) assert.equal(content.includes(label), visibleNames[name].includes(label), name + ' ' + label);
    }
    if (writes[path]) {
      assert.equal(await btn(p, writes[path]).isVisible(), editors[name].includes(path), name + ' ' + path + ' action');
    }
    if (name === 'viewer') {
      assert.equal(await main(p).getByRole('button', { name: /^(Edit|Void|Receive(?: |$)|Record |Start Day|Close Day|Add |Reopen|Hand Over|Issue Opening Float|Contra Transfer|Manual Journal Entry|Settle Collector|Reverse Entry)/ }).count(), 0, path);
    }
    const initialOverflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (initialOverflow > 1) overflow.add(name + ' ' + width + ' ' + path + ' initial +' + initialOverflow);
    if (path === 'ledger') {
      for (const section of [/New Customers/, /Shifted Customers/, /Pending \(/, 'All Entries']) await tab(p, section);
    }
    if (path === 'income') await tab(p, /Pendings Date by Date/);
    if (path === 'customers' && name !== 'collector') await tab(p, /Ports & OLT/);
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

async function profits({ admin, accountant, custom, viewer }) {
  await Promise.all([
    [admin, [540,0,1078,50,-588]], [accountant, [400,0,50,50,300]],
    [custom, [40,0,8,0,32]], [viewer, [0,0,0,0,0]],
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
  await checkProfit(admin, [500,0,1078,0,-578]);
  await tab(admin, 'Daily salary accruals');
  await btn(admin, 'Add daily accrual').click();
  await submit(admin, { 'field-date': day, 'field-salary_expense': '44' });
  await visible(row(admin, '16-03-2031'));
  await tab(admin, 'Report');
  await checkProfit(admin, [500,0,1078,44,-622]);
  await screenshot(admin, 'invoice-loss');
  await choose(admin, admin.getByLabel('Group by', { exact: true }), 'Year');
  await visible(row(admin, /^2031/));
  await checkProfit(admin, [500,0,1078,44,-622]);
  pass('Invoice P&L counts the unpaid invoice once and applies the accrual across month and year groupings');
}


async function audit({ admin, accountant, custom, viewer }) {
  await nav(admin, 'expenses');
  await btn(admin, 'Void Owner rental').click();
  await btn(dialog(admin), 'Cancel').click();
  await btn(admin, 'Void Owner rental').click();
  await btn(dialog(admin), 'Void Expense').click();
  await missing(row(admin, 'Owner rental'));
  await admin.getByLabel('Show voided').click();
  await visible(row(admin, 'Owner rental'));
  await reportMonth(admin);
  await totals(admin, '540', '58', '432');
  await visible(pnlCard(admin).getByText(/Operating net: Rs 482/));
  await nav(admin, 'pnl');
  await admin.getByLabel('To date').fill(month + '-31');
  await admin.getByLabel('From date').fill(month + '-01');
  await checkProfit(admin, [540,0,58,50,432]);
  pass('Admin cancels then confirms a void. Dashboard and P&L exclude the voided expense');
  await Promise.all([admin, accountant, custom, viewer].map((p) => nav(p, 'audit')));
  await visible(text(viewer, 'No matching events'));
  await visible(text(custom, 'Custom rental'));
  await visible(text(accountant, 'Counter fuel'));
  await visible(text(admin, 'Sign-in failed'));
  await visible(text(admin, 'Assignment changed'));
  await visible(text(admin, 'Voided'));
  assert.doesNotMatch(await main(custom).innerText(), /Accounts rental|Counter fuel|Owner rental/);
  assert.doesNotMatch(await main(accountant).innerText(), /Owner rental|Custom rental|Sign-in failed/);
  assert.doesNotMatch(await main(admin).textContent(), /wrong-pass-123|qa-user-local-123|password_hash|admin-local-123/);
  await accountant.getByLabel('Search audit history').fill('Owner rental');
  await visible(text(accountant, 'No matching events'));
  // Test Audit role filter
  await choose(admin, admin.getByLabel('Filter by role'), 'Cashier / Entry');
  await visible(text(admin, 'Counter fuel'));
  assert.doesNotMatch(await main(admin).innerText(), /Owner rental/);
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
  const { admin, collector } = pages;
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
    const shared = ['admin', 'accountant', 'cashier', 'collector'].includes(name);
    const count = shared ? 4 : 0;
    assert.equal(await main(p).locator('tbody tr').count(), count, name + ' profile ledger');
    const records = await main(p).innerText();
    assert.equal(records.includes('Rs 300'), shared, name + ' pending recharge bill');
    assert.equal(records.includes('Rs 345'), shared, name + ' recharge payment');
    assert.equal(records.includes('Rs 500'), shared, name + ' invoice');
    assert.equal(records.includes('Rs 110'), shared, name + ' payment');
    if (name === 'accountant') {
      assert.equal(await btn(row(p, 'Owner recharge'), 'Edit ledger entry').count(), 0, 'accountant cannot edit admin ledger row');
      assert.equal(await btn(row(p, 'QA-INVOICE'), 'Edit ledger entry').count(), 1, 'accountant can edit own ledger row');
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
  await nav(collector, 'customers');
  await visible(text(collector, 'No customers yet'));
  await nav(collector, 'income');
  await visible(text(collector, 'No receivings found'));
  assert.doesNotMatch(await main(collector).innerText(), /Test Fibre|FIELD-01/);
  await nav(admin, 'audit');
  await visible(text(admin, /1–50 of /));
  await btn(admin, 'Next').click();
  await visible(text(admin, /51–/));
  await visible(text(admin, 'Sign-in failed'));
  await btn(admin, 'Previous').click();
  await visible(text(admin, /1–50 of /));
  pass('Removing assignments removes collector access. Audit pagination preserves the oldest events');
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
  pass('Deactivation invalidates an existing collector session and reactivation permits a fresh login');
  await Promise.all([...sessions.values()].map(async (p) => {
    await btn(p, 'Sign out').click();
    await visible(p.locator('#username'));
    await p.reload();
    await visible(p.locator('#username'));
  }));
  pass('All eight sessions sign out and remain signed out after reload');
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
  await visible(row(admin, 'Accounts rental'));
  await visible(row(admin, 'Counter fuel'));
  await checkSort(admin, 'Amount');
  await choose(admin, admin.getByLabel('Filter by role'), 'Cashier / Entry');
  await visible(row(admin, 'Counter fuel'));
  await missing(row(admin, 'Accounts rental'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await choose(admin, admin.getByLabel('Filter by user'), 'Accountant');
  await visible(row(admin, 'Accounts rental'));
  await missing(row(admin, 'Counter fuel'));
  await choose(admin, admin.getByLabel('Filter by user'), 'All users');
  await admin.getByLabel('Search expenses').fill('Counter fuel');
  await visible(row(admin, 'Counter fuel'));
  await missing(row(admin, 'Accounts rental'));
  await admin.getByLabel('Search expenses').fill('');

  // Customer Ledger (All Entries): user & role filters, sorting, and search
  await nav(admin, 'ledger');
  await tab(admin, 'All Entries');
  await visible(row(admin, 'Rs 500'));
  await visible(row(admin, 'Rs 110'));
  await checkSort(admin, 'Bill (Rs)');
  await choose(admin, admin.getByLabel('Filter by role'), 'Accountant');
  await visible(row(admin, 'Rs 500'));
  await missing(row(admin, 'Rs 110'));
  await choose(admin, admin.getByLabel('Filter by role'), 'All roles');
  await choose(admin, admin.getByLabel('Filter by user'), 'collector');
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

async function accountRegisterFlow({ admin, accountant, cashier, peer }) {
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
  await visible(text(admin, /Collector Clearing/));
  await screenshot(admin, 'admin-accounts');

  // 2. Cashier submits handover to Accountant on Handovers & Transfers (/transfers), testing over-handover guard first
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
    'tx-notes': 'Evening handover to accountant',
  });
  await visible(row(cashier, 'BAG-QA-01').getByText('Pending'));

  // 3. Only designated recipient (Accountant) sees BAG-QA-01; rejects -> Cashier fixes -> Accountant accepts into open shift
  await reportMonth(admin);
  await reportMonth(accountant);
  await visible(row(handoverQueue(accountant), 'BAG-QA-01'));
  assert.equal(await row(handoverQueue(admin), 'BAG-QA-01').count(), 0, 'Admin must not see cashier handover addressed to Accountant');
  await btn(row(handoverQueue(accountant), 'BAG-QA-01'), 'Reject').click();
  await accountant.fill('#handover-review-note', 'Recount bag slip');
  await btn(dialog(accountant), 'Reject Handover').click();
  await missing(dialog(accountant));
  await missing(handoverQueue(accountant));

  await btn(cashier, 'Refresh').click();
  await visible(row(cashier, 'BAG-QA-01').getByText('Rejected'));
  await visible(row(cashier, 'BAG-QA-01').getByText('Recount bag slip'));
  await btn(row(cashier, 'BAG-QA-01'), 'Fix').click();
  await submit(cashier, { 'tx-amount': '120' });
  await visible(row(cashier, 'BAG-QA-01').getByText('Pending'));

  await visible(row(handoverQueue(accountant), 'BAG-QA-01').getByText('120'));
  await screenshot(accountant, 'accountant-handover-queue');
  await btn(row(handoverQueue(accountant), 'BAG-QA-01'), 'Accept').click();
  assert.equal(await accountant.inputValue('#handover-settle-date'), day);
  await btn(dialog(accountant), 'Accept Handover').click();
  await missing(dialog(accountant));
  await missing(handoverQueue(accountant));

  // Verify cashier retained float decreased (195 -> 75)
  await nav(cashier, 'reconciliation');
  await cashier.getByLabel('Working date').fill(day);
  await visible(text(cashier, 'Rs 75'));

  // 4. Accountant closes personal Cash Register (0 + 60 income + 120 handover - 20 expense - 50 salary = 110) and hands over 80 to Admin
  await nav(accountant, 'reconciliation');
  await accountant.getByLabel('Working date').fill(day);
  await visible(btn(accountant, 'Close Day'));
  await btn(accountant, 'Close Day').click();
  await visible(dialog(accountant).getByText(/All checks passed/));
  await btn(dialog(accountant), 'Continue').click();
  assert.equal(await accountant.inputValue('#cd-cash'), '110');
  await btn(dialog(accountant), 'Continue').click();
  await visible(dialog(accountant).getByText(/zero variance/i));
  await btn(dialog(accountant), 'Continue').click();
  await accountant.fill('#cd-ho-cash', '80');
  await accountant.fill('#cd-ref', 'SAFE-QA-01');
  await visible(dialog(accountant).getByText('Rs 30'));
  await btn(dialog(accountant), 'Confirm & Lock Shift').click();
  await missing(dialog(accountant));
  await visible(main(accountant).getByText('Locked', { exact: true }));
  await screenshot(accountant, 'accountant-closing');

  // Admin accepts Accountant's handover on Dashboard
  await visible(row(handoverQueue(admin), 'SAFE-QA-01').getByText('80'));
  await screenshot(admin, 'dashboard-handover-approvals');
  await btn(row(handoverQueue(admin), 'SAFE-QA-01'), 'Accept').click();
  assert.equal(await admin.inputValue('#handover-settle-date'), day);
  await btn(dialog(admin), 'Accept Handover').click();
  await missing(dialog(admin));
  await missing(handoverQueue(admin));

  // 5. Contra transfer (CASH-OFFICE -> BANK-MAIN Rs 100) + Collector settlement (Rs 110 -> CASH-OFFICE)
  await nav(admin, 'transfers');
  await setRange(admin);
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
  await btn(admin, 'Settle Collector').click();
  await submit(admin, {
    'tx-date': day,
    'tx-amount': '110',
    'tx-ref': 'COLL-SET-01',
    'tx-notes': 'Field collection settled',
  });
  await visible(row(admin, 'COLL-SET-01'));
  await screenshot(admin, 'admin-transfers');

  // Verify exact balance changes and strict conservation of Total Company Funds (zero double-counting)
  await nav(admin, 'accounts');
  await setRange(admin);
  assert.equal(await accountBalance(admin, 'CASH-OFFICE'), cashBefore + 80 - 100 + 110);
  assert.equal(await accountBalance(admin, 'BANK-MAIN'), bankBefore + 100);
  assert.equal(await kpiMoney(admin, 'Total Company Funds'), grandBefore);
  assert.equal(await kpiMoney(admin, 'Funds in Transit'), 0);
  await screenshot(admin, 'account-registers-contra');

  // 6. Verify Cashbook Ledger, General Journal & Trial Balance (Dr = Cr)
  await nav(admin, 'cashbook');
  await setRange(admin);
  await visible(row(admin, 'CONTRA-QA-01'));
  await choose(admin, admin.getByLabel('Select cashbook register'), /CASH-OFFICE/);
  await visible(row(admin, 'SAFE-QA-01'));
  await visible(row(admin, 'CONTRA-QA-01'));
  await visible(row(admin, 'COLL-SET-01'));
  await tab(admin, /General Journal/);
  await visible(text(admin, /All balanced/));
  await screenshot(admin, 'admin-journal');
  await tab(admin, /Trial Balance/);
  await admin.fill('#tb-asof', month + '-31');
  await visible(text(admin, /Trial Balance Matched \(Dr = Cr\)/));
  await screenshot(admin, 'admin-trial-balance');

  // 7. Verify Supervisor Reopen on closed shift and re-close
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

  // 8. Verify P&L is 100% unchanged after 3-tier handovers, contra transfer, and collector settlement
  await nav(admin, 'pnl');
  await setRange(admin);
  await checkProfit(admin, [540, 0, 58, 50, 432]);

  // 9. Verify Audit Trail records Cash & bank accounts, Handovers & transfers, and Reopened shift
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
  pass('3-tier custody (Cashier -> Accountant -> Admin), recipient lock, contra, collector settlement, conservation of funds, Trial Balance, supervisor reopen and zero P&L impact verified');
}

async function runReports(pages) {
  const { admin, accountant, cashier, peer, collector, viewer, custom } = pages;
  await Promise.all([
    closing(cashier, peer),
    ...[[admin,'Owner','1020','100'], [accountant,'Accounts','20','60'], [custom,'Custom','8','40']]
      .map(async ([p, name, cost, received]) => {
        await expense(p, name + ' rental', cost);
        await income(p, name + ' receipt', received);
      }),
  ]);
  await nav(accountant, 'salaries');
  await btn(accountant, 'Add Salary Payment').click();
  await submit(accountant, { 'field-payment_date': day, 'field-employee_name': 'QA payroll',
    'field-amount_paid': '50', 'field-period': month + '-01' });
  await visible(row(accountant, 'QA payroll'));
  await nav(accountant, 'ledger');
  await visible(row(accountant, 'Test Fibre'));
  await btn(accountant, 'Add charge').click();
  await choose(accountant, accountant.locator('#le-customer'), /Test Fibre/);
  await submit(accountant, { 'le-date': day, 'le-bill': '500', 'le-paid': '0', 'le-ref': 'QA-INVOICE' });
  await visible(row(accountant, 'Test Fibre').getByText(/Rs 500/));
  pass('Accountant enters a salary payment and a separate unpaid invoice');
  await Promise.all([
    [admin,'540','1,078','-588','Operating net: Rs -538'], [accountant,'400','50','300','Operating net: Rs 350'],
    [custom,'40','8','32',null], [viewer,'0','0','0',null],
    [collector,'110','0','110',null], [cashier,'340','30','310',null],
  ].map(async ([p, inc, exp, netVal, opNetHint]) => {
    await reportMonth(p);
    await totals(p, inc, exp, netVal);
    if (opNetHint) await visible(pnlCard(p).getByText(new RegExp(opNetHint)));
    await screenshot(p, [...sessions].find(([, page]) => page === p)[0] + '-dashboard');
  }));
  pass('Dashboard Financial Overview cards (Income, Expenses, Profit/Loss) match role visibility across six roles with legacy daily table removed');
  const cashierDays = admin.locator('[aria-label="Cashier day totals"]');
  await visible(row(cashierDays, 'cashier').getByText('Rs 195'));
  await visible(row(cashierDays, 'peer').getByText('Rs 5'));
  assert.deepEqual((await cashierDays.locator('tfoot td').allInnerTexts()).slice(1,4), ['Rs 230','Rs 30','Rs 200']);
  await visible(row(admin.locator('[aria-label="Accountant register totals"]'), 'accountant'));
  await screenshot(admin, 'cashier-days');
  pass('Admin sees both personal closing counts and cashier-only income, expenses and net');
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
  await nav(accountant, 'dashboard');
  await decide(accountant, 'Alpha Traders');
  await missing(row(admin.locator('[aria-label="Cashier approvals"]'), 'Alpha Traders'));
  await totals(admin, '175', '0', '175');
  await btn(cashier, 'Refresh').click();
  await visible(row(cashier, 'DESK-01'));
  assert.equal(await cashier.locator('tbody tr').filter({ hasText: 'DESK-01' }).count(), 1);
  pass('Accountant approval of a cashier subscriber payment posts one receipt and updates the admin dashboard');
  await customerChecks(pages);
  await routeMatrix(pages);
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
