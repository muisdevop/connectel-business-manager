// Generic resource CRUD over the proven DB subset:
//   select/eq/limit/order, insertIfAbsent(onConflict), update().eq()
// No delete (soft-void via update), versioned writes. Date filtering/sorting in JS.
// RBAC is enforced here on every operation; ownership/version are write predicates.
import { AppError, errorJson, json, readJson, rows } from './http.mjs';
import {
  RESOURCES, INCOME_TYPES, DEFAULT_DISTRIBUTORS, RECHARGE_STATUSES, validateFields, serializeFields, deserializeFields, incomeTypeForCharge, chargeKindForIncomeType,
} from './domain.mjs';
import {
  can, canEditRow, redactCustomerRow, redactIncomeRow, redactLedgerRow, resolveAssignedOnly, resolveLimitedVisibility, canSeeFinance, FINANCIAL_TABLES, posted, registerOwner, visibleRow,
} from './rbac.mjs';
import { recordEvent } from './audit.mjs';
import {
  computeAccountRegistersFromJournal, computeCustodyBalancesFromJournal, inRange, pkToday, reconciliationForDate, round2,
} from './calc.mjs';
import {
  pickDefaultAccount, purgeJournalBySource, syncAccountOpeningJournal, syncExpenseJournal, syncIncomeJournal,
  syncInvoiceJournal, syncSalaryJournal, syncTransferJournal,
} from './journal.mjs';
import {
  assertOwnerRegisterOpen, assertRegisterNotClosedForOwner, assertRegisterOpen,
  canUserReviewTransfer, findOwnerSession, isSessionClosed, loadFullAccountingData,
} from './register-sessions.mjs';
import { sha256Hex } from './sessions.mjs';
import { isShiftGatePaused, loadSystemSettings } from './settings.mjs';

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function dateFieldOf(spec) {
  if (spec.fields.date) return 'date';
  if (spec.fields.payment_date) return 'payment_date';
  if (spec.fields.month) return 'month';
  return null;
}

// Public shape: everything except the internal idempotency fingerprint.
function present(row) {
  const { fingerprint, financial_role, ...rest } = row;
  return rest;
}

async function loadUserMap(db) {
  const users = rows(await db.from('users').select('id,username,display_name,role'));
  return new Map(users.map((u) => [u.id, u]));
}

async function allowedCustomerSet(db, user) {
  if (!resolveAssignedOnly(user)) return null;
  if (!user.employee_id) return new Set();
  const customers = rows(await db.from('customers').select('id,assigned_employee_id,voided'));
  return new Set(
    customers.filter((c) => !c.voided && c.assigned_employee_id === user.employee_id).map((c) => c.id),
  );
}

function isRowAllowedForScopedUser(resource, row, allowed, user) {
  if (!allowed) return true;
  if (resource === 'customers') return !row.voided && allowed.has(row.id);
  if (resource === 'ledger') return Boolean(row.customer_id && allowed.has(row.customer_id));
  if (resource === 'income') {
    return Boolean((row.customer_id && allowed.has(row.customer_id)) || (!row.customer_id && row.created_by === user.id));
  }
  return true;
}

function canReadRow(resource, row, allowed, user) {
  return visibleRow(user, RESOURCES[resource].table, row) && isRowAllowedForScopedUser(resource, row, allowed, user);
}

function writerLevel(table, user) {
  return FINANCIAL_TABLES.includes(table) || table === 'employees' ? { financial_role: user.role } : {};
}

function applyVisibility(user, resource, row, userMap = null, { includeImages = false, accountMap = null } = {}) {
  const clean = present(row);
  if (userMap) {
    const creator = row.created_by ? userMap.get(row.created_by) : null;
    const reviewer = row.reviewed_by ? userMap.get(row.reviewed_by) : null;
    const spec = RESOURCES[resource];
    const byFallback = spec?.byField && typeof row[spec.byField] === 'string' ? row[spec.byField] : '';
    clean.created_by_name = creator?.display_name || creator?.username || byFallback || '';
    clean.created_by_username = creator?.username || '';
    clean.created_by_role = row.financial_role || creator?.role || '';
    if (row.reviewed_by) {
      clean.reviewed_by_name = reviewer?.display_name || reviewer?.username || '';
    }
  }
  if (accountMap && row.account_id) {
    const acct = accountMap.get(row.account_id);
    if (acct) {
      clean.account_name = acct.name;
      clean.account_code = acct.code;
    }
  }
  if (resource === 'customers') {
    clean.has_cnic_front = Boolean(row.cnic_front_image);
    clean.has_cnic_back = Boolean(row.cnic_back_image);
    if (!includeImages) {
      delete clean.cnic_front_image;
      delete clean.cnic_back_image;
    } else {
      clean.cnic_front_image = row.cnic_front_image ?? '';
      clean.cnic_back_image = row.cnic_back_image ?? '';
    }
    return redactCustomerRow(user, clean);
  }
  if (resource === 'accounts') {
    if (user.role !== 'admin') return { ...clean, opening_balance: null };
  }
  if (resource === 'ledger') return redactLedgerRow(user, clean);
  if (resource === 'income') return redactIncomeRow(user, clean);
  if (resource === 'employees' && !canSeeFinance(user, row)) return { ...clean, monthly_salary: null };
  return clean;
}

async function loadAccountMap(db) {
  const list = rows(await db.from('accounts').select('*'));
  return { list, map: new Map(list.map((a) => [a.id, a])) };
}

async function verifyEmployeeIfPresent(db, employeeId) {
  if (!employeeId) return;
  const emp = await loadRow(db, 'employees', employeeId);
  if (!emp || emp.voided) {
    const err = new AppError('invalid_input', 400);
    err.field = 'assigned_employee_id';
    throw err;
  }
}

async function verifyCustomerIfPresent(db, customerId) {
  if (!customerId) return null;
  const customer = await loadRow(db, 'customers', customerId);
  if (!customer || customer.voided) {
    const err = new AppError('invalid_input', 400);
    err.field = 'customer_id';
    throw err;
  }
  return customer;
}

async function fetchAll(db, table) {
  return rows(await db.from(table).select('*'));
}

async function loadRow(db, table, id) {
  const found = rows(await db.from(table).select('*').eq('id', id).limit(1));
  return found.length === 1 ? found[0] : null;
}

async function findIncomeByLedger(db, ledgerId) {
  return rows(await db.from('income').select('*').eq('ledger_entry_id', ledgerId).limit(1))[0] ?? null;
}

