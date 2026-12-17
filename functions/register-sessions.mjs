// Strict Register Session lifecycle & period-lock gate:
//   not_started -> open -> closed (locked) -> reopened (audited supervisor action -> open)
// Enforces:
//   - Strict open-register gate for ALL roles (including Admin) before posting entries.
//   - At most ONE open shift per register owner at a time (sequential carry-forward continuity).
//   - Locked opening balance carry-forward for Cashier & Accountant (Admin override requires reason + JE).
//   - Close-day blockers (pending approvals, pending incoming handovers, open subordinate shifts).
//   - Variance posting to Cash Short & Over (5200 / 4200) and optional atomic handover on close.
import { AppError, json, readJson, rows } from './http.mjs';
import { isDate } from './domain.mjs';
import { can, posted, registerOwner, resolveAssignedOnly, resolveLimitedVisibility } from './rbac.mjs';
import {
  active, computeCustodyBalancesFromJournal, computeExpectedOpening, pkToday, reconciliationForDate, round2,
} from './calc.mjs';
import {
  reverseJournalBySource, syncOpeningOverrideJournal, syncTransferJournal, syncVarianceJournal,
} from './journal.mjs';
import { recordEvent } from './audit.mjs';
import { sha256Hex } from './sessions.mjs';

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const PKR_NOTES = ['5000', '1000', '500', '100', '50', '20', '10'];

export function isSessionClosed(rec) {
  if (!rec) return false;
  if (rec.status === 'closed') return true;
  if (rec.status === 'open') return false;
  return rec.actual_closing_cash != null || rec.actual_closing_bank != null;
}

export async function loadFullAccountingData(db) {
  const [income, expenses, salaries, reconciliation, transfers, accounts, journalEntries, journalLines, users] = await Promise.all([
    rows(await db.from('income').select('*')),
    rows(await db.from('expenses').select('*')),
    rows(await db.from('salary_payments').select('*')),
    rows(await db.from('daily_reconciliation').select('*')),
    rows(await db.from('register_transfers').select('*')),
    rows(await db.from('accounts').select('*')),
    rows(await db.from('journal_entries').select('*')),
    rows(await db.from('journal_lines').select('*')),
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
  ]);
  return {
    income: income.filter((r) => !r.voided && posted(r)),
    expenses: expenses.filter((r) => !r.voided && posted(r)),
    salaries: salaries.filter((r) => !r.voided),
    rawIncome: income,
    rawExpenses: expenses,
    reconciliation: reconciliation.filter((r) => !r.voided),
    transfers: transfers.filter((t) => !t.voided),
    accounts: accounts.filter((a) => !a.voided),
    journalEntries,
    journalLines,
    users,
    userMap: new Map(users.map((u) => [u.id, u])),
  };
}

export async function findOwnerSession(db, owner, date) {
  const list = rows(await db.from('daily_reconciliation').select('*').eq('register_owner', owner).eq('date', date));
  return list.find((r) => !r.voided) ?? null;
}

export async function findOpenSessionForOwner(db, owner) {
  const list = rows(await db.from('daily_reconciliation').select('*').eq('register_owner', owner));
  return list.find((r) => !r.voided && !isSessionClosed(r)) ?? null;
}

export async function assertOwnerRegisterOpen(db, owner, date, { codeIfNotOpen = 'register_not_open', codeIfClosed = 'register_closed', scope = null } = {}) {
  const rec = await findOwnerSession(db, owner, date);
  const resolvedScope = scope ?? (owner === 'office' ? 'office' : 'personal');
  if (!rec) {
    throw Object.assign(new AppError(codeIfNotOpen, 409), { details: { date, scope: resolvedScope } });
  }
  if (isSessionClosed(rec)) {
    throw Object.assign(new AppError(codeIfClosed, 409), { details: { date, scope: resolvedScope } });
  }
  return rec;
}

export async function assertRegisterOpen(db, user, date) {
  if (!isDate(date)) return;
  const hasOwnRegister = can(user, 'reconciliation', 'create') && !resolveAssignedOnly(user) && !resolveLimitedVisibility(user);
  const owner = hasOwnRegister ? registerOwner(user) : 'office';
  const scope = hasOwnRegister ? (owner === 'office' ? 'office' : 'personal') : 'office';
  return assertOwnerRegisterOpen(db, owner, date, { scope });
}

