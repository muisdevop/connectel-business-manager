// Application router: application-owned auth + permission-based RBAC + dispatch.
// Identity comes only from this app's session validation (DB session digest) — never
// ctx.user, platform identity, Host headers, or a browser-supplied owner/role.
import { AppError, applicationPath, errorJson, json, readJson, requireTrustedOrigin, rows } from './http.mjs';
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from './passwords.mjs';
import { sha256Hex, SESSION_TTL_MS, clearSessionCookie, createSession, revokeSession, sessionCookie, validateSession } from './sessions.mjs';
import { consume } from './limiter.mjs';
import {
  can, resolveAssignedOnly, resolveEditOwnOnly, resolveLimitedVisibility,
  resolveMaskPhone, resolvePermissions,
} from './rbac.mjs';
import {
  cleanOltPortsByType, cleanOptionList, DEFAULT_DISTRIBUTORS, DEFAULT_OLT_PORTS,
  DEFAULT_OLT_TYPES, DEFAULT_SERVICE_PORTS, deserializeFields, meta, RESOURCE_NAMES,
} from './domain.mjs';
import { resourceRoute } from './registers.mjs';
import { dashboardReport, pnlReport, outstandingReport, stockReport, salaryLiabilitiesReport, reconciliationReport, auditReport } from './reports.mjs';
import { listUsers, createUser, updateUser, deactivateUser } from './users.mjs';
import { seedAll } from './seed.mjs';
import { APP_VERSION } from './version.mjs';

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
const encoder = new TextEncoder();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CUSTOMER_OPTIONS_KEY = 'customer_options';

class SessionRequired extends Error {
  constructor(state) { super('login_required'); this.state = state; }
}

const retryAfter = (result) => ({ 'retry-after': String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))) });

function unauthorized(state) {
  return state === 'invalid'
    ? errorJson('login_required', 401, { 'set-cookie': clearSessionCookie() })
    : errorJson('login_required', 401);
}

function appErrorResponse(error) {
  const body = { error: error.code };
  if (error.field) body.field = error.field;
  return json(body, error.status);
}

async function requireSession(db, request) {
  const result = await validateSession(db, request);
  if (result.state !== 'valid') throw new SessionRequired(result.state);
  return result.session;
}

// Load the application user + resolved permission matrix; deactivated fails closed.
async function loadUser(db, userId) {
  const found = rows(await db.from('users')
    .select('id,username,display_name,role,permissions,edit_own_only,employee_id,assigned_customers_only,limited_visibility,mask_phone,is_active')
    .eq('id', userId).limit(1));
  const row = found[0];
  if (found.length !== 1 || typeof row?.username !== 'string' || row.is_active !== true) throw new SessionRequired('invalid');
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    permissions: resolvePermissions(row),
    edit_own_only: resolveEditOwnOnly(row),
    employee_id: row.employee_id ?? null,
    assigned_customers_only: resolveAssignedOnly(row),
    limited_visibility: resolveLimitedVisibility(row),
    mask_phone: resolveMaskPhone(row),
  };
}

function canonicalUsername(raw) {
  if (typeof raw !== 'string') throw new AppError('invalid_input', 400);
  const name = raw.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(name)) throw new AppError('invalid_input', 400);
  return name;
}

function boundedPassword(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || encoder.encode(raw).length > 256) throw new AppError('invalid_input', 400);
  return raw;
}

async function login(db, request) {
  const body = await readJson(request);
  const username = canonicalUsername(body?.username);
  const limit = await consume(db, 'login', username);
  if (!limit.allowed) return errorJson('rate_limited', 429, retryAfter(limit));
  const password = boundedPassword(body?.password);
  const found = rows(await db.from('users')
    .select('id,username,display_name,role,permissions,edit_own_only,employee_id,assigned_customers_only,limited_visibility,mask_phone,is_active,password_salt,password_hash,password_iterations')
    .eq('username', username).limit(1));
  if (found.length !== 1) {
    await verifyPasswordAgainstDummy(password);
    return errorJson('invalid_credentials', 401);
  }
  const user = found[0];
  const ok = await verifyPassword(password, { salt: user.password_salt, hash: user.password_hash, iterations: user.password_iterations });
  if (!ok || user.is_active !== true) return errorJson('invalid_credentials', 401);
  const { token } = await createSession(db, user.id);
  return json({
    user: {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      role: user.role,
      edit_own_only: resolveEditOwnOnly(user),
      employee_id: user.employee_id ?? null,
      assigned_customers_only: resolveAssignedOnly(user),
      limited_visibility: resolveLimitedVisibility(user),
      mask_phone: resolveMaskPhone(user),
    },
  }, 200, { 'set-cookie': sessionCookie(token, SESSION_TTL_SECONDS) });
}