// When a ledger row carries a payment (> 0), mirror it into Income so collections/pendings stay in sync.
async function syncIncomeFromLedger(db, user, ledgerRow, actor = user) {
  if (!ledgerRow || !posted(ledgerRow)) return;
  const amount = Number(ledgerRow.payment_amount) || 0;
  const existing = await findIncomeByLedger(db, ledgerRow.id);
  const now = new Date().toISOString();
  async function saveMirror(write) {
    const saved = rows(await write.select('*'));
    if (saved.length !== 1) throw new AppError('write_conflict', 409);
    await recordEvent(db, actor, 'income', existing, saved[0]);
    await syncIncomeJournal(db, actor, saved[0]);
  }

  if (ledgerRow.voided || amount <= 0) {
    if (existing && !existing.voided) {
      await saveMirror(db.from('income').update({
        financial_role: user.role, voided: true, voided_by: user.id, voided_at: now,
        version: existing.version + 1, updated_by: user.id, updated_at: now,
      }).eq('id', existing.id).eq('version', existing.version));
    }
    return;
  }

  let distributor = '';
  let customerName = '';
  if (ledgerRow.customer_id) {
    const customer = await loadRow(db, 'customers', ledgerRow.customer_id);
    distributor = customer?.distributor ?? '';
    customerName = customer?.name ?? '';
  }

  const chargeKind = ledgerRow.charge_kind || 'Monthly Billing';
  const extraCharges = (Number(ledgerRow.wire_charge) || 0)
    + (Number(ledgerRow.router_charge) || 0)
    + (Number(ledgerRow.shifting_charge) || 0);
  const isOtherChargeKind = ['Installation', 'Wire Charge', 'Router Charge', 'Shifting Charge', 'Other'].includes(chargeKind);
  let serviceAmount = amount;
  let otherAmount = 0;
  if (isOtherChargeKind) {
    serviceAmount = 0;
    otherAmount = amount;
  } else if (extraCharges > 0) {
    otherAmount = Math.min(amount, extraCharges);
    serviceAmount = Math.max(0, Math.round((amount - otherAmount) * 100) / 100);
  }

  const cleaned = {
    date: ledgerRow.date,
    receipt_ref: ledgerRow.invoice_ref || '',
    customer_id: ledgerRow.customer_id || null,
    customer_name: customerName, distributor,
    income_type: incomeTypeForCharge(chargeKind),
    payment_method: ledgerRow.payment_method || 'Cash',
    account_id: ledgerRow.account_id ?? null,
    service_amount: serviceAmount,
    other_amount: otherAmount,
    ledger_entry_id: ledgerRow.id,
    notes: ledgerRow.notes ? `Ledger: ${ledgerRow.notes}` : 'Auto from customer ledger payment',
  };
  const fingerprint = await sha256Hex(JSON.stringify(cleaned));
  const serialized = serializeFields('income', cleaned);
  const receivedBy = (ledgerRow.received_by || user.display_name || user.username || '').slice(0, 160);

  if (existing) {
    await saveMirror(db.from('income').update({
      ...serialized, financial_role: user.role, received_by: receivedBy, fingerprint,
      voided: false, voided_by: null, voided_at: null,
      version: existing.version + 1, updated_by: user.id, updated_at: now,
    }).eq('id', existing.id).eq('version', existing.version));
    return;
  }

  const id = crypto.randomUUID();
  await saveMirror(db.from('income').insertIfAbsent({
    id, ...serialized, financial_role: user.role, received_by: receivedBy,
    approval_status: ledgerRow.approval_status ?? null, reviewed_by: ledgerRow.reviewed_by ?? null, reviewed_at: ledgerRow.reviewed_at ?? null,
    created_by: user.id, updated_by: user.id, created_at: now, updated_at: now,
    version: 1, voided: false, voided_by: null, voided_at: null, fingerprint,
  }, { onConflict: 'id' }));
}

// When a posted income row targets a saved customer without an existing ledger link,
// create the corresponding Payment in customer_ledger and link income.ledger_entry_id
// so customer balances, history, P&L, and the AR journal (GL 1200) stay in sync.
async function syncLedgerFromIncome(db, ownerUser, incomeRow, actor = ownerUser, { allowVoidedCustomer = false, now = new Date().toISOString() } = {}) {
  const total = round2((Number(incomeRow?.service_amount) || 0) + (Number(incomeRow?.other_amount) || 0));
  if (!incomeRow || !posted(incomeRow) || incomeRow.voided || !incomeRow.customer_id || incomeRow.ledger_entry_id || !(total > 0)) {
    return incomeRow;
  }
  const customer = await loadRow(db, 'customers', incomeRow.customer_id);
  if (!customer || (!allowVoidedCustomer && customer.voided)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'customer_id' });
  }
  const ledgerId = await detUuid(`inc-led:${incomeRow.id}`);
  const receivedBy = [...(incomeRow.received_by || ownerUser.display_name || ownerUser.username || '')].slice(0, 160).join('');
  const rawNotes = String(incomeRow.notes || '').trim();
  const incomeLabel = String(incomeRow.income_type || 'Income').trim() || 'Income';
  const notes = [...(rawNotes ? `Income: ${rawNotes}` : `Auto from income (${incomeLabel})`)].slice(0, 500).join('');
  const cleaned = validateFields('ledger', {
    date: incomeRow.date,
    customer_id: incomeRow.customer_id,
    entry_type: 'Payment',
    charge_kind: chargeKindForIncomeType(incomeRow.income_type),
    invoice_ref: incomeRow.receipt_ref || '',
    due_date: customer.agreed_billing_date || null,
    bill_amount: 0,
    payment_amount: total,
    payment_method: incomeRow.payment_method || 'Cash',
    account_id: incomeRow.account_id ?? null,
    received_by: receivedBy,
    notes,
  }, { partial: false });
  const fingerprint = await sha256Hex(JSON.stringify(cleaned));
  const ledgerRow = {
    id: ledgerId,
    ...serializeFields('ledger', cleaned),
    financial_role: ownerUser.role,
    approval_status: incomeRow.approval_status ?? null,
    reviewed_by: incomeRow.reviewed_by ?? null,
    reviewed_at: incomeRow.reviewed_at ?? null,
    review_note: incomeRow.review_note ?? null,
    created_by: ownerUser.id,
    updated_by: ownerUser.id,
    created_at: now,
    updated_at: now,
    version: 1,
    voided: false,
    voided_by: null,
    voided_at: null,
    fingerprint,
  };
  const inserted = rows(await db.from('customer_ledger').insertIfAbsent(ledgerRow, { onConflict: 'id' }).select('*'));
  if (inserted.length !== 1) throw new AppError('write_conflict', 409);
  await recordEvent(db, actor, 'ledger', null, inserted[0]);
  const linked = rows(await db.from('income')
    .update({ ledger_entry_id: ledgerId })
    .eq('id', incomeRow.id)
    .eq('version', incomeRow.version)
    .select('*'));
  if (linked.length !== 1) throw new AppError('write_conflict', 409);
  return linked[0];
}

function requireAction(user, spec, action) {
  if (!can(user, spec.module, action)) throw new AppError('forbidden', 403);
}

// Resolve and validate account_id for payment-bearing resources.
const GATED_RESOURCES = ['income', 'expenses', 'salaries', 'ledger'];

async function resolveTransactionAccount(db, user, resource, cleaned, current = null) {
  if (!GATED_RESOURCES.includes(resource)) return;
  if (resource === 'ledger') {
    const payAmt = Number(cleaned.payment_amount ?? current?.payment_amount ?? 0);
    if (!(payAmt > 0)) {
      if ('account_id' in cleaned) cleaned.account_id = null;
      return;
    }
  }
  const method = cleaned.payment_method ?? current?.payment_method ?? 'Cash';
  const isCash = method === 'Cash';
  const explicit = 'account_id' in cleaned ? cleaned.account_id : current?.account_id ?? null;
  const { list: accounts } = await loadAccountMap(db);
  const activeAccts = accounts.filter((a) => !a.voided && a.is_active !== false);

  if (user.role === 'cashier' || user.role === 'custom') {
    if (explicit) {
      const found = activeAccts.find((a) => a.id === explicit);
      if (!found) throw Object.assign(new AppError('invalid_input', 400), { field: 'account_id' });
      cleaned.account_id = found.id;
    }
    return;
  }
  if (explicit) {
    const found = activeAccts.find((a) => a.id === explicit && (isCash ? a.account_type === 'cash' : a.account_type !== 'cash'));
    if (!found) throw Object.assign(new AppError('invalid_input', 400), { field: 'account_id' });
    cleaned.account_id = found.id;
  } else if (!current || 'payment_method' in cleaned || 'account_id' in cleaned) {
    const def = pickDefaultAccount(activeAccts, isCash ? 'Cash' : 'Bank');
    cleaned.account_id = def?.id ?? null;
  }
}