export async function assertRegisterNotClosedForOwner(db, owner, date) {
  const rec = await findOwnerSession(db, owner, date);
  if (rec && isSessionClosed(rec)) {
    throw Object.assign(new AppError('register_closed', 409), { details: { date, scope: owner === 'office' ? 'office' : 'personal' } });
  }
}

export function cleanDenominations(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Object.assign(new AppError('invalid_input', 400), { field: 'denominations' });
  const out = {};
  let total = 0;
  for (const key of PKR_NOTES) {
    const val = raw[key];
    if (val === undefined || val === null || val === '') continue;
    const n = Number(val);
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw Object.assign(new AppError('invalid_input', 400), { field: 'denominations' });
    if (n > 0) {
      out[key] = n;
      total += n * Number(key);
    }
  }
  if (raw.coins !== undefined && raw.coins !== null && raw.coins !== '') {
    const c = Number(raw.coins);
    if (!Number.isFinite(c) || c < 0 || c > 10_000_000) throw Object.assign(new AppError('invalid_input', 400), { field: 'denominations' });
    if (c > 0) {
      out.coins = round2(c);
      total = round2(total + out.coins);
    }
  }
  return Object.keys(out).length ? { ...out, total: round2(total) } : null;
}

export function canUserReviewTransfer(user, transfer) {
  if (!user || !transfer || transfer.voided || transfer.status !== 'pending') return false;
  if (transfer.created_by === user.id) return false;
  if (transfer.transfer_kind === 'float_funding') {
    return transfer.to_user_id === user.id;
  }
  if (resolveAssignedOnly(user) || resolveLimitedVisibility(user)) return false;
  if (!['admin', 'accountant'].includes(user.role)) return false;
  if (!can(user, 'reconciliation', 'edit')) return false;

  if (transfer.to_user_id) {
    return transfer.to_user_id === user.id;
  }
  if (transfer.transfer_kind === 'accountant_handover') {
    return user.role === 'admin';
  }
  if (transfer.transfer_kind === 'cashier_handover') {
    if ((transfer.to_register_owner || 'office') !== 'office') {
      return transfer.to_register_owner === user.id;
    }
    if ((transfer.channel || 'Cash') === 'Bank') return user.role === 'admin' || user.role === 'accountant';
    return user.role === 'admin';
  }
  return user.role === 'admin';
}

export async function getBlockersForClose(db, user, owner, date, fullData = null) {
  const data = fullData ?? await loadFullAccountingData(db);
  const blockers = [];

  if (user.role === 'cashier') {
    const [inc, exp, led] = await Promise.all([
      rows(await db.from('income').select('id,date,created_by,approval_status,voided')),
      rows(await db.from('expenses').select('id,date,created_by,approval_status,voided')),
      rows(await db.from('customer_ledger').select('id,date,created_by,approval_status,voided')),
    ]);
    const pendingEntries = [...inc, ...exp, ...led].filter(
      (r) => !r.voided && r.created_by === user.id && r.date === date && r.approval_status === 'pending',
    );
    if (pendingEntries.length > 0) {
      blockers.push({
        code: 'pending_entries_exist',
        count: pendingEntries.length,
        message: `${pendingEntries.length} entry/entries on ${date} are still awaiting Accountant/Admin approval.`,
      });
    }
  }

  // Pending incoming transfers addressed to this user / register on or before date
  const pendingIn = data.transfers.filter(
    (t) => t.status === 'pending' && t.date <= date && (
      t.to_register_owner === owner || (owner !== 'office' && t.to_user_id === user.id)
    ),
  );
  if (pendingIn.length > 0) {
    blockers.push({
      code: 'pending_handovers_exist',
      count: pendingIn.length,
      message: `${pendingIn.length} incoming handover/float transfer(s) must be accepted or rejected before closing.`,
    });
  }

  // Open subordinate registers on the same date
  if (user.role === 'accountant' || user.role === 'admin') {
    const subRoles = user.role === 'admin' ? ['cashier', 'accountant', 'custom'] : ['cashier'];
    const openSubs = data.reconciliation.filter((r) => {
      if (r.date !== date || isSessionClosed(r)) return false;
      if ((r.register_owner ?? 'office') === owner) return false;
      const role = r.owner_role || data.userMap.get(r.register_owner)?.role || 'cashier';
      return subRoles.includes(role);
    });
    if (openSubs.length > 0) {
      const names = openSubs.map((r) => {
        const u = data.userMap.get(r.register_owner);
        return u?.display_name || u?.username || r.register_owner;
      });
      blockers.push({
        code: 'subordinate_registers_open',
        count: openSubs.length,
        names,
        message: `Close open subordinate register(s) first: ${names.join(', ')}.`,
      });
    }
  }

  return blockers;
}