async function logout(db, request) {
  const result = await validateSession(db, request);
  if (result.state === 'valid' && result.session) {
    try { await revokeSession(db, result.session.digest); }
    catch { return errorJson('logout_unconfirmed', 503); }
  }
  return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
}

async function seedRoute(db, request) {
  const existing = rows(await db.from('users').select('id').limit(1));
  let actorId = null;
  if (existing.length > 0) {
    const session = await requireSession(db, request);
    const user = await loadUser(db, session.userId);
    if (!can(user, 'users', 'create')) throw new AppError('forbidden', 403);
    actorId = user.id;
  }
  const body = request.headers.get('content-type')?.split(';')[0].trim() === 'application/json' ? await readJson(request) : {};
  const result = await seedAll(db, { accounts: body?.accounts, actorId });
  return json(result, result.bootstrapped ? 201 : 200);
}

const BUSINESS_TABLES = [
  'income', 'customer_ledger', 'expenses', 'cashbook', 'salary_payments', 'stock_transactions',
  'salary_liabilities', 'daily_salary_accrual', 'daily_reconciliation', 'customers', 'items', 'employees',
];

async function clearBusinessDataRoute(ctx) {
  const { db, user, request } = ctx;
  if (!can(user, 'users', 'delete')) throw new AppError('forbidden', 403);
  const body = await readJson(request);
  if (body?.confirm !== 'CLEAR_ALL_DATA') throw new AppError('invalid_input', 400);
  const cleared = {};
  for (const table of BUSINESS_TABLES) {
    const res = await db.from(table).deleteAll();
    if (res.error) throw new AppError('database_unavailable', 503);
    cleared[table] = Array.isArray(res.data) ? res.data.length : 0;
  }
  return json({ ok: true, cleared });
}

async function loadCustomerOptions(db) {
  let saved = {};
  try {
    const res = rows(await db.from('app_settings').select('*').eq('key', CUSTOMER_OPTIONS_KEY).limit(1));
    if (res[0]?.value && typeof res[0].value === 'object') saved = res[0].value;
  } catch {
    saved = {};
  }
  const service_ports = cleanOptionList(saved.service_ports, { ensureUnassigned: true, fallback: DEFAULT_SERVICE_PORTS });
  const olt_types = cleanOptionList(saved.olt_types, { ensureUnassigned: true, fallback: DEFAULT_OLT_TYPES });
  const olt_ports = cleanOptionList(saved.olt_ports, { ensureUnassigned: true, fallback: DEFAULT_OLT_PORTS });
  const olt_ports_by_type = cleanOltPortsByType(saved.olt_ports_by_type, olt_types, olt_ports);

  // Merge any custom distributor labels entered directly on customers into suggestions.
  const distSeen = new Set(cleanOptionList(saved.distributors, { ensureUnassigned: false, fallback: DEFAULT_DISTRIBUTORS }));
  try {
    const custRows = rows(await db.from('customers').select('distributor,voided').limit(5000));
    for (const c of custRows) {
      if (c.voided) continue;
      const d = typeof c.distributor === 'string' ? c.distributor.trim() : '';
      if (d) distSeen.add(d);
    }
  } catch {
    // non-fatal
  }

  return {
    service_ports,
    olt_types,
    olt_ports,
    olt_ports_by_type,
    distributors: Array.from(distSeen),
  };
}

