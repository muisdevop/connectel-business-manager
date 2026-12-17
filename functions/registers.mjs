// Generic resource CRUD over the proven DB subset:
//   select/eq/limit/order, insertIfAbsent(onConflict), update().eq()
// No delete (soft-void via update), versioned writes. Date filtering/sorting in JS.
// RBAC is enforced here on every operation; ownership/version are write predicates.
import { AppError, errorJson, json, readJson, rows } from './http.mjs';
import {
  RESOURCES, INCOME_TYPES, DEFAULT_DISTRIBUTORS, validateFields, serializeFields, deserializeFields, incomeTypeForCharge,
} from './domain.mjs';
import {
  can, canEditRow, redactCustomerRow, redactIncomeRow, redactLedgerRow, resolveAssignedOnly, resolveLimitedVisibility, canSeeFinance, FINANCIAL_TABLES, posted, registerOwner, visibleRow,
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

function applyVisibility(user, resource, row, userMap = null, { includeImages = false } = {}) {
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
  if (resource === 'accounts' && user.role === 'cashier') return { ...clean, opening_balance: null };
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
  const userMap = await loadUserMap(db);
  return json(applyVisibility(user, resource, saved, userMap));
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

async function validateRegisterTransfer(db, user, cleaned, current, now) {
  const merged = current ? { ...deserializeFields('register_transfers', current), ...cleaned } : cleaned;
  if (!(Number(merged.amount) > 0)) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'amount' });
  }
  const toAcct = merged.to_account_id ? await loadRow(db, 'accounts', merged.to_account_id) : null;
  if (!toAcct || toAcct.voided || toAcct.is_active === false) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'to_account_id' });
  }
  if (merged.to_user_id) {
    const [targetUser] = rows(await db.from('users').select('id,role,is_active').eq('id', merged.to_user_id).limit(1));
    if (!targetUser || targetUser.is_active !== true || !['admin', 'accountant'].includes(targetUser.role)) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'to_user_id' });
    }
  }
  if (user.role === 'cashier') {
    if (merged.transfer_kind !== 'cashier_handover') throw new AppError('forbidden', 403);
    cleaned.from_account_id = null;
    return {
      from_register_owner: user.id,
      to_register_owner: 'office',
      from_account_id: null,
      status: 'pending',
      reviewed_by: null,
      reviewed_at: null,
      review_note: null,
      financial_role: 'cashier',
    };
  }
  if (user.role === 'admin' || user.role === 'accountant') {
    if (merged.transfer_kind === 'cashier_handover') {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'transfer_kind' });
    }
    if (merged.transfer_kind === 'contra') {
      if (!merged.from_account_id || merged.from_account_id === merged.to_account_id) {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
      }
      const fromAcct = await loadRow(db, 'accounts', merged.from_account_id);
      if (!fromAcct || fromAcct.voided || fromAcct.is_active === false) {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
      }
      return {
        from_register_owner: 'office',
        to_register_owner: 'office',
        status: 'accepted',
        reviewed_by: user.id,
        reviewed_at: now,
        review_note: null,
      };
    }
    if (merged.transfer_kind === 'upper_handover') {
      if (merged.from_account_id) {
        if (merged.from_account_id === merged.to_account_id) {
          throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
        }
        const fromAcct = await loadRow(db, 'accounts', merged.from_account_id);
        if (!fromAcct || fromAcct.voided || fromAcct.is_active === false) {
          throw Object.assign(new AppError('invalid_input', 400), { field: 'from_account_id' });
        }
      }
      if (current && current.status === 'accepted') {
        return {
          from_register_owner: 'office',
          to_register_owner: 'office',
          status: current.status,
          reviewed_by: current.reviewed_by,
          reviewed_at: current.reviewed_at,
          review_note: current.review_note,
        };
      }
      const needsAccept = Boolean(merged.to_user_id && merged.to_user_id !== user.id);
      return {
        from_register_owner: 'office',
        to_register_owner: 'office',
        status: needsAccept ? 'pending' : 'accepted',
        reviewed_by: needsAccept ? null : user.id,
        reviewed_at: needsAccept ? null : now,
        review_note: null,
      };
    }
  }
  throw new AppError('forbidden', 403);
}