async function syncResourceJournal(db, actor, resource, row) {
  if (resource === 'income') await syncIncomeJournal(db, actor, row);
  else if (resource === 'expenses') await syncExpenseJournal(db, actor, row);
  else if (resource === 'salaries') await syncSalaryJournal(db, actor, row);
  else if (resource === 'ledger') await syncInvoiceJournal(db, actor, row);
  else if (resource === 'accounts') await syncAccountOpeningJournal(db, actor, row);
  else if (resource === 'register_transfers') await syncTransferJournal(db, actor, row);
}

const reviewable = ['income', 'expenses', 'ledger'];
const incomingReview = { approval_status: 'pending', reviewed_by: null, reviewed_at: null, review_note: null };
const ownsSubmission = (user, r) => user.role === 'cashier' && user.id === r.created_by &&
  r.financial_role === 'cashier' && !posted(r);

async function validateIncome(db, fields, previous) {
  const type = fields.income_type ?? previous?.income_type;
  const distributor = fields.distributor ?? previous?.distributor;
  const saved = rows(await db.from('app_settings').select('value').eq('key', 'customer_options').limit(1))[0]?.value;
  if (type !== previous?.income_type && !(saved?.income_types ?? INCOME_TYPES).includes(type)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'income_type' });
  }
  if (type === 'Distributor' && !distributor) throw new AppError('distributor_required', 400);
  if (distributor && distributor !== previous?.distributor &&
      !(saved?.distributors ?? DEFAULT_DISTRIBUTORS).includes(distributor)) {
    const matching = rows(await db.from('customers').select('voided').eq('distributor', distributor));
    if (!matching.some((r) => !r.voided)) throw new AppError('invalid_input', 400);
  }
}

function canReviewCashier(user) {
  return user.role === 'admin' && !resolveAssignedOnly(user) && !user.limited_visibility;
}

export async function reviewQueue({ db, user }) {
  const reviewer = canReviewCashier(user);
  if (!reviewer && user.role !== 'cashier') throw new AppError('forbidden', 403);
  const [allowed, userMap] = await Promise.all([allowedCustomerSet(db, user), loadUserMap(db)]);
  const customers = can(user, 'customers', 'view') ? rows(await db.from('customers').select('id,name')) : [];
  const labels = new Map(customers.map((c) => [c.id, c.name]));
  const queue = [];
  for (const resource of reviewable) {
    if (!can(user, resource, 'view') || (reviewer && !can(user, resource, 'edit'))) continue;
    const pending = rows(await db.from(RESOURCES[resource].table).select('*').eq('approval_status', 'pending'));
    const rejected = user.role === 'cashier'
      ? rows(await db.from(RESOURCES[resource].table).select('*').eq('approval_status', 'rejected')) : [];
    for (const row of [...pending, ...rejected]) {
      if (row.voided || row.financial_role !== 'cashier' || (reviewer ? row.created_by === user.id : !ownsSubmission(user, row)) ||
          !isRowAllowedForScopedUser(resource, row, allowed, user)) continue;
      const creator = userMap.get(row.created_by);
      queue.push({ resource, cashier: creator?.username ?? user.username,
        subscriber: labels.get(row.customer_id) ?? '', row: applyVisibility(user, resource, row, userMap) });
    }
  }
  return json(queue.sort((a, b) => a.row.updated_at.localeCompare(b.row.updated_at)));
}

export async function reviewEntry({ db, user, request }) {
  if (!canReviewCashier(user)) throw new AppError('forbidden', 403);
  const { resource, id, version, decision, note } = (await readJson(request)) ?? {};
  if (!reviewable.includes(resource) || !isUuid(id) || !Number.isInteger(version) ||
      !['approved', 'rejected'].includes(decision) || (note != null && (typeof note !== 'string' || note.length > 300)) ||
      (decision === 'rejected' && !note?.trim())) throw new AppError('invalid_input', 400);
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  requireAction(user, spec, 'edit');
  const current = await loadRow(db, spec.table, id);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (current.created_by === user.id || current.financial_role !== 'cashier') throw new AppError('forbidden', 403);
  if (current.approval_status !== 'pending' || current.version !== version) throw new AppError('write_conflict', 409);
  if (decision === 'approved') {
    if (resource === 'income' && current.customer_id && !current.ledger_entry_id) {
      requireAction(user, RESOURCES.ledger, 'create');
    }
    await assertRegisterNotClosedForOwner(db, current.created_by, current.date);
  }
  const now = new Date().toISOString();
  const approval = { approval_status: decision, reviewed_by: user.id, reviewed_at: now,
    review_note: note?.trim() || null, version: version + 1, updated_at: now };
  if (resource === 'expenses' && decision === 'approved') approval.approved_by = user.display_name || user.username;
  const [saved] = rows(await db.from(spec.table).update(approval).eq('id', id)
    .eq('version', version).eq('approval_status', 'pending').select('*'));
  if (!saved) throw new AppError('write_conflict', 409);
  let finalSaved = saved;
  if (resource === 'ledger' && decision === 'approved') {
    await recordEvent(db, user, resource, current, saved, { action: decision });
    const [cashier] = rows(await db.from('users').select('id,username,display_name').eq('id', saved.created_by).limit(1));
    if (!cashier) throw new AppError('write_conflict', 409);
    await syncInvoiceJournal(db, user, saved);
    await syncIncomeFromLedger(db, { ...cashier, role: 'cashier' }, saved, user);
  } else if (resource === 'income' && decision === 'approved') {
    if (saved.customer_id && !saved.ledger_entry_id) {
      const [cashier] = rows(await db.from('users').select('id,username,display_name').eq('id', saved.created_by).limit(1));
      if (!cashier) throw new AppError('write_conflict', 409);
      finalSaved = await syncLedgerFromIncome(db, { ...cashier, role: 'cashier' }, saved, user, { allowVoidedCustomer: true, now });
    }
    await recordEvent(db, user, resource, current, finalSaved, { action: decision });
    await syncIncomeJournal(db, user, finalSaved);
  } else {
    await recordEvent(db, user, resource, current, saved, { action: decision });
    if (decision === 'approved') await syncResourceJournal(db, user, resource, saved);
  }
  const userMap = await loadUserMap(db);
  return json(applyVisibility(user, resource, finalSaved, userMap));
}

const CNIC_IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_CNIC_IMAGE_LEN = 700_000;

export async function updateCustomerCnicImages(ctx, id) {
  const { db, user, request } = ctx;
  requireAction(user, RESOURCES.customers, 'edit');
  if (resolveLimitedVisibility(user)) throw new AppError('forbidden', 403);
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, 'customers', id), allowedCustomerSet(db, user)]);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (!canReadRow('customers', current, allowed, user) || !canEditRow(user, current)) throw new AppError('forbidden', 403);

  const body = await readJson(request, 1_500_000);
  if (typeof body !== 'object' || body === null) throw new AppError('invalid_input', 400);
  const version = body.version;
  if (!Number.isInteger(version) || version < 1 || version >= 2147483647) throw new AppError('invalid_input', 400);
  if (version !== current.version) throw new AppError('write_conflict', 409);

  const patch = {};
  const hasFront = 'cnic_front_image' in body;
  const hasBack = 'cnic_back_image' in body;
  if (!hasFront && !hasBack) throw new AppError('invalid_input', 400);
  if (hasFront) {
    const v = body.cnic_front_image;
    if (v !== '' && (typeof v !== 'string' || v.length > MAX_CNIC_IMAGE_LEN || !CNIC_IMAGE_RE.test(v))) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'cnic_front_image' });
    }
    patch.cnic_front_image = v;
  }
  if (hasBack) {
    const v = body.cnic_back_image;
    if (v !== '' && (typeof v !== 'string' || v.length > MAX_CNIC_IMAGE_LEN || !CNIC_IMAGE_RE.test(v))) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'cnic_back_image' });
    }
    patch.cnic_back_image = v;
  }

  const now = new Date().toISOString();
  const updated = rows(await db.from('customers')
    .update({ ...patch, version: version + 1, updated_by: user.id, updated_at: now })
    .eq('id', id).eq('version', version).select('*'));
  if (updated.length !== 1) return errorJson('write_conflict', 409);
  await recordEvent(db, user, 'customers', current, updated[0]);
  const userMap = await loadUserMap(db);
  return json(applyVisibility(user, 'customers', updated[0], userMap, { includeImages: true }));
}

