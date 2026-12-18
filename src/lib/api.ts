// Same-origin API client for the app Edge Function. Credentials ride in the
// HttpOnly session cookie. Creates carry an idempotency key; edits carry a version.
// Uncertain outcomes (network / 5xx) are flagged so the UI never blind-retries.

import type {
  AccountRegisterReport, AuditReport, CashbookReport, Dashboard, JournalEntry, JournalReport, Meta,
  OutstandingReport, Permissions, PnlReport, PublicUser, ReconciliationReport, ReconciliationRow,
  RegisterDenominations, RegisterStatus, RegisterTransfer, Row, SalaryLiabilitiesReport, StockReport,
  SystemSettings, TrialBalanceReport, User,
} from "./types";

const BASE = "/functions/v1/app";

export class ApiError extends Error {
  code: string;
  status: number;
  field?: string;
  details?: Record<string, unknown>;
  uncertain: boolean;
  constructor(code: string, status = 0, field?: string, uncertain = false, details?: Record<string, unknown>) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.field = field;
    this.details = details;
    this.uncertain = uncertain;
  }
}

interface SendInit {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function send(path: string, init: SendInit = {}): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { ...init.headers };
  let payload: string | undefined;
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(init.body);
  }
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers,
      body: payload,
      signal: init.signal ?? AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError("network_error", 0, undefined, true);
  }
  let body: any;
  try {
    body = await response.json();
  } catch {
    throw new ApiError("invalid_response", response.status, undefined, true);
  }
  if (!response.ok) {
    const code = typeof body?.error === "string" ? body.error : "request_failed";
    const field = typeof body?.field === "string" ? body.field : undefined;
    const details = body?.details && typeof body.details === "object" ? body.details : undefined;
    if (response.status === 401 && code === "login_required") {
      window.dispatchEvent(new CustomEvent("app:unauthorized"));
    }
    throw new ApiError(code, response.status, field, response.status >= 500 || response.status === 408, details);
  }
  return { status: response.status, body };
}