async function updateCustomerOptionsRoute(ctx) {
  const { db, user, request } = ctx;
  if (!can(user, 'customers', 'edit')) throw new AppError('forbidden', 403);
  const body = await readJson(request);
  if (typeof body !== 'object' || body === null) throw new AppError('invalid_input', 400);

  const current = await loadCustomerOptions(db);
  const nextOltTypes = body.olt_types !== undefined
    ? cleanOptionList(body.olt_types, { ensureUnassigned: true, fallback: DEFAULT_OLT_TYPES })
    : current.olt_types;
  const nextFallbackPorts = body.olt_ports !== undefined
    ? cleanOptionList(body.olt_ports, { ensureUnassigned: true, fallback: DEFAULT_OLT_PORTS })
    : current.olt_ports;
  const nextOltPortsByType = body.olt_ports_by_type !== undefined
    ? cleanOltPortsByType(body.olt_ports_by_type, nextOltTypes, nextFallbackPorts)
    : cleanOltPortsByType(current.olt_ports_by_type, nextOltTypes, nextFallbackPorts);
  const unionPorts = new Set(['Unassigned', ...nextFallbackPorts]);
  for (const list of Object.values(nextOltPortsByType)) {
    for (const p of list) unionPorts.add(p);
  }
  const nextValue = {
    service_ports: body.service_ports !== undefined
      ? cleanOptionList(body.service_ports, { ensureUnassigned: true, fallback: DEFAULT_SERVICE_PORTS })
      : current.service_ports,
    olt_types: nextOltTypes,
    olt_ports: Array.from(unionPorts),
    olt_ports_by_type: nextOltPortsByType,
    distributors: body.distributors !== undefined
      ? cleanOptionList(body.distributors, { ensureUnassigned: false, fallback: DEFAULT_DISTRIBUTORS })
      : current.distributors,
  };

  const existing = rows(await db.from('app_settings').select('*').eq('key', CUSTOMER_OPTIONS_KEY).limit(1));
  const now = new Date().toISOString();
  if (existing.length === 1) {
    await db.from('app_settings').update({
      value: nextValue, updated_by: user.id, updated_at: now, version: (existing[0].version || 1) + 1,
    }).eq('key', CUSTOMER_OPTIONS_KEY).select('key');
  } else {
    await db.from('app_settings').insertIfAbsent({
      key: CUSTOMER_OPTIONS_KEY, value: nextValue, updated_by: user.id, updated_at: now, version: 1,
    }, { onConflict: 'key' }).select('key');
  }

  return json(meta(await loadCustomerOptions(db)));
}