export async function getRegisterStatus({ db, user, url }) {
  const dateParam = url.searchParams.get('date') || pkToday();
  if (!isDate(dateParam)) throw new AppError('invalid_input', 400);
  const hasOwnRegister = can(user, 'reconciliation', 'create') && !resolveAssignedOnly(user) && !resolveLimitedVisibility(user);
  const owner = hasOwnRegister ? registerOwner(user) : 'office';
  const ownerRole = hasOwnRegister ? (owner === 'office' ? 'admin' : user.role) : 'admin';

  const data = await loadFullAccountingData(db);
  const openRec = data.reconciliation.find((r) => (r.register_owner ?? 'office') === owner && !isSessionClosed(r)) ?? null;
  const officeRec = data.reconciliation.find((r) => (r.register_owner ?? 'office') === 'office' && r.date === dateParam) ?? null;
  const officeOpenRec = data.reconciliation.find((r) => (r.register_owner ?? 'office') === 'office' && !isSessionClosed(r)) ?? null;

  const expected_opening = hasOwnRegister ? computeExpectedOpening(data, owner, ownerRole, dateParam) : { cash: 0, bank: 0, source_date: null, source_label: '' };
  const current_session = hasOwnRegister ? reconciliationForDate(data, dateParam, { registerOwner: owner, ownerRole }) : null;
  const blockers = hasOwnRegister && current_session?.status === 'open'
    ? await getBlockersForClose(db, user, owner, dateParam, data)
    : [];

  const pending_handovers_in = data.transfers.filter((t) => canUserReviewTransfer(user, t)).length;
  const pending_handovers_out = data.transfers.filter((t) => t.status === 'pending' && t.from_register_owner === owner).length;
  const gl = computeCustodyBalancesFromJournal(data.journalEntries, data.journalLines);

  return json({
    date: dateParam,
    today: pkToday(),
    register_owner: owner,
    owner_role: ownerRole,
    requires_own_register: hasOwnRegister,
    can_reconciliation: can(user, 'reconciliation', 'view') && !resolveAssignedOnly(user),
    office_status: !officeRec ? 'not_started' : isSessionClosed(officeRec) ? 'closed' : 'open',
    office_open_date: officeOpenRec?.date ?? null,
    open_session: openRec ? reconciliationForDate(data, openRec.date, { registerOwner: owner, ownerRole }) : null,
    current_session,
    expected_opening,
    blockers,
    pending_handovers_in,
    pending_handovers_out,
    gl_balance: owner === 'office' ? null : (gl.byOwner.get(owner) ?? { cash: 0, bank: 0 }),
  });
}