async function request<T>(path: string, init?: SendInit): Promise<T> {
  return (await send(path, init)).body as T;
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

export const api = {
  health: () => request<{ ok: boolean; version?: string }>("/api/health"),
  login: (username: string, password: string) =>
    request<{ user: User }>("/api/login", { method: "POST", body: { username, password } }),
  logout: () => request<{ ok: boolean }>("/api/logout", { method: "POST" }),
  me: () => request<{ user: User; permissions: Permissions; settings?: SystemSettings }>("/api/me"),
  meta: () => request<Meta>("/api/meta"),
  seed: (accounts?: unknown) =>
    request<{ bootstrapped: boolean; credentials: { username: string; password: string; role: string }[] | null; counts: Record<string, number> }>(
      "/api/admin/seed", { method: "POST", body: accounts ? { accounts } : {} }),
  clearAllData: () =>
    request<{ ok: boolean; cleared: Record<string, number> }>("/api/admin/clear", {
      method: "POST",
      body: { confirm: "CLEAR_ALL_DATA" },
    }),

  list: (resource: string, params: { from?: string; to?: string; include_voided?: boolean } = {}) =>
    request<Row[]>(`/api/${resource}${qs(params)}`),
  get: (resource: string, id: string) => request<Row>(`/api/${resource}/${id}`),
  // A create is idempotent: the same key replays safely; changed content under the
  // same key is rejected (idempotency_conflict) rather than silently duplicated.
  create: async (resource: string, body: unknown, idempotencyKey: string) => {
    const { status, body: row } = await send(`/api/${resource}`, {
      method: "POST", body, headers: { "idempotency-key": idempotencyKey },
    });
    return { row: row as Row, replayed: status === 200 };
  },
  update: (resource: string, id: string, body: unknown) =>
    request<Row>(`/api/${resource}/${id}`, { method: "PATCH", body }),
  voidRow: (resource: string, id: string) =>
    request<Row>(`/api/${resource}/${id}`, { method: "DELETE" }),
  deleteRowPermanently: (resource: string, id: string) =>
    request<{ ok: boolean; deleted: boolean; id: string }>(`/api/${resource}/${id}?permanent=true`, { method: "DELETE" }),

  dashboard: (month: string, since: number | undefined, signal: AbortSignal) =>
    request<Dashboard>(`/api/dashboard${qs({ month, since })}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]) }),
  pnl: (from: string, to: string, group: "day" | "month" | "year", basis: "cash" | "billed", signal?: AbortSignal) =>
    request<PnlReport>(`/api/pnl${qs({ from, to, group, basis })}`, { signal }),
  outstanding: () => request<OutstandingReport>("/api/outstanding"),
  stockSummary: () => request<StockReport>("/api/stock-summary"),
  salaryLiabilities: (month?: string) => request<SalaryLiabilitiesReport>(`/api/salary-liabilities${qs({ month })}`),
  reconciliation: (from: string, to: string) => request<ReconciliationReport>(`/api/reconciliation${qs({ from, to })}`),
  accountRegisters: (params: { from?: string; to?: string; date?: string } = {}) =>
    request<AccountRegisterReport>(`/api/account-registers${qs(params)}`),
  registerStatus: (date?: string) => request<RegisterStatus>(`/api/registers/status${qs({ date })}`),
  openRegister: (body: {
    date: string;
    opening_cash?: number;
    opening_bank?: number;
    opening_override_reason?: string;
    notes?: string;
  }) => request<{ session: Row; computed: ReconciliationRow }>("/api/registers/open", { method: "POST", body }),
  closeRegister: (body: {
    date: string;
    version: number;
    actual_closing_cash: number;
    actual_closing_bank?: number | null;
    variance_reason?: string;
    denominations?: RegisterDenominations | null;
    handover_cash?: number;
    handover_cash_to_user_id?: string | null;
    handover_cash_to_account_id?: string | null;
    handover_bank?: number;
    handover_bank_to_user_id?: string | null;
    handover_bank_to_account_id?: string | null;
    handover_reference?: string;
    notes?: string;
  }) => request<{ session: Row; computed: ReconciliationRow; variance_entry: JournalEntry | null; transfers: RegisterTransfer[] }>(
    "/api/registers/close", { method: "POST", body },
  ),
  reopenRegister: (id: string, version: number, reason: string) =>
    request<{ session: Row }>("/api/registers/reopen", { method: "POST", body: { id, version, reason } }),
  reviewTransfer: (id: string, version: number, decision: "accepted" | "rejected", note?: string, settlement_date?: string) =>
    request<RegisterTransfer>("/api/register-transfers/review", {
      method: "POST",
      body: { id, version, decision, note, ...(settlement_date ? { settlement_date } : {}) },
    }),
  journal: (params: { from?: string; to?: string; gl_code?: string; account_id?: string; source_type?: string; q?: string; include_reversed?: boolean; limit?: number; offset?: number } = {}) =>
    request<JournalReport>(`/api/journal${qs(params)}`),
  createJournal: (body: { date: string; description: string; reference?: string; lines: { gl_code: string; debit: number; credit: number; memo?: string }[] }) =>
    request<JournalEntry>("/api/journal", { method: "POST", body }),
  reverseJournal: (id: string, reason: string, date?: string) =>
    request<JournalEntry>(`/api/journal/${id}/reverse`, { method: "POST", body: { reason, ...(date ? { date } : {}) } }),
  trialBalance: (params: { as_of?: string; from?: string } = {}) =>
    request<TrialBalanceReport>(`/api/trial-balance${qs(params)}`),
  cashbook: (params: { from?: string; to?: string; gl_code?: string; channel?: string } = {}) =>
    request<CashbookReport>(`/api/cashbook${qs(params)}`),
  updateCustomerCnicImages: (id: string, body: { version: number; cnic_front_image?: string; cnic_back_image?: string }) =>
    request<Row>(`/api/customers/${id}/cnic-images`, { method: "PUT", body }),
  recordRecharge: (
    id: string,
    body: {
      version: number;
      recharge_date: string;
      recharge_status: string;
      recharge_days: number;
      advance_cycle?: boolean;
      billing_mode: "bill_pending" | "bill_and_paid" | "payment_only" | "date_only";
      bill_amount?: number;
      payment_amount?: number;
      payment_method?: string;
      account_id?: string | null;
      received_by?: string;
      due_date?: string | null;
      invoice_ref?: string;
      notes?: string;
    },
    idempotencyKey?: string,
  ) =>
    request<{ customer: Row; ledger_entries: Row[] }>(`/api/customers/${id}/recharge`, {
      method: "POST",
      body,
      headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined,
    }),
  audit: (filters: { limit: number; offset: number; resource: string; action: string; actor_role?: string; q: string; from: string; to: string }, signal: AbortSignal) =>
    request<AuditReport>(`/api/audit${qs(filters)}`, { signal }),

  reviews: () => request<import("./types").Submission[]>("/api/cashier-reviews"),
  review: (resource: string, row: Row, decision: "approved" | "rejected", note?: string) =>
    request<Row>("/api/cashier-reviews", { method: "POST", body: { resource, id: row.id, version: row.version, decision, note } }),

  listUsers: () => request<{ users: PublicUser[]; roles: string[]; templates: Record<string, Permissions> }>("/api/users"),
  createUser: (body: {
    username: string;
    password: string;
    role: string;
    display_name?: string;
    permissions?: Permissions;
    edit_own_only?: boolean;
    employee_id?: string | null;
    assigned_customers_only?: boolean;
    limited_visibility?: boolean;
    mask_phone?: boolean;
  }) => request<{ user: PublicUser }>("/api/users", { method: "POST", body }),
  updateUser: (
    id: string,
    body: {
      version: number;
      role?: string;
      is_active?: boolean;
      display_name?: string;
      password?: string;
      permissions?: Permissions;
      edit_own_only?: boolean;
      employee_id?: string | null;
      assigned_customers_only?: boolean;
      limited_visibility?: boolean;
      mask_phone?: boolean;
    },
  ) => request<{ user: PublicUser }>(`/api/users/${id}`, { method: "PATCH", body }),
  deactivateUser: (id: string) => request<{ user: PublicUser }>(`/api/users/${id}`, { method: "DELETE" }),
  assignCustomers: (body: { employee_id: string | null; customer_ids: string[]; replace?: boolean }) =>
    request<{ ok: boolean; updated: number; employee_id: string | null; customer_ids: string[] }>("/api/customers/assign", {
      method: "POST",
      body,
    }),
  updateCustomerOptions: (body: {
    service_ports?: string[];
    olt_types?: string[];
    olt_ports?: string[];
    olt_ports_by_type?: Record<string, string[]>;
    distributors?: string[];
    income_types?: string[];
  }) => request<Meta>("/api/settings/customer-options", { method: "PUT", body }),
  getSystemSettings: () => request<SystemSettings>("/api/settings/system"),
  updateSystemSettings: (body: {
    allow_permanent_delete?: boolean;
    shift_gate_paused?: boolean;
    shift_gate_paused_until?: string | null;
  }) => request<SystemSettings>("/api/settings/system", { method: "PUT", body }),
};

const MESSAGES: Record<string, string> = {
  login_required: "Please sign in to continue.",
  invalid_credentials: "Incorrect username or password.",
  rate_limited: "Too many attempts. Please wait a moment and try again.",
  forbidden: "You don't have permission to do that.",
  not_found: "This record no longer exists, or you can't access it.",
  invalid_input: "Please check the highlighted fields and try again.",
  invalid_username: "Username must be 3–32 chars: lowercase letters, digits, underscore; start with a letter.",
  invalid_password: "Password must be at least 12 characters.",
  invalid_role: "Select Admin, Cashier, or Custom.",
  username_taken: "That username is already taken.",
  cannot_modify_self: "You can't change your own role or deactivate your own account.",
  write_conflict: "This record was changed elsewhere. Reload the latest version and try again.",
  idempotency_conflict: "This entry may already be saved with different details. Review the list before retrying.",
  code_taken: "That code is already in use.",
  distributor_required: "Select the distributor for this receipt.",
  approved_locked: "Posted entries are locked. Ask an administrator to correct this entry.",
  date_exists: "A record for that date already exists.",
  create_unconfirmed: "The save couldn't be confirmed. Review the list before retrying.",
  database_unavailable: "The data service is temporarily unavailable. Please try again.",
  service_unavailable: "The service is temporarily unavailable. Please try again.",
  network_error: "Connection interrupted — the result of this action is unconfirmed.",
  invalid_response: "The service returned an unrecognized response. Please reload.",
  origin_forbidden: "This request was blocked for security. Reload the page and try again.",
  method_not_allowed: "That action isn't supported here.",
  payload_too_large: "That entry is too large to save.",
  logout_unconfirmed: "Sign-out couldn't be confirmed. Please try again.",
  application_auth_not_configured: "Sign-in isn't configured yet. Contact the site administrator.",
  register_not_open: "Your register for this date is not open. Start Day before recording entries.",
  register_closed: "The register for this date is closed and locked. Reopen it before modifying entries.",
  register_not_closed: "Close your register for this date before submitting a closing handover.",
  previous_register_open: "An earlier register shift is still open. Close it first so its retained float carries forward.",
  opening_locked: "Opening balance is locked to your prior closed retained float. Request an Opening Float transfer to add starting cash.",
  reason_required: "Please enter a reason for the audit trail.",
  variance_reason_required: "Counted closing differs from expected balance. Enter a variance reason to post Cash Short & Over.",
  pending_entries_exist: "You have unapproved entries on this date. Approve or reject them before closing.",
  pending_handovers_exist: "Accept or reject pending incoming handover/float transfers before closing.",
  subordinate_registers_open: "Close all open subordinate registers on this date before closing.",
  receiver_register_not_open: "Open your register for the settlement date before accepting this transfer.",
  receiver_register_closed: "Your register for that date is closed. Pick an open shift date as settlement date or reopen that shift.",
  insufficient_balance: "Amount exceeds the available balance.",
  unbalanced_journal: "Journal entry must balance: total Debit must equal total Credit.",
  register_action_required: "Use Start Day, Close Day, or Reopen Shift to manage register sessions.",
  system_account_locked: "Default system treasury accounts cannot be voided or deleted.",
  permanent_delete_disabled: "Permanent delete is turned off. Enable it in Settings first.",
  linked_records_exist: "This record cannot be permanently deleted because other records depend on it.",
};

function fmtIso(v: unknown): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return "";
  const [y, m, d] = v.split("-");
  return `${d}-${m}-${y}`;
}

export function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Please try again.";
  const { code, details } = error;
  const d = fmtIso(details?.date);
  const od = fmtIso(details?.open_date);
  if (code === "register_not_open" && d) {
    return details?.scope === "office"
      ? `Office register for ${d} is not open. Ask Admin to Start Day for this date.`
      : `Your register for ${d} is not open. Click Start Day in Registers & Shifts before recording entries.`;
  }
  if (code === "register_closed" && d) {
    return `Register for ${d} is closed and locked. Ask a supervisor to reopen it before changing entries.`;
  }
  if (code === "register_not_closed" && d) {
    return `Close your register for ${d} before submitting a handover.`;
  }
  if (code === "previous_register_open" && od) {
    return `Your shift for ${od} is still open. Close it first so its closing float carries forward.`;
  }
  if (code === "insufficient_balance" && typeof details?.available === "number") {
    return `Amount exceeds available balance (Rs ${details.available.toLocaleString("en-US")}).`;
  }
  if (code === "subordinate_registers_open" && Array.isArray(details?.names) && details.names.length) {
    return `Close open subordinate register(s) first: ${(details.names as string[]).join(", ")}.`;
  }
  if (code === "receiver_register_not_open" && d) {
    return `Open your register for ${d} (or choose your currently open shift date as Settlement Date) before accepting.`;
  }
  if (code === "receiver_register_closed" && d) {
    return `Your register for ${d} is closed. Choose an open shift date as Settlement Date or reopen ${d}.`;
  }
  if (code === "linked_records_exist") {
    const kind = details?.kind;
    if (kind === "invoice") return "This receipt is linked to a customer invoice. Delete it from Customer Ledger instead.";
    if (kind === "customer") return "Cannot permanently delete a customer who still has ledger or income entries.";
    if (kind === "employee") return "Cannot permanently delete an employee linked to salaries, customers, or a user account.";
    if (kind === "account") return "Cannot permanently delete an account that has recorded transactions or transfers.";
    if (kind === "item") return "Cannot permanently delete an item with stock transactions.";
  }
  return MESSAGES[code] ?? "Something went wrong. Please try again.";
}

export function notifyRegisterChanged(): void {
  window.dispatchEvent(new CustomEvent("app:register-changed"));
}

export function isUncertain(error: unknown): boolean {
  return error instanceof ApiError && error.uncertain;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}