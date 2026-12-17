// Double-entry general journal, Chart of Accounts, Cashbook, and Trial Balance.
// Every posted entry satisfies SUM(debit_cents) === SUM(credit_cents) strictly.
// Edits/voids on source vouchers never delete journal lines; they emit reversing entries.
import { AppError, json, readJson, rows } from './http.mjs';
import { isDate } from './domain.mjs';
import { can, canSeeFinance, posted, registerOwner, resolveAssignedOnly } from './rbac.mjs';
import { pkToday, round2 } from './calc.mjs';
import { recordEvent } from './audit.mjs';
import { sha256Hex } from './sessions.mjs';

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const toCents = (v) => Math.round((Number(v) || 0) * 100);
const fromCents = (c) => round2(c / 100);
const isCashMethod = (r) => (r?.payment_method || 'Cash') === 'Cash';

export const STATIC_GL_ACCOUNTS = [
  { gl_code: '1090', gl_name: 'Funds in Transit', gl_type: 'asset', manual_allowed: false },
  { gl_code: '1200', gl_name: 'Accounts Receivable', gl_type: 'asset', manual_allowed: true },
  { gl_code: '1300', gl_name: 'Staff Salary Advances', gl_type: 'asset', manual_allowed: true },
  { gl_code: '1500', gl_name: 'Network Equipment & Fixed Assets', gl_type: 'asset', manual_allowed: true },
  { gl_code: '2000', gl_name: 'Accounts Payable', gl_type: 'liability', manual_allowed: true },
  { gl_code: '2100', gl_name: 'Salaries Payable', gl_type: 'liability', manual_allowed: true },
  { gl_code: '2200', gl_name: 'Customer Deposits & Unearned Revenue', gl_type: 'liability', manual_allowed: true },
  { gl_code: '3000', gl_name: 'Opening Balance Equity', gl_type: 'equity', manual_allowed: true },
  { gl_code: '3100', gl_name: "Owner's Capital", gl_type: 'equity', manual_allowed: true },
  { gl_code: '3200', gl_name: "Owner's Drawings", gl_type: 'equity', manual_allowed: true },
  { gl_code: '4010', gl_name: 'Internet Service Revenue', gl_type: 'revenue', manual_allowed: true },
  { gl_code: '4020', gl_name: 'Installation & Other Revenue', gl_type: 'revenue', manual_allowed: true },
  { gl_code: '4200', gl_name: 'Cash Short & Over (Gain)', gl_type: 'revenue', manual_allowed: true },
  { gl_code: '5010', gl_name: 'Bandwidth & Upstream Expense', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5020', gl_name: 'Network & Fiber Maintenance', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5030', gl_name: 'Fuel & Power Backup', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5040', gl_name: 'Rent, Tower & Utilities', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5090', gl_name: 'General Operating Expense', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5100', gl_name: 'Salaries & Wages', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5200', gl_name: 'Cash Short & Over (Loss)', gl_type: 'expense', manual_allowed: true },
  { gl_code: '5300', gl_name: 'Bank & Transaction Charges', gl_type: 'expense', manual_allowed: true },
];

const STATIC_BY_CODE = new Map(STATIC_GL_ACCOUNTS.map((a) => [a.gl_code, a]));

export const glRef = (code) => {
  const found = STATIC_BY_CODE.get(code);
  if (!found) throw new Error(`unknown_gl:${code}`);
  return { gl_code: found.gl_code, gl_name: found.gl_name, gl_type: found.gl_type, account_id: null, custody_owner: null, channel: null };
};

export function expenseGl(category) {
  const c = String(category || '').trim();
  if (c === 'Bandwidth') return glRef('5010');
  if (['Fiber & splicing', 'OLT & network equipment', 'Maintenance'].includes(c)) return glRef('5020');
  if (['Power backup', 'Fuel'].includes(c)) return glRef('5030');
  if (['Tower rent', 'Rent', 'Utilities'].includes(c)) return glRef('5040');
  return glRef('5090');
}

export function treasuryGl(account) {
  if (!account) return { gl_code: 'CASH-OFFICE', gl_name: 'Office Cash Safe', gl_type: 'asset', account_id: null, custody_owner: 'office', channel: 'Cash' };
  return {
    gl_code: String(account.code),
    gl_name: String(account.name),
    gl_type: 'asset',
    account_id: account.id,
    custody_owner: 'office',
    channel: account.account_type === 'cash' ? 'Cash' : 'Bank',
  };
}

export function custodyGl(ownerId, role, userMap, channel = 'Cash') {
  const u = userMap?.get(ownerId);
  const tag = String(u?.username || String(ownerId).slice(0, 8)).toUpperCase();
  const label = u?.display_name || u?.username || String(ownerId).slice(0, 8);
  const ch = channel === 'Bank' ? 'Bank' : 'Cash';
  if (role === 'accountant') {
    return { gl_code: `1020-${tag}`, gl_name: `Accountant Register — ${label}`, gl_type: 'asset', account_id: null, custody_owner: ownerId, channel: 'Cash' };
  }
  if (role === 'collector') {
    const prefix = ch === 'Cash' ? '1030' : '1035';
    return { gl_code: `${prefix}-${tag}`, gl_name: `Collector ${ch} Clearing — ${label}`, gl_type: 'asset', account_id: null, custody_owner: ownerId, channel: ch };
  }
  const prefix = ch === 'Cash' ? '1010' : '1015';
  const kind = ch === 'Cash' ? 'Cash Drawer' : 'Bank Clearing';
  return { gl_code: `${prefix}-${tag}`, gl_name: `${role === 'custom' ? 'Staff' : 'Cashier'} ${kind} — ${label}`, gl_type: 'asset', account_id: null, custody_owner: ownerId, channel: ch };
}

export function pickDefaultAccount(accounts, channel = 'Cash', preferredId = null) {
  const list = (accounts ?? []).filter((a) => a && !a.voided);
  if (preferredId) {
    const exact = list.find((a) => a.id === preferredId);
    if (exact) return exact;
  }
  if (channel === 'Cash') {
    return list.find((a) => a.code === 'CASH-OFFICE' && a.is_active !== false)
      ?? list.find((a) => a.account_type === 'cash' && a.is_active !== false)
      ?? list.find((a) => a.account_type === 'cash')
      ?? null;
  }
  return list.find((a) => a.code === 'BANK-MAIN' && a.is_active !== false)
    ?? list.find((a) => a.account_type === 'bank' && a.is_active !== false)
    ?? list.find((a) => a.account_type !== 'cash' && a.is_active !== false)
    ?? list.find((a) => a.account_type !== 'cash')
    ?? null;
}