const RECHARGE_BILLING_MODES = ['bill_pending', 'bill_and_paid', 'payment_only', 'date_only'];

function addOneMonthISO(iso) {
  if (!isDate(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

function fmtDmy(iso) {
  if (!isDate(iso)) return String(iso ?? '');
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

async function detUuid(seed) {
  const h = await sha256Hex(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// Atomic customer recharge: updates customer recharge metadata and (optionally) posts
// an Invoice (bill_pending), Invoice + Payment (bill_and_paid), or Payment (payment_only)
// inside the router's DB transaction so a blocked/failed ledger write never leaves the
// customer's recharge date mutated without its billing entry.
export async function recordCustomerRecharge(ctx, id) {
  const { db, user, request } = ctx;
  requireAction(user, RESOURCES.customers, 'edit');
  if (resolveLimitedVisibility(user)) throw new AppError('forbidden', 403);
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, 'customers', id), allowedCustomerSet(db, user)]);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (!canReadRow('customers', current, allowed, user) || !canEditRow(user, current)) {
    throw new AppError('forbidden', 403);
  }

  const body = await readJson(request);
  if (typeof body !== 'object' || body === null) throw new AppError('invalid_input', 400);
  const version = body.version;
  if (!Number.isInteger(version) || version < 1 || version >= 2147483647) throw new AppError('invalid_input', 400);
  if (version !== current.version) throw new AppError('write_conflict', 409);

  const mode = typeof body.billing_mode === 'string' ? body.billing_mode : 'bill_pending';
  if (!RECHARGE_BILLING_MODES.includes(mode)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'billing_mode' });
  }
  const rechargeDate = body.recharge_date;
  if (!isDate(rechargeDate)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'recharge_date' });
  }
  const rechargeStatus = typeof body.recharge_status === 'string' ? body.recharge_status : 'On Time';
  if (!RECHARGE_STATUSES.includes(rechargeStatus)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'recharge_status' });
  }
  const rechargeDays = body.recharge_days == null || body.recharge_days === '' ? 0 : Math.trunc(Number(body.recharge_days));
  if (!Number.isInteger(rechargeDays) || rechargeDays < 0 || rechargeDays > 365) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'recharge_days' });
  }
  const advanceCycle = Boolean(body.advance_cycle);
  const rawNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
  const invoiceRef = typeof body.invoice_ref === 'string' ? body.invoice_ref.trim().slice(0, 120) : '';
  const dueDate = body.due_date ? body.due_date : (current.agreed_billing_date || rechargeDate);
  if (!isDate(dueDate)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'due_date' });
  }

  const idemKey = request.headers.get('idempotency-key');
  const needsBill = mode === 'bill_pending' || mode === 'bill_and_paid';
  const needsPay = mode === 'bill_and_paid' || mode === 'payment_only';
  const billAmt = needsBill ? round2(Number(body.bill_amount)) : 0;
  const payAmt = needsPay ? round2(Number(body.payment_amount)) : 0;
  const receivedBy = typeof body.received_by === 'string' ? body.received_by.trim().slice(0, 160) : '';

  if (mode !== 'date_only') {
    requireAction(user, RESOURCES.ledger, 'create');
    if (!isUuid(idemKey)) throw new AppError('invalid_input', 400);
    if (needsBill && (!Number.isFinite(billAmt) || billAmt <= 0)) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'bill_amount' });
    }
    if (needsPay && (!Number.isFinite(payAmt) || payAmt <= 0)) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'payment_amount' });
    }
    if (needsPay && !receivedBy) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'received_by' });
    }
    await assertRegisterOpen(db, user, rechargeDate);
  }

  const timingNote = rechargeStatus === 'On Time'
    ? `Recharge (${fmtDmy(rechargeDate)} · On Time)`
    : `Recharge (${fmtDmy(rechargeDate)} · ${rechargeStatus}${rechargeDays > 0 ? ` ${rechargeDays}d` : ''})`;
  const fullNote = (rawNotes ? `${timingNote} — ${rawNotes}` : timingNote).slice(0, 500);

  const ledgerDrafts = [];
  if (needsBill) {
    const cleanedInv = validateFields('ledger', {
      date: rechargeDate,
      customer_id: current.id,
      entry_type: 'Invoice',
      charge_kind: 'Recharge',
      due_date: dueDate,
      invoice_ref: invoiceRef,
      bill_amount: billAmt,
      payment_amount: 0,
      payment_method: 'Cash',
      received_by: '',
      notes: fullNote,
    }, { partial: false });
    await resolveTransactionAccount(db, user, 'ledger', cleanedInv);
    ledgerDrafts.push({ rowId: idemKey, cleaned: cleanedInv });
  }
  if (needsPay) {
    const cleanedPay = validateFields('ledger', {
      date: rechargeDate,
      customer_id: current.id,
      entry_type: 'Payment',
      charge_kind: 'Recharge',
      due_date: dueDate,
      invoice_ref: invoiceRef,
      bill_amount: 0,
      payment_amount: payAmt,
      payment_method: body.payment_method || 'Cash',
      account_id: body.account_id || null,
      received_by: receivedBy,
      notes: fullNote,
    }, { partial: false });
    await resolveTransactionAccount(db, user, 'ledger', cleanedPay);
    const payRowId = needsBill ? await detUuid(`rch-pay:${idemKey}`) : idemKey;
    ledgerDrafts.push({ rowId: payRowId, cleaned: cleanedPay });
  }

  const custPatch = {
    recharge_date: rechargeDate,
    recharge_status: rechargeStatus,
    recharge_days: rechargeDays,
    ...(advanceCycle && current.agreed_billing_date
      ? { agreed_billing_date: addOneMonthISO(current.agreed_billing_date) }
      : {}),
  };
  const now = new Date().toISOString();
  const mergedCust = { ...deserializeFields('customers', current), ...custPatch };
  const custFp = await sha256Hex(JSON.stringify(mergedCust));
  const updatedCust = rows(await db.from('customers')
    .update({
      ...serializeFields('customers', custPatch),
      version: version + 1,
      updated_by: user.id,
      updated_at: now,
      fingerprint: custFp,
    })
    .eq('id', id).eq('version', version).select('*'));
  if (updatedCust.length !== 1) return errorJson('write_conflict', 409);
  await recordEvent(db, user, 'customers', current, updatedCust[0]);

  const savedLedger = [];
  for (const { rowId, cleaned } of ledgerDrafts) {
    const fp = await sha256Hex(JSON.stringify(cleaned));
    const ledgerRow = {
      id: rowId,
      ...serializeFields('ledger', cleaned),
      ...writerLevel('customer_ledger', user),
      created_by: user.id,
      updated_by: user.id,
      created_at: now,
      updated_at: now,
      version: 1,
      voided: false,
      voided_by: null,
      voided_at: null,
      fingerprint: fp,
      ...(user.role === 'cashier' ? incomingReview : {}),
    };
    const inserted = rows(await db.from('customer_ledger').insertIfAbsent(ledgerRow, { onConflict: 'id' }).select('*'));
    if (inserted.length !== 1) throw new AppError('idempotency_conflict', 409);
    await recordEvent(db, user, 'ledger', null, inserted[0]);
    await syncInvoiceJournal(db, user, inserted[0]);
    await syncIncomeFromLedger(db, user, inserted[0]);
    savedLedger.push(inserted[0]);
  }

  const [userMap, { map: accountMap }] = await Promise.all([loadUserMap(db), loadAccountMap(db)]);
  return json({
    customer: applyVisibility(user, 'customers', updatedCust[0], userMap),
    ledger_entries: savedLedger.map((r) => applyVisibility(user, 'ledger', r, userMap, { accountMap })),
  });
}