export async function reviewTransfer({ db, user, request }) {
  if (!canReviewCashier(user)) throw new AppError('forbidden', 403);
  requireAction(user, RESOURCES.register_transfers, 'view');
  requireAction(user, RESOURCES.register_transfers, 'edit');
  const { id, version, decision, note } = (await readJson(request)) ?? {};
  if (!isUuid(id) || !Number.isInteger(version) || version < 1 ||
      !['accepted', 'rejected'].includes(decision) ||
      (note != null && (typeof note !== 'string' || note.length > 300))) {
    throw new AppError('invalid_input', 400);
  }
  if (decision === 'rejected' && !note?.trim()) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'note' });
  }
  const current = await loadRow(db, 'register_transfers', id);
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (current.created_by === user.id) throw new AppError('forbidden', 403);
  if (current.status !== 'pending' || current.version !== version) throw new AppError('write_conflict', 409);

  const now = new Date().toISOString();
  const [saved] = rows(await db.from('register_transfers')
    .update({
      status: decision,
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
  const userMap = await loadUserMap(db);
  return json(applyVisibility(user, 'register_transfers', saved, userMap));
}

async function list(ctx, resource) {
  const { db, user, url } = ctx;
  const spec = RESOURCES[resource];
  requireAction(user, spec, 'view');
  if ((resource === 'accounts' || resource === 'register_transfers') && resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  const [all, allowed, userMap] = await Promise.all([fetchAll(db, spec.table), allowedCustomerSet(db, user), loadUserMap(db)]);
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
  return json(out.map((r) => applyVisibility(user, resource, r, userMap)));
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
  if (resource === 'accounts' && (!['admin', 'accountant'].includes(user.role) || resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
  if (resource === 'register_transfers' && (resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
    throw new AppError('forbidden', 403);
  }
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
  if (spec.byField) row[spec.byField] = user.display_name || user.username;
  if (resource === 'daily_reconciliation') row.register_owner = registerOwner(user);
  if (user.role === 'cashier' && reviewable.includes(resource)) {
    Object.assign(row, incomingReview);
    if (resource === 'expenses') row.approved_by = '';
  }

  const inserted = rows(await db.from(spec.table).insertIfAbsent(row, { onConflict: conflictCol }).select('*'));
  const userMap = await loadUserMap(db);
  if (inserted.length === 1) {
    await recordEvent(db, user, resource, null, inserted[0]);
    if (resource === 'ledger') await syncIncomeFromLedger(db, user, inserted[0]);
    return json(applyVisibility(user, resource, inserted[0], userMap), 201);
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
  if (resource === 'accounts' && (!['admin', 'accountant'].includes(user.role) || resolveAssignedOnly(user) || resolveLimitedVisibility(user))) {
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
  if (user.role === 'cashier' && reviewable.includes(resource) && !submission) throw new AppError('approved_locked', 403);
  if (resource === 'register_transfers') {
    if (user.role === 'cashier') {
      if (current.created_by !== user.id || current.from_register_owner !== user.id) throw new AppError('forbidden', 403);
      if (current.status === 'accepted') throw new AppError('approved_locked', 403);
    } else if (current.transfer_kind === 'cashier_handover') {
      throw new AppError('forbidden', 403);
    }
  }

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
  await recordEvent(db, user, resource, current, updated[0]);
  if (resource === 'ledger') await syncIncomeFromLedger(db, user, updated[0]);
  const userMap = await loadUserMap(db);
  return json(applyVisibility(user, resource, updated[0], userMap));
}

async function voidRow(ctx, resource, id) {
  const { db, user } = ctx;
  const spec = RESOURCES[resource];
  const cashierOwnTransfer = resource === 'register_transfers' && user.role === 'cashier';
  if (cashierOwnTransfer) {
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
  if (!canEditRow(user, current)) throw new AppError('forbidden', 403);
  if (cashierOwnTransfer) {
    if (current.created_by !== user.id || current.from_register_owner !== user.id) throw new AppError('forbidden', 403);
    if (current.status === 'accepted') throw new AppError('approved_locked', 403);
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
  if (resource === 'ledger') await syncIncomeFromLedger(db, user, updated[0]);
  return json(applyVisibility(user, resource, updated[0], userMap));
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