export async function openRegister({ db, user, request }) {
  if (!can(user, 'reconciliation', 'create') || resolveAssignedOnly(user) || resolveLimitedVisibility(user)) {
    throw new AppError('forbidden', 403);
  }
  const body = await readJson(request);
  const date = body?.date;
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
  const overrideReason = typeof body?.opening_override_reason === 'string' ? body.opening_override_reason.trim().slice(0, 300) : '';
  if (!isDate(date)) throw Object.assign(new AppError('invalid_input', 400), { field: 'date' });

  const owner = registerOwner(user);
  const ownerRole = owner === 'office' ? 'admin' : user.role;

  const existingOpen = await findOpenSessionForOwner(db, owner);
  if (existingOpen && existingOpen.date !== date) {
    throw Object.assign(new AppError('previous_register_open', 409), { details: { open_date: existingOpen.date } });
  }
  const existingOnDate = await findOwnerSession(db, owner, date);
  if (existingOnDate) {
    if (isSessionClosed(existingOnDate)) {
      throw Object.assign(new AppError('register_closed', 409), { details: { date, session_id: existingOnDate.id } });
    }
    throw Object.assign(new AppError('date_exists', 409), { details: { date } });
  }

  const data = await loadFullAccountingData(db);
  const expected = computeExpectedOpening(data, owner, ownerRole, date);

  let openingCash = expected.cash;
  let openingBank = ownerRole === 'accountant' ? 0 : expected.bank;
  const suppliedCash = body?.opening_cash !== undefined && body?.opening_cash !== null && body?.opening_cash !== ''
    ? round2(Number(body.opening_cash)) : null;
  const suppliedBank = body?.opening_bank !== undefined && body?.opening_bank !== null && body?.opening_bank !== ''
    ? round2(Number(body.opening_bank)) : null;

  if ((suppliedCash !== null && (!Number.isFinite(suppliedCash) || suppliedCash < 0)) ||
      (suppliedBank !== null && (!Number.isFinite(suppliedBank) || suppliedBank < 0))) {
    throw new AppError('invalid_input', 400);
  }

  const cashDiffers = suppliedCash !== null && Math.abs(suppliedCash - expected.cash) >= 0.01;
  const bankDiffers = ownerRole !== 'accountant' && suppliedBank !== null && Math.abs(suppliedBank - expected.bank) >= 0.01;

  if (cashDiffers || bankDiffers) {
    if (user.role !== 'admin') {
      throw Object.assign(new AppError('opening_locked', 403), {
        details: { expected_cash: expected.cash, expected_bank: expected.bank },
      });
    }
    if (!overrideReason) {
      throw Object.assign(new AppError('reason_required', 400), { field: 'opening_override_reason' });
    }
    if (suppliedCash !== null) openingCash = suppliedCash;
    if (suppliedBank !== null) openingBank = suppliedBank;
  }

  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const fingerprint = await sha256Hex(JSON.stringify({ date, owner, openingCash, openingBank, notes }));
  const row = {
    id,
    date,
    register_owner: owner,
    owner_role: ownerRole,
    financial_role: user.role,
    status: 'open',
    opened_at: now,
    opened_by: user.id,
    opening_override_reason: (cashDiffers || bankDiffers) ? overrideReason : null,
    closed_at: null,
    closed_by: null,
    variance_reason: null,
    denominations: null,
    reopened_at: null,
    reopened_by: null,
    reopen_reason: null,
    reopen_count: 0,
    handover_cash: '0',
    handover_bank: '0',
    retained_closing_cash: null,
    retained_closing_bank: null,
    opening_cash: String(openingCash),
    cash_received: '0',
    cash_paid: '0',
    actual_closing_cash: null,
    opening_bank: String(openingBank),
    bank_received: '0',
    bank_paid: '0',
    actual_closing_bank: null,
    checked_by: user.display_name || user.username,
    notes,
    created_by: user.id,
    updated_by: user.id,
    created_at: now,
    updated_at: now,
    version: 1,
    voided: false,
    voided_by: null,
    voided_at: null,
    fingerprint,
  };

  const inserted = rows(await db.from('daily_reconciliation').insertIfAbsent(row, { onConflict: 'date,register_owner' }).select('*'));
  if (inserted.length !== 1) throw new AppError('date_exists', 409);

  if (cashDiffers || bankDiffers) {
    await syncOpeningOverrideJournal(db, user, inserted[0], round2(openingCash - expected.cash), round2(openingBank - expected.bank), {
      accounts: data.accounts, userMap: data.userMap, now,
    });
  }

  await recordEvent(db, user, 'daily_reconciliation', null, inserted[0], {
    action: 'opened',
    label: `Opened register ${date} (${user.display_name || user.username})`,
  });

  data.reconciliation.push(inserted[0]);
  const computed = reconciliationForDate(data, date, { registerOwner: owner, ownerRole });
  return json({ session: inserted[0], computed, expected_opening: expected }, 201);
}