export function resolvePaymentAssetLine(row, accounts, userMap) {
  const cash = isCashMethod(row);
  const role = row.financial_role || userMap?.get(row.created_by)?.role || 'admin';
  if (role === 'cashier' || role === 'collector' || role === 'custom') {
    return custodyGl(row.created_by, role, userMap, cash ? 'Cash' : 'Bank');
  }
  if (role === 'accountant') {
    if (cash) return custodyGl(row.created_by, 'accountant', userMap, 'Cash');
    return treasuryGl(pickDefaultAccount(accounts, 'Bank', row.account_id));
  }
  return treasuryGl(pickDefaultAccount(accounts, cash ? 'Cash' : 'Bank', row.account_id));
}

async function loadJournalContext(db, provided = {}) {
  const [accounts, users] = await Promise.all([
    provided.accounts ? Promise.resolve(provided.accounts) : rows(await db.from('accounts').select('*')),
    provided.userMap ? Promise.resolve(null) : rows(await db.from('users').select('id,username,display_name,role,is_active')),
  ]);
  const userMap = provided.userMap ?? new Map(users.map((u) => [u.id, u]));
  return { accounts, userMap };
}

async function detUuid(key) {
  const h = await sha256Hex(key);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export async function postJournalEntry(db, actor, spec) {
  const {
    date, source_type, source_id = null, description, reference = '',
    register_owner = 'office', financial_role = 'admin', reverses_entry_id = null,
    lines = [], now = new Date().toISOString(), deterministicKey = null,
  } = spec;

  if (!isDate(date)) throw Object.assign(new AppError('invalid_input', 400), { field: 'date' });
  const cleanLines = lines
    .map((l) => ({
      gl_code: String(l.gl_code || '').trim(),
      gl_name: String(l.gl_name || '').trim(),
      gl_type: l.gl_type,
      account_id: l.account_id || null,
      custody_owner: l.custody_owner || null,
      channel: l.channel || null,
      debitCents: toCents(l.debit),
      creditCents: toCents(l.credit),
      memo: String(l.memo || '').trim().slice(0, 240),
    }))
    .filter((l) => l.debitCents > 0 || l.creditCents > 0);

  if (cleanLines.length < 2) throw new AppError('unbalanced_journal', 400);
  let drSum = 0;
  let crSum = 0;
  for (const l of cleanLines) {
    if (!l.gl_code || !['asset', 'liability', 'equity', 'revenue', 'expense'].includes(l.gl_type)) {
      throw new AppError('invalid_input', 400);
    }
    if (l.debitCents < 0 || l.creditCents < 0 || (l.debitCents > 0 && l.creditCents > 0)) {
      throw new AppError('invalid_input', 400);
    }
    drSum += l.debitCents;
    crSum += l.creditCents;
  }
  if (drSum === 0 || drSum !== crSum) {
    throw Object.assign(new AppError('unbalanced_journal', 400), {
      details: { total_debit: fromCents(drSum), total_credit: fromCents(crSum), difference: fromCents(drSum - crSum) },
    });
  }

  const entryId = deterministicKey ? await detUuid(`je:${deterministicKey}`) : crypto.randomUUID();
  const voucher_no = `JV-${date.replaceAll('-', '')}-${entryId.slice(0, 6).toUpperCase()}`;
  const entryRow = {
    id: entryId,
    voucher_no,
    date,
    source_type,
    source_id: source_id ? String(source_id) : null,
    description: String(description || 'Journal entry').trim().slice(0, 240),
    reference: String(reference || '').trim().slice(0, 120),
    register_owner: register_owner || 'office',
    financial_role: financial_role || 'admin',
    reverses_entry_id,
    is_reversed: false,
    created_by: actor?.id ?? actor,
    created_at: now,
  };

  const inserted = rows(await db.from('journal_entries').insertIfAbsent(entryRow, { onConflict: 'id' }).select('*'));
  if (inserted.length === 0) return null;

  const savedLines = [];
  for (let i = 0; i < cleanLines.length; i++) {
    const l = cleanLines[i];
    const lineId = deterministicKey ? await detUuid(`jl:${deterministicKey}:${i + 1}`) : crypto.randomUUID();
    const lineRow = {
      id: lineId,
      entry_id: entryId,
      line_no: i + 1,
      gl_code: l.gl_code,
      gl_name: l.gl_name,
      gl_type: l.gl_type,
      account_id: l.account_id,
      custody_owner: l.custody_owner,
      channel: l.channel,
      debit: String(fromCents(l.debitCents)),
      credit: String(fromCents(l.creditCents)),
      memo: l.memo,
    };
    const insLine = rows(await db.from('journal_lines').insertIfAbsent(lineRow, { onConflict: 'id' }).select('*'));
    if (insLine.length === 1) savedLines.push(insLine[0]);
  }
  return { ...inserted[0], total_amount: fromCents(drSum), lines: savedLines };
}

export async function reverseJournalBySource(db, actor, source_type, source_id, reversalDate = null, reason = '', now = new Date().toISOString()) {
  if (!source_id) return [];
  const entries = rows(await db.from('journal_entries').select('*').eq('source_type', source_type).eq('source_id', String(source_id)))
    .filter((e) => !e.is_reversed);
  const reversed = [];
  for (const e of entries) {
    const flipped = rows(await db.from('journal_entries')
      .update({ is_reversed: true })
      .eq('id', e.id).eq('is_reversed', false).select('*'));
    if (flipped.length !== 1) continue;
    const origLines = rows(await db.from('journal_lines').select('*').eq('entry_id', e.id));
    const mirror = origLines.map((l) => ({
      gl_code: l.gl_code,
      gl_name: l.gl_name,
      gl_type: l.gl_type,
      account_id: l.account_id,
      custody_owner: l.custody_owner,
      channel: l.channel,
      debit: Number(l.credit) || 0,
      credit: Number(l.debit) || 0,
      memo: reason ? `Reversal: ${reason}` : `Reverses ${e.voucher_no}`,
    }));
    const rev = await postJournalEntry(db, actor, {
      date: reversalDate && isDate(reversalDate) ? reversalDate : e.date,
      source_type: 'reversal',
      source_id: e.source_id,
      description: `Reversal of ${e.voucher_no}: ${e.description}`,
      reference: e.voucher_no,
      register_owner: e.register_owner,
      financial_role: e.financial_role,
      reverses_entry_id: e.id,
      lines: mirror,
      now,
    });
    if (rev) reversed.push(rev);
  }
  return reversed;
}

// ---- Source-to-journal sync helpers ----

export async function syncAccountOpeningJournal(db, actor, account, { deterministic = false, now = new Date().toISOString() } = {}) {
  const amt = round2(Number(account?.opening_balance) || 0);
  if (!deterministic) {
    await reverseJournalBySource(db, actor, 'opening', account.id, account.opening_date || pkToday(), 'Opening balance updated', now);
  }
  if (!account || account.voided || amt <= 0) return null;
  const date = isDate(account.opening_date) ? account.opening_date : String(account.created_at || '').slice(0, 10) || pkToday();
  return postJournalEntry(db, actor, {
    date: isDate(date) ? date : pkToday(),
    source_type: 'opening',
    source_id: account.id,
    description: `Opening balance — ${account.name} (${account.code})`,
    reference: account.code,
    register_owner: 'office',
    financial_role: 'admin',
    lines: [
      { ...treasuryGl(account), debit: amt, credit: 0, memo: 'Opening balance' },
      { ...glRef('3000'), debit: 0, credit: amt, memo: 'Opening equity' },
    ],
    now,
    deterministicKey: deterministic ? `opening:${account.id}` : null,
  });
}

export async function syncIncomeJournal(db, actor, row, ctx = {}) {
  if (!ctx.deterministic) await reverseJournalBySource(db, actor, 'income', row.id, row.date, '', ctx.now);
  if (!row || row.voided || !posted(row)) return null;
  const svc = round2(Number(row.service_amount) || 0);
  const oth = round2(Number(row.other_amount) || 0);
  const total = round2(svc + oth);
  if (total <= 0) return null;
  const { accounts, userMap } = await loadJournalContext(db, ctx);
  const asset = resolvePaymentAssetLine(row, accounts, userMap);
  const lines = [{ ...asset, debit: total, credit: 0, memo: row.payment_method || 'Cash' }];
  if (row.ledger_entry_id) {
    lines.push({ ...glRef('1200'), debit: 0, credit: total, memo: row.customer_name || 'Subscriber payment' });
  } else {
    if (svc > 0) lines.push({ ...glRef('4010'), debit: 0, credit: svc, memo: row.income_type || 'Service' });
    if (oth > 0) lines.push({ ...glRef('4020'), debit: 0, credit: oth, memo: row.income_type || 'Other' });
  }
  const role = row.financial_role || userMap.get(row.created_by)?.role || 'admin';
  return postJournalEntry(db, actor, {
    date: row.date,
    source_type: 'income',
    source_id: row.id,
    description: row.customer_name ? `${row.income_type || 'Income'} — ${row.customer_name}` : (row.income_type || 'Income'),
    reference: row.receipt_ref || '',
    register_owner: role === 'admin' ? 'office' : row.created_by,
    financial_role: role,
    lines,
    now: ctx.now,
    deterministicKey: ctx.deterministic ? `income:${row.id}` : null,
  });
}

export async function syncExpenseJournal(db, actor, row, ctx = {}) {
  if (!ctx.deterministic) await reverseJournalBySource(db, actor, 'expense', row.id, row.date, '', ctx.now);
  if (!row || row.voided || !posted(row)) return null;
  const amt = round2(Number(row.amount) || 0);
  if (amt <= 0) return null;
  const { accounts, userMap } = await loadJournalContext(db, ctx);
  const asset = resolvePaymentAssetLine(row, accounts, userMap);
  const exp = expenseGl(row.category);
  const role = row.financial_role || userMap.get(row.created_by)?.role || 'admin';
  return postJournalEntry(db, actor, {
    date: row.date,
    source_type: 'expense',
    source_id: row.id,
    description: row.description || row.category || 'Expense',
    reference: row.voucher_ref || '',
    register_owner: role === 'admin' ? 'office' : row.created_by,
    financial_role: role,
    lines: [
      { ...exp, debit: amt, credit: 0, memo: row.category || 'Operating' },
      { ...asset, debit: 0, credit: amt, memo: row.payment_method || 'Cash' },
    ],
    now: ctx.now,
    deterministicKey: ctx.deterministic ? `expense:${row.id}` : null,
  });
}

export async function syncSalaryJournal(db, actor, row, ctx = {}) {
  if (!ctx.deterministic) await reverseJournalBySource(db, actor, 'salary', row.id, row.payment_date, '', ctx.now);
  if (!row || row.voided) return null;
  const amt = round2(Number(row.amount_paid) || 0);
  if (amt <= 0) return null;
  const { accounts, userMap } = await loadJournalContext(db, ctx);
  const asset = resolvePaymentAssetLine(row, accounts, userMap);
  const drAcct = row.kind === 'Advance' ? glRef('1300') : glRef('5100');
  const role = row.financial_role || userMap.get(row.created_by)?.role || 'admin';
  return postJournalEntry(db, actor, {
    date: row.payment_date,
    source_type: 'salary',
    source_id: row.id,
    description: `${row.kind || 'Salary'} — ${row.employee_name || 'Staff'}`,
    reference: row.period || '',
    register_owner: role === 'admin' ? 'office' : row.created_by,
    financial_role: role,
    lines: [
      { ...drAcct, debit: amt, credit: 0, memo: row.employee_name || '' },
      { ...asset, debit: 0, credit: amt, memo: row.payment_method || 'Cash' },
    ],
    now: ctx.now,
    deterministicKey: ctx.deterministic ? `salary:${row.id}` : null,
  });
}

export async function syncInvoiceJournal(db, actor, row, ctx = {}) {
  if (!ctx.deterministic) await reverseJournalBySource(db, actor, 'invoice', row.id, row.date, '', ctx.now);
  if (!row || row.voided || !posted(row)) return null;
  const bill = round2(Number(row.bill_amount) || 0);
  if (bill <= 0) return null;
  const { userMap } = await loadJournalContext(db, ctx);
  const isOther = ['Installation', 'Wire Charge', 'Router Charge', 'Shifting Charge', 'Other'].includes(row.charge_kind);
  const rev = isOther ? glRef('4020') : glRef('4010');
  const role = row.financial_role || userMap.get(row.created_by)?.role || 'admin';
  return postJournalEntry(db, actor, {
    date: row.date,
    source_type: 'invoice',
    source_id: row.id,
    description: `Invoice (${row.charge_kind || 'Monthly Billing'})`,
    reference: row.invoice_ref || '',
    register_owner: role === 'admin' ? 'office' : row.created_by,
    financial_role: role,
    lines: [
      { ...glRef('1200'), debit: bill, credit: 0, memo: row.invoice_ref || 'Billed' },
      { ...rev, debit: 0, credit: bill, memo: row.charge_kind || 'Billing' },
    ],
    now: ctx.now,
    deterministicKey: ctx.deterministic ? `invoice:${row.id}` : null,
  });
}

function transferEndpoints(transfer, accounts, userMap) {
  const acctMap = new Map((accounts ?? []).map((a) => [a.id, a]));
  const ch = transfer.channel === 'Bank' ? 'Bank' : 'Cash';
  let src;
  if (transfer.from_register_owner === 'office' || transfer.from_account_id) {
    src = treasuryGl(acctMap.get(transfer.from_account_id) ?? pickDefaultAccount(accounts, ch));
  } else {
    const u = userMap.get(transfer.from_register_owner);
    const fromRole = transfer.transfer_kind === 'accountant_handover' ? 'accountant'
      : transfer.transfer_kind === 'collector_settlement' ? 'collector'
        : (u?.role || transfer.financial_role || 'cashier');
    src = custodyGl(transfer.from_register_owner, fromRole, userMap, ch);
  }
  let dst;
  if (transfer.to_register_owner === 'office' || transfer.to_account_id) {
    dst = treasuryGl(acctMap.get(transfer.to_account_id) ?? pickDefaultAccount(accounts, ch));
  } else {
    const u = userMap.get(transfer.to_register_owner);
    const toRole = u?.role || (transfer.transfer_kind === 'cashier_handover' ? 'accountant' : 'cashier');
    dst = custodyGl(transfer.to_register_owner, toRole, userMap, ch);
  }
  return { src, dst };
}

function transferLabel(kind) {
  return {
    cashier_handover: 'Cashier Handover',
    accountant_handover: 'Accountant Handover',
    float_funding: 'Opening Float Funding',
    contra: 'Contra Transfer',
    collector_settlement: 'Collector Settlement',
    upper_handover: 'Upper Handover',
  }[kind] ?? 'Transfer';
}

export async function syncTransferJournal(db, actor, transfer, ctx = {}) {
  const now = ctx.now || new Date().toISOString();
  const { accounts, userMap } = await loadJournalContext(db, ctx);
  const amt = round2(Number(transfer?.amount) || 0);

  if (!transfer || transfer.voided || transfer.status === 'rejected' || amt <= 0) {
    if (!ctx.deterministic && transfer?.id) {
      await reverseJournalBySource(db, actor, 'transfer_pending', transfer.id, transfer.date, transfer.review_note || 'Rejected/voided', now);
      await reverseJournalBySource(db, actor, 'transfer_accepted', transfer.id, transfer.settlement_date || transfer.date, transfer.review_note || 'Voided', now);
      await reverseJournalBySource(db, actor, 'transfer_direct', transfer.id, transfer.date, 'Voided', now);
    }
    return null;
  }

  const { src, dst } = transferEndpoints(transfer, accounts, userMap);
  const label = transferLabel(transfer.transfer_kind);
  const srcRole = transfer.from_register_owner === 'office' ? 'admin'
    : (userMap.get(transfer.from_register_owner)?.role || transfer.financial_role || 'cashier');
  const dstRole = transfer.to_register_owner === 'office' ? 'admin'
    : (userMap.get(transfer.to_register_owner)?.role || 'accountant');

  if (transfer.status === 'pending') {
    if (!ctx.deterministic) {
      await reverseJournalBySource(db, actor, 'transfer_pending', transfer.id, transfer.date, 'Transfer updated', now);
    }
    return postJournalEntry(db, actor, {
      date: transfer.date,
      source_type: 'transfer_pending',
      source_id: transfer.id,
      description: `${label} (in transit): ${src.gl_name} → ${dst.gl_name}`,
      reference: transfer.reference || '',
      register_owner: transfer.from_register_owner,
      financial_role: srcRole,
      lines: [
        { ...glRef('1090'), debit: amt, credit: 0, memo: `To ${dst.gl_name}` },
        { ...src, debit: 0, credit: amt, memo: transfer.notes || label },
      ],
      now,
      deterministicKey: ctx.deterministic ? `txp:${transfer.id}` : null,
    });
  }

  // Accepted
  const settleDate = isDate(transfer.settlement_date) ? transfer.settlement_date : transfer.date;
  const activePending = rows(await db.from('journal_entries').select('id,is_reversed')
    .eq('source_type', 'transfer_pending').eq('source_id', transfer.id)).some((e) => !e.is_reversed);
  const activeAccepted = rows(await db.from('journal_entries').select('id,is_reversed')
    .eq('source_type', 'transfer_accepted').eq('source_id', transfer.id)).some((e) => !e.is_reversed);
  const activeDirect = rows(await db.from('journal_entries').select('id,is_reversed')
    .eq('source_type', 'transfer_direct').eq('source_id', transfer.id)).some((e) => !e.is_reversed);

  if (activePending) {
    if (activeAccepted) return null;
    // Use the lower of (srcRole, dstRole) rank-wise? For cashier_handover to accountant, accountant sees it;
    // for float_funding from admin to cashier, dstRole is cashier so cashier's receipt entry is visible without exposing CASH-OFFICE.
    const settleRole = transfer.transfer_kind === 'float_funding' ? dstRole
      : transfer.transfer_kind === 'accountant_handover' ? 'admin'
        : transfer.transfer_kind === 'cashier_handover' ? (dstRole === 'admin' ? 'admin' : 'accountant')
          : dstRole;
    return postJournalEntry(db, actor, {
      date: settleDate,
      source_type: 'transfer_accepted',
      source_id: transfer.id,
      description: `${label} accepted: ${src.gl_name} → ${dst.gl_name}`,
      reference: transfer.reference || '',
      register_owner: transfer.to_register_owner,
      financial_role: settleRole,
      lines: [
        { ...dst, debit: amt, credit: 0, memo: transfer.review_note || 'Accepted' },
        { ...glRef('1090'), debit: 0, credit: amt, memo: `From ${src.gl_name}` },
      ],
      now,
      deterministicKey: ctx.deterministic ? `txa:${transfer.id}` : null,
    });
  }

  if (activeDirect && !ctx.deterministic) return null;
  if (!ctx.deterministic) {
    await reverseJournalBySource(db, actor, 'transfer_direct', transfer.id, settleDate, 'Transfer updated', now);
  }
  const directRole = transfer.transfer_kind === 'contra' ? (transfer.financial_role || 'admin')
    : transfer.transfer_kind === 'collector_settlement' ? (dstRole === 'admin' ? 'admin' : 'accountant')
      : (transfer.financial_role || 'admin');
  return postJournalEntry(db, actor, {
    date: settleDate,
    source_type: 'transfer_direct',
    source_id: transfer.id,
    description: `${label}: ${src.gl_name} → ${dst.gl_name}`,
    reference: transfer.reference || '',
    register_owner: transfer.to_register_owner,
    financial_role: directRole,
    lines: [
      { ...dst, debit: amt, credit: 0, memo: `From ${src.gl_name}` },
      { ...src, debit: 0, credit: amt, memo: `To ${dst.gl_name}` },
    ],
    now,
    deterministicKey: ctx.deterministic ? `txd:${transfer.id}` : null,
  });
}

export async function syncVarianceJournal(db, actor, session, cashDiff, bankDiff, ctx = {}) {
  const now = ctx.now || new Date().toISOString();
  await reverseJournalBySource(db, actor, 'variance', session.id, session.date, 'Register reopened/re-closed', now);
  const cd = round2(Number(cashDiff) || 0);
  const bd = round2(Number(bankDiff) || 0);
  if (cd === 0 && bd === 0) return null;
  const { accounts, userMap } = await loadJournalContext(db, ctx);
  const owner = session.register_owner || 'office';
  const role = session.owner_role || (owner === 'office' ? 'admin' : (userMap.get(owner)?.role || 'cashier'));
  const lines = [];
  if (cd !== 0) {
    const asset = owner === 'office' ? treasuryGl(pickDefaultAccount(accounts, 'Cash')) : custodyGl(owner, role, userMap, 'Cash');
    const abs = Math.abs(cd);
    if (cd < 0) {
      lines.push({ ...glRef('5200'), debit: abs, credit: 0, memo: session.variance_reason || 'Cash shortage' });
      lines.push({ ...asset, debit: 0, credit: abs, memo: 'Cash count shortage' });
    } else {
      lines.push({ ...asset, debit: abs, credit: 0, memo: 'Cash count overage' });
      lines.push({ ...glRef('4200'), debit: 0, credit: abs, memo: session.variance_reason || 'Cash overage' });
    }
  }
  if (bd !== 0 && role !== 'accountant') {
    const asset = owner === 'office' ? treasuryGl(pickDefaultAccount(accounts, 'Bank')) : custodyGl(owner, role, userMap, 'Bank');
    const abs = Math.abs(bd);
    if (bd < 0) {
      lines.push({ ...glRef('5200'), debit: abs, credit: 0, memo: session.variance_reason || 'Bank shortage' });
      lines.push({ ...asset, debit: 0, credit: abs, memo: 'Bank count shortage' });
    } else {
      lines.push({ ...asset, debit: abs, credit: 0, memo: 'Bank count overage' });
      lines.push({ ...glRef('4200'), debit: 0, credit: abs, memo: session.variance_reason || 'Bank overage' });
    }
  }
  if (lines.length < 2) return null;
  return postJournalEntry(db, actor, {
    date: session.date,
    source_type: 'variance',
    source_id: session.id,
    description: `Day close variance (${cd < 0 || bd < 0 ? 'Short' : 'Over'}): ${session.variance_reason || session.date}`,
    reference: session.date,
    register_owner: owner,
    financial_role: role,
    lines,
    now,
  });
}

export async function syncOpeningOverrideJournal(db, actor, session, cashDelta, bankDelta, ctx = {}) {
  const cd = round2(Number(cashDelta) || 0);
  const bd = round2(Number(bankDelta) || 0);
  if (cd === 0 && bd === 0) return null;
  const { accounts } = await loadJournalContext(db, ctx);
  const lines = [];
  if (cd !== 0) {
    const asset = treasuryGl(pickDefaultAccount(accounts, 'Cash'));
    const abs = Math.abs(cd);
    if (cd > 0) {
      lines.push({ ...asset, debit: abs, credit: 0, memo: session.opening_override_reason || 'Opening override' });
      lines.push({ ...glRef('3000'), debit: 0, credit: abs, memo: 'Opening override equity' });
    } else {
      lines.push({ ...glRef('3000'), debit: abs, credit: 0, memo: 'Opening override equity' });
      lines.push({ ...asset, debit: 0, credit: abs, memo: session.opening_override_reason || 'Opening override' });
    }
  }
  if (bd !== 0) {
    const asset = treasuryGl(pickDefaultAccount(accounts, 'Bank'));
    const abs = Math.abs(bd);
    if (bd > 0) {
      lines.push({ ...asset, debit: abs, credit: 0, memo: session.opening_override_reason || 'Opening override' });
      lines.push({ ...glRef('3000'), debit: 0, credit: abs, memo: 'Opening override equity' });
    } else {
      lines.push({ ...glRef('3000'), debit: abs, credit: 0, memo: 'Opening override equity' });
      lines.push({ ...asset, debit: 0, credit: abs, memo: session.opening_override_reason || 'Opening override' });
    }
  }
  return postJournalEntry(db, actor, {
    date: session.date,
    source_type: 'opening_override',
    source_id: session.id,
    description: `Opening balance override: ${session.opening_override_reason || session.date}`,
    reference: session.date,
    register_owner: 'office',
    financial_role: 'admin',
    lines,
    now: ctx.now,
  });
}

// Idempotent backfill for seeded / pre-existing rows. Never duplicates an active entry.
export async function backfillJournal(db, actorId) {
  const [accounts, users, income, expenses, salaries, ledger, transfers, existing] = await Promise.all([
    rows(await db.from('accounts').select('*')),
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
    rows(await db.from('income').select('*')),
    rows(await db.from('expenses').select('*')),
    rows(await db.from('salary_payments').select('*')),
    rows(await db.from('customer_ledger').select('*')),
    rows(await db.from('register_transfers').select('*')),
    rows(await db.from('journal_entries').select('source_type,source_id,is_reversed')),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const has = new Set(existing.filter((e) => !e.is_reversed && e.source_id).map((e) => `${e.source_type}:${e.source_id}`));
  const actor = { id: actorId };
  const ctx = { accounts, userMap, deterministic: true };

  for (const a of accounts) if (!has.has(`opening:${a.id}`)) await syncAccountOpeningJournal(db, actor, a, { deterministic: true, now: a.created_at });
  for (const r of ledger) if (Number(r.bill_amount) > 0 && !has.has(`invoice:${r.id}`)) await syncInvoiceJournal(db, actor, r, { ...ctx, now: r.created_at });
  for (const r of income) if (!has.has(`income:${r.id}`)) await syncIncomeJournal(db, actor, r, { ...ctx, now: r.created_at });
  for (const r of expenses) if (!has.has(`expense:${r.id}`)) await syncExpenseJournal(db, actor, r, { ...ctx, now: r.created_at });
  for (const r of salaries) if (!has.has(`salary:${r.id}`)) await syncSalaryJournal(db, actor, r, { ...ctx, now: r.payment_date ? `${r.payment_date}T00:00:00.000Z` : r.created_at });
  for (const t of transfers) {
    if (!has.has(`transfer_pending:${t.id}`) && !has.has(`transfer_accepted:${t.id}`) && !has.has(`transfer_direct:${t.id}`)) {
      await syncTransferJournal(db, actor, t, { ...ctx, now: t.created_at });
    }
  }
}

// ---- Visibility & Chart of Accounts builder ----

function isEntryVisible(user, entry, entryLines) {
  if (user.role === 'admin') return true;
  if (user.role === 'cashier' || user.role === 'custom') {
    return entry.register_owner === user.id || entryLines.some((l) => l.custody_owner === user.id);
  }
  // Accountant / viewer: canSeeFinance plus entries where they hold direct custody
  if (canSeeFinance(user, entry)) return true;
  return entry.register_owner === user.id || entryLines.some((l) => l.custody_owner === user.id);
}

function buildChartOfAccounts(user, accounts, userMap) {
  const coa = [];
  for (const a of (accounts ?? []).filter((x) => !x.voided && x.is_active !== false)) {
    if (user.role === 'admin') {
      coa.push({ ...treasuryGl(a), manual_allowed: true, account_type: a.account_type });
    } else if (user.role === 'accountant' && a.account_type !== 'cash') {
      coa.push({ ...treasuryGl(a), manual_allowed: true, account_type: a.account_type });
    }
  }
  if (user.role === 'accountant') {
    coa.push({ ...custodyGl(user.id, 'accountant', userMap, 'Cash'), manual_allowed: true, account_type: 'cash' });
  }
  if (user.role === 'admin') {
    for (const u of userMap.values()) {
      if (u.is_active === false) continue;
      if (u.role === 'accountant') coa.push({ ...custodyGl(u.id, 'accountant', userMap, 'Cash'), manual_allowed: false, account_type: 'cash' });
      if (u.role === 'cashier') {
        coa.push({ ...custodyGl(u.id, 'cashier', userMap, 'Cash'), manual_allowed: false, account_type: 'cash' });
        coa.push({ ...custodyGl(u.id, 'cashier', userMap, 'Bank'), manual_allowed: false, account_type: 'bank' });
      }
      if (u.role === 'collector') {
        coa.push({ ...custodyGl(u.id, 'collector', userMap, 'Cash'), manual_allowed: false, account_type: 'cash' });
      }
    }
  }
  for (const s of STATIC_GL_ACCOUNTS) {
    coa.push({ gl_code: s.gl_code, gl_name: s.gl_name, gl_type: s.gl_type, account_id: null, custody_owner: null, channel: null, manual_allowed: s.manual_allowed });
  }
  return coa;
}

// ---- HTTP Handlers ----

export async function journalReport({ db, user, url }) {
  if (!can(user, 'cashbook', 'view') && !can(user, 'reconciliation', 'view')) throw new AppError('forbidden', 403);
  if (resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
  const p = url.searchParams;
  const from = p.get('from');
  const to = p.get('to');
  const glCode = (p.get('gl_code') || '').trim();
  const accountId = (p.get('account_id') || '').trim();
  const sourceType = (p.get('source_type') || '').trim();
  const q = (p.get('q') || '').trim().toLowerCase();
  const includeReversed = p.get('include_reversed') !== 'false';
  const limit = Number(p.get('limit') ?? 100);
  const offset = Number(p.get('offset') ?? 0);
  if ((from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 500 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new AppError('invalid_input', 400);
  }

  const [entries, allLines, accounts, users] = await Promise.all([
    rows(await db.from('journal_entries').select('*')),
    rows(await db.from('journal_lines').select('*')),
    rows(await db.from('accounts').select('*')),
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const linesByEntry = new Map();
  for (const l of allLines) {
    if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
    linesByEntry.get(l.entry_id).push(l);
  }

  let matched = [];
  let totalDrCents = 0;
  let totalCrCents = 0;
  for (const e of entries) {
    const eLines = (linesByEntry.get(e.id) ?? []).slice().sort((a, b) => a.line_no - b.line_no);
    if (!isEntryVisible(user, e, eLines)) continue;
    if (!includeReversed && (e.is_reversed || e.source_type === 'reversal')) continue;
    if (from && e.date < from) continue;
    if (to && e.date > to) continue;
    if (sourceType && e.source_type !== sourceType) continue;
    if (glCode && !eLines.some((l) => l.gl_code === glCode)) continue;
    if (accountId && !eLines.some((l) => l.account_id === accountId)) continue;
    if (q) {
      const hay = [e.voucher_no, e.description, e.reference, e.source_type, ...eLines.flatMap((l) => [l.gl_code, l.gl_name, l.memo])].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const drC = eLines.reduce((a, l) => a + toCents(l.debit), 0);
    const crC = eLines.reduce((a, l) => a + toCents(l.credit), 0);
    totalDrCents += drC;
    totalCrCents += crC;
    const creator = userMap.get(e.created_by);
    matched.push({
      id: e.id,
      voucher_no: e.voucher_no,
      date: e.date,
      source_type: e.source_type,
      source_id: e.source_id,
      description: e.description,
      reference: e.reference,
      register_owner: e.register_owner,
      is_reversed: Boolean(e.is_reversed),
      reverses_entry_id: e.reverses_entry_id,
      created_by: e.created_by,
      created_by_name: creator?.display_name || creator?.username || '',
      created_by_role: e.financial_role || creator?.role || '',
      created_at: e.created_at,
      total_debit: fromCents(drC),
      total_credit: fromCents(crC),
      lines: eLines.map((l) => ({
        id: l.id, line_no: l.line_no, gl_code: l.gl_code, gl_name: l.gl_name, gl_type: l.gl_type,
        account_id: l.account_id, custody_owner: l.custody_owner, channel: l.channel,
        debit: fromCents(toCents(l.debit)), credit: fromCents(toCents(l.credit)), memo: l.memo,
      })),
    });
  }

  matched.sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const page = matched.slice(offset, offset + limit);
  return json({
    rows: page,
    total: matched.length,
    total_debit: fromCents(totalDrCents),
    total_credit: fromCents(totalCrCents),
    is_balanced: totalDrCents === totalCrCents,
    chart_of_accounts: buildChartOfAccounts(user, accounts, userMap),
  });
}

export async function createManualJournal({ db, user, request }, assertRegisterOpen) {
  if (!['admin', 'accountant'].includes(user.role) || !can(user, 'cashbook', 'create') || resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  const body = await readJson(request);
  const date = body?.date;
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  const reference = typeof body?.reference === 'string' ? body.reference.trim().slice(0, 120) : '';
  const rawLines = Array.isArray(body?.lines) ? body.lines : [];
  if (!isDate(date)) throw Object.assign(new AppError('invalid_input', 400), { field: 'date' });
  if (!description || description.length > 240) throw Object.assign(new AppError('invalid_input', 400), { field: 'description' });
  if (rawLines.length < 2 || rawLines.length > 20) throw Object.assign(new AppError('invalid_input', 400), { field: 'lines' });

  await assertRegisterOpen(db, user, date);

  const [accounts, users] = await Promise.all([
    rows(await db.from('accounts').select('*')),
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const coa = buildChartOfAccounts(user, accounts, userMap).filter((a) => a.manual_allowed);
  const coaByCode = new Map(coa.map((a) => [a.gl_code, a]));

  const resolvedLines = rawLines.map((rl, idx) => {
    const code = String(rl?.gl_code || '').trim();
    const gl = coaByCode.get(code);
    if (!gl) throw Object.assign(new AppError('invalid_input', 400), { field: `lines.${idx}.gl_code` });
    const debit = round2(Number(rl?.debit) || 0);
    const credit = round2(Number(rl?.credit) || 0);
    if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) {
      throw Object.assign(new AppError('invalid_input', 400), { field: `lines.${idx}` });
    }
    return {
      gl_code: gl.gl_code, gl_name: gl.gl_name, gl_type: gl.gl_type,
      account_id: gl.account_id, custody_owner: gl.custody_owner, channel: gl.channel,
      debit, credit, memo: typeof rl?.memo === 'string' ? rl.memo.trim().slice(0, 240) : '',
    };
  });

  const saved = await postJournalEntry(db, user, {
    date,
    source_type: 'manual',
    source_id: null,
    description,
    reference,
    register_owner: registerOwner(user),
    financial_role: user.role,
    lines: resolvedLines,
  });
  await recordEvent(db, user, 'journal_entries', null, saved, { action: 'created', label: `${saved.voucher_no} — ${saved.description}` });
  return json(saved, 201);
}

export async function reverseManualJournal({ db, user, request }, id, assertRegisterOpen) {
  if (!['admin', 'accountant'].includes(user.role) || !can(user, 'cashbook', 'edit') || resolveAssignedOnly(user)) {
    throw new AppError('forbidden', 403);
  }
  if (!isUuid(id)) throw new AppError('not_found', 404);
  const body = await readJson(request);
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  const revDate = body?.date && isDate(body.date) ? body.date : null;
  if (!reason || reason.length > 240) throw Object.assign(new AppError('reason_required', 400), { field: 'reason' });

  const [entry] = rows(await db.from('journal_entries').select('*').eq('id', id).limit(1));
  if (!entry) throw new AppError('not_found', 404);
  if (entry.source_type !== 'manual') throw new AppError('forbidden', 403);
  if (!canSeeFinance(user, entry)) throw new AppError('forbidden', 403);
  if (entry.is_reversed) throw new AppError('write_conflict', 409);

  const postDate = revDate || entry.date;
  await assertRegisterOpen(db, user, postDate);

  const flipped = rows(await db.from('journal_entries').update({ is_reversed: true }).eq('id', id).eq('is_reversed', false).select('*'));
  if (flipped.length !== 1) throw new AppError('write_conflict', 409);
  const origLines = rows(await db.from('journal_lines').select('*').eq('entry_id', id));
  const rev = await postJournalEntry(db, user, {
    date: postDate,
    source_type: 'reversal',
    source_id: entry.id,
    description: `Reversal of ${entry.voucher_no}: ${reason}`,
    reference: entry.voucher_no,
    register_owner: registerOwner(user),
    financial_role: user.role,
    reverses_entry_id: entry.id,
    lines: origLines.map((l) => ({
      gl_code: l.gl_code, gl_name: l.gl_name, gl_type: l.gl_type,
      account_id: l.account_id, custody_owner: l.custody_owner, channel: l.channel,
      debit: Number(l.credit) || 0, credit: Number(l.debit) || 0, memo: `Reversal: ${reason}`,
    })),
  });
  await recordEvent(db, user, 'journal_entries', entry, { ...flipped[0], reason }, { action: 'reversed', label: `${entry.voucher_no} → ${rev.voucher_no}` });
  return json(rev, 200);
}

export async function trialBalanceReport({ db, user, url }) {
  if (!can(user, 'cashbook', 'view') && !can(user, 'reconciliation', 'view')) throw new AppError('forbidden', 403);
  if (resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
  const asOf = url.searchParams.get('as_of') || pkToday();
  const from = url.searchParams.get('from');
  if (!isDate(asOf) || (from && (!isDate(from) || from > asOf))) throw new AppError('invalid_input', 400);

  const [entries, allLines] = await Promise.all([
    rows(await db.from('journal_entries').select('*')),
    rows(await db.from('journal_lines').select('*')),
  ]);
  const linesByEntry = new Map();
  for (const l of allLines) {
    if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
    linesByEntry.get(l.entry_id).push(l);
  }

  const buckets = new Map();
  for (const e of entries) {
    if (e.date > asOf) continue;
    if (from && e.date < from) continue;
    const eLines = linesByEntry.get(e.id) ?? [];
    if (!isEntryVisible(user, e, eLines)) continue;
    for (const l of eLines) {
      if (!buckets.has(l.gl_code)) {
        buckets.set(l.gl_code, { gl_code: l.gl_code, gl_name: l.gl_name, gl_type: l.gl_type, drCents: 0, crCents: 0 });
      }
      const b = buckets.get(l.gl_code);
      b.drCents += toCents(l.debit);
      b.crCents += toCents(l.credit);
    }
  }

  const typeOrder = { asset: 1, liability: 2, equity: 3, revenue: 4, expense: 5 };
  let sumDr = 0;
  let sumCr = 0;
  let sumNetDr = 0;
  let sumNetCr = 0;
  const rowsOut = [...buckets.values()]
    .filter((b) => b.drCents !== 0 || b.crCents !== 0)
    .sort((a, b) => (typeOrder[a.gl_type] - typeOrder[b.gl_type]) || a.gl_code.localeCompare(b.gl_code))
    .map((b) => {
      const net = b.drCents - b.crCents;
      const netDr = net > 0 ? net : 0;
      const netCr = net < 0 ? -net : 0;
      sumDr += b.drCents;
      sumCr += b.crCents;
      sumNetDr += netDr;
      sumNetCr += netCr;
      return {
        gl_code: b.gl_code,
        gl_name: b.gl_name,
        gl_type: b.gl_type,
        total_debit: fromCents(b.drCents),
        total_credit: fromCents(b.crCents),
        net_debit: fromCents(netDr),
        net_credit: fromCents(netCr),
      };
    });

  return json({
    as_of: asOf,
    from: from || null,
    rows: rowsOut,
    totals: {
      total_debit: fromCents(sumDr),
      total_credit: fromCents(sumCr),
      net_debit: fromCents(sumNetDr),
      net_credit: fromCents(sumNetCr),
      difference: fromCents(sumNetDr - sumNetCr),
      is_balanced: sumDr === sumCr && sumNetDr === sumNetCr,
    },
  });
}

export async function cashbookReport({ db, user, url }) {
  if (!can(user, 'cashbook', 'view') && !can(user, 'reconciliation', 'view')) throw new AppError('forbidden', 403);
  if (resolveAssignedOnly(user)) throw new AppError('forbidden', 403);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const requestedGl = (url.searchParams.get('gl_code') || '').trim();
  const requestedChannel = (url.searchParams.get('channel') || '').trim();
  if ((from && !isDate(from)) || (to && !isDate(to)) || (from && to && from > to)) throw new AppError('invalid_input', 400);

  const [entries, allLines, accounts, users] = await Promise.all([
    rows(await db.from('journal_entries').select('*')),
    rows(await db.from('journal_lines').select('*')),
    rows(await db.from('accounts').select('*')),
    rows(await db.from('users').select('id,username,display_name,role,is_active')),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));

  // Build list of selectable cash/bank/custody books for this caller
  const books = [];
  if (user.role === 'admin') {
    for (const a of accounts.filter((x) => !x.voided).sort((a, b) => a.code.localeCompare(b.code))) {
      books.push({ gl_code: a.code, label: `${a.code} — ${a.name}`, kind: a.account_type, account_id: a.id, custody_owner: 'office', channel: a.account_type === 'cash' ? 'Cash' : 'Bank' });
    }
    for (const u of users.filter((x) => ['accountant', 'cashier', 'collector'].includes(x.role)).sort((a, b) => a.username.localeCompare(b.username))) {
      if (u.role === 'accountant') {
        const g = custodyGl(u.id, 'accountant', userMap, 'Cash');
        books.push({ gl_code: g.gl_code, label: g.gl_name, kind: 'accountant', custody_owner: u.id, channel: 'Cash' });
      } else if (u.role === 'cashier') {
        const gc = custodyGl(u.id, 'cashier', userMap, 'Cash');
        const gb = custodyGl(u.id, 'cashier', userMap, 'Bank');
        books.push({ gl_code: gc.gl_code, label: gc.gl_name, kind: 'cashier_cash', custody_owner: u.id, channel: 'Cash' });
        books.push({ gl_code: gb.gl_code, label: gb.gl_name, kind: 'cashier_bank', custody_owner: u.id, channel: 'Bank' });
      } else if (u.role === 'collector') {
        const gf = custodyGl(u.id, 'collector', userMap, 'Cash');
        books.push({ gl_code: gf.gl_code, label: gf.gl_name, kind: 'collector', custody_owner: u.id, channel: 'Cash' });
      }
    }
    books.push({ gl_code: '1090', label: '1090 — Funds in Transit (Pending Handovers)', kind: 'transit', custody_owner: null, channel: 'All' });
  } else if (user.role === 'accountant') {
    const mine = custodyGl(user.id, 'accountant', userMap, 'Cash');
    books.push({ gl_code: mine.gl_code, label: `${mine.gl_name} (My Register)`, kind: 'accountant', custody_owner: user.id, channel: 'Cash' });
    for (const a of accounts.filter((x) => !x.voided && x.account_type !== 'cash').sort((a, b) => a.code.localeCompare(b.code))) {
      books.push({ gl_code: a.code, label: `${a.code} — ${a.name}`, kind: a.account_type, account_id: a.id, custody_owner: 'office', channel: 'Bank' });
    }
    for (const u of users.filter((x) => x.role === 'cashier').sort((a, b) => a.username.localeCompare(b.username))) {
      const gc = custodyGl(u.id, 'cashier', userMap, 'Cash');
      books.push({ gl_code: gc.gl_code, label: gc.gl_name, kind: 'cashier_cash', custody_owner: u.id, channel: 'Cash' });
    }
  } else if (user.role === 'viewer') {
    for (const a of accounts.filter((x) => !x.voided).sort((a, b) => a.code.localeCompare(b.code))) {
      books.push({ gl_code: a.code, label: `${a.code} — ${a.name}`, kind: a.account_type, account_id: a.id, custody_owner: 'office', channel: a.account_type === 'cash' ? 'Cash' : 'Bank' });
    }
  } else {
    const gc = custodyGl(user.id, user.role, userMap, 'Cash');
    const gb = custodyGl(user.id, user.role, userMap, 'Bank');
    books.push({ gl_code: gc.gl_code, label: `${gc.gl_name} (My Drawer)`, kind: 'cashier_cash', custody_owner: user.id, channel: 'Cash' });
    books.push({ gl_code: gb.gl_code, label: `${gb.gl_name} (My Clearing)`, kind: 'cashier_bank', custody_owner: user.id, channel: 'Bank' });
  }

  let selectedBook = books[0] ?? null;
  if (requestedGl) {
    selectedBook = books.find((b) => b.gl_code === requestedGl) ?? selectedBook;
    if (!books.some((b) => b.gl_code === requestedGl)) throw new AppError('forbidden', 403);
  } else if (requestedChannel === 'Bank') {
    selectedBook = books.find((b) => b.channel === 'Bank') ?? selectedBook;
  }

  const entryById = new Map(entries.map((e) => [e.id, e]));
  const linesByEntry = new Map();
  for (const l of allLines) {
    if (!linesByEntry.has(l.entry_id)) linesByEntry.set(l.entry_id, []);
    linesByEntry.get(l.entry_id).push(l);
  }

  const relevant = [];
  if (selectedBook) {
    for (const l of allLines) {
      if (l.gl_code !== selectedBook.gl_code) continue;
      const e = entryById.get(l.entry_id);
      if (!e) continue;
      const eLines = linesByEntry.get(e.id) ?? [];
      if (!isEntryVisible(user, e, eLines)) continue;
      relevant.push({ line: l, entry: e });
    }
  }
  relevant.sort((a, b) => a.entry.date.localeCompare(b.entry.date)
    || a.entry.created_at.localeCompare(b.entry.created_at)
    || a.entry.id.localeCompare(b.entry.id)
    || a.line.line_no - b.line.line_no);

  let openingCents = 0;
  let runningCents = 0;
  let totalInCents = 0;
  let totalOutCents = 0;
  const rowsOut = [];
  for (const { line, entry } of relevant) {
    const dr = toCents(line.debit);
    const cr = toCents(line.credit);
    if (to && entry.date > to) continue;
    runningCents += dr - cr;
    if (from && entry.date < from) {
      openingCents = runningCents;
      continue;
    }
    totalInCents += dr;
    totalOutCents += cr;
    const creator = userMap.get(entry.created_by);
    rowsOut.push({
      id: line.id,
      entry_id: entry.id,
      voucher_no: entry.voucher_no,
      date: entry.date,
      source_type: entry.source_type,
      description: entry.description,
      reference: entry.reference,
      memo: line.memo,
      debit: fromCents(dr),
      credit: fromCents(cr),
      running_balance: fromCents(runningCents),
      is_reversed: Boolean(entry.is_reversed),
      actor_name: creator?.display_name || creator?.username || '',
      actor_role: entry.financial_role || creator?.role || '',
      created_at: entry.created_at,
    });
  }

  return json({
    from: from || null,
    to: to || null,
    selected_book: selectedBook,
    books,
    opening_balance: fromCents(openingCents),
    total_in: fromCents(totalInCents),
    total_out: fromCents(totalOutCents),
    closing_balance: fromCents(openingCents + totalInCents - totalOutCents),
    rows: rowsOut,
  });
}