// Bulk assign or sync customers to an employee collector (or unassign when replace=false & employee_id=null).
async function assignCustomersRoute(ctx) {
  const { db, user, request } = ctx;
  if (!can(user, 'customers', 'edit') || resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
  const body = await readJson(request);
  const replace = body?.replace === true;

  let targetEmpId = null;
  if (body?.employee_id !== undefined && body?.employee_id !== null && body?.employee_id !== '') {
    if (typeof body.employee_id !== 'string' || !UUID_RE.test(body.employee_id)) throw new AppError('invalid_input', 400);
    const emp = rows(await db.from('employees').select('id,voided').eq('id', body.employee_id).limit(1));
    if (emp.length !== 1 || emp[0].voided) throw new AppError('invalid_input', 400);
    targetEmpId = body.employee_id;
  } else if (replace) {
    throw new AppError('invalid_input', 400);
  }

  if (!Array.isArray(body?.customer_ids) || body.customer_ids.length > 2000) throw new AppError('invalid_input', 400);
  const targetIds = [];
  const targetSet = new Set();
  for (const rawId of body.customer_ids) {
    if (typeof rawId !== 'string' || !UUID_RE.test(rawId)) throw new AppError('invalid_input', 400);
    if (!targetSet.has(rawId)) {
      targetSet.add(rawId);
      targetIds.push(rawId);
    }
  }
  if (!replace && targetIds.length === 0) throw new AppError('invalid_input', 400);

  const allCustomers = rows(await db.from('customers').select('*').limit(5000)).filter((c) => !c.voided);
  const byId = new Map(allCustomers.map((c) => [c.id, c]));
  for (const cid of targetIds) {
    if (!byId.has(cid)) throw new AppError('not_found', 404);
  }

  const now = new Date().toISOString();
  let updatedCount = 0;
  for (const c of allCustomers) {
    let nextEmpId = c.assigned_employee_id ?? null;
    let shouldChange = false;
    if (targetSet.has(c.id)) {
      if (nextEmpId !== targetEmpId) {
        nextEmpId = targetEmpId;
        shouldChange = true;
      }
    } else if (replace && c.assigned_employee_id === targetEmpId) {
      nextEmpId = null;
      shouldChange = true;
    }
    if (!shouldChange) continue;

    const merged = { ...deserializeFields('customers', c), assigned_employee_id: nextEmpId };
    const fingerprint = await sha256Hex(JSON.stringify(merged));
    const res = rows(await db.from('customers').update({
      assigned_employee_id: nextEmpId,
      version: (c.version || 1) + 1,
      updated_by: user.id,
      updated_at: now,
      fingerprint,
    }).eq('id', c.id).eq('version', c.version).select('id'));
    if (res.length !== 1) return errorJson('write_conflict', 409);
    updatedCount += 1;
  }

  return json({ ok: true, updated: updatedCount, employee_id: targetEmpId, customer_ids: targetIds });
}

const REPORTS = {
  '/api/dashboard': dashboardReport,
  '/api/pnl': pnlReport,
  '/api/outstanding': outstandingReport,
  '/api/stock-summary': stockReport,
  '/api/salary-liabilities': salaryLiabilitiesReport,
  '/api/reconciliation': reconciliationReport,
  '/api/audit': auditReport,
};

// A dashboard request can wait for the next committed write on this instance.
// Bound the wait so other workers' writes and out-of-band changes also show up.
function dashboardChanges() {
  let revision = 0;
  const waiting = new Set();
  return {
    get revision() { return revision; },
    notify() {
      revision++;
      for (const finish of waiting) finish();
    },
    wait(signal) {
      return new Promise((resolve) => {
        function finish() {
          clearTimeout(timer);
          waiting.delete(finish);
          signal.removeEventListener('abort', finish);
          resolve();
        }
        const timer = setTimeout(finish, 12000);
        waiting.add(finish);
        signal.addEventListener('abort', finish, { once: true });
        if (signal.aborted) finish();
      });
    },
  };
}

async function route(db, request, origin, enforceOrigin, changes) {
  if (enforceOrigin) requireTrustedOrigin(request, origin);
  const path = applicationPath(request);
  const method = request.method;
  const url = new URL(request.url);

  if (path === '/api/health') {
    if (method === 'GET') return json({ ok: true, version: APP_VERSION });
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/login') {
    if (method === 'POST') return login(db, request);
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/logout') {
    if (method === 'POST') return logout(db, request);
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/admin/seed') {
    if (method === 'POST') return seedRoute(db, request);
    throw new AppError('method_not_allowed', 405);
  }

  // Everything below requires a valid application session.
  const session = await requireSession(db, request);
  const user = await loadUser(db, session.userId);
  if (path === '/api/dashboard' && method === 'GET' && can(user, 'dashboard', 'view')
      && url.searchParams.get('since') === String(changes.revision)) {
    await changes.wait(request.signal);
    if (request.signal.aborted) return new Response(null, { status: 204 });
    // The session, role or assignment may have changed during the wait.
    const current = await requireSession(db, request);
    return dashboardReport({ db, user: await loadUser(db, current.userId), url, revision: changes.revision });
  }
  const ctx = { db, user, request, url, path, revision: changes.revision };

  if (path === '/api/me') {
    if (method === 'GET') return json({ user, permissions: user.permissions });
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/admin/clear') {
    if (method === 'POST') return clearBusinessDataRoute(ctx);
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/meta') {
    if (method === 'GET') return json(meta(await loadCustomerOptions(db)));
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/settings/customer-options') {
    if (method === 'PUT' || method === 'PATCH') return updateCustomerOptionsRoute(ctx);
    throw new AppError('method_not_allowed', 405);
  }

  if (path in REPORTS) {
    if (method === 'GET') return REPORTS[path](ctx);
    throw new AppError('method_not_allowed', 405);
  }

  if (path === '/api/users') {
    if (method === 'GET') return listUsers(ctx);
    if (method === 'POST') return createUser(ctx);
    throw new AppError('method_not_allowed', 405);
  }
  const userItem = path.match(/^\/api\/users\/([0-9a-f-]{36})$/);
  if (userItem && UUID_RE.test(userItem[1])) {
    if (method === 'PATCH') return updateUser(ctx, userItem[1]);
    if (method === 'DELETE') return deactivateUser(ctx, userItem[1]);
    throw new AppError('method_not_allowed', 405);
  }
  if (path === '/api/customers/assign') {
    if (method === 'POST') return assignCustomersRoute(ctx);
    throw new AppError('method_not_allowed', 405);
  }

  const collection = path.match(/^\/api\/([a-z_]+)$/);
  if (collection && RESOURCE_NAMES.includes(collection[1])) return resourceRoute(ctx, collection[1], null);
  const item = path.match(/^\/api\/([a-z_]+)\/([0-9a-f-]{36})$/);
  if (item && RESOURCE_NAMES.includes(item[1]) && UUID_RE.test(item[2])) return resourceRoute(ctx, item[1], item[2]);

  throw new AppError('not_found', 404);
}

// Dependency injection is for local tests; ctx is used only for its request.
// enforceOrigin=false is for loopback HTTP dev only; tests and production enforce it.
export function createApplication({ db, origin, enforceOrigin = true }) {
  const changes = dashboardChanges();
  return async function handle(ctx) {
    try {
      const response = await route(db, ctx.request, typeof origin === 'function' ? origin() : origin, enforceOrigin, changes);
      if (response.ok && ctx.request.method !== 'GET') changes.notify();
      return response;
    } catch (error) {
      if (error instanceof SessionRequired) return unauthorized(error.state);
      if (error instanceof AppError) return appErrorResponse(error);
      return errorJson('service_unavailable', 503);
    }
  };
}