async function createAtomicHandover(db, user, data, {
  date, kind, channel, amount, toUserId, toAccountId, reference, notes, now,
}) {
  const amt = round2(Number(amount) || 0);
  if (amt <= 0) return null;
  const owner = registerOwner(user);
  const acctMap = new Map(active(data.accounts).map((a) => [a.id, a]));
  let toRegisterOwner = 'office';
  let resolvedAccountId = toAccountId || null;
  let resolvedUserId = toUserId || null;

  if (kind === 'cashier_handover') {
    if (channel === 'Cash') {
      if (resolvedUserId) {
        const target = data.userMap.get(resolvedUserId);
        if (!target || target.is_active === false || !['accountant', 'admin'].includes(target.role)) {
          throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_cash_to_user_id' });
        }
        if (target.role === 'accountant') {
          toRegisterOwner = target.id;
          resolvedAccountId = null;
        } else {
          toRegisterOwner = 'office';
          const acct = resolvedAccountId ? acctMap.get(resolvedAccountId)
            : active(data.accounts).find((a) => a.code === 'CASH-OFFICE' && a.is_active !== false);
          if (!acct || acct.is_active === false || acct.account_type !== 'cash') {
            throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_cash_to_account_id' });
          }
          resolvedAccountId = acct.id;
        }
      } else {
        const acct = resolvedAccountId ? acctMap.get(resolvedAccountId)
          : active(data.accounts).find((a) => a.code === 'CASH-OFFICE' && a.is_active !== false);
        if (!acct || acct.is_active === false || acct.account_type !== 'cash') {
          throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_cash_to_account_id' });
        }
        resolvedAccountId = acct.id;
      }
    } else {
      const acct = resolvedAccountId ? acctMap.get(resolvedAccountId)
        : active(data.accounts).find((a) => a.code === 'BANK-MAIN' && a.is_active !== false);
      if (!acct || acct.is_active === false || acct.account_type === 'cash') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_bank_to_account_id' });
      }
      resolvedAccountId = acct.id;
      if (resolvedUserId) {
        const target = data.userMap.get(resolvedUserId);
        if (!target || target.is_active === false || !['accountant', 'admin'].includes(target.role)) {
          throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_bank_to_user_id' });
        }
      }
    }
  } else if (kind === 'accountant_handover') {
    toRegisterOwner = 'office';
    const acct = resolvedAccountId ? acctMap.get(resolvedAccountId)
      : active(data.accounts).find((a) => a.code === 'CASH-OFFICE' && a.is_active !== false);
    if (!acct || acct.is_active === false) {
      throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_cash_to_account_id' });
    }
    resolvedAccountId = acct.id;
    if (resolvedUserId) {
      const target = data.userMap.get(resolvedUserId);
      if (!target || target.is_active === false || target.role !== 'admin') {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'handover_cash_to_user_id' });
      }
    }
  }

  const id = crypto.randomUUID();
  const fingerprint = await sha256Hex(JSON.stringify({ id, date, kind, channel, amt, resolvedAccountId, resolvedUserId }));
  const row = {
    id,
    financial_role: user.role,
    date,
    settlement_date: null,
    transfer_kind: kind,
    channel,
    amount: String(amt),
    from_register_owner: owner,
    from_account_id: null,
    from_user_id: user.id,
    to_register_owner: toRegisterOwner,
    to_account_id: resolvedAccountId,
    to_user_id: resolvedUserId,
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    reference: String(reference || '').trim().slice(0, 120),
    notes: String(notes || `Closing handover ${date}`).trim().slice(0, 500),
    created_by: user.id,
    updated_by: user.id,
    created_at: now,
    updated_at: now,
    version: 1,
    voided: false,
    voided_by: null,
    voided_at: null,
    fingerprint,
  };
  const [saved] = rows(await db.from('register_transfers').insertIfAbsent(row, { onConflict: 'id' }).select('*'));
  if (!saved) throw new AppError('write_conflict', 409);
  await recordEvent(db, user, 'register_transfers', null, saved, { action: 'created', label: `${kind} ${amt} (${date})` });
  await syncTransferJournal(db, user, saved, { accounts: data.accounts, userMap: data.userMap, now });
  return saved;
}

