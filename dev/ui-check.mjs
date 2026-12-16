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
const daily = (p) => p.locator('table[aria-label="Daily income and expenses"]');
const screenshot = (p, name) => p.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
function pass(message) {
  console.log('PASS', message);
  checks.push(message);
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
  p.setDefaultTimeout(12000);
  sessions.set(name, p);
  p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
  p.on('response', (r) => { if (r.status() >= 500) errors.push(name + ' ' + r.status() + ' ' + r.url()); });
  await p.goto(base);
  if (name === 'admin') {
    await signIn(p, name, 'wrong-pass-123');
    await visible(p.getByText('Incorrect username or password.'));
  }
  await signIn(p, name, pw);
  await visible(daily(p));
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
    for (const name of ['Employees view', 'Salaries view', 'Day Start & Closing view', 'Income create', 'Expenses create']) {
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
async function reportMonth(p) {
  if (!p.url().endsWith('/dashboard')) await nav(p, 'dashboard');
  await p.getByLabel('Reporting month').fill(month);
  await visible(daily(p).getByText('Mar 2031'));
}
async function totals(p, ...values) {
  await visible(daily(p).locator('tfoot tr').filter({ hasText: 'Mar 2031' }));
  await p.waitForFunction((expected) => {
    const cells = Array.from(document.querySelectorAll('table[aria-label="Daily income and expenses"] tfoot td'));
    return cells.slice(1).map((el) => el.innerText).join('|') === expected;
  }, values.join('|'));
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
  await submit(admin, { 'c-code': 'QA02', 'c-name': 'Test Fibre', 'c-phone': '03001234567', 'c-agreed': '750',
    'c-abd': day, 'c-rdate': day, 'c-pkg': '20 Mbps', 'c-router': 'Private model', 'c-notes': 'Owner note' });
  await visible(row(admin, 'Test Fibre'));
  const blockedProfile = await row(admin, 'Alpha Traders').locator('a').first().getAttribute('href');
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
  assert.doesNotMatch(await main(collector).innerText(), /Alpha Traders|03001234567|Owner note|Private model/);
  await row(collector, 'Test Fibre').locator('a').first().click();
  await visible(text(collector, 'Back to Customers'));
  assert.doesNotMatch(await main(collector).innerText(), /03001234567|Owner note|Private model/);
  assert.match(await main(collector).innerText(), /\*+4567/);
  await screenshot(collector, 'collector-profile');
  await collector.goto(base + blockedProfile);
  await visible(text(collector, /permission|not found/i));
  pass('Collector assignment, masked profile, direct unassigned URL rejection and empty scope');
  await Promise.all([admin, accountant, cashier, peer, viewer, custom].map(reportMonth));
  await nav(collector, 'ledger');
  await visible(row(collector, 'Test Fibre'));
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

const routes = ['dashboard', 'customers', 'ledger', 'income', 'expenses', 'employees', 'salaries', 'reconciliation', 'pnl', 'audit', 'users'];
const allowed = {
  admin: routes,
  accountant: routes.slice(0, -1),
  viewer: routes.slice(0, -1),
  cashier: [...routes.slice(0, 5), 'reconciliation'],
  collector: routes.slice(0, 5),
  custom: [...routes.slice(0, 5), 'pnl', 'audit'],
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
    if (path === 'dashboard') await visible(daily(p));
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
      assert.equal(await main(p).getByRole('button', {name: /^(Edit |Void |Receive(?: |$)|Record |Start Day|Close Day|Add )/}).count(), 0, path);
    }
    const initialOverflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (initialOverflow > 1) overflow.add(name + ' ' + width + ' ' + path + ' initial +' + initialOverflow);
    if (path === 'ledger') {
      for (const section of [/New Customers/, /Shifted Customers/, /Pending \(/, 'All Entries']) await tab(p, section);
    }
    if (path === 'income') await tab(p, /Pendings Date by Date/);
    if (path === 'customers' && name !== 'collector') await tab(p, /Ports & OLT/);
    if (path === 'reconciliation') {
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
  await totals(admin, '540', '58', '482');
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
  pass('Audit shows the actor, before and after values, version, assignments, failed login and void within role limits');
}


async function closing(cashier, peer) {
  await nav(cashier, 'reconciliation');
  await cashier.getByLabel('Working date').fill(day);
  await visible(text(cashier, /Counter fuel/));
  await btn(cashier, 'Start Day').click();
  await visible(btn(dialog(cashier), 'Sync from Register'));
  await submit(cashier, { 'open-cash': '100', 'open-bank': '0' });
  await visible(btn(cashier, 'Edit Day Start'));
  await btn(cashier, 'Close Day').click();
  await btn(dialog(cashier), 'Sync from Register').click();
  assert.ok(!await cashier.locator('#in-cash').isEditable());
  assert.equal(await cashier.inputValue('#in-cash'), '220');
  assert.equal(await cashier.inputValue('#out-cash'), '25');
  await submit(cashier, { 'act-cash': '295', 'act-bank': '0', 'dc-notes': 'QA balanced' });
  await visible(btn(cashier, 'Update Closing'));
  await nav(peer, 'reconciliation');
  await peer.getByLabel('Working date').fill(day);
  await visible(text(peer, /Peer fuel/));
  await visible(text(peer, 'Not Started'));
  assert.doesNotMatch(await main(peer).innerText(), /Counter fuel|QA balanced/);
  await btn(peer, 'Start Day').click();
  await visible(btn(dialog(peer), 'Sync from Register'));
  await submit(peer, { 'open-cash': '15', 'open-bank': '0' });
  await visible(btn(peer, 'Edit Day Start'));
  await btn(peer, 'Close Day').click();
  await btn(dialog(peer), 'Sync from Register').click();
  assert.equal(await peer.inputValue('#in-cash'), '10');
  assert.equal(await peer.inputValue('#out-cash'), '5');
  await submit(peer, { 'act-cash': '20', 'act-bank': '0' });
  await visible(btn(peer, 'Update Closing'));
  await screenshot(peer, 'peer-closing');
  await peer.getByLabel('To date').fill(month + '-31');
  await missing(main(peer).locator('div[role=status]'));
  await peer.getByLabel('From date').fill(month + '-01');
  await visible(peer.getByRole('tab', { name: 'Saved Snapshots (1)' }));
  await tab(peer, 'Saved Snapshots (1)');
  await visible(row(peer, '16-03-2031'));
  await visible(btn(peer, 'Edit snapshot ' + day));
  pass('Two cashiers independently open and close the same date using only their own approved entries');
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
  await menu(admin, btn(row(admin, 'Test Fibre'), 'Customer actions'), 'Record recharge');
  await submit(admin, { 'rec-date': day, 'rec-amt': '345', 'rec-by': 'Owner recharge' });
  await nav(admin, 'income');
  await visible(row(admin, 'Owner recharge').getByText('Rs 345'));
  assert.equal(await btn(row(admin, 'Owner recharge'), 'Income row actions').count(), 0);
  await Promise.all(Object.keys(allowed).map(async (name) => {
    const p = pages[name];
    await nav(p, 'customers');
    await p.getByLabel('Search customers').fill('Test Fibre');
    await row(p, 'Test Fibre').locator('a').first().click();
    await visible(text(p, 'Back to Customers'));
    const count = { admin: 3, accountant: 2, cashier: 1, collector: 1, viewer: 0, custom: 0 }[name];
    assert.equal(await main(p).locator('tbody tr').count(), count, name + ' profile ledger');
    const records = await main(p).innerText();
    assert.equal(records.includes('Rs 345'), name === 'admin', name + ' recharge');
    assert.equal(records.includes('Rs 500'), count >= 2, name + ' invoice');
    assert.equal(records.includes('Rs 110'), count >= 1, name + ' payment');
  }));
  await btn(row(admin, 'Owner recharge'), 'Void ledger entry').click();
  await btn(dialog(admin), 'Void Entry').click();
  await missing(row(admin, 'Owner recharge'));
  await nav(admin, 'income');
  await visible(row(admin, 'FIELD-01'));
  assert.equal(await row(admin, 'Owner recharge').count(), 0);
  pass('Port settings persist. Each profile shows the permitted ledger and voiding a recharge removes its mirrored receipt');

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
  await visible(daily(unlinked));
  pass('Deactivation invalidates an existing collector session and reactivation permits a fresh login');
  await Promise.all([...sessions.values()].map(async (p) => {
    await btn(p, 'Sign out').click();
    await visible(p.locator('#username'));
    await p.reload();
    await visible(p.locator('#username'));
  }));
  pass('All eight sessions sign out and remain signed out after reload');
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
    [admin,'540','1,078','-538'], [accountant,'400','50','350'], [custom,'40','8','32'],
    [viewer,'0','0','0'], [collector,'110','0','110'], [cashier,'340','30','310'],
  ].map(async ([p, ...expected]) => {
    await reportMonth(p);
    await totals(p, ...expected);
    await btn(p, 'Show all days').click();
    assert.equal(await daily(p).locator('tbody tr').count(), 31);
    const entry = daily(p).locator('tbody tr').filter({ hasText: '16-03-2031' });
    assert.deepEqual((await entry.locator('td').allInnerTexts()).slice(1), expected);
    await btn(p, 'Hide empty days').click();
    await screenshot(p, [...sessions].find(([, page]) => page === p)[0] + '-dashboard');
  }));
  pass('Daily income, expenses and net match role visibility across six roles');
  const cashierDays = admin.locator('[aria-label="Cashier day totals"]');
  await visible(row(cashierDays, 'cashier').getByText('Rs 295'));
  await visible(row(cashierDays, 'peer').getByText('Rs 20'));
  assert.deepEqual((await cashierDays.locator('tfoot td').allInnerTexts()).slice(1,4), ['Rs 230','Rs 30','Rs 200']);
  await screenshot(admin, 'cashier-days');
  pass('Admin sees both personal closing counts and cashier-only income, expenses and net');
  await profits(pages);
  await audit(pages);
  await nav(admin, 'dashboard');
  await admin.getByLabel('Reporting month').fill('2031-04');
  await visible(daily(admin).getByText('Apr 2031'));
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
  await admin.waitForFunction(() => document.querySelector('table[aria-label="Daily income and expenses"] tfoot')?.innerText.includes('175'));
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
