// Generic resource CRUD over the proven DB subset:
//   select/eq/limit/order, insertIfAbsent(onConflict), update().eq()
// No delete (soft-void via update), versioned writes. Date filtering/sorting in JS.
// RBAC is enforced here on every operation; ownership/version are write predicates.
import { AppError, errorJson, json, readJson, rows } from './http.mjs';
import {
  RESOURCES, INCOME_TYPES, DEFAULT_DISTRIBUTORS, validateFields, serializeFields, deserializeFields, incomeTypeForCharge,
} from './domain.mjs';
import {
  can, canEditRow, redactCustomerRow, redactIncomeRow, redactLedgerRow, resolveAssignedOnly, canSeeFinance, FINANCIAL_TABLES, posted, registerOwner, visibleRow,
} from './rbac.mjs';
import { recordEvent } from './audit.mjs';
import { inRange, reconciliationForDate } from './calc.mjs';
import { reconciliationData } from './reports.mjs';
import { sha256Hex } from './sessions.mjs';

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

function applyVisibility(user, resource, row) {
  const clean = present(row);
  if (resource === 'customers') return redactCustomerRow(user, clean);
  if (resource === 'ledger') return redactLedgerRow(user, clean);
  if (resource === 'income') return redactIncomeRow(user, clean);
  if (resource === 'employees' && !canSeeFinance(user, row)) return { ...clean, monthly_salary: null };
  return clean;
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

function requireAction(user, spec, action) {
  if (!can(user, spec.module, action)) throw new AppError('forbidden', 403);
}

// Cashiers count their drawer. The register, never the form, supplies movements.
async function setCashierMovement(db, user, date, fields) {
  const report = reconciliationForDate(await reconciliationData(db, user), date);
  for (const key of ['cash_received', 'cash_paid', 'bank_received', 'bank_paid']) fields[key] = report['register_' + key];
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
  return (user.role === 'admin' || user.role === 'accountant') && !resolveAssignedOnly(user) && !user.limited_visibility;
}

export async function reviewQueue({ db, user }) {
  const reviewer = canReviewCashier(user);
  if (!reviewer && user.role !== 'cashier') throw new AppError('forbidden', 403);
  const allowed = await allowedCustomerSet(db, user);
  const names = new Map(reviewer ? rows(await db.from('users').select('id,username')).map((u) => [u.id, u.username]) : []);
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
      queue.push({ resource, cashier: names.get(row.created_by) ?? user.username,
        subscriber: labels.get(row.customer_id) ?? '', row: applyVisibility(user, resource, row) });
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
  const now = new Date().toISOString();
  const approval = { approval_status: decision, reviewed_by: user.id, reviewed_at: now,
    review_note: note?.trim() || null, version: version + 1, updated_at: now };
  if (resource === 'expenses' && decision === 'approved') approval.approved_by = user.display_name || user.username;
  const [saved] = rows(await db.from(spec.table).update(approval).eq('id', id)
    .eq('version', version).eq('approval_status', 'pending').select('*'));
  if (!saved) throw new AppError('write_conflict', 409);
  await recordEvent(db, user, resource, current, saved, { action: decision });
  if (resource === 'ledger' && decision === 'approved') {
    const [cashier] = rows(await db.from('users').select('id,username,display_name').eq('id', saved.created_by).limit(1));
    if (!cashier) throw new AppError('write_conflict', 409);
    await syncIncomeFromLedger(db, { ...cashier, role: 'cashier' }, saved, user);
  }
  return json(present(saved));
}

async function list(ctx, resource) {
  const { db, user, url } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  const [all, allowed] = await Promise.all([fetchAll(db, spec.table), allowedCustomerSet(db, user)]);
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
  else out.sort((a, b) => String(a.code ?? a.name ?? '').localeCompare(String(b.code ?? b.name ?? '')));
  return json(out.map((r) => applyVisibility(user, resource, r)));
}

async function getOne(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [row, allowed] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user)]);
  if (!row) throw new AppError('not_found', 404);
  if (!canReadRow(resource, row, allowed, user) && !(ownsSubmission(user, row) && isRowAllowedForScopedUser(resource, row, allowed, user))) throw new AppError('forbidden', 403);
  return json(applyVisibility(user, resource, row));
}