async function liveAccountBalance(data, accountId, asOf = null) {
  const { accounts } = computeAccountRegistersFromJournal({
    accounts: data.accounts, journalEntries: data.journalEntries, journalLines: data.journalLines,
    transfers: data.transfers, to: asOf,
  });
  return accounts.find((a) => a.id === accountId)?.balance ?? 0;
}

async function validateRegisterTransfer(db, user, cleaned, current, now) {
  const merged = current ? { ...deserializeFields('register_transfers', current), ...cleaned } : cleaned;
  const amt = round2(Number(merged.amount) || 0);
  if (!(amt > 0)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'amount' });
  }
  const kind = merged.transfer_kind;
  const channel = merged.channel === 'Bank' ? 'Bank' : 'Cash';
  const date = merged.date;
  const data = await loadFullAccountingData(db);
  const acctMap = new Map(data.accounts.filter((a) => !a.voided && a.is_active !== false).map((a) => [a.id, a]));
  const gl = computeCustodyBalancesFromJournal(data.journalEntries, data.journalLines);

  const dataWithoutCurrent = current
    ? { ...data, transfers: data.transfers.filter((t) => t.id !== current.id) }
    : data;

  const checkAvail = (available, field = 'amount') => {
    const avail = round2(available);
    if (amt > avail + 0.0001) {
      throw Object.assign(new AppError('insufficient_balance', 400), { field, details: { available: avail } });
    }
  };

  if (kind === 'cashier_handover') {
    if (!['cashier', 'custom'].includes(user.role)) throw new AppError('forbidden', 403);
    const [session, settings] = await Promise.all([findOwnerSession(db, user.id, date), loadSystemSettings(db)]);
    const gatePaused = isShiftGatePaused(settings);
    if (!gatePaused && (!session || !isSessionClosed(session))) {
      throw Object.assign(new AppError('register_not_closed', 409), { details: { date } });
    }
    if (session && isSessionClosed(session)) {
      const rep = reconciliationForDate(dataWithoutCurrent, date, { registerOwner: user.id, ownerRole: user.role });
      checkAvail(channel === 'Cash' ? rep.retained_cash : rep.retained_bank);
    } else {
      const drawer = gl.byOwner.get(user.id) ?? { cash: 0, bank: 0 };
      const curPending = current && current.status === 'pending' ? (Number(current.amount) || 0) : 0;
      checkAvail((channel === 'Cash' ? drawer.cash : drawer.bank) + curPending);
    }

    const toUserId = merged.to_user_id || null;
    if (toUserId) {
      const target = data.userMap.get(toUserId);
      if (!target || target.is_active === false || target.role !== 'admin') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'to_user_id' });
      }
    }
    let toAccountId = merged.to_account_id || null;
    if (channel === 'Cash') {
      const toAcct = toAccountId ? acctMap.get(toAccountId) : pickDefaultAccount([...acctMap.values()], 'Cash');
      if (!toAcct || toAcct.account_type !== 'cash') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'to_account_id' });
      }
      toAccountId = toAcct.id;
    } else {
      const toAcct = toAccountId ? acctMap.get(toAccountId) : pickDefaultAccount([...acctMap.values()], 'Bank');
      if (!toAcct || toAcct.account_type === 'cash') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'to_account_id' });
      }
      toAccountId = toAcct.id;
    }
    cleaned.from_account_id = null;
    cleaned.from_user_id = user.id;
    cleaned.to_account_id = toAccountId;
    return {
      from_register_owner: user.id,
      to_register_owner: 'office',
      from_account_id: null,
      from_user_id: user.id,
      to_account_id: toAccountId,
      settlement_date: null,
      status: 'pending',
      reviewed_by: null,
      reviewed_at: null,
      review_note: null,
      financial_role: user.role,
    };
  }

  if (kind === 'accountant_handover' || kind === 'collector_settlement') {
    throw new AppError('forbidden', 403);
  }

  if (kind === 'float_funding') {
    if (user.role !== 'admin') throw new AppError('forbidden', 403);
    if (channel !== 'Cash') throw Object.assign(new AppError('invalid_input', 400), { field: 'channel' });
    await assertRegisterOpen(db, user, date);
    const target = merged.to_user_id ? data.userMap.get(merged.to_user_id) : null;
    if (!target || target.is_active === false || !['cashier', 'custom'].includes(target.role) || target.id === user.id) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'to_user_id' });
    }
    const fromAcct = merged.from_account_id ? acctMap.get(merged.from_account_id) : pickDefaultAccount([...acctMap.values()], 'Cash');
    if (!fromAcct || fromAcct.account_type !== 'cash') {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
    }
    const curBal = await liveAccountBalance(data, fromAcct.id) + (current && current.status === 'pending' ? Number(current.amount) || 0 : 0);
    checkAvail(curBal);
    cleaned.from_account_id = fromAcct.id;
    cleaned.from_user_id = user.id;
    cleaned.to_account_id = null;
    return {
      from_register_owner: 'office',
      to_register_owner: target.id,
      from_account_id: fromAcct.id,
      from_user_id: user.id,
      to_account_id: null,
      settlement_date: null,
      status: 'pending',
      reviewed_by: null,
      reviewed_at: null,
      review_note: null,
      financial_role: 'admin',
    };
  }

  if (kind === 'contra' || kind === 'upper_handover') {
    if (user.role !== 'admin') throw new AppError('forbidden', 403);
    await assertRegisterOpen(db, user, date);
    if (!merged.from_account_id || !merged.to_account_id || merged.from_account_id === merged.to_account_id) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
    }
    const fromAcct = acctMap.get(merged.from_account_id);
    const toAcct = acctMap.get(merged.to_account_id);
    if (!fromAcct) throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
    if (!toAcct) throw Object.assign(new AppError('invalid_input', 400), { field: 'to_account_id' });
    const curBal = await liveAccountBalance(data, fromAcct.id);
    checkAvail(curBal);
    const needsAccept = kind === 'upper_handover' && Boolean(merged.to_user_id && merged.to_user_id !== user.id);
    if (merged.to_user_id) {
      const target = data.userMap.get(merged.to_user_id);
      if (!target || target.is_active === false || target.role !== 'admin') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'to_user_id' });
      }
    }
    return {
      from_register_owner: 'office',
      to_register_owner: 'office',
      settlement_date: needsAccept ? null : date,
      status: needsAccept ? 'pending' : 'accepted',
      reviewed_by: needsAccept ? null : user.id,
      reviewed_at: needsAccept ? null : now,
      review_note: null,
      financial_role: 'admin',
    };
  }

  throw new AppError('forbidden', 403);
}