export async function closeRegister({ db, user, request }) {
  if (!can(user, 'reconciliation', 'edit') || resolveAssignedOnly(user) || resolveLimitedVisibility(user)) {
    throw new AppError('forbidden', 403);
  }
  const body = await readJson(request);
  const date = body?.date;
  const version = body?.version;
  if (!isDate(date)) throw Object.assign(new AppError('invalid_input', 400), { field: 'date' });
  if (!Number.isInteger(version) || version < 1) throw Object.assign(new AppError('invalid_input', 400), { field: 'version' });

  const owner = registerOwner(user);
  const ownerRole = owner === 'office' ? 'admin' : user.role;
  const current = await findOwnerSession(db, owner, date);
  if (!current) throw Object.assign(new AppError('register_not_open', 409), { details: { date } });
  if (isSessionClosed(current) || current.version !== version) throw new AppError('write_conflict', 409);

  const data = await loadFullAccountingData(db);
  const blockers = await getBlockersForClose(db, user, owner, date, data);
  if (blockers.length > 0) {
    throw Object.assign(new AppError(blockers[0].code, 409), { details: { blockers, ...blockers[0] } });
  }

  const live = reconciliationForDate(data, date, { registerOwner: owner, ownerRole });
  const actualCash = body?.actual_closing_cash === '' || body?.actual_closing_cash === null || body?.actual_closing_cash === undefined
    ? null : round2(Number(body.actual_closing_cash));
  if (actualCash === null || !Number.isFinite(actualCash) || actualCash < 0) {
    throw Object.assign(new AppError('invalid_input', 400), { field: 'actual_closing_cash' });
  }

  let actualBank = null;
  if (ownerRole !== 'accountant') {
    const rawBank = body?.actual_closing_bank;
    if (rawBank === '' || rawBank === null || rawBank === undefined) {
      if (live.expected_bank === 0) actualBank = 0;
      else throw Object.assign(new AppError('invalid_input', 400), { field: 'actual_closing_bank' });
    } else {
      actualBank = round2(Number(rawBank));
      if (!Number.isFinite(actualBank) || actualBank < 0) {
        throw Object.assign(new AppError('invalid_input', 400), { field: 'actual_closing_bank' });
      }
    }
  }

  const denominations = cleanDenominations(body?.denominations);
  const cashDiff = round2(actualCash - live.expected_cash);
  const bankDiff = ownerRole === 'accountant' ? 0 : round2((actualBank ?? 0) - live.expected_bank);
  const varianceReason = typeof body?.variance_reason === 'string' ? body.variance_reason.trim().slice(0, 300) : '';
  if ((cashDiff !== 0 || bankDiff !== 0) && !varianceReason) {
    throw Object.assign(new AppError('variance_reason_required', 400), {
      field: 'variance_reason',
      details: { cash_difference: cashDiff, bank_difference: bankDiff },
    });
  }

  const handoverCash = round2(Number(body?.handover_cash) || 0);
  const handoverBank = ownerRole === 'cashier' || ownerRole === 'custom' ? round2(Number(body?.handover_bank) || 0) : 0;
  if (!Number.isFinite(handoverCash) || handoverCash < 0 || !Number.isFinite(handoverBank) || handoverBank < 0) {
    throw new AppError('invalid_input', 400);
  }
  if (owner === 'office' && (handoverCash > 0 || handoverBank > 0)) {
    throw new AppError('invalid_input', 400);
  }

  const existingHoCash = round2(live.handover_cash_accepted + live.handover_cash_pending);
  const existingHoBank = round2(live.handover_bank_accepted + live.handover_bank_pending);
  const availCash = round2(actualCash - existingHoCash);
  const availBank = round2((actualBank ?? 0) - existingHoBank);
  if (handoverCash > availCash) {
    throw Object.assign(new AppError('insufficient_balance', 400), { field: 'handover_cash', details: { available: availCash } });
  }
  if (handoverBank > availBank) {
    throw Object.assign(new AppError('insufficient_balance', 400), { field: 'handover_bank', details: { available: availBank } });
  }

  const now = new Date().toISOString();
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) : (current.notes ?? '');
  const retainedCash = round2(actualCash - existingHoCash - handoverCash);
  const retainedBank = ownerRole === 'accountant' ? 0 : round2((actualBank ?? 0) - existingHoBank - handoverBank);

  const patch = {
    status: 'closed',
    cash_received: String(live.register_cash_received),
    cash_paid: String(live.register_cash_paid),
    bank_received: String(ownerRole === 'accountant' ? 0 : live.register_bank_received),
    bank_paid: String(ownerRole === 'accountant' ? 0 : live.register_bank_paid),
    actual_closing_cash: String(actualCash),
    actual_closing_bank: actualBank === null ? null : String(actualBank),
    closed_at: now,
    closed_by: user.id,
    variance_reason: (cashDiff !== 0 || bankDiff !== 0) ? varianceReason : null,
    denominations,
    handover_cash: String(round2(existingHoCash + handoverCash)),
    handover_bank: String(round2(existingHoBank + handoverBank)),
    retained_closing_cash: String(retainedCash),
    retained_closing_bank: ownerRole === 'accountant' ? null : String(retainedBank),
    notes,
    updated_by: user.id,
    updated_at: now,
    version: version + 1,
  };

  const [saved] = rows(await db.from('daily_reconciliation')
    .update(patch)
    .eq('id', current.id).eq('version', version).select('*'));
  if (!saved) throw new AppError('write_conflict', 409);

  const varianceEntry = await syncVarianceJournal(db, user, saved, cashDiff, bankDiff, {
    accounts: data.accounts, userMap: data.userMap, now,
  });

  const createdTransfers = [];
  if (handoverCash > 0) {
    const kind = ownerRole === 'accountant' ? 'accountant_handover' : 'cashier_handover';
    const ho = await createAtomicHandover(db, user, data, {
      date, kind, channel: 'Cash', amount: handoverCash,
      toUserId: isUuid(body?.handover_cash_to_user_id) ? body.handover_cash_to_user_id : null,
      toAccountId: isUuid(body?.handover_cash_to_account_id) ? body.handover_cash_to_account_id : null,
      reference: body?.handover_reference,
      notes,
      now,
    });
    if (ho) {
      createdTransfers.push(ho);
      data.transfers.push(ho);
    }
  }
  if (handoverBank > 0) {
    const ho = await createAtomicHandover(db, user, data, {
      date, kind: 'cashier_handover', channel: 'Bank', amount: handoverBank,
      toUserId: isUuid(body?.handover_bank_to_user_id) ? body.handover_bank_to_user_id : null,
      toAccountId: isUuid(body?.handover_bank_to_account_id) ? body.handover_bank_to_account_id : null,
      reference: body?.handover_reference,
      notes,
      now,
    });
    if (ho) {
      createdTransfers.push(ho);
      data.transfers.push(ho);
    }
  }

  await recordEvent(db, user, 'daily_reconciliation', current, saved, {
    action: 'closed',
    label: `Closed register ${date} (variance ${cashDiff + bankDiff >= 0 ? '+' : ''}${round2(cashDiff + bankDiff)})`,
  });

  const idx = data.reconciliation.findIndex((r) => r.id === saved.id);
  if (idx >= 0) data.reconciliation[idx] = saved;
  const computed = reconciliationForDate(data, date, { registerOwner: owner, ownerRole });
  return json({ session: saved, computed, variance_entry: varianceEntry, transfers: createdTransfers }, 200);
}