async function create(ctx, resource) {
  const { db, user, request } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'create');
  const body = await readJson(request);
  const cleaned = validateFields(resource, body, { partial: false });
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
  if (resource === 'income') await validateIncome(db, cleaned);
  if (resource === 'daily_reconciliation' && user.role === 'cashier') await setCashierMovement(db, user, cleaned.date, cleaned);
  const fingerprint = await sha256Hex(JSON.stringify(cleaned));
  const now = new Date().toISOString();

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
    created_by: user.id, updated_by: user.id, created_at: now, updated_at: now,
    version: 1, voided: false, voided_by: null, voided_at: null, fingerprint,
  };
  if (spec.byField) row[spec.byField] = user.display_name || user.username;
  if (resource === 'daily_reconciliation') row.register_owner = registerOwner(user);
  if (user.role === 'cashier' && reviewable.includes(resource)) {
    Object.assign(row, incomingReview);
    if (resource === 'expenses') row.approved_by = '';
  }

  const inserted = rows(await db.from(spec.table).insertIfAbsent(row, { onConflict: conflictCol }).select('*'));
  if (inserted.length === 1) {
    await recordEvent(db, user, resource, null, inserted[0]);
    if (resource === 'ledger') await syncIncomeFromLedger(db, user, inserted[0]);
    return json(applyVisibility(user, resource, inserted[0]), 201);
  }

  if (spec.uniqueField) return errorJson(spec.uniqueField === 'code' ? 'code_taken' : 'date_exists', 409);
  const existing = rows(await db.from(spec.table).select('*').eq(conflictCol, row[conflictCol]).limit(1));
  if (existing.length !== 1) return errorJson('create_unconfirmed', 503);
  if (existing[0].created_by !== user.id || (!canReadRow(resource, existing[0], allowed, user) && !ownsSubmission(user, existing[0]))) {
    return errorJson('idempotency_conflict', 409);
  }
  if (existing[0].fingerprint !== fingerprint) return errorJson('idempotency_conflict', 409);
  return json(applyVisibility(user, resource, existing[0]), 200);
}

async function update(ctx, resource, id) {
  const { db, user, request } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'edit');
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user)]);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (!canEditRow(user, current)) throw new AppError('forbidden', 403);
  const submission = ownsSubmission(user, current) && isRowAllowedForScopedUser(resource, current, allowed, user);
  if (!submission && !canReadRow(resource, current, allowed, user)) throw new AppError('forbidden', 403);
  if (user.role === 'cashier' && reviewable.includes(resource) && !submission) throw new AppError('approved_locked', 403);

  const body = await readJson(request);
  const version = body?.version;
  if (!Number.isInteger(version) || version < 1 || version >= 2147483647) throw new AppError('invalid_input', 400);
  if (version !== current.version) throw new AppError('write_conflict', 409);
  const cleaned = validateFields(resource, body, { partial: true });
  if (resource === 'daily_reconciliation' && cleaned.date && cleaned.date !== current.date) throw new AppError('invalid_input', 400);
  if (resource === 'income') await validateIncome(db, cleaned, current);
  if (resource === 'daily_reconciliation' && user.role === 'cashier') await setCashierMovement(db, user, current.date, cleaned);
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
  if (resource === 'customers' && cleaned.assigned_employee_id) {
    await verifyEmployeeIfPresent(db, cleaned.assigned_employee_id);
  }

  if (resource === 'employees' && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  const merged = { ...deserializeFields(resource, current), ...cleaned };
  const fingerprint = await sha256Hex(JSON.stringify(merged));
  const now = new Date().toISOString();
  const updated = rows(await db.from(spec.table)
    .update({ ...serializeFields(resource, cleaned), ...writerLevel(spec.table, user), ...(submission ? incomingReview : {}), version: version + 1, updated_by: user.id, updated_at: now, fingerprint })
    .eq('id', id).eq('version', version).select('*'));
  if (updated.length !== 1) return errorJson('write_conflict', 409);
  await recordEvent(db, user, resource, current, updated[0]);
  if (resource === 'ledger') await syncIncomeFromLedger(db, user, updated[0]);
  return json(applyVisibility(user, resource, updated[0]));
}

async function voidRow(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'delete');
  if (user.role === 'cashier' && reviewable.includes(resource)) throw new AppError('forbidden', 403);
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const [current, allowed] = await Promise.all([loadRow(db, spec.table, id), allowedCustomerSet(db, user)]);
  if (!current) throw new AppError('not_found', 404);
  if (!canReadRow(resource, current, allowed, user)) throw new AppError('forbidden', 403);
  if (!canEditRow(user, current)) throw new AppError('forbidden', 403);
  if (resource === 'income' && current.ledger_entry_id) throw new AppError('forbidden', 403);
  if (resource === 'employees' && !canSeeFinance(user, current)) throw new AppError('forbidden', 403);
  if (current.voided) return json(applyVisibility(user, resource, current));
  const now = new Date().toISOString();
  const updated = rows(await db.from(spec.table)
    .update({ ...writerLevel(spec.table, user), voided: true, voided_by: user.id, voided_at: now, version: current.version + 1, updated_by: user.id, updated_at: now })
    .eq('id', id).eq('version', current.version).select('*'));
  if (updated.length !== 1) return errorJson('write_conflict', 409);
  await recordEvent(db, user, resource, current, updated[0]);
  if (resource === 'ledger') await syncIncomeFromLedger(db, user, updated[0]);
  return json(applyVisibility(user, resource, updated[0]));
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
  if (method === 'DELETE') return voidRow(ctx, resource, id);
  throw new AppError('method_not_allowed', 405);
}