export async function reviewTransfer({ db, user, request }) {
  const { id, version, decision, note, settlement_date } = (await readJson(request)) ?? {};
  if (!isUuid(id) || !Number.isInteger(version) || version < 1 ||
      !['accepted', 'rejected'].includes(decision) ||
      (note != null && (typeof note !== 'string' || note.length > 300)) ||
      (settlement_date != null && settlement_date !== '' && !isDate(settlement_date))) {
    throw new AppError('invalid_input', 400);
  }
  if (decision === 'rejected' && !note?.trim()) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'note' });
  }
  const current = await loadRow(db, 'register_transfers', id);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (current.created_by === user.id) throw new AppError('forbidden', 403);
  if (current.status !== 'pending' || current.version !== version) throw new AppError('write_conflict', 409);
  if (!canUserReviewTransfer(user, current)) throw new AppError('forbidden', 403);

  let settleDate = null;
  if (decision === 'accepted') {
    settleDate = settlement_date && isDate(settlement_date) ? settlement_date : current.date;
    if (settleDate < current.date) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'settlement_date' });
    }
    const receiverOwner = current.to_register_owner || 'office';
    if (receiverOwner !== 'office' && current.transfer_kind === 'float_funding') {
      await assertOwnerRegisterOpen(db, receiverOwner, settleDate, {
        codeIfNotOpen: 'receiver_register_not_open',
        codeIfClosed: 'receiver_register_closed',
        scope: 'personal',
      });
    } else {
      await assertOwnerRegisterOpen(db, 'office', settleDate, {
        codeIfNotOpen: 'receiver_register_not_open',
        codeIfClosed: 'receiver_register_closed',
        scope: 'office',
      });
    }
  }

  const now = new Date().toISOString();
  const [saved] = rows(await db.from('register_transfers')
    .update({
      status: decision,
      settlement_date: decision === 'accepted' ? settleDate : null,
      reviewed_by: user.id,
      reviewed_at: now,
      review_note: note?.trim() || null,
      version: version + 1,
      updated_by: user.id,
      updated_at: now,
    })
    .eq('id', id).eq('version', version).eq('status', 'pending').select('*'));
  if (!saved) throw new AppError('write_conflict', 409);
  await recordEvent(db, user, 'register_transfers', current, saved, { action: decision });
  await syncTransferJournal(db, user, saved, { now });
  const [userMap, { map: accountMap }] = await Promise.all([loadUserMap(db), loadAccountMap(db)]);
  return json(applyVisibility(user, 'register_transfers', saved, userMap, { accountMap }));
}