export async function reopenRegister({ db, user, request }) {
  if (!['admin', 'accountant'].includes(user.role) || !can(user, 'reconciliation', 'edit') || resolveAssignedOnly(user) || resolveLimitedVisibility(user)) {
    throw new AppError('forbidden', 403);
  }
  const body = await readJson(request);
  const id = body?.id;
  const version = body?.version;
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!isUuid(id) || !Number.isInteger(version) || version < 1) throw new AppError('invalid_input', 400);
  if (!reason || reason.length > 300) throw Object.assign(new AppError('reason_required', 400), { field: 'reason' });

  const [current] = rows(await db.from('daily_reconciliation').select('*').eq('id', id).limit(1));
  if (!current || current.voided) throw new AppError('not_found', 404);
  if (!isSessionClosed(current) || current.version !== version) throw new AppError('write_conflict', 409);

  const targetOwner = current.register_owner || 'office';
  const targetRole = current.owner_role || (targetOwner === 'office' ? 'admin' : 'cashier');
  if (user.role === 'accountant' && targetRole !== 'cashier') {
    throw new AppError('forbidden', 403);
  }

  const otherOpen = await findOpenSessionForOwner(db, targetOwner);
  if (otherOpen && otherOpen.id !== current.id) {
    throw Object.assign(new AppError('previous_register_open', 409), { details: { open_date: otherOpen.date } });
  }

  const now = new Date().toISOString();
  const [saved] = rows(await db.from('daily_reconciliation')
    .update({
      status: 'open',
      reopened_at: now,
      reopened_by: user.id,
      reopen_reason: reason,
      reopen_count: Number(current.reopen_count ?? 0) + 1,
      updated_by: user.id,
      updated_at: now,
      version: version + 1,
    })
    .eq('id', id).eq('version', version).select('*'));
  if (!saved) throw new AppError('write_conflict', 409);

  // Reverse the variance journal entry posted at close so re-closing won't double-post it.
  await reverseJournalBySource(db, user, 'variance', current.id, current.date, `Register reopened: ${reason}`, now);

  await recordEvent(db, user, 'daily_reconciliation', current, saved, {
    action: 'reopened',
    label: `Reopened register ${current.date}: ${reason}`,
  });
  return json({ session: saved }, 200);
}
