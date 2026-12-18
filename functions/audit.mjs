import { RESOURCES, isDate } from './domain.mjs';
import { AppError, json, rows } from './http.mjs';
import { can, LEGACY_ROLES, ROLES, resolveAssignedOnly, resolveLimitedVisibility, resolveMaskPhone } from './rbac.mjs';

const userFields = ['username', 'display_name', 'role', 'permissions', 'edit_own_only', 'employee_id',
  'assigned_customers_only', 'limited_visibility', 'mask_phone', 'is_active'];
const specialModules = { users: 'users', sessions: 'users', administration: 'users', settings: 'customers', journal_entries: 'cashbook' };
const moduleOf = (resource) => RESOURCES[resource]?.module ?? specialModules[resource];

// Only domain fields enter history. Authentication material, request bodies,
// idempotency fingerprints and session identifiers are never copied.
function differences(resource, before, after) {
  const spec = RESOURCES[resource];
  const fields = spec ? [
    ...Object.keys(spec.fields), spec.byField, 'voided', 'approval_status', 'status',
    'from_register_owner', 'to_register_owner', 'settlement_date', 'review_note', 'reviewed_by', 'reviewed_at',
    'owner_role', 'opened_at', 'opened_by', 'opening_override_reason', 'closed_at', 'closed_by',
    'variance_reason', 'denominations', 'reopened_at', 'reopened_by', 'reopen_reason', 'reopen_count',
    'handover_cash', 'handover_bank', 'retained_closing_cash', 'retained_closing_bank',
  ].filter(Boolean)
    : resource === 'users' ? userFields
      : resource === 'journal_entries' ? ['voucher_no', 'date', 'description', 'reference', 'source_type', 'is_reversed', 'reverses_entry_id', 'total_amount', 'reason']
        : resource === 'settings' ? ['value'] : [];
  const changes = {};
  for (const key of fields) {
    const oldValue = before?.[key] ?? null;
    const newValue = after?.[key] ?? null;
    if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
      changes[key] = { before: oldValue, after: newValue };
    }
  }
  if (resource === 'users' && before && after.password_hash !== before.password_hash) {
    changes.password_reset = { before: null, after: true };
  }
  if (resource === 'customers' && before && after) {
    if ((after.cnic_front_image ?? '') !== (before.cnic_front_image ?? '')) {
      changes.cnic_front_updated = { before: Boolean(before.cnic_front_image), after: Boolean(after.cnic_front_image) };
    }
    if ((after.cnic_back_image ?? '') !== (before.cnic_back_image ?? '')) {
      changes.cnic_back_updated = { before: Boolean(before.cnic_back_image), after: Boolean(after.cnic_back_image) };
    }
  }
  return changes;
}

export async function recordEvent(db, user, resource, before, after, options = {}) {
  const ref = after ?? before ?? {};
  const action = options.action ?? (!before ? 'created' : !after ? 'deleted' : after.voided && !before.voided ? 'voided'
    : before.voided && !after.voided ? 'restored' : 'updated');
  const recordId = String(ref.id ?? ref.key ?? resource);
  const event = {
    id: crypto.randomUUID(), at: new Date().toISOString(),
    actor_id: user.id ?? null, actor: user.username, actor_role: user.role,
    resource, record_id: recordId, action, version: after?.version ?? before?.version ?? null,
    label: options.label || ref.description || ref.customer_name || ref.employee_name ||
      ref.name || ref.username || ref.invoice_ref || ref.code || ref.date || ref.month || recordId,
    changes: differences(resource, before, after),
  };
  const inserted = rows(await db.from('audit_events').insertIfAbsent(event, { onConflict: 'id' }).select('id'));
  if (inserted.length !== 1) throw new AppError('audit_failed', 503);
}

export async function auditReport({ db, user, url }) {
  if (!can(user, 'audit', 'view') || resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
  const params = url.searchParams;
  const resource = params.get('resource') || null;
  const action = params.get('action') || null;
  const actorRole = params.get('actor_role') || params.get('role') || null;
  const validAuditRoles = [...ROLES, ...LEGACY_ROLES, 'custom', 'unauthenticated'];
  const from = params.get('from');
  const to = params.get('to');
  const query = (params.get('q') ?? '').trim().toLowerCase();
  const limit = Number(params.get('limit') ?? 50);
  const offset = Number(params.get('offset') ?? 0);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !Number.isSafeInteger(offset) || offset < 0 ||
      (actorRole && !validAuditRoles.includes(actorRole)) ||
      (from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to)) {
    throw new AppError('invalid_input', 400);
  }
  // Register dates are calendar dates in Pakistan. History uses the same day boundary.
  const start = from ? Date.parse(from + 'T00:00:00+05:00') : -Infinity;
  const end = to ? Date.parse(to + 'T00:00:00+05:00') + 86400000 : Infinity;

  const permitted = new Set([...Object.keys(RESOURCES), ...Object.keys(specialModules)]
    .filter((key) => can(user, moduleOf(key), 'view')));
  const resources = [...permitted].filter((key) => !resource || key === resource);
  const permittedRoles = user.role === 'admin' ? validAuditRoles : user.role === 'custom' ? ['custom']
    : ROLES.filter((_, index) => ROLES.indexOf(user.role) >= 0 && index >= ROLES.indexOf(user.role));
  const roles = actorRole ? permittedRoles.filter((r) => r === actorRole) : permittedRoles;
  const actorId = user.role === 'custom' ? user.id : null;
  let events, total;
  if (db.auditPage) {
    ({ events, total } = await db.auditPage({ resources, roles, actorId, action, start, end, query, limit, offset }));
  } else {
    const matches = rows(await db.from('audit_events').select('*')).filter((e) => {
      if (!resources.includes(e.resource) || !roles.includes(e.actor_role) || (actorId && e.actor_id !== actorId)) return false;
      const time = Date.parse(e.at);
      if (time < start || time >= end || (action && e.action !== action)) return false;
      return !query || [e.actor, e.label, e.record_id].some((s) => s.toLowerCase().includes(query));
    });
    matches.sort((a, b) => b.at.localeCompare(a.at) || (b.version ?? 0) - (a.version ?? 0) || b.id.localeCompare(a.id));
    total = matches.length;
    events = matches.slice(offset, offset + limit);
  }
  const restricted = resolveLimitedVisibility(user);
  const eventsPage = events.map((e) => {
    const changes = restricted ? {} : { ...e.changes };
    if (resolveMaskPhone(user)) {
      delete changes.phone;
      delete changes.cnic;
    }
    return { ...e, changes };
  });
  return json({ rows: eventsPage, total });
}