async function list(ctx, resource) {
  const { db, user, url } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  if ((resource === 'accounts' || resource === 'register_transfers') && resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  const [all, allowed, userMap, { map: accountMap }] = await Promise.all([
    fetchAll(db, spec.table), allowedCustomerSet(db, user), loadUserMap(db),
    GATED_RESOURCES.includes(resource) ? loadAccountMap(db) : Promise.resolve({ map: null }),
  ]);
  const includeVoided = url.searchParams.get('include_voided') === 'true' && can(user, spec.module, 'delete');
  let out = all.filter((r) => (includeVoided ? true : !r.voided));
  out = out.filter((r) => canReadRow(resource, r, allowed, user));
  const df = dateFieldOf(spec);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  if (from !== null && !isDate(from)) throw new AppError('invalid_input', 400);
  if (to !== null && !isDate(to)) throw new AppError('invalid_input', 400);
  if (df && (from || to)) out = out.filter((r) => inRange(r[df], from || '0000-01-01', to || '9999-12-31'));
  if (df) out.sort((a, b) => String(b[df] ?? '').localeCompare(String(a[df] ?? '')) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  else out.sort((a, b) =>
    String(a.code ?? a.name ?? '').localeCompare(String(b.code ?? b.name ?? ''), undefined, { numeric: true, sensitivity: 'base' })
    || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  return json(out.map((r) => applyVisibility(user, resource, r, userMap, { accountMap })));
}

async function getOne(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  if ((resource === 'accounts' || resource === 'register_transfers') && resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [row, allowed, userMap] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user), loadUserMap(db)]);
  if (!row) throw new AppError('not_found', 404);
  if (!canReadRow(resource, row, allowed, user) && !(ownsSubmission(user, row) && isRowAllowedForScopedUser(resource, row, allowed, user))) throw new AppError('forbidden', 403);
  return json(applyVisibility(user, resource, row, userMap, { includeImages: resource === 'customers' }));
}

async function create(ctx, resource) {
  const { db, user, request } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'create');
  if (resource === 'daily_reconciliation') throw new AppError('register_action_required', 403);
  if (resource === 'accounts' && (user.role !== 'admin' || resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
  if (resource === 'register_transfers' && (resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
  const body = await readJson(request);
  const cleaned = validateFields(resource, body, { partial: false });
  if (resource === 'accounts') {
    if (!cleaned.opening_date) cleaned.opening_date = pkToday();
  }
  if (resource === 'income' && cleaned.ledger_entry_id) throw new AppError('invalid_input', 400);
  const allowed = await allowedCustomerSet(db, user);
  if (allowed) {
    if (resource === 'customers') {
      if (!user.employee_id) throw new AppError('forbidden', 403);
      cleaned.assigned_employee_id = user.employee_id;
    } else if (resource === 'ledger') {
      if (!cleaned.customer_id || !allowed.has(cleaned.customer_id)) throw new AppError('forbidden', 403);
    } else if (resource === 'income') {
      if (cleaned.customer_id && !allowed.has(cleaned.customer_id)) throw new AppError('forbidden', 403);
    }
  }
  if (resource === 'customers') await verifyEmployeeIfPresent(db, cleaned.assigned_employee_id);
  let linkedIncomeCustomer = null;
  if (resource === 'income') {
    await validateIncome(db, cleaned);
    if (cleaned.customer_id) {
      requireAction(user, RESOURCES.ledger, 'create');
      linkedIncomeCustomer = await verifyCustomerIfPresent(db, cleaned.customer_id);
    }
  }
  if (GATED_RESOURCES.includes(resource)) {
    const df = dateFieldOf(spec);
    if (df && cleaned[df]) await assertRegisterOpen(db, user, cleaned[df]);
    await resolveTransactionAccount(db, user, resource, cleaned);
  }
  const now = new Date().toISOString();
  let transferServerFields = null;
  if (resource === 'register_transfers') {
    transferServerFields = await validateRegisterTransfer(db, user, cleaned, null, now);
  }
  const fingerprint = await sha256Hex(JSON.stringify(cleaned));

  let id;
  let conflictCol;
  if (spec.uniqueField) {
    id = crypto.randomUUID();
    conflictCol = spec.uniqueField;
  } else {
    id = request.headers.get('idempotency-key');
    if (!isUuid(id)) throw new AppError('invalid_input', 400);
    conflictCol = 'id';
  }

  const row = {
    id, ...serializeFields(resource, cleaned), ...writerLevel(spec.table, user),
    ...(transferServerFields ?? {}),
    created_by: user.id, updated_by: user.id, created_at: now, updated_at: now,
    version: 1, voided: false, voided_by: null, voided_at: null, fingerprint,
  };
  if (resource === 'customers') {
    row.cnic_front_image = '';
    row.cnic_back_image = '';
  }
  if (resource === 'income' && linkedIncomeCustomer && !row.customer_name) {
    row.customer_name = linkedIncomeCustomer.name;
  }
  if (spec.byField) row[spec.byField] = user.display_name || user.username;
  if (resource === 'accounts') row.is_system = false;
  if (user.role === 'cashier' && reviewable.includes(resource)) {
    Object.assign(row, incomingReview);
    if (resource === 'expenses') row.approved_by = '';
  }

  const inserted = rows(await db.from(spec.table).insertIfAbsent(row, { onConflict: conflictCol }).select('*'));
  const [userMap, { map: accountMap }] = await Promise.all([
    loadUserMap(db),
    GATED_RESOURCES.includes(resource) ? loadAccountMap(db) : Promise.resolve({ map: null }),
  ]);
  if (inserted.length === 1) {
    let finalRow = inserted[0];
    if (resource === 'income' && finalRow.customer_id) {
      finalRow = await syncLedgerFromIncome(db, user, finalRow, user, { now });
    }
    await recordEvent(db, user, resource, null, finalRow);
    if (resource === 'ledger') {
      await syncInvoiceJournal(db, user, finalRow);
      await syncIncomeFromLedger(db, user, finalRow);
    } else {
      await syncResourceJournal(db, user, resource, finalRow);
    }
    return json(applyVisibility(user, resource, finalRow, userMap, { accountMap }), 201);
  }

  if (spec.uniqueField) return errorJson(spec.uniqueField === 'code' ? 'code_taken' : 'date_exists', 409);
  const existing = rows(await db.from(spec.table).select('*').eq(conflictCol, row[conflictCol]).limit(1));
  if (existing.length !== 1) return errorJson('create_unconfirmed', 503);
  if (existing[0].created_by !== user.id || (!canReadRow(resource, existing[0], allowed, user) && !ownsSubmission(user, existing[0]))) {
    return errorJson('idempotency_conflict', 409);
  }
  if (existing[0].fingerprint !== fingerprint) return errorJson('idempotency_conflict', 409);
  return json(applyVisibility(user, resource, existing[0], userMap), 200);
}

async function update(ctx, resource, id) {
  const { db, user, request } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'edit');
  if (resource === 'daily_reconciliation') throw new AppError('register_action_required', 403);
  if (resource === 'accounts' && (user.role !== 'admin' || resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
  if (resource === 'register_transfers' && (resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user)]);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (!canEditRow(user, current)) throw new AppError('forbidden', 403);
  const submission = ownsSubmission(user, current) && isRowAllowedForScopedUser(resource, current, allowed, user);
  if (!submission && !canReadRow(resource, current, allowed, user)) throw new AppError('forbidden', 403);
  if (resource === 'ledger' && !submission && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  if (user.role === 'cashier' && reviewable.includes(resource) && !submission) throw new AppError('approved_locked', 403);
  if (resource === 'register_transfers') {
    if (current.status === 'accepted') throw new AppError('approved_locked', 403);
    if (current.created_by !== user.id) throw new AppError('forbidden', 403);
  }

  const body = await readJson(request);
  const version = body?.version;
  if (!Number.isInteger(version) || version < 1 || version >= 2147483647) throw new AppError('invalid_input', 400);
  if (version !== current.version) throw new AppError('write_conflict', 409);
  const cleaned = validateFields(resource, body, { partial: true });
  if (resource === 'accounts' && user.role !== 'admin') {
    if ('opening_balance' in cleaned && Number(cleaned.opening_balance) !== Number(current.opening_balance)) {
      throw new AppError('forbidden', 403);
    }
    if ('opening_date' in cleaned && cleaned.opening_date !== current.opening_date) {
      throw new AppError('forbidden', 403);
    }
  }
  if (resource === 'income') await validateIncome(db, cleaned, current);
  if (GATED_RESOURCES.includes(resource)) {
    const df = dateFieldOf(spec);
    if (df) {
      if (current[df]) {
        await assertRegisterOpen(db, user, current[df]);
        if (current.created_by && current.created_by !== user.id && ['cashier', 'accountant'].includes(current.financial_role)) {
          await assertRegisterNotClosedForOwner(db, current.created_by, current[df]);
        }
      }
      if (cleaned[df] && cleaned[df] !== current[df]) await assertRegisterOpen(db, user, cleaned[df]);
    }
    await resolveTransactionAccount(db, user, resource, cleaned, current);
  }
  if (resource === 'income' && (current.ledger_entry_id || cleaned.ledger_entry_id)) throw new AppError('forbidden', 403);
  if (allowed) {
    if (resource === 'customers' && cleaned.assigned_employee_id !== undefined && cleaned.assigned_employee_id !== user.employee_id) {
      throw new AppError('forbidden', 403);
    }
    if (resource === 'ledger' && cleaned.customer_id !== undefined && (!cleaned.customer_id || !allowed.has(cleaned.customer_id))) {
      throw new AppError('forbidden', 403);
    }
    if (resource === 'income' && cleaned.customer_id !== undefined && cleaned.customer_id && !allowed.has(cleaned.customer_id)) {
      throw new AppError('forbidden', 403);
    }
  }
  if (resource === 'income' && cleaned.customer_id && cleaned.customer_id !== current.customer_id) {
    requireAction(user, RESOURCES.ledger, 'create');
    const linkedCustomer = await verifyCustomerIfPresent(db, cleaned.customer_id);
    if (!('customer_name' in cleaned) && !current.customer_name && linkedCustomer) {
      cleaned.customer_name = linkedCustomer.name;
    }
  }
  if (resource === 'customers' && cleaned.assigned_employee_id) {
    await verifyEmployeeIfPresent(db, cleaned.assigned_employee_id);
  }

  if (resource === 'employees' && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  const now = new Date().toISOString();
  let transferPatch = null;
  if (resource === 'register_transfers') {
    transferPatch = await validateRegisterTransfer(db, user, cleaned, current, now);
  }
  const merged = { ...deserializeFields(resource, current), ...cleaned };
  const fingerprint = await sha256Hex(JSON.stringify(merged));
  const updated = rows(await db.from(spec.table)
    .update({
      ...serializeFields(resource, cleaned),
      ...writerLevel(spec.table, user),
      ...(submission ? incomingReview : {}),
      ...(transferPatch ?? {}),
      version: version + 1, updated_by: user.id, updated_at: now, fingerprint,
    })
    .eq('id', id).eq('version', version).select('*'));
  if (updated.length !== 1) return errorJson('write_conflict', 409);
  let finalRow = updated[0];
  const prevIncomeTotal = resource === 'income'
    ? round2((Number(current.service_amount) || 0) + (Number(current.other_amount) || 0))
    : 0;
  if (resource === 'income' && (!current.customer_id || prevIncomeTotal <= 0) && finalRow.customer_id && !finalRow.ledger_entry_id) {
    finalRow = await syncLedgerFromIncome(db, user, finalRow, user, { now });
  }
  await recordEvent(db, user, resource, current, finalRow);
  if (resource === 'ledger') {
    await syncInvoiceJournal(db, user, finalRow);
    await syncIncomeFromLedger(db, user, finalRow);
  } else {
    await syncResourceJournal(db, user, resource, finalRow);
  }
  const [userMap, { map: accountMap }] = await Promise.all([
    loadUserMap(db),
    GATED_RESOURCES.includes(resource) ? loadAccountMap(db) : Promise.resolve({ map: null }),
  ]);
  return json(applyVisibility(user, resource, finalRow, userMap, { accountMap }));
}

async function voidRow(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  if (resource === 'daily_reconciliation') throw new AppError('register_action_required', 403);
  const senderOwnTransfer = resource === 'register_transfers' && (user.role === 'cashier' || user.role === 'custom');
  if (senderOwnTransfer) {
    requireAction(user, spec, 'edit');
  } else {
    requireAction(user, spec, 'delete');
  }
  if (resource === 'accounts' && user.role !== 'admin') throw new AppError('forbidden', 403);
  if ((resource === 'accounts' || resource === 'register_transfers') && resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  if (user.role === 'cashier' && reviewable.includes(resource)) throw new AppError('forbidden', 403);
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user)]);
  if (!current) throw new AppError('not_found', 404);
  if (!canReadRow(resource, current, allowed, user)) throw new AppError('forbidden', 403);
  if (resource === 'ledger' && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  if (!canEditRow(user, current)) throw new AppError('forbidden', 403);
  if (resource === 'accounts' && current.is_system) throw new AppError('system_account_locked', 403);
  if (senderOwnTransfer) {
    if (current.created_by !== user.id) throw new AppError('forbidden', 403);
    if (current.status === 'accepted') throw new AppError('approved_locked', 403);
  }
  if (resource === 'register_transfers' && current.status === 'accepted') {
    await assertRegisterOpen(db, user, current.settlement_date || current.date);
  }
  if (GATED_RESOURCES.includes(resource)) {
    const df = dateFieldOf(spec);
    if (df && current[df]) {
      await assertRegisterOpen(db, user, current[df]);
      if (current.created_by && current.created_by !== user.id && ['cashier', 'accountant'].includes(current.financial_role)) {
        await assertRegisterNotClosedForOwner(db, current.created_by, current[df]);
      }
    }
  }
  if (resource === 'income' && current.ledger_entry_id) throw new AppError('forbidden', 403);
  if (resource === 'employees' && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  const userMap = await loadUserMap(db);
  if (current.voided) return json(applyVisibility(user, resource, current, userMap));
  const now = new Date().toISOString();
  const updated = rows(await db.from(spec.table)
    .update({ ...writerLevel(spec.table, user), voided: true, voided_by: user.id, voided_at: now, version: current.version + 1, updated_by: user.id, updated_at: now })
    .eq('id', id).eq('version', current.version).select('*'));
  if (updated.length !== 1) return errorJson('write_conflict', 409);
  await recordEvent(db, user, resource, current, updated[0]);
  if (resource === 'ledger') {
    await syncInvoiceJournal(db, user, updated[0]);
    await syncIncomeFromLedger(db, user, updated[0]);
  } else {
    await syncResourceJournal(db, user, resource, updated[0]);
  }
  return json(applyVisibility(user, resource, updated[0], userMap));
}

// Permanent hard-delete (Admin-only, gated by system_settings.allow_permanent_delete).
// Removes the row (active or already voided), linked income/ledger payment mirror, and
// balanced journal entries + reversals while writing an immutable 'deleted' audit snapshot.
async function purgeRow(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  if (user.role !== 'admin') throw new AppError('forbidden', 403);
  requireAction(user, spec, 'delete');
  if (resource === 'daily_reconciliation') throw new AppError('register_action_required', 403);
  const settings = await loadSystemSettings(db);
  if (!settings.allow_permanent_delete) throw new AppError('permanent_delete_disabled', 403);
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const current = await loadRow(db, spec.table, id);
  if (!current) throw new AppError('not_found', 404);
  if (resource === 'accounts' && current.is_system) throw new AppError('system_account_locked', 403);

  if (!current.voided) {
    if (resource === 'register_transfers' && current.status === 'accepted') {
      await assertRegisterOpen(db, user, current.settlement_date || current.date);
    }
    if (GATED_RESOURCES.includes(resource)) {
      const df = dateFieldOf(spec);
      if (df && current[df]) {
        await assertRegisterOpen(db, user, current[df]);
        if (current.created_by && current.created_by !== user.id && current.financial_role === 'cashier') {
          await assertRegisterNotClosedForOwner(db, current.created_by, current[df]);
        }
      }
    }
  }

  // Protect master records that still have dependent rows.
  if (resource === 'customers') {
    const [led, inc] = await Promise.all([
      rows(await db.from('customer_ledger').select('id').eq('customer_id', id).limit(1)),
      rows(await db.from('income').select('id').eq('customer_id', id).limit(1)),
    ]);
    if (led.length + inc.length > 0) {
      throw Object.assign(new AppError('linked_records_exist', 409), { details: { kind: 'customer' } });
    }
  } else if (resource === 'employees') {
    const [sal, liab, cust, usrs] = await Promise.all([
      rows(await db.from('salary_payments').select('id').eq('employee_id', id).limit(1)),
      rows(await db.from('salary_liabilities').select('id').eq('employee_id', id).limit(1)),
      rows(await db.from('customers').select('id').eq('assigned_employee_id', id).limit(1)),
      rows(await db.from('users').select('id').eq('employee_id', id).limit(1)),
    ]);
    if (sal.length + liab.length + cust.length + usrs.length > 0) {
      throw Object.assign(new AppError('linked_records_exist', 409), { details: { kind: 'employee' } });
    }
  } else if (resource === 'items') {
    const st = rows(await db.from('stock_transactions').select('id').eq('item_id', id).limit(1));
    if (st.length > 0) {
      throw Object.assign(new AppError('linked_records_exist', 409), { details: { kind: 'item' } });
    }
  } else if (resource === 'accounts') {
    const [inc, exp, sal, led, txFrom, txTo] = await Promise.all([
      rows(await db.from('income').select('id').eq('account_id', id).limit(1)),
      rows(await db.from('expenses').select('id').eq('account_id', id).limit(1)),
      rows(await db.from('salary_payments').select('id').eq('account_id', id).limit(1)),
      rows(await db.from('customer_ledger').select('id').eq('account_id', id).limit(1)),
      rows(await db.from('register_transfers').select('id').eq('from_account_id', id).limit(1)),
      rows(await db.from('register_transfers').select('id').eq('to_account_id', id).limit(1)),
    ]);
    const acctLines = rows(await db.from('journal_lines').select('entry_id').eq('account_id', id));
    let otherJe = false;
    if (acctLines.length > 0) {
      const ownOpeningEntries = new Set(
        rows(await db.from('journal_entries').select('id,source_type').eq('source_id', id))
          .filter((e) => e.source_type === 'opening' || e.source_type === 'reversal')
          .map((e) => e.id),
      );
      otherJe = acctLines.some((l) => !ownOpeningEntries.has(l.entry_id));
    }
    if (inc.length + exp.length + sal.length + led.length + txFrom.length + txTo.length > 0 || otherJe) {
      throw Object.assign(new AppError('linked_records_exist', 409), { details: { kind: 'account' } });
    }
  }

  // Handle linked income <-> customer_ledger mirror before deleting primary row.
  let linkedLedgerToDelete = null;
  let linkedIncomeToDelete = [];
  if (resource === 'income' && current.ledger_entry_id) {
    const linked = await loadRow(db, 'customer_ledger', current.ledger_entry_id);
    if (linked && Number(linked.bill_amount) > 0) {
      throw Object.assign(new AppError('linked_records_exist', 409), { details: { kind: 'invoice' } });
    }
    linkedLedgerToDelete = linked;
  } else if (resource === 'ledger') {
    linkedIncomeToDelete = rows(await db.from('income').select('*').eq('ledger_entry_id', id));
  }

  if (resource === 'income') await purgeJournalBySource(db, ['income'], id);
  else if (resource === 'expenses') await purgeJournalBySource(db, ['expense'], id);
  else if (resource === 'salaries') await purgeJournalBySource(db, ['salary'], id);
  else if (resource === 'ledger') await purgeJournalBySource(db, ['invoice'], id);
  else if (resource === 'register_transfers') await purgeJournalBySource(db, ['transfer_pending', 'transfer_accepted', 'transfer_direct'], id);
  else if (resource === 'accounts') await purgeJournalBySource(db, ['opening'], id);

  for (const inc of linkedIncomeToDelete) {
    await purgeJournalBySource(db, ['income'], inc.id);
    rows(await db.from('income').delete().eq('id', inc.id));
    await recordEvent(db, user, 'income', inc, null, { action: 'deleted' });
  }
  if (linkedLedgerToDelete) {
    await purgeJournalBySource(db, ['invoice'], linkedLedgerToDelete.id);
    rows(await db.from('customer_ledger').delete().eq('id', linkedLedgerToDelete.id));
    await recordEvent(db, user, 'ledger', linkedLedgerToDelete, null, { action: 'deleted' });
  }

  const deleted = rows(await db.from(spec.table).delete().eq('id', id));
  if (deleted.length !== 1) return errorJson('not_found', 404);
  await recordEvent(db, user, resource, current, null, { action: 'deleted' });
  return json({ ok: true, deleted: true, id });
}

// Dispatch a matched resource path. id is null for the collection route.
export async function resourceRoute(ctx, resource, id) {
  const method = ctx.request.method;
  if (id === null) {
    if (method === 'GET') return list(ctx, resource);
    if (method === 'POST') return create(ctx, resource);
    throw new AppError('method_not_allowed', 405);
  }
  if (method === 'GET') return getOne(ctx, resource, id);
  if (method === 'PATCH') return update(ctx, resource, id);
  if (method === 'DELETE') {
    return ctx.url.searchParams.get('permanent') === 'true' ? purgeRow(ctx, resource, id) : voidRow(ctx, resource, id);
  }
  throw new AppError('method_not_allowed', 405);
}