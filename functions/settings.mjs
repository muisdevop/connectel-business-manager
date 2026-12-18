// Admin-managed operational settings stored in app.app_settings (no schema changes needed).
import { AppError, rows } from './http.mjs';
import { isDate } from './domain.mjs';
import { pkToday } from './calc.mjs';
import { recordEvent } from './audit.mjs';

export const SYSTEM_SETTINGS_KEY = 'system_settings';

export const DEFAULT_SYSTEM_SETTINGS = {
  allow_permanent_delete: false,
  shift_gate_paused: false,
  shift_gate_paused_until: null,
};

export function isShiftGatePaused(settings, today = pkToday()) {
  if (!settings?.shift_gate_paused) return false;
  const until = settings.shift_gate_paused_until;
  if (typeof until === 'string' && isDate(until) && today > until) return false;
  return true;
}

export function normalizeSystemSettings(raw, today = pkToday()) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const allow_permanent_delete = src.allow_permanent_delete === true;
  const shift_gate_paused = src.shift_gate_paused === true;
  const shift_gate_paused_until = shift_gate_paused && typeof src.shift_gate_paused_until === 'string' && isDate(src.shift_gate_paused_until)
    ? src.shift_gate_paused_until
    : null;
  const pausedNow = isShiftGatePaused({ shift_gate_paused, shift_gate_paused_until }, today);
  return {
    allow_permanent_delete,
    shift_gate_paused,
    shift_gate_paused_until,
    shift_gate_active: !pausedNow,
  };
}

export async function loadSystemSettings(db, today = pkToday()) {
  try {
    const res = rows(await db.from('app_settings').select('value').eq('key', SYSTEM_SETTINGS_KEY).limit(1));
    return normalizeSystemSettings(res[0]?.value, today);
  } catch {
    return normalizeSystemSettings(DEFAULT_SYSTEM_SETTINGS, today);
  }
}

export async function saveSystemSettings(db, user, body) {
  if (!user || user.role !== 'admin') throw new AppError('forbidden', 403);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError('invalid_input', 400);
  }
  const existing = rows(await db.from('app_settings').select('*').eq('key', SYSTEM_SETTINGS_KEY).limit(1));
  const current = normalizeSystemSettings(existing[0]?.value);

  if (body.allow_permanent_delete !== undefined && typeof body.allow_permanent_delete !== 'boolean') {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'allow_permanent_delete' });
  }
  if (body.shift_gate_paused !== undefined && typeof body.shift_gate_paused !== 'boolean') {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'shift_gate_paused' });
  }
  let nextUntil = current.shift_gate_paused_until;
  if (body.shift_gate_paused_until !== undefined) {
    if (body.shift_gate_paused_until === null || body.shift_gate_paused_until === '') {
      nextUntil = null;
    } else if (typeof body.shift_gate_paused_until === 'string' && isDate(body.shift_gate_paused_until)) {
      nextUntil = body.shift_gate_paused_until;
    } else {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'shift_gate_paused_until' });
    }
  }

  const nextPaused = body.shift_gate_paused !== undefined ? body.shift_gate_paused : current.shift_gate_paused;
  const nextValue = {
    allow_permanent_delete: body.allow_permanent_delete !== undefined
      ? body.allow_permanent_delete
      : current.allow_permanent_delete,
    shift_gate_paused: nextPaused,
    shift_gate_paused_until: nextPaused ? nextUntil : null,
  };

  const now = new Date().toISOString();
  let saved;
  if (existing.length === 1) {
    saved = rows(await db.from('app_settings').update({
      value: nextValue,
      updated_by: user.id,
      updated_at: now,
      version: (existing[0].version || 1) + 1,
    }).eq('key', SYSTEM_SETTINGS_KEY).eq('version', existing[0].version).select('*'));
  } else {
    saved = rows(await db.from('app_settings').insertIfAbsent({
      key: SYSTEM_SETTINGS_KEY,
      value: nextValue,
      updated_by: user.id,
      updated_at: now,
      version: 1,
    }, { onConflict: 'key' }).select('*'));
  }
  if (saved.length !== 1) throw new AppError('write_conflict', 409);
  await recordEvent(db, user, 'settings', existing[0] ?? null, saved[0], { label: 'System settings' });
  return normalizeSystemSettings(saved[0].value);
}
