import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle, ArrowDownUp, ArrowLeftRight, ArrowRight, ArrowRightLeft,
  Building2, Calendar, CheckCircle2, Clock, HandCoins, Info, Landmark,
  Loader2, Pencil, Plus, RefreshCw, Scale, Search, Smartphone, Sunrise,
  Sunset, Trash2, Users, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { HandoverApprovals } from "@/components/HandoverApprovals";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, messageFor, newIdempotencyKey } from "@/lib/api";
import { amount, currentMonth, formatDate, formatDateTime, money, monthEnd, monthStart, num } from "@/lib/format";
import { canEditRecord, roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import { cn } from "@/lib/utils";
import type {
  AccountLedgerEntry, AccountRegisterReport, AccountRegisterSummary, AccountType,
  ReconciliationRow, RegisterTransfer, Row, TransferChannel, TransferKind, UpperUserOption, User,
} from "@/lib/types";

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function moneyStr(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  return String(num(v));
}

function optionalMoney(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function diffTone(diff: number | null): "default" | "positive" | "negative" | "warning" {
  if (diff === null) return "default";
  if (Math.abs(diff) < 0.01) return "positive";
  return Math.abs(diff) <= 500 ? "warning" : "negative";
}

function accountTypeLabel(t: AccountType | string): string {
  if (t === "cash") return "Cash Safe";
  if (t === "bank") return "Bank";
  if (t === "wallet") return "Wallet / Digital";
  return t;
}

function transferKindLabel(kind: string): string {
  if (kind === "cashier_handover") return "Cashier Handover";
  if (kind === "contra") return "Contra Transfer";
  if (kind === "upper_handover") return "Upper Handover";
  return kind;
}

function ledgerSourceMeta(source: AccountLedgerEntry["source"]): { label: string; className: string } {
  switch (source) {
    case "opening":
      return { label: "Opening", className: "bg-secondary text-secondary-foreground border-border" };
    case "income":
      return { label: "Income", className: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20" };
    case "expense":
      return { label: "Expense", className: "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/20" };
    case "salary":
      return { label: "Salary", className: "bg-orange-500/12 text-orange-700 dark:text-orange-400 border-orange-500/20" };
    case "transfer_in":
      return { label: "Transfer In", className: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20" };
    case "transfer_out":
      return { label: "Transfer Out", className: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20" };
    default:
      return { label: source, className: "bg-secondary text-secondary-foreground border-border" };
  }
}

function transferStatusBadge(status: string) {
  if (status === "accepted") {
    return (
      <Badge variant="outline" className="border-emerald-500/25 bg-emerald-500/12 font-medium text-emerald-700 dark:text-emerald-400">
        Accepted
      </Badge>
    );
  }
  if (status === "rejected") {
    return (
      <Badge variant="outline" className="border-destructive/30 bg-destructive/12 font-medium text-destructive">
        Rejected
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-amber-500/25 bg-amber-500/12 font-medium text-amber-700 dark:text-amber-400">
      Pending
    </Badge>
  );
}

interface DayModalState {
  mode: "start" | "close";
  date: string;
  existing: Row | null;
}

interface TransferModalState {
  mode: "create" | "edit";
  initialKind: TransferKind;
  initialChannel?: TransferChannel;
  transfer?: RegisterTransfer;
}

interface AccountModalState {
  mode: "create" | "edit";
  account?: AccountRegisterSummary;
}

interface DayOutItem {
  id: string;
  kind: string;
  title: string;
  method: string;
  amount: number;
  by: string;
  createdByName: string;
  createdByRole: string;
}

interface LedgerDisplayRow extends AccountLedgerEntry {
  account_id: string;
  account_name: string;
  account_code: string;
}

function computeRetainedForPriorSnapshot(
  prior: Row,
  days: ReconciliationRow[],
  transfers: RegisterTransfer[],
  accounts: AccountRegisterSummary[],
  user: User | null,
): { date: string; cash: number; bank: number; hadHandover: boolean } {
  const priorDate = String(prior.date);
  const reportDay = days.find((d) => d.date === priorDate);
  if (reportDay && reportDay.retained_cash != null && reportDay.retained_bank != null) {
    const moved = (reportDay.transfers_cash_out ?? 0) + (reportDay.transfers_bank_out ?? 0)
      + (reportDay.transfers_cash_in ?? 0) + (reportDay.transfers_bank_in ?? 0);
    return {
      date: priorDate,
      cash: reportDay.retained_cash,
      bank: reportDay.retained_bank,
      hadHandover: moved > 0,
    };
  }

  const expectedCash = round2(num(prior.opening_cash) + num(prior.cash_received) - num(prior.cash_paid));
  const expectedBank = round2(num(prior.opening_bank) + num(prior.bank_received) - num(prior.bank_paid));
  const baseCash = prior.actual_closing_cash != null ? num(prior.actual_closing_cash) : expectedCash;
  const baseBank = prior.actual_closing_bank != null ? num(prior.actual_closing_bank) : expectedBank;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  let txCashIn = 0;
  let txCashOut = 0;
  let txBankIn = 0;
  let txBankOut = 0;
  const owner = user?.role === "cashier" ? user.id : "office";

  for (const t of transfers) {
    if (t.voided || t.status !== "accepted" || t.date !== priorDate) continue;
    const amt = num(t.amount);
    if (amt <= 0) continue;
    const isCashChannel = (t.channel || "Cash") === "Cash";
    if (owner === "office") {
      const toOffice = (t.to_register_owner ?? "office") === "office";
      if (t.transfer_kind === "cashier_handover" && toOffice) {
        if (isCashChannel) txCashIn = round2(txCashIn + amt);
        else txBankIn = round2(txBankIn + amt);
      } else if (t.transfer_kind === "contra" || t.transfer_kind === "upper_handover") {
        const fromAcct = t.from_account_id ? accountById.get(t.from_account_id) : null;
        const toAcct = t.to_account_id ? accountById.get(t.to_account_id) : null;
        if (fromAcct) {
          if (fromAcct.account_type === "cash") txCashOut = round2(txCashOut + amt);
          else txBankOut = round2(txBankOut + amt);
        }
        if (toAcct) {
          if (toAcct.account_type === "cash") txCashIn = round2(txCashIn + amt);
          else txBankIn = round2(txBankIn + amt);
        }
      }
    } else {
      if (t.from_register_owner === owner) {
        if (isCashChannel) txCashOut = round2(txCashOut + amt);
        else txBankOut = round2(txBankOut + amt);
      }
      if (t.to_register_owner === owner) {
        if (isCashChannel) txCashIn = round2(txCashIn + amt);
        else txBankIn = round2(txBankIn + amt);
      }
    }
  }

  return {
    date: priorDate,
    cash: round2(baseCash + txCashIn - txCashOut),
    bank: round2(baseBank + txBankIn - txBankOut),
    hadHandover: (txCashIn + txCashOut + txBankIn + txBankOut) > 0,
  };
}

export function Reconciliation() {
  const { can, user } = useAuth();
  const allowed = can("reconciliation", "view");
  const canCreate = can("reconciliation", "create");
  const canEdit = can("reconciliation", "edit");
  const canVoid = can("reconciliation", "delete");
  const canCreateIncome = can("income", "create");
  const canViewIncome = can("income", "view");
  const canViewExpenses = can("expenses", "view");
  const canViewSalaries = can("salaries", "view");

  const isCashier = user?.role === "cashier";
  const isUpperRole = Boolean(
    user &&
    (user.role === "admin" || user.role === "accountant") &&
    !user.assigned_customers_only &&
    !user.limited_visibility,
  );

  const month = currentMonth();
  const [selectedDate, setSelectedDate] = useState(localToday);
  const [from, setFrom] = useState(() => monthStart(month));
  const [to, setTo] = useState(() => monthEnd(month));
  const [showVoided, setShowVoided] = useState(false);
  const [activeTab, setActiveTab] = useState<string>("daily");

  const [days, setDays] = useState<ReconciliationRow[]>([]);
  const [snapshots, setSnapshots] = useState<Row[]>([]);
  const [allSnapshots, setAllSnapshots] = useState<Row[]>([]);
  const [selectedDayReport, setSelectedDayReport] = useState<ReconciliationRow | null>(null);
  const [registerReport, setRegisterReport] = useState<AccountRegisterReport | null>(null);
  const [dayIncomeRows, setDayIncomeRows] = useState<Row[]>([]);
  const [dayOutRows, setDayOutRows] = useState<DayOutItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Dialogs
  const [modal, setModal] = useState<DayModalState | null>(null);
  const [cashInOpen, setCashInOpen] = useState(false);
  const [transferModal, setTransferModal] = useState<TransferModalState | null>(null);
  const [accountModal, setAccountModal] = useState<AccountModalState | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [voidTransferTarget, setVoidTransferTarget] = useState<RegisterTransfer | null>(null);
  const [voidAccountTarget, setVoidAccountTarget] = useState<AccountRegisterSummary | null>(null);

  // Tab 1 table filters
  const [inSearch, setInSearch] = useState("");
  const [inUserFilter, setInUserFilter] = useState("all");
  const [inRoleFilter, setInRoleFilter] = useState("all");

  const [outSearch, setOutSearch] = useState("");
  const [outUserFilter, setOutUserFilter] = useState("all");
  const [outRoleFilter, setOutRoleFilter] = useState("all");

  // Tab 2 ledger filters
  const [selectedAccountId, setSelectedAccountId] = useState<string>("all");
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerUserFilter, setLedgerUserFilter] = useState("all");
  const [ledgerRoleFilter, setLedgerRoleFilter] = useState("all");
  const [ledgerSourceFilter, setLedgerSourceFilter] = useState("all");

  // Tab 3 cashier summary & transfers filters
  const [cashierSearch, setCashierSearch] = useState("");
  const [cashierNameFilter, setCashierNameFilter] = useState("all");
  const [cashierStatusFilter, setCashierStatusFilter] = useState("all");

  const [txSearch, setTxSearch] = useState("");
  const [txUserFilter, setTxUserFilter] = useState("all");
  const [txRoleFilter, setTxRoleFilter] = useState("all");
  const [txKindFilter, setTxKindFilter] = useState("all");
  const [txStatusFilter, setTxStatusFilter] = useState("all");

  // Tab 4 history & snapshots filters
  const [histSearch, setHistSearch] = useState("");
  const [histUserFilter, setHistUserFilter] = useState("all");
  const [histRoleFilter, setHistRoleFilter] = useState("all");

  const [snapSearch, setSnapSearch] = useState("");
  const [snapUserFilter, setSnapUserFilter] = useState("all");
  const [snapRoleFilter, setSnapRoleFilter] = useState("all");

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      const [rangeRes, snapList, allSnapList, selRes, regRes, incList, expList, salList] = await Promise.all([
        api.reconciliation(from, to),
        api.list("daily_reconciliation", {
          from: from || undefined,
          to: to || undefined,
          include_voided: canVoid && showVoided,
        }),
        api.list("daily_reconciliation"),
        api.reconciliation(selectedDate, selectedDate),
        api.accountRegisters({ from, to, date: selectedDate }),
        canViewIncome ? api.list("income", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
        canViewExpenses ? api.list("expenses", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
        canViewSalaries ? api.list("salaries", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
      ]);

      setDays(rangeRes.rows);
      setSnapshots(snapList);
      setAllSnapshots(allSnapList);
      setSelectedDayReport(selRes.rows[0] ?? null);
      setRegisterReport(regRes);

      const personal = (r: Row) => user?.role !== "cashier" || r.created_by === user.id;
      setDayIncomeRows(incList.filter((r) => !r.voided && personal(r)));

      const outItems: DayOutItem[] = [];
      for (const e of expList) {
        if (e.voided || !personal(e)) continue;
        outItems.push({
          id: `exp-${e.id}`,
          kind: `Expense · ${String(e.category || "Other")}`,
          title: String(e.description || "—"),
          method: String(e.payment_method || "Cash"),
          amount: num(e.amount),
          by: String(e.approved_by || e.created_by_name || ""),
          createdByName: String(e.created_by_name || e.approved_by || ""),
          createdByRole: String(e.created_by_role || ""),
        });
      }
      for (const s of salList) {
        if (s.voided || !personal(s)) continue;
        outItems.push({
          id: `sal-${s.id}`,
          kind: `Salary · ${String(s.kind || "Monthly")}`,
          title: String(s.employee_name || "—"),
          method: String(s.payment_method || "Cash"),
          amount: num(s.amount_paid),
          by: String(s.paid_by || s.created_by_name || ""),
          createdByName: String(s.created_by_name || s.paid_by || ""),
          createdByRole: String(s.created_by_role || ""),
        });
      }
      setDayOutRows(outItems);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [user, allowed, from, to, canVoid, showVoided, selectedDate, canViewIncome, canViewExpenses, canViewSalaries]);

  useEffect(() => {
    void load();
  }, [load]);

  const isOfficeView = registerReport ? registerReport.role_view === "office" : !isCashier;

  useEffect(() => {
    if (!isOfficeView && activeTab === "registers") {
      setActiveTab("daily");
    }
  }, [isOfficeView, activeTab]);

  const accounts = useMemo(() => registerReport?.accounts ?? [], [registerReport]);
  const transfers = useMemo(() => registerReport?.transfers ?? [], [registerReport]);
  const upperUsers = useMemo(() => registerReport?.upper_users ?? [], [registerReport]);
  const pendingHandovers = useMemo(() => registerReport?.pending_handovers ?? [], [registerReport]);
  const actionablePendingCount = useMemo(
    () => pendingHandovers.filter((t) => !t.voided && t.status === "pending" && t.created_by !== user?.id).length,
    [pendingHandovers, user?.id],
  );
  const myPendingCount = useMemo(
    () => transfers.filter((t) => !t.voided && t.status === "pending" && t.created_by === user?.id).length,
    [transfers, user?.id],
  );

  // Reset selectedAccountId if account no longer exists
  useEffect(() => {
    if (selectedAccountId !== "all" && accounts.length > 0 && !accounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId("all");
    }
  }, [accounts, selectedAccountId]);

  const activeSnapshots = useMemo(
    () => [...allSnapshots].filter((r) => !r.voided).sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? ""))),
    [allSnapshots],
  );

  const snapshotByDate = useMemo(() => {
    const map = new Map<string, Row>();
    for (const s of activeSnapshots) {
      const d = String(s.date ?? "");
      if (d && !map.has(d)) map.set(d, s);
    }
    return map;
  }, [activeSnapshots]);

  const dayReportByDate = useMemo(() => {
    const map = new Map<string, ReconciliationRow>();
    for (const d of days) map.set(d.date, d);
    return map;
  }, [days]);

  const existingSnapshot = useMemo(
    () => activeSnapshots.find((r) => String(r.date) === selectedDate) ?? null,
    [activeSnapshots, selectedDate],
  );

  // Suggest Day Start opening balances from prior day's RETAINED closing balance so handed-over money does not stay in tomorrow's opening drawer.
  const previousClosing = useMemo(() => {
    const prior = activeSnapshots.find((r) => String(r.date ?? "") < selectedDate);
    if (!prior) return null;
    return computeRetainedForPriorSnapshot(prior, days, transfers, accounts, user);
  }, [activeSnapshots, selectedDate, days, transfers, accounts, user]);

  const regCashIn = selectedDayReport?.register_cash_received ?? 0;
  const regBankIn = selectedDayReport?.register_bank_received ?? 0;
  const regCashOut = selectedDayReport?.register_cash_paid ?? 0;
  const regBankOut = selectedDayReport?.register_bank_paid ?? 0;

  const displayOpeningCash = existingSnapshot
    ? num(existingSnapshot.opening_cash)
    : (previousClosing?.cash ?? 0);
  const displayOpeningBank = existingSnapshot
    ? num(existingSnapshot.opening_bank)
    : (previousClosing?.bank ?? 0);

  const registerSyncedWithSnapshot = !existingSnapshot || (
    Math.abs(num(existingSnapshot.cash_received) - regCashIn) < 0.01 &&
    Math.abs(num(existingSnapshot.cash_paid) - regCashOut) < 0.01 &&
    Math.abs(num(existingSnapshot.bank_received) - regBankIn) < 0.01 &&
    Math.abs(num(existingSnapshot.bank_paid) - regBankOut) < 0.01
  );

  const liveExpectedCash = round2(displayOpeningCash + regCashIn - regCashOut);
  const liveExpectedBank = round2(displayOpeningBank + regBankIn - regBankOut);

  const closingCashBase = existingSnapshot?.actual_closing_cash != null
    ? num(existingSnapshot.actual_closing_cash)
    : liveExpectedCash;
  const closingBankBase = existingSnapshot?.actual_closing_bank != null
    ? num(existingSnapshot.actual_closing_bank)
    : liveExpectedBank;

  const txCashIn = selectedDayReport?.transfers_cash_in ?? 0;
  const txCashOut = selectedDayReport?.transfers_cash_out ?? 0;
  const txBankIn = selectedDayReport?.transfers_bank_in ?? 0;
  const txBankOut = selectedDayReport?.transfers_bank_out ?? 0;
  const pendingCashHandovers = selectedDayReport?.pending_handovers_cash ?? 0;
  const pendingBankHandovers = selectedDayReport?.pending_handovers_bank ?? 0;
  const retainedCash = selectedDayReport?.retained_cash ?? round2(closingCashBase + txCashIn - txCashOut);
  const retainedBank = selectedDayReport?.retained_bank ?? round2(closingBankBase + txBankIn - txBankOut);

  const isCashClosed = Boolean(existingSnapshot && existingSnapshot.actual_closing_cash != null);
  const isBankClosed = Boolean(existingSnapshot && existingSnapshot.actual_closing_bank != null);
  const isClosed = isCashClosed || isBankClosed;
  const statusBadge = !existingSnapshot
    ? "Not Started"
    : isClosed
      ? "Day Closed"
      : "Day Started · Open";

  const canActOnSelected = existingSnapshot ? canEditRecord(user, existingSnapshot, canEdit) : canCreate;

  function openModal(mode: "start" | "close") {
    if (!canActOnSelected) return;
    setModal({ mode, date: selectedDate, existing: existingSnapshot });
  }

  async function quickSyncRegister() {
    if (!existingSnapshot || !canActOnSelected) return;
    try {
      await api.update("daily_reconciliation", existingSnapshot.id, {
        date: String(existingSnapshot.date),
        opening_cash: num(existingSnapshot.opening_cash),
        cash_received: regCashIn,
        cash_paid: regCashOut,
        actual_closing_cash: existingSnapshot.actual_closing_cash != null ? num(existingSnapshot.actual_closing_cash) : null,
        opening_bank: num(existingSnapshot.opening_bank),
        bank_received: regBankIn,
        bank_paid: regBankOut,
        actual_closing_bank: existingSnapshot.actual_closing_bank != null ? num(existingSnapshot.actual_closing_bank) : null,
        notes: String(existingSnapshot.notes ?? ""),
        version: num(existingSnapshot.version) || 1,
      });
      toast.success("Synced Day Start & Closing snapshot with live register totals");
      void load();
    } catch (err) {
      toast.error(messageFor(err));
    }
  }

  const rangeSummary = useMemo(() => {
    const totalCashIn = days.reduce((a, d) => a + d.register_cash_received, 0);
    const totalBankIn = days.reduce((a, d) => a + d.register_bank_received, 0);
    const totalPaidOut = days.reduce((a, d) => a + d.register_cash_paid + d.register_bank_paid, 0);
    const closedCount = days.filter((d) => d.actual_closing_cash != null || d.actual_closing_bank != null).length;
    return { totalCashIn, totalBankIn, totalPaidOut, closedCount };
  }, [days]);

  // ---------- Tab 1: Daily Cash In & Paid Out filters + sorting ----------
  const inUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of dayIncomeRows) {
      const name = String(r.created_by_name || r.received_by || "").trim();
      if (name) set.add(name);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [dayIncomeRows]);

  const inRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of dayIncomeRows) {
      const role = String(r.created_by_role || "").trim();
      if (role) set.add(role);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [dayIncomeRows]);

  const filteredDayIncome = useMemo(() => {
    const q = inSearch.trim().toLowerCase();
    return dayIncomeRows.filter((r) => {
      const uname = String(r.created_by_name || r.received_by || "").trim();
      const urole = String(r.created_by_role || "").trim();
      if (inUserFilter !== "all" && uname !== inUserFilter) return false;
      if (inRoleFilter !== "all" && urole !== inRoleFilter) return false;
      if (!q) return true;
      const text = [
        r.customer_name, r.income_type, r.payment_method, r.received_by,
        uname, urole, roleLabel(urole), r.receipt_ref, r.notes,
        num(r.service_amount) + num(r.other_amount),
      ].filter(Boolean).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [dayIncomeRows, inSearch, inUserFilter, inRoleFilter]);

  const inSort = useSort(filteredDayIncome, {
    customer_name: (r) => String(r.customer_name || r.notes || r.income_type || ""),
    payment_method: (r) => String(r.payment_method || ""),
    entered_by: (r) => String(r.created_by_name || r.received_by || ""),
    role: (r) => String(r.created_by_role || ""),
    amount: (r) => num(r.service_amount) + num(r.other_amount),
  });

  const outUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of dayOutRows) {
      const name = String(r.createdByName || r.by || "").trim();
      if (name) set.add(name);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [dayOutRows]);

  const outRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of dayOutRows) {
      const role = String(r.createdByRole || "").trim();
      if (role) set.add(role);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [dayOutRows]);

  const filteredDayOut = useMemo(() => {
    const q = outSearch.trim().toLowerCase();
    return dayOutRows.filter((r) => {
      const uname = String(r.createdByName || r.by || "").trim();
      const urole = String(r.createdByRole || "").trim();
      if (outUserFilter !== "all" && uname !== outUserFilter) return false;
      if (outRoleFilter !== "all" && urole !== outRoleFilter) return false;
      if (!q) return true;
      const text = [
        r.title, r.kind, r.method, r.by, uname, urole, roleLabel(urole), r.amount,
      ].filter(Boolean).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [dayOutRows, outSearch, outUserFilter, outRoleFilter]);

  const outSort = useSort(filteredDayOut, {
    title: (r) => r.title,
    method: (r) => r.method,
    entered_by: (r) => r.createdByName || r.by,
    role: (r) => r.createdByRole,
    amount: (r) => r.amount,
  });

  // ---------- Tab 2: Account Running Balance Ledger ----------
  const selectedAccount = useMemo(
    () => (selectedAccountId === "all" ? null : accounts.find((a) => a.id === selectedAccountId) ?? null),
    [accounts, selectedAccountId],
  );

  const rawLedgerRows = useMemo<LedgerDisplayRow[]>(() => {
    if (!isOfficeView) return [];
    const targetAccounts = selectedAccount ? [selectedAccount] : accounts;
    const rows: LedgerDisplayRow[] = [];

    for (const acct of targetAccounts) {
      const entries = acct.ledger ?? [];
      const openingBal = entries.length > 0
        ? round2(entries[0].running_balance - entries[0].inflow + entries[0].outflow)
        : round2(num(acct.balance ?? acct.opening_balance));
      if (openingBal !== 0 || selectedAccount) {
        rows.push({
          id: `opening:${acct.id}`,
          date: from || "",
          created_at: "",
          source: "opening",
          description: `Opening / Brought Forward — ${acct.name}`,
          reference: acct.code,
          channel: accountTypeLabel(acct.account_type),
          inflow: openingBal >= 0 ? openingBal : 0,
          outflow: openingBal < 0 ? Math.abs(openingBal) : 0,
          running_balance: openingBal,
          actor_name: "System",
          actor_role: "",
          account_id: acct.id,
          account_name: acct.name,
          account_code: acct.code,
        });
      }
      for (const entry of entries) {
        rows.push({
          ...entry,
          account_id: acct.id,
          account_name: acct.name,
          account_code: acct.code,
        });
      }
    }

    rows.sort((a, b) => {
      if (a.source === "opening" && b.source !== "opening") return -1;
      if (b.source === "opening" && a.source !== "opening") return 1;
      return String(a.date ?? "").localeCompare(String(b.date ?? ""))
        || String(a.created_at ?? "").localeCompare(String(b.created_at ?? ""))
        || String(a.id).localeCompare(String(b.id));
    });
    return rows;
  }, [isOfficeView, selectedAccount, accounts, from]);

  const ledgerUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rawLedgerRows) {
      const name = String(r.actor_name || "").trim();
      if (name) set.add(name);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rawLedgerRows]);

  const ledgerRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rawLedgerRows) {
      const role = String(r.actor_role || "").trim();
      if (role) set.add(role);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rawLedgerRows]);

  const filteredLedgerRows = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return rawLedgerRows.filter((r) => {
      const uname = String(r.actor_name || "").trim();
      const urole = String(r.actor_role || "").trim();
      if (ledgerUserFilter !== "all" && uname !== ledgerUserFilter) return false;
      if (ledgerRoleFilter !== "all" && urole !== ledgerRoleFilter) return false;
      if (ledgerSourceFilter !== "all" && r.source !== ledgerSourceFilter) return false;
      if (!q) return true;
      const text = [
        r.date, formatDate(r.date), r.account_name, r.account_code,
        ledgerSourceMeta(r.source).label, r.description, r.reference, r.channel,
        uname, urole, roleLabel(urole), r.inflow, r.outflow, r.running_balance,
      ].filter(Boolean).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [rawLedgerRows, ledgerSearch, ledgerUserFilter, ledgerRoleFilter, ledgerSourceFilter]);

  const ledgerSort = useSort(filteredLedgerRows, {
    date: (r) => r.date,
    account: (r) => r.account_name,
    source: (r) => ledgerSourceMeta(r.source).label,
    description: (r) => r.description,
    reference: (r) => r.reference,
    channel: (r) => r.channel,
    actor: (r) => r.actor_name ?? "",
    inflow: (r) => r.inflow,
    outflow: (r) => r.outflow,
    running_balance: (r) => r.running_balance,
  });

  const ledgerTotals = useMemo(() => {
    const nonOpening = filteredLedgerRows.filter((r) => r.source !== "opening");
    return {
      inflow: round2(nonOpening.reduce((a, r) => a + r.inflow, 0)),
      outflow: round2(nonOpening.reduce((a, r) => a + r.outflow, 0)),
    };
  }, [filteredLedgerRows]);

  // ---------- Tab 3: Cashier Registers Summary & Transfers Log ----------
  const cashierRegisters = useMemo(() => registerReport?.cashier_registers ?? [], [registerReport]);

  const filteredCashiers = useMemo(() => {
    const q = cashierSearch.trim().toLowerCase();
    return cashierRegisters.filter((c) => {
      if (cashierNameFilter !== "all" && c.cashier_name !== cashierNameFilter) return false;
      if (cashierStatusFilter === "pending" && (c.pending_handover_cash + c.pending_handover_bank) <= 0) return false;
      if (cashierStatusFilter === "retained" && (c.retained_cash + c.retained_bank) <= 0) return false;
      if (!q) return true;
      const text = [c.cashier_name, c.cashier_username, c.last_date, formatDate(c.last_date)].filter(Boolean).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [cashierRegisters, cashierSearch, cashierNameFilter, cashierStatusFilter]);

  const cashierSort = useSort(filteredCashiers, {
    cashier: (c) => c.cashier_name,
    last_date: (c) => c.last_date ?? "",
    opening: (c) => c.opening_cash + c.opening_bank,
    income: (c) => c.income_cash + c.income_bank,
    expenses: (c) => c.expenses_cash + c.expenses_bank,
    closing: (c) => (c.closing_cash == null && c.closing_bank == null) ? null : num(c.closing_cash) + num(c.closing_bank),
    handed_over: (c) => c.handed_over_cash + c.handed_over_bank,
    pending: (c) => c.pending_handover_cash + c.pending_handover_bank,
    retained: (c) => c.retained_cash + c.retained_bank,
  });

  const txUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const t of transfers) {
      const name = String(t.created_by_name || t.created_by_username || "").trim();
      if (name) set.add(name);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const txRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const t of transfers) {
      const role = String(t.created_by_role || "").trim();
      if (role) set.add(role);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [transfers]);

  const filteredTransfers = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return transfers.filter((t) => {
      const uname = String(t.created_by_name || t.created_by_username || "").trim();
      const urole = String(t.created_by_role || "").trim();
      if (txUserFilter !== "all" && uname !== txUserFilter) return false;
      if (txRoleFilter !== "all" && urole !== txRoleFilter) return false;
      if (txKindFilter !== "all" && t.transfer_kind !== txKindFilter) return false;
      if (txStatusFilter !== "all" && t.status !== txStatusFilter) return false;
      if (!q) return true;
      const text = [
        t.date, formatDate(t.date), transferKindLabel(t.transfer_kind), t.channel,
        t.from_account_name, t.from_account_code, t.to_account_name, t.to_account_code,
        t.to_user_name, uname, t.created_by_username, urole, roleLabel(urole),
        t.reviewed_by_name, t.status, t.review_note, t.reference, t.notes, t.amount,
      ].filter(Boolean).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [transfers, txSearch, txUserFilter, txRoleFilter, txKindFilter, txStatusFilter]);

  const txSort = useSort(filteredTransfers, {
    date: (t) => t.date,
    kind: (t) => transferKindLabel(t.transfer_kind),
    route: (t) => `${t.from_account_name || t.created_by_name || "Cashier"} -> ${t.to_account_name || ""}`,
    channel: (t) => t.channel,
    amount: (t) => num(t.amount),
    status: (t) => t.status,
    entered_by: (t) => String(t.created_by_name || t.created_by_username || ""),
    reviewed_by: (t) => String(t.reviewed_by_name || ""),
  });

  // ---------- Tab 4: History & Snapshots filters + sorting ----------
  const enrichedHistoryRows = useMemo(
    () =>
      [...days].reverse().map((d) => {
        const snap = snapshotByDate.get(d.date);
        return {
          ...d,
          actor_name: String(snap?.created_by_name || d.checked_by || ""),
          actor_role: String(snap?.created_by_role || ""),
        };
      }),
    [days, snapshotByDate],
  );

  const histUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const d of enrichedHistoryRows) {
      if (d.actor_name.trim()) set.add(d.actor_name.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [enrichedHistoryRows]);

  const histRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const d of enrichedHistoryRows) {
      if (d.actor_role.trim()) set.add(d.actor_role.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [enrichedHistoryRows]);

  const filteredHistoryRows = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    return enrichedHistoryRows.filter((d) => {
      if (histUserFilter !== "all" && d.actor_name.trim() !== histUserFilter) return false;
      if (histRoleFilter !== "all" && d.actor_role.trim() !== histRoleFilter) return false;
      if (!q) return true;
      const text = [
        d.date, formatDate(d.date), d.actor_name, d.checked_by, d.actor_role, roleLabel(d.actor_role),
        d.opening_cash, d.cash_received, d.cash_paid, d.actual_closing_cash, d.retained_cash,
      ].filter((v) => v != null && v !== "").join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [enrichedHistoryRows, histSearch, histUserFilter, histRoleFilter]);

  const historySort = useSort(filteredHistoryRows, {
    date: (d) => d.date,
    opening_cash: (d) => d.opening_cash,
    cash_received: (d) => d.cash_received,
    cash_paid: (d) => d.cash_paid,
    expected_cash: (d) => d.expected_cash,
    actual_closing_cash: (d) => d.actual_closing_cash,
    cash_difference: (d) => d.cash_difference,
    transfers_out: (d) => (d.transfers_cash_out ?? 0) + (d.transfers_bank_out ?? 0),
    retained_cash: (d) => d.retained_cash ?? d.actual_closing_cash ?? d.expected_cash,
    bank_received: (d) => d.bank_received,
    checked_by: (d) => d.actor_name || d.checked_by,
  });

  const snapUserOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshots) {
      const name = String(r.created_by_name || r.checked_by || "").trim();
      if (name) set.add(name);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [snapshots]);

  const snapRoleOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshots) {
      const role = String(r.created_by_role || "").trim();
      if (role) set.add(role);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [snapshots]);

  const filteredSnapshots = useMemo(() => {
    const q = snapSearch.trim().toLowerCase();
    return snapshots.filter((r) => {
      const uname = String(r.created_by_name || r.checked_by || "").trim();
      const urole = String(r.created_by_role || "").trim();
      if (snapUserFilter !== "all" && uname !== snapUserFilter) return false;
      if (snapRoleFilter !== "all" && urole !== snapRoleFilter) return false;
      if (!q) return true;
      const text = [
        r.date, formatDate(r.date), uname, r.checked_by, urole, roleLabel(urole),
        r.notes, r.opening_cash, r.cash_received, r.cash_paid, r.actual_closing_cash,
      ].filter((v) => v != null && v !== "").join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [snapshots, snapSearch, snapUserFilter, snapRoleFilter]);

  const snapSort = useSort(filteredSnapshots, {
    date: (r) => r.date,
    opening_cash: (r) => num(r.opening_cash),
    cash_received: (r) => num(r.cash_received),
    cash_paid: (r) => num(r.cash_paid),
    actual_closing_cash: (r) => r.actual_closing_cash == null ? null : num(r.actual_closing_cash),
    actual_closing_bank: (r) => r.actual_closing_bank == null ? null : num(r.actual_closing_bank),
    retained: (r) => {
      const d = dayReportByDate.get(String(r.date ?? ""));
      return d?.retained_cash ?? (r.actual_closing_cash != null ? num(r.actual_closing_cash) : null);
    },
    entered_by: (r) => String(r.created_by_name || r.checked_by || ""),
    notes: (r) => String(r.notes || ""),
  });

  function canEditTransferRow(t: RegisterTransfer): boolean {
    if (!user || t.voided || !canEdit) return false;
    if (user.role === "cashier") {
      return canEditRecord(user, t, canEdit);
    }
    if (t.transfer_kind === "cashier_handover") return false;
    return canEditRecord(user, t, canEdit);
  }

  function canVoidTransferRow(t: RegisterTransfer): boolean {
    if (!user || t.voided) return false;
    if (user.role === "cashier") {
      return canEdit && t.created_by === user.id && t.from_register_owner === user.id && t.status !== "accepted";
    }
    return canEditRecord(user, t, canVoid);
  }

  if (!allowed) return <Forbidden section="account registers & day closing" />;

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={isCashier ? "Day Start, Closing & Handovers" : "Account Registers & Day Closing"}
        description={
          isCashier
            ? "Your drawer only. Opening auto-carries your retained float after accepted handovers. Submit handovers to an Accountant or Admin for receipt."
            : "Office cash/bank registers, running balance ledgers, cashier handover approvals, contra transfers, and daily reconciliation."
        }
        badge={statusBadge}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canCreateIncome ? (
              <Button variant="outline" size="sm" onClick={() => setCashInOpen(true)}>
                <Plus /> Record Cash In
              </Button>
            ) : null}
            {isCashier && canCreate ? (
              <Button
                variant="outline"
                size="sm"
                className="border-amber-500/40 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
                onClick={() => setTransferModal({ mode: "create", initialKind: "cashier_handover", initialChannel: "Cash" })}
              >
                <HandCoins /> Hand Over to Upper Role
              </Button>
            ) : null}
            {isUpperRole && canCreate ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTransferModal({ mode: "create", initialKind: "contra", initialChannel: "Cash" })}
              >
                <ArrowRightLeft /> Contra / Handover
              </Button>
            ) : null}
            {canActOnSelected ? (
              <Button variant="outline" size="sm" onClick={() => openModal("start")}>
                <Sunrise /> {existingSnapshot ? "Edit Day Start" : "Start Day"}
              </Button>
            ) : null}
            {canActOnSelected ? (
              <Button size="sm" onClick={() => openModal("close")}>
                <Sunset /> {isClosed ? "Update Closing" : "Close Day"}
              </Button>
            ) : null}
          </div>
        }
      />

      {/* Shared Date Range Control */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <DateRangeFilter
          from={from}
          to={to}
          allowAll={false}
          onChange={(nextFrom, nextTo) => {
            setFrom(nextFrom);
            setTo(nextTo);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      {loading ? (
        <Loading label="Loading account registers, transfers & daily closing…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0">
          <TabsList className="flex h-auto! w-full max-w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="daily" className="gap-1.5">
              <Calendar className="size-3.5" />
              <span>Daily Control &amp; Closing</span>
            </TabsTrigger>
            {isOfficeView ? (
              <TabsTrigger value="registers" className="gap-1.5">
                <Landmark className="size-3.5" />
                <span>Account Registers &amp; Ledgers</span>
                <Badge variant="secondary" className="ml-0.5 h-5 px-1.5 text-[10px]">
                  {accounts.length}
                </Badge>
              </TabsTrigger>
            ) : null}
            <TabsTrigger value="transfers" className="gap-1.5">
              <ArrowRightLeft className="size-3.5" />
              <span>Handovers &amp; Transfers</span>
              {(isUpperRole ? actionablePendingCount : myPendingCount) > 0 ? (
                <Badge
                  variant="outline"
                  className="ml-0.5 h-5 border-amber-500/35 bg-amber-500/15 px-1.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                >
                  {isUpperRole ? actionablePendingCount : myPendingCount} pending
                </Badge>
              ) : (
                <Badge variant="secondary" className="ml-0.5 h-5 px-1.5 text-[10px]">
                  {transfers.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5">
              <ArrowDownUp className="size-3.5" />
              <span>History &amp; Snapshots</span>
              <Badge variant="secondary" className="ml-0.5 h-5 px-1.5 text-[10px]">
                {days.length}
              </Badge>
            </TabsTrigger>
          </TabsList>

          {/* ==================== TAB 1: DAILY CONTROL & CLOSING ==================== */}
          <TabsContent value="daily" className="mt-4 min-w-0 space-y-5">
            {/* Selected Date Control Sheet */}
            <Card className="min-w-0 gap-4 overflow-hidden py-5 shadow-xs">
              <CardHeader className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Calendar className="size-4 shrink-0 text-primary" />
                    <span className="truncate">Daily Control Sheet · {formatDate(selectedDate)}</span>
                  </CardTitle>
                  <CardDescription className="mt-1">
                    Step 1: Confirm Day Start (prior retained float) → Step 2: Review Cash In &amp; Payouts → Step 3: Count &amp; Close Day → Step 4: Hand Over excess funds.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    type="date"
                    aria-label="Working date"
                    value={selectedDate}
                    onChange={(e) => {
                      if (e.target.value) setSelectedDate(e.target.value);
                    }}
                    className="h-8 w-[10rem] text-sm"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => setSelectedDate(localToday())}
                  >
                    Today
                  </Button>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {!registerSyncedWithSnapshot && existingSnapshot ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div>
                        <p className="font-medium text-amber-800 dark:text-amber-300">
                          New receipts or payouts recorded since this day snapshot was saved
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Live register shows {amount(regCashIn)} Cash In / {amount(regBankIn)} Bank In and {amount(regCashOut + regBankOut)} Paid Out.
                        </p>
                      </div>
                    </div>
                    {canActOnSelected ? (
                      <Button variant="outline" size="sm" onClick={() => void quickSyncRegister()}>
                        <RefreshCw /> Sync Register Totals
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid gap-4 lg:grid-cols-3">
                  {/* Step 1: Day Start */}
                  <div className="flex flex-col justify-between rounded-xl border bg-muted/20 p-4">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                          <Sunrise className="size-3.5 text-amber-600 dark:text-amber-400" /> 1. Day Start
                        </span>
                        <Badge variant="outline" className="text-[11px]">
                          {existingSnapshot
                            ? "Saved"
                            : previousClosing
                              ? `${previousClosing.hadHandover ? "Retained" : "Carry-fwd"} ${formatDate(previousClosing.date)}`
                              : "Fresh Day"}
                        </Badge>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Opening Cash</span>
                          <span className="font-semibold tabular-nums">{amount(displayOpeningCash)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Opening Account / Bank</span>
                          <span className="font-semibold tabular-nums">{amount(displayOpeningBank)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                          <span className="font-medium">Total Day Start Funds</span>
                          <span className="font-semibold tabular-nums">
                            {amount(displayOpeningCash + displayOpeningBank)}
                          </span>
                        </div>
                      </div>
                      {!existingSnapshot && previousClosing?.hadHandover ? (
                        <p className="text-[11px] text-muted-foreground">
                          Auto-deducted accepted handovers from {formatDate(previousClosing.date)} so handed-over funds are not double-counted.
                        </p>
                      ) : null}
                    </div>
                    {canActOnSelected ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-4 w-full"
                        onClick={() => openModal("start")}
                      >
                        <Sunrise /> {existingSnapshot ? "Adjust Opening Balances" : "Confirm Day Start"}
                      </Button>
                    ) : null}
                  </div>

                  {/* Step 2: Daily Cash In & Out */}
                  <div className="flex flex-col justify-between rounded-xl border bg-muted/20 p-4">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                          <ArrowDownUp className="size-3.5 text-emerald-600 dark:text-emerald-400" /> 2. Daily Cash In &amp; Out
                        </span>
                        <Badge variant="outline" className="text-[11px]">
                          {dayIncomeRows.length} receipts
                        </Badge>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Cash In (Ledger &amp; Income)</span>
                          <span className="font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                            +{amount(regCashIn)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Account / Bank / Digital In</span>
                          <span className="font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                            +{amount(regBankIn)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Paid Out (Expenses &amp; Salaries)</span>
                          <span className="font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                            −{amount(regCashOut + regBankOut)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                          <span className="font-medium">Net Day Movement</span>
                          <span className="font-semibold tabular-nums">
                            {amount(regCashIn + regBankIn - regCashOut - regBankOut)}
                          </span>
                        </div>
                      </div>
                    </div>
                    {canCreateIncome ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-4 w-full"
                        onClick={() => setCashInOpen(true)}
                      >
                        <Plus /> Record Direct Cash In
                      </Button>
                    ) : null}
                  </div>

                  {/* Step 3: Day Closing */}
                  <div className="flex flex-col justify-between rounded-xl border bg-muted/20 p-4">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                          <CheckCircle2 className="size-3.5 text-primary" /> 3. Day Closing
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[11px]",
                            isClosed
                              ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                              : "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
                          )}
                        >
                          {isClosed ? "Closed" : "Pending Close"}
                        </Badge>
                      </div>
                      <div className="space-y-2 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Expected Cash Closing</span>
                          <span className="font-semibold tabular-nums">{amount(liveExpectedCash)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Actual Counted Cash</span>
                          <span className="font-semibold tabular-nums">
                            {existingSnapshot?.actual_closing_cash != null
                              ? amount(existingSnapshot.actual_closing_cash)
                              : <span className="text-muted-foreground">Not counted</span>}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Expected Account / Bank</span>
                          <span className="font-semibold tabular-nums">{amount(liveExpectedBank)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                          <span className="font-medium">Cash Variance</span>
                          <VariancePill
                            diff={
                              existingSnapshot?.actual_closing_cash != null
                                ? num(existingSnapshot.actual_closing_cash) -
                                  (num(existingSnapshot.opening_cash) + num(existingSnapshot.cash_received) - num(existingSnapshot.cash_paid))
                                : null
                            }
                          />
                        </div>
                      </div>
                    </div>
                    {canActOnSelected ? (
                      <Button
                        size="sm"
                        className="mt-4 w-full"
                        onClick={() => openModal("close")}
                      >
                        <Sunset /> {isClosed ? "Edit Day Closing Count" : "Count & Close Day"}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {/* Step 4: Cashier Handover & Retained Carry-Forward Float Card */}
                <div className="rounded-xl border border-primary/20 bg-primary/[0.03] p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <HandCoins className="size-4 text-primary" />
                        <h3 className="text-sm font-semibold">
                          {isCashier
                            ? `Cashier Handover & Retained Float · ${formatDate(selectedDate)}`
                            : `Transfers, Handovers & Retained Float · ${formatDate(selectedDate)}`}
                        </h3>
                        {(pendingCashHandovers + pendingBankHandovers) > 0 ? (
                          <Badge
                            variant="outline"
                            className="border-amber-500/35 bg-amber-500/15 text-[11px] font-medium text-amber-800 dark:text-amber-300"
                          >
                            <Clock className="mr-1 size-3" /> {money(pendingCashHandovers + pendingBankHandovers)} Pending Receipt
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {isCashier
                          ? "Handovers remain pending until accepted by an Accountant or Admin. Only your retained float carries into tomorrow's Day Start."
                          : "Accepted handovers and contra transfers adjust retained balances without affecting Profit & Loss."}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {isCashier && canCreate ? (
                        <Button
                          size="sm"
                          onClick={() => setTransferModal({ mode: "create", initialKind: "cashier_handover", initialChannel: "Cash" })}
                        >
                          <HandCoins /> Hand Over to Upper Role
                        </Button>
                      ) : null}
                      {isUpperRole && canCreate ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setTransferModal({ mode: "create", initialKind: "contra", initialChannel: "Cash" })}
                        >
                          <ArrowRightLeft /> Record Contra / Handover
                        </Button>
                      ) : null}
                      {isUpperRole && actionablePendingCount > 0 ? (
                        <Button
                          size="sm"
                          className="bg-amber-600 text-white hover:bg-amber-700"
                          onClick={() => setActiveTab("transfers")}
                        >
                          Review {actionablePendingCount} Pending
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    {/* Cash Drawer Float */}
                    <div className="rounded-lg border bg-background/80 p-3 text-sm">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
                          <Wallet className="size-3.5 text-emerald-600 dark:text-emerald-400" /> Cash Drawer Float
                        </span>
                        {isCashier && canCreate && retainedCash > 0 ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            className="h-6 px-2 text-xs text-primary"
                            onClick={() => setTransferModal({ mode: "create", initialKind: "cashier_handover", initialChannel: "Cash" })}
                          >
                            Hand Over Cash
                          </Button>
                        ) : null}
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Closing / Drawer Cash</span>
                          <span className="font-medium tabular-nums">{money(closingCashBase)}</span>
                        </div>
                        {!isCashier && txCashIn > 0 ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Accepted Transfers / Handovers In</span>
                            <span className="font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                              +{money(txCashIn)}
                            </span>
                          </div>
                        ) : null}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">
                            {isCashier ? "Accepted Handovers Given" : "Accepted Cash Transfers Out"}
                          </span>
                          <span className="font-medium text-sky-600 tabular-nums dark:text-sky-400">
                            −{money(txCashOut)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Pending Handovers (Cash)</span>
                          <span className={cn("font-medium tabular-nums", pendingCashHandovers > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
                            {money(pendingCashHandovers)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                          <span className="font-semibold">Retained Carry-Forward Float</span>
                          <span className="font-semibold text-primary tabular-nums">{money(retainedCash)}</span>
                        </div>
                      </div>
                    </div>

                    {/* Bank / Digital Float */}
                    <div className="rounded-lg border bg-background/80 p-3 text-sm">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase">
                          <Landmark className="size-3.5 text-sky-600 dark:text-sky-400" /> Bank / Digital Float
                        </span>
                        {isCashier && canCreate && retainedBank > 0 ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            className="h-6 px-2 text-xs text-primary"
                            onClick={() => setTransferModal({ mode: "create", initialKind: "cashier_handover", initialChannel: "Bank" })}
                          >
                            Hand Over Bank
                          </Button>
                        ) : null}
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Closing / Drawer Bank</span>
                          <span className="font-medium tabular-nums">{money(closingBankBase)}</span>
                        </div>
                        {!isCashier && txBankIn > 0 ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">Accepted Transfers / Handovers In</span>
                            <span className="font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                              +{money(txBankIn)}
                            </span>
                          </div>
                        ) : null}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">
                            {isCashier ? "Accepted Bank Handovers Given" : "Accepted Bank Transfers Out"}
                          </span>
                          <span className="font-medium text-sky-600 tabular-nums dark:text-sky-400">
                            −{money(txBankOut)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground">Pending Handovers (Bank)</span>
                          <span className={cn("font-medium tabular-nums", pendingBankHandovers > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
                            {money(pendingBankHandovers)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5">
                          <span className="font-semibold">Retained Carry-Forward Bank</span>
                          <span className="font-semibold text-primary tabular-nums">{money(retainedBank)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Period Summary KPIs */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                label="Range Cash In"
                value={amount(rangeSummary.totalCashIn)}
                icon={Wallet}
                tone="positive"
                hint={`${formatDate(from)} – ${formatDate(to)}`}
              />
              <KpiCard
                label="Range Account / Bank In"
                value={amount(rangeSummary.totalBankIn)}
                icon={Landmark}
                tone="info"
                hint="Bank Transfer & digital receipts"
              />
              <KpiCard
                label="Range Paid Out"
                value={amount(rangeSummary.totalPaidOut)}
                icon={ArrowLeftRight}
                tone="negative"
                hint="Expenses + Salaries combined"
              />
              <KpiCard
                label="Closed Days Logged"
                value={`${rangeSummary.closedCount} / ${days.length}`}
                icon={CheckCircle2}
                tone="default"
                hint="Days with counted closing"
              />
            </div>

            {/* Daily Cash In & Daily Paid Out Tables with Search, User/Role Filter & SortableHead */}
            <div className="grid gap-4 lg:grid-cols-2">
              {/* Daily Cash In */}
              <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">Daily Cash In ({formatDate(selectedDate)})</h3>
                    <p className="text-xs text-muted-foreground">Auto-synced from Customer Ledger &amp; direct Income entries</p>
                  </div>
                  <span className="text-sm font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                    {amount(filteredDayIncome.reduce((a, r) => a + num(r.service_amount) + num(r.other_amount), 0))}
                  </span>
                </div>
                <FilterBar
                  search={inSearch}
                  onSearch={setInSearch}
                  searchPlaceholder="Search customer, type, ref…"
                  searchLabel="Search daily cash in"
                  userFilter={inUserFilter}
                  onUserFilter={setInUserFilter}
                  userOptions={inUserOptions}
                  roleFilter={inRoleFilter}
                  onRoleFilter={setInRoleFilter}
                  roleOptions={inRoleOptions}
                  onReset={() => {
                    setInSearch("");
                    setInUserFilter("all");
                    setInRoleFilter("all");
                  }}
                />
                {inSort.rows.length === 0 ? (
                  <EmptyState
                    title={dayIncomeRows.length === 0 ? "No cash or bank received on this date" : "No receipts match filters"}
                    description={
                      dayIncomeRows.length === 0
                        ? "Customer payments recorded in Customer Ledger auto-appear here immediately."
                        : "Try clearing the search, user, or role filter."
                    }
                  />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Customer / Source" sortKey="customer_name" sort={inSort.sort} onSort={inSort.onSort} />
                        <SortableHead label="Method" sortKey="payment_method" sort={inSort.sort} onSort={inSort.onSort} />
                        <SortableHead label="Entered By" sortKey="entered_by" sort={inSort.sort} onSort={inSort.onSort} className="hidden sm:table-cell" />
                        <SortableHead label="Role" sortKey="role" sort={inSort.sort} onSort={inSort.onSort} className="hidden md:table-cell" />
                        <SortableHead label="Amount" sortKey="amount" sort={inSort.sort} onSort={inSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {inSort.rows.map((row) => {
                        const rowTotal = num(row.service_amount) + num(row.other_amount);
                        const enteredBy = String(row.created_by_name || row.received_by || "—");
                        const enteredRole = String(row.created_by_role || "");
                        return (
                          <TableRow key={row.id}>
                            <TableCell className="max-w-[180px] whitespace-normal">
                              <p className="truncate font-medium">{String(row.customer_name || row.notes || row.income_type || "Receipt")}</p>
                              <p className="text-xs text-muted-foreground">{String(row.income_type ?? "Collection")}</p>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="font-normal">
                                {String(row.payment_method ?? "Cash")}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                              {enteredBy}
                            </TableCell>
                            <TableCell className="hidden md:table-cell">
                              {enteredRole ? <RoleBadge role={enteredRole} label={roleLabel(enteredRole)} /> : <span className="text-xs text-muted-foreground">—</span>}
                            </TableCell>
                            <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                              +{amount(rowTotal)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </Card>

              {/* Daily Paid Out */}
              <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">Daily Paid Out ({formatDate(selectedDate)})</h3>
                    <p className="text-xs text-muted-foreground">Expenses and Salary disbursements for the selected day</p>
                  </div>
                  <span className="text-sm font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                    {amount(filteredDayOut.reduce((a, r) => a + r.amount, 0))}
                  </span>
                </div>
                <FilterBar
                  search={outSearch}
                  onSearch={setOutSearch}
                  searchPlaceholder="Search expense, staff, method…"
                  searchLabel="Search daily payouts"
                  userFilter={outUserFilter}
                  onUserFilter={setOutUserFilter}
                  userOptions={outUserOptions}
                  roleFilter={outRoleFilter}
                  onRoleFilter={setOutRoleFilter}
                  roleOptions={outRoleOptions}
                  onReset={() => {
                    setOutSearch("");
                    setOutUserFilter("all");
                    setOutRoleFilter("all");
                  }}
                />
                {outSort.rows.length === 0 ? (
                  <EmptyState
                    title={dayOutRows.length === 0 ? "No payouts recorded on this date" : "No payouts match filters"}
                    description={
                      dayOutRows.length === 0
                        ? "Expenses and Salary payments dated on this day appear here automatically."
                        : "Try clearing the search, user, or role filter."
                    }
                  />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Description / Staff" sortKey="title" sort={outSort.sort} onSort={outSort.onSort} />
                        <SortableHead label="Method" sortKey="method" sort={outSort.sort} onSort={outSort.onSort} />
                        <SortableHead label="Entered By" sortKey="entered_by" sort={outSort.sort} onSort={outSort.onSort} className="hidden sm:table-cell" />
                        <SortableHead label="Role" sortKey="role" sort={outSort.sort} onSort={outSort.onSort} className="hidden md:table-cell" />
                        <SortableHead label="Amount" sortKey="amount" sort={outSort.sort} onSort={outSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {outSort.rows.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="max-w-[180px] whitespace-normal">
                            <p className="truncate font-medium">{item.title}</p>
                            <p className="text-xs text-muted-foreground">{item.kind}</p>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-normal">{item.method}</Badge>
                          </TableCell>
                          <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                            {item.createdByName || item.by || "—"}
                          </TableCell>
                          <TableCell className="hidden md:table-cell">
                            {item.createdByRole ? (
                              <RoleBadge role={item.createdByRole} label={roleLabel(item.createdByRole)} />
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                            −{amount(item.amount)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Card>
            </div>
          </TabsContent>

          {/* ==================== TAB 2: ACCOUNT REGISTERS & LEDGERS ==================== */}
          {isOfficeView ? (
            <TabsContent value="registers" className="mt-4 min-w-0 space-y-5">
              {/* Top Accounting Summary KPI Cards */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                <KpiCard
                  label="Office Cash Safe"
                  value={money(registerReport?.totals?.cash_balance ?? 0)}
                  icon={Wallet}
                  tone="positive"
                  hint="Cash accounts balance"
                />
                <KpiCard
                  label="Bank Accounts"
                  value={money(registerReport?.totals?.bank_balance ?? 0)}
                  icon={Landmark}
                  tone="info"
                  hint="Bank registers balance"
                />
                <KpiCard
                  label="Wallets / Digital"
                  value={money(registerReport?.totals?.wallet_balance ?? 0)}
                  icon={Smartphone}
                  tone="default"
                  hint="Digital wallets balance"
                />
                <KpiCard
                  label="Total Office Funds"
                  value={money(registerReport?.totals?.total_balance ?? 0)}
                  icon={Scale}
                  tone="positive"
                  hint={`As of ${formatDate(to)}`}
                />
                <KpiCard
                  label="Pending Handovers"
                  value={money(registerReport?.totals?.pending_handovers_total ?? 0)}
                  icon={Clock}
                  tone={(registerReport?.totals?.pending_handovers_total ?? 0) > 0 ? "warning" : "default"}
                  hint={`${actionablePendingCount} waiting acceptance`}
                />
              </div>

              {/* Accounting Rule Notice + Management Actions */}
              <div className="flex flex-col gap-3 rounded-xl border border-sky-500/25 bg-sky-500/[0.06] px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5">
                  <Info className="mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-400" />
                  <p className="text-xs leading-relaxed text-foreground sm:text-sm">
                    <span className="font-semibold">Accounting Rule:</span> Contra transfers &amp; handovers move custody between accounts with{" "}
                    <span className="font-semibold">zero P&amp;L impact</span>. Cashier drawer receipts post into office accounts only once their handover is accepted.
                  </p>
                </div>
                {isUpperRole && canCreate ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setAccountModal({ mode: "create" })}
                    >
                      <Plus /> Add Account
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => setTransferModal({ mode: "create", initialKind: "contra", initialChannel: "Cash" })}
                    >
                      <ArrowRightLeft /> Contra Transfer
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Accounts Cards Grid */}
              {accounts.length === 0 ? (
                <Card className="shadow-xs">
                  <EmptyState
                    title="No office accounts configured"
                    description="Create a Cash Safe, Bank Account, or Digital Wallet to start tracking running balances."
                    action={
                      isUpperRole && canCreate ? (
                        <Button size="sm" onClick={() => setAccountModal({ mode: "create" })}>
                          <Plus /> Add Account
                        </Button>
                      ) : undefined
                    }
                  />
                </Card>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {accounts.map((acct) => {
                    const isSelected = selectedAccountId === acct.id;
                    const Icon = acct.account_type === "cash" ? Wallet : acct.account_type === "bank" ? Landmark : Smartphone;
                    return (
                      <Card
                        key={acct.id}
                        className={cn(
                          "gap-3 py-4 shadow-xs transition-all",
                          isSelected ? "border-primary ring-2 ring-primary/20" : "hover:border-primary/40",
                          !acct.is_active && "opacity-70",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2 px-4">
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left"
                            onClick={() => setSelectedAccountId(isSelected ? "all" : acct.id)}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                                <Icon className="size-4" />
                              </span>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold">{acct.name}</p>
                                <p className="text-[11px] text-muted-foreground">{acct.code}</p>
                              </div>
                            </div>
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            <StatusBadge value={acct.is_active ? "Active" : "Inactive"} />
                            {isUpperRole && canEdit ? (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Edit account ${acct.name}`}
                                onClick={() => setAccountModal({ mode: "edit", account: acct })}
                              >
                                <Pencil className="size-3.5" />
                              </Button>
                            ) : null}
                            {user?.role === "admin" && canVoid ? (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Void account ${acct.name}`}
                                className="text-destructive hover:text-destructive"
                                onClick={() => setVoidAccountTarget(acct)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        <div className="space-y-2 px-4">
                          <div className="flex items-baseline justify-between gap-2">
                            <Badge variant="outline" className="text-[11px] font-normal">
                              {accountTypeLabel(acct.account_type)}
                            </Badge>
                            <span className="text-lg font-bold tracking-tight tabular-nums">
                              {money(acct.balance ?? 0)}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/25 px-2.5 py-2 text-xs">
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase">Opening</p>
                              <p className="font-medium tabular-nums">{amount(acct.opening_balance ?? 0)}</p>
                            </div>
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase">Total In</p>
                              <p className="font-medium text-emerald-600 tabular-nums dark:text-emerald-400">
                                +{amount(acct.total_in ?? 0)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase">Total Out</p>
                              <p className="font-medium text-rose-600 tabular-nums dark:text-rose-400">
                                −{amount(acct.total_out ?? 0)}
                              </p>
                            </div>
                          </div>
                          {(acct.pending_in ?? 0) > 0 ? (
                            <div className="flex items-center justify-between text-xs text-amber-700 dark:text-amber-400">
                              <span className="inline-flex items-center gap-1">
                                <Clock className="size-3" /> Pending incoming handovers
                              </span>
                              <span className="font-semibold tabular-nums">+{money(acct.pending_in)}</span>
                            </div>
                          ) : null}
                          <div className="flex items-center justify-between pt-0.5 text-xs">
                            <span className="truncate text-muted-foreground">{acct.notes || "Click to filter ledger"}</span>
                            <button
                              type="button"
                              className="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
                              onClick={() => setSelectedAccountId(isSelected ? "all" : acct.id)}
                            >
                              {isSelected ? "Showing Ledger" : "View Ledger"}
                            </button>
                          </div>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}

              {/* Account Running Balance Ledger Table */}
              <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex flex-col gap-3 border-b bg-muted/25 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">
                      Account Running Balance Ledger
                      {selectedAccount ? ` · ${selectedAccount.name}` : " · All Office Accounts"}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Chronological inflows, outflows, and transfers for {formatDate(from)} – {formatDate(to)}.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={selectedAccountId} onValueChange={setSelectedAccountId}>
                      <SelectTrigger className="h-8 w-full text-xs sm:w-56" aria-label="Select office account">
                        <SelectValue placeholder="All Office Accounts" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Office Accounts ({accounts.length})</SelectItem>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name} ({a.code})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Ledger Filter Bar */}
                <FilterBar
                  search={ledgerSearch}
                  onSearch={setLedgerSearch}
                  searchPlaceholder="Search description, ref, channel, user…"
                  searchLabel="Search account ledger"
                  userFilter={ledgerUserFilter}
                  onUserFilter={setLedgerUserFilter}
                  userOptions={ledgerUserOptions}
                  roleFilter={ledgerRoleFilter}
                  onRoleFilter={setLedgerRoleFilter}
                  roleOptions={ledgerRoleOptions}
                  extra={
                    <Select value={ledgerSourceFilter} onValueChange={setLedgerSourceFilter}>
                      <SelectTrigger className="h-8 w-full text-xs sm:w-36" aria-label="Filter ledger by source">
                        <SelectValue placeholder="All sources" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All sources</SelectItem>
                        <SelectItem value="opening">Opening</SelectItem>
                        <SelectItem value="income">Income</SelectItem>
                        <SelectItem value="expense">Expense</SelectItem>
                        <SelectItem value="salary">Salary</SelectItem>
                        <SelectItem value="transfer_in">Transfer In</SelectItem>
                        <SelectItem value="transfer_out">Transfer Out</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                  hasExtraFilter={ledgerSourceFilter !== "all"}
                  onReset={() => {
                    setLedgerSearch("");
                    setLedgerUserFilter("all");
                    setLedgerRoleFilter("all");
                    setLedgerSourceFilter("all");
                  }}
                />

                {ledgerSort.rows.length === 0 ? (
                  <EmptyState
                    title="No ledger entries in this period"
                    description="Direct office receipts, expenses, salaries, accepted handovers, and contra transfers appear here chronologically."
                  />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Date" sortKey="date" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        {!selectedAccount ? (
                          <SortableHead label="Account" sortKey="account" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        ) : null}
                        <SortableHead label="Source" sortKey="source" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <SortableHead label="Description" sortKey="description" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <SortableHead label="Reference" sortKey="reference" sort={ledgerSort.sort} onSort={ledgerSort.onSort} className="hidden lg:table-cell" />
                        <SortableHead label="Channel" sortKey="channel" sort={ledgerSort.sort} onSort={ledgerSort.onSort} className="hidden md:table-cell" />
                        <SortableHead label="Entered By / Role" sortKey="actor" sort={ledgerSort.sort} onSort={ledgerSort.onSort} className="hidden md:table-cell" />
                        <SortableHead label="Debit / In (+)" sortKey="inflow" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                        <SortableHead label="Credit / Out (-)" sortKey="outflow" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                        <SortableHead label={selectedAccount ? "Running Balance" : "Account Balance"} sortKey="running_balance" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledgerSort.rows.map((entry) => {
                        const src = ledgerSourceMeta(entry.source);
                        return (
                          <TableRow key={entry.id} className={cn(entry.source === "opening" && "bg-muted/20")}>
                            <TableCell className="font-medium whitespace-nowrap">
                              {entry.date ? formatDate(entry.date) : "—"}
                            </TableCell>
                            {!selectedAccount ? (
                              <TableCell className="whitespace-nowrap">
                                <div className="font-medium">{entry.account_name}</div>
                                <div className="text-[11px] text-muted-foreground">{entry.account_code}</div>
                              </TableCell>
                            ) : null}
                            <TableCell>
                              <Badge variant="outline" className={cn("font-medium", src.className)}>
                                {src.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="max-w-[240px] whitespace-normal">
                              <span className="font-medium">{entry.description}</span>
                            </TableCell>
                            <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                              {entry.reference || "—"}
                            </TableCell>
                            <TableCell className="hidden md:table-cell">
                              <Badge variant="outline" className="font-normal">{entry.channel || "—"}</Badge>
                            </TableCell>
                            <TableCell className="hidden md:table-cell">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                <span>{entry.actor_name || "—"}</span>
                                {entry.actor_role ? (
                                  <RoleBadge role={entry.actor_role} label={roleLabel(entry.actor_role)} />
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                              {entry.inflow > 0 ? `+${amount(entry.inflow)}` : "—"}
                            </TableCell>
                            <TableCell className="text-right font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                              {entry.outflow > 0 ? `−${amount(entry.outflow)}` : "—"}
                            </TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">
                              {amount(entry.running_balance)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                    <TableFooter>
                      <TableRow>
                        <TableCell colSpan={selectedAccount ? 3 : 4} className="font-medium">
                          Filtered Period Movement ({filteredLedgerRows.filter((r) => r.source !== "opening").length} entries)
                        </TableCell>
                        <TableCell className="hidden lg:table-cell" />
                        <TableCell className="hidden md:table-cell" />
                        <TableCell className="hidden md:table-cell" />
                        <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                          +{amount(ledgerTotals.inflow)}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                          −{amount(ledgerTotals.outflow)}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {selectedAccount
                            ? money(selectedAccount.balance ?? 0)
                            : money(round2(ledgerTotals.inflow - ledgerTotals.outflow))}
                        </TableCell>
                      </TableRow>
                    </TableFooter>
                  </Table>
                )}
              </Card>
            </TabsContent>
          ) : null}

          {/* ==================== TAB 3: HANDOVERS & TRANSFERS ==================== */}
          <TabsContent value="transfers" className="mt-4 min-w-0 space-y-5">
            {/* Upper-Role Handover Approval Queue */}
            {isUpperRole ? (
              <HandoverApprovals
                handovers={pendingHandovers}
                onChange={() => void load()}
              />
            ) : null}

            {/* Quick Action Strip */}
            <div className="flex flex-col gap-3 rounded-xl border bg-muted/20 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold">
                  {isCashier ? "Your Handover Submissions" : "Custody Transfers & Cashier Handovers"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {isCashier
                    ? "Pending or rejected handovers can be edited or voided before acceptance. Accepted handovers are locked and posted to the office account."
                    : "Contra transfers move funds between office accounts immediately. Upper handovers targeting another Admin/Accountant require their acceptance."}
                </p>
              </div>
              {canCreate ? (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {isCashier ? (
                    <Button
                      size="sm"
                      onClick={() => setTransferModal({ mode: "create", initialKind: "cashier_handover", initialChannel: "Cash" })}
                    >
                      <HandCoins /> Hand Over to Upper Role
                    </Button>
                  ) : isUpperRole ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setTransferModal({ mode: "create", initialKind: "upper_handover", initialChannel: "Cash" })}
                      >
                        <HandCoins /> Upper Handover
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => setTransferModal({ mode: "create", initialKind: "contra", initialChannel: "Cash" })}
                      >
                        <ArrowRightLeft /> Contra Transfer
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Cashier Registers & Handover Summary (Admin / Accountant / Office View) */}
            {isOfficeView && cashierRegisters.length > 0 ? (
              <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                      <Users className="size-4 text-primary" />
                      Cashier Registers &amp; Handover Summary ({formatDate(selectedDate)})
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Per-cashier drawer totals, handed-over amounts, pending receipts, and retained carry-forward float.
                    </p>
                  </div>
                </div>
                <FilterBar
                  search={cashierSearch}
                  onSearch={setCashierSearch}
                  searchPlaceholder="Search cashier name or username…"
                  searchLabel="Search cashier registers"
                  userFilter={cashierNameFilter}
                  onUserFilter={setCashierNameFilter}
                  userOptions={cashierRegisters.map((c) => c.cashier_name)}
                  roleFilter="all"
                  onRoleFilter={() => {}}
                  roleOptions={[]}
                  extra={
                    <Select value={cashierStatusFilter} onValueChange={setCashierStatusFilter}>
                      <SelectTrigger className="h-8 w-full text-xs sm:w-40" aria-label="Filter cashier register state">
                        <SelectValue placeholder="All cashiers" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All cashiers</SelectItem>
                        <SelectItem value="pending">Has pending handover</SelectItem>
                        <SelectItem value="retained">Has retained float</SelectItem>
                      </SelectContent>
                    </Select>
                  }
                  hasExtraFilter={cashierStatusFilter !== "all"}
                  onReset={() => {
                    setCashierSearch("");
                    setCashierNameFilter("all");
                    setCashierStatusFilter("all");
                  }}
                />
                {cashierSort.rows.length === 0 ? (
                  <EmptyState title="No cashiers match current filters" description="Reset filters to view all cashier registers." />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Cashier" sortKey="cashier" sort={cashierSort.sort} onSort={cashierSort.onSort} />
                        <SortableHead label="Last Date" sortKey="last_date" sort={cashierSort.sort} onSort={cashierSort.onSort} />
                        <SortableHead label="Opening" sortKey="opening" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Income" sortKey="income" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Expenses" sortKey="expenses" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Closing" sortKey="closing" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Handed Over" sortKey="handed_over" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Pending" sortKey="pending" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                        <SortableHead label="Retained Float" sortKey="retained" sort={cashierSort.sort} onSort={cashierSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cashierSort.rows.map((c) => {
                        const openingTotal = c.opening_cash + c.opening_bank;
                        const incomeTotal = c.income_cash + c.income_bank;
                        const expenseTotal = c.expenses_cash + c.expenses_bank;
                        const hasClosing = c.closing_cash != null || c.closing_bank != null;
                        const closingTotal = num(c.closing_cash) + num(c.closing_bank);
                        const handedTotal = c.handed_over_cash + c.handed_over_bank;
                        const pendingTotal = c.pending_handover_cash + c.pending_handover_bank;
                        const retainedTotal = c.retained_cash + c.retained_bank;
                        return (
                          <TableRow key={c.cashier_id}>
                            <TableCell>
                              <div className="font-medium">{c.cashier_name}</div>
                              {c.cashier_username ? (
                                <div className="text-[11px] text-muted-foreground">@{c.cashier_username}</div>
                              ) : null}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                              {c.last_date ? formatDate(c.last_date) : "—"}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              <div>{amount(openingTotal)}</div>
                              {c.opening_bank > 0 ? (
                                <div className="text-[10px] text-muted-foreground">C {amount(c.opening_cash)} · B {amount(c.opening_bank)}</div>
                              ) : null}
                            </TableCell>
                            <TableCell className="text-right text-emerald-600 tabular-nums dark:text-emerald-400">
                              +{amount(incomeTotal)}
                            </TableCell>
                            <TableCell className="text-right text-rose-600 tabular-nums dark:text-rose-400">
                              −{amount(expenseTotal)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {hasClosing ? amount(closingTotal) : <span className="text-xs text-muted-foreground">Open</span>}
                            </TableCell>
                            <TableCell className="text-right font-medium text-sky-600 tabular-nums dark:text-sky-400">
                              <div>{amount(handedTotal)}</div>
                              {(c.total_handed_over_cash + c.total_handed_over_bank) > handedTotal ? (
                                <div className="text-[10px] text-muted-foreground">
                                  All: {amount(c.total_handed_over_cash + c.total_handed_over_bank)}
                                </div>
                              ) : null}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {pendingTotal > 0 ? (
                                <span className="font-semibold text-amber-600 dark:text-amber-400">{amount(pendingTotal)}</span>
                              ) : (
                                <span className="text-muted-foreground">0</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right font-semibold text-primary tabular-nums">
                              <div>{amount(retainedTotal)}</div>
                              {c.retained_bank !== 0 ? (
                                <div className="text-[10px] font-normal text-muted-foreground">
                                  C {amount(c.retained_cash)} · B {amount(c.retained_bank)}
                                </div>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                    <TableFooter>
                      <TableRow>
                        <TableCell colSpan={2} className="font-medium">
                          Total ({cashierSort.rows.length} cashiers)
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {amount(cashierSort.rows.reduce((a, c) => a + c.opening_cash + c.opening_bank, 0))}
                        </TableCell>
                        <TableCell className="text-right text-emerald-600 tabular-nums dark:text-emerald-400">
                          +{amount(cashierSort.rows.reduce((a, c) => a + c.income_cash + c.income_bank, 0))}
                        </TableCell>
                        <TableCell className="text-right text-rose-600 tabular-nums dark:text-rose-400">
                          −{amount(cashierSort.rows.reduce((a, c) => a + c.expenses_cash + c.expenses_bank, 0))}
                        </TableCell>
                        <TableCell />
                        <TableCell className="text-right font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                          {amount(cashierSort.rows.reduce((a, c) => a + c.handed_over_cash + c.handed_over_bank, 0))}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                          {amount(cashierSort.rows.reduce((a, c) => a + c.pending_handover_cash + c.pending_handover_bank, 0))}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-primary tabular-nums">
                          {amount(cashierSort.rows.reduce((a, c) => a + c.retained_cash + c.retained_bank, 0))}
                        </TableCell>
                      </TableRow>
                    </TableFooter>
                  </Table>
                )}
              </Card>
            ) : null}

            {/* Full Transfers & Handovers Log */}
            <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">Transfers &amp; Handovers Log ({filteredTransfers.length})</h3>
                  <p className="text-xs text-muted-foreground">
                    Complete custody log across cashier handovers, office contra transfers, and upper-role handovers.
                  </p>
                </div>
                <span className="text-sm font-semibold tabular-nums">
                  {money(filteredTransfers.reduce((a, t) => a + num(t.amount), 0))}
                </span>
              </div>

              <FilterBar
                search={txSearch}
                onSearch={setTxSearch}
                searchPlaceholder="Search account, sender, recipient, ref, notes…"
                searchLabel="Search transfers log"
                userFilter={txUserFilter}
                onUserFilter={setTxUserFilter}
                userOptions={txUserOptions}
                roleFilter={txRoleFilter}
                onRoleFilter={setTxRoleFilter}
                roleOptions={txRoleOptions}
                extra={
                  <>
                    <Select value={txKindFilter} onValueChange={setTxKindFilter}>
                      <SelectTrigger className="h-8 w-full text-xs sm:w-40" aria-label="Filter transfers by kind">
                        <SelectValue placeholder="All kinds" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All kinds</SelectItem>
                        <SelectItem value="cashier_handover">Cashier Handover</SelectItem>
                        <SelectItem value="contra">Contra Transfer</SelectItem>
                        <SelectItem value="upper_handover">Upper Handover</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={txStatusFilter} onValueChange={setTxStatusFilter}>
                      <SelectTrigger className="h-8 w-full text-xs sm:w-32" aria-label="Filter transfers by status">
                        <SelectValue placeholder="All statuses" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value="pending">Pending</SelectItem>
                        <SelectItem value="accepted">Accepted</SelectItem>
                        <SelectItem value="rejected">Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                  </>
                }
                hasExtraFilter={txKindFilter !== "all" || txStatusFilter !== "all"}
                onReset={() => {
                  setTxSearch("");
                  setTxUserFilter("all");
                  setTxRoleFilter("all");
                  setTxKindFilter("all");
                  setTxStatusFilter("all");
                }}
              />

              {txSort.rows.length === 0 ? (
                <EmptyState
                  title={transfers.length === 0 ? "No handovers or transfers recorded yet" : "No transfers match filters"}
                  description={
                    transfers.length === 0
                      ? isCashier
                        ? "Submit a handover when passing drawer cash or bank receipts to an Accountant or Admin."
                        : "Cashier handovers and office contra transfers will appear here."
                      : "Try resetting one or more filters above."
                  }
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Date" sortKey="date" sort={txSort.sort} onSort={txSort.onSort} />
                      <SortableHead label="Kind" sortKey="kind" sort={txSort.sort} onSort={txSort.onSort} />
                      <SortableHead label="From → To Account" sortKey="route" sort={txSort.sort} onSort={txSort.onSort} />
                      <SortableHead label="Channel" sortKey="channel" sort={txSort.sort} onSort={txSort.onSort} />
                      <SortableHead label="Amount" sortKey="amount" sort={txSort.sort} onSort={txSort.onSort} align="right" />
                      <SortableHead label="Status" sortKey="status" sort={txSort.sort} onSort={txSort.onSort} />
                      <SortableHead label="Entered By / Role" sortKey="entered_by" sort={txSort.sort} onSort={txSort.onSort} className="hidden md:table-cell" />
                      <SortableHead label="Reviewed By" sortKey="reviewed_by" sort={txSort.sort} onSort={txSort.onSort} className="hidden lg:table-cell" />
                      <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {txSort.rows.map((t) => {
                      const canEditThis = canEditTransferRow(t);
                      const canVoidThis = canVoidTransferRow(t);
                      const fromLabel = t.from_account_name
                        ? t.from_account_name
                        : `${t.created_by_name || "Cashier"} Drawer`;
                      return (
                        <TableRow key={t.id}>
                          <TableCell className="font-medium whitespace-nowrap">
                            <div>{formatDate(t.date)}</div>
                            {t.reference ? (
                              <div className="max-w-[120px] truncate text-[11px] text-muted-foreground">{t.reference}</div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-normal">
                              {transferKindLabel(t.transfer_kind)}
                            </Badge>
                          </TableCell>
                          <TableCell className="max-w-[260px] whitespace-normal">
                            <div className="flex flex-wrap items-center gap-1 text-xs sm:text-sm">
                              <span className="font-medium">{fromLabel}</span>
                              <ArrowRight className="size-3 shrink-0 text-muted-foreground" />
                              <span className="font-semibold text-primary">{t.to_account_name || "Office Account"}</span>
                            </div>
                            {t.to_user_name ? (
                              <div className="text-[11px] text-muted-foreground">Target: {t.to_user_name}</div>
                            ) : null}
                            {t.notes ? (
                              <div className="line-clamp-1 text-[11px] text-muted-foreground">{t.notes}</div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-normal">{t.channel}</Badge>
                          </TableCell>
                          <TableCell className="text-right font-semibold tabular-nums">
                            {amount(t.amount)}
                          </TableCell>
                          <TableCell className="max-w-[180px] whitespace-normal">
                            {transferStatusBadge(t.status)}
                            {t.review_note ? (
                              <p
                                className={cn(
                                  "mt-1 text-[11px] leading-snug",
                                  t.status === "rejected" ? "text-destructive" : "text-muted-foreground",
                                )}
                              >
                                {t.review_note}
                              </p>
                            ) : null}
                          </TableCell>
                          <TableCell className="hidden md:table-cell">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span>{t.created_by_name || t.created_by_username || "—"}</span>
                              {t.created_by_role ? (
                                <RoleBadge role={t.created_by_role} label={roleLabel(t.created_by_role)} />
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                            {t.reviewed_by_name ? (
                              <div>
                                <div className="font-medium text-foreground">{t.reviewed_by_name}</div>
                                {t.reviewed_at ? <div className="text-[11px]">{formatDateTime(t.reviewed_at)}</div> : null}
                              </div>
                            ) : (
                              "—"
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            {(canEditThis || canVoidThis) ? (
                              <div className="inline-flex items-center gap-1">
                                {canEditThis ? (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Edit transfer ${formatDate(t.date)}`}
                                    title={t.status === "rejected" ? "Correct & Resubmit" : "Edit transfer"}
                                    onClick={() =>
                                      setTransferModal({
                                        mode: "edit",
                                        initialKind: t.transfer_kind,
                                        initialChannel: t.channel,
                                        transfer: t,
                                      })
                                    }
                                  >
                                    <Pencil />
                                  </Button>
                                ) : null}
                                {canVoidThis ? (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Void transfer ${formatDate(t.date)}`}
                                    className="text-destructive hover:text-destructive"
                                    onClick={() => setVoidTransferTarget(t)}
                                  >
                                    <Trash2 />
                                  </Button>
                                ) : null}
                              </div>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Card>
          </TabsContent>

          {/* ==================== TAB 4: HISTORY & SNAPSHOTS ==================== */}
          <TabsContent value="history" className="mt-4 min-w-0 space-y-6">
            {/* Daily Register History */}
            <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">Daily Register History ({filteredHistoryRows.length})</h3>
                  <p className="text-xs text-muted-foreground">
                    Day-by-day opening, cash/bank flows, counted closings, handovers, and retained float for {formatDate(from)} – {formatDate(to)}.
                  </p>
                </div>
              </div>

              <FilterBar
                search={histSearch}
                onSearch={setHistSearch}
                searchPlaceholder="Search date, user, amount…"
                searchLabel="Search daily register history"
                userFilter={histUserFilter}
                onUserFilter={setHistUserFilter}
                userOptions={histUserOptions}
                roleFilter={histRoleFilter}
                onRoleFilter={setHistRoleFilter}
                roleOptions={histRoleOptions}
                onReset={() => {
                  setHistSearch("");
                  setHistUserFilter("all");
                  setHistRoleFilter("all");
                }}
              />

              {historySort.rows.length === 0 ? (
                <EmptyState
                  title="No daily activity in this date range"
                  description="Start a day on Tab 1 or adjust your date range / filters."
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Date" sortKey="date" sort={historySort.sort} onSort={historySort.onSort} />
                      <SortableHead label="Open Cash" sortKey="opening_cash" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Cash In" sortKey="cash_received" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Cash Out" sortKey="cash_paid" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Exp. Cash" sortKey="expected_cash" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Actual Cash" sortKey="actual_closing_cash" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Cash Diff" sortKey="cash_difference" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Handed Over / Tx" sortKey="transfers_out" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Retained Cash" sortKey="retained_cash" sort={historySort.sort} onSort={historySort.onSort} align="right" />
                      <SortableHead label="Bank In / Out" sortKey="bank_received" sort={historySort.sort} onSort={historySort.onSort} align="right" className="hidden xl:table-cell" />
                      <SortableHead label="Checked By" sortKey="checked_by" sort={historySort.sort} onSort={historySort.onSort} className="hidden lg:table-cell" />
                      <TableHead className="w-px text-right"><span className="sr-only">Action</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {historySort.rows.map((d) => {
                      const txOut = (d.transfers_cash_out ?? 0) + (d.transfers_bank_out ?? 0);
                      const txIn = (d.transfers_cash_in ?? 0) + (d.transfers_bank_in ?? 0);
                      const pend = (d.pending_handovers_cash ?? 0) + (d.pending_handovers_bank ?? 0);
                      return (
                        <TableRow key={d.date} className={cn(d.date === selectedDate && "bg-primary/5")}>
                          <TableCell className="font-medium whitespace-nowrap">
                            <button
                              type="button"
                              className="text-left underline-offset-4 hover:underline"
                              onClick={() => {
                                setSelectedDate(d.date);
                                setActiveTab("daily");
                              }}
                            >
                              {formatDate(d.date)}
                            </button>
                            {!d.has_record ? (
                              <span className="ml-1.5 text-[11px] text-muted-foreground">(unclosed)</span>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{amount(d.opening_cash)}</TableCell>
                          <TableCell className="text-right text-emerald-600 tabular-nums dark:text-emerald-400">
                            {amount(d.cash_received)}
                          </TableCell>
                          <TableCell className="text-right text-rose-600 tabular-nums dark:text-rose-400">
                            {amount(d.cash_paid)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{amount(d.expected_cash)}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {d.actual_closing_cash != null ? amount(d.actual_closing_cash) : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            <VariancePill diff={d.cash_difference} />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {txOut > 0 ? <div className="font-medium text-sky-600 dark:text-sky-400">−{amount(txOut)}</div> : null}
                            {txIn > 0 ? <div className="font-medium text-emerald-600 dark:text-emerald-400">+{amount(txIn)}</div> : null}
                            {pend > 0 ? <div className="text-amber-600 dark:text-amber-400">⏳ {amount(pend)}</div> : null}
                            {txOut === 0 && txIn === 0 && pend === 0 ? <span className="text-muted-foreground">—</span> : null}
                          </TableCell>
                          <TableCell className="text-right font-semibold text-primary tabular-nums">
                            {amount(d.retained_cash ?? d.actual_closing_cash ?? d.expected_cash)}
                          </TableCell>
                          <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums xl:table-cell">
                            +{amount(d.bank_received)} / −{amount(d.bank_paid)}
                          </TableCell>
                          <TableCell className="hidden text-xs lg:table-cell">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="text-muted-foreground">{d.actor_name || d.checked_by || "—"}</span>
                              {d.actor_role ? <RoleBadge role={d.actor_role} label={roleLabel(d.actor_role)} /> : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                setSelectedDate(d.date);
                                const existing = activeSnapshots.find((s) => String(s.date) === d.date) ?? null;
                                if (existing ? canEditRecord(user, existing, canEdit) : canCreate) {
                                  setModal({ mode: existing ? "close" : "start", date: d.date, existing });
                                }
                              }}
                            >
                              Select
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell className="font-medium">Range Register Totals</TableCell>
                      <TableCell />
                      <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                        {amount(filteredHistoryRows.reduce((a, d) => a + d.register_cash_received, 0))}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                        {amount(filteredHistoryRows.reduce((a, d) => a + d.register_cash_paid, 0))}
                      </TableCell>
                      <TableCell colSpan={3} />
                      <TableCell className="text-right text-xs font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                        −{amount(filteredHistoryRows.reduce((a, d) => a + (d.transfers_cash_out ?? 0) + (d.transfers_bank_out ?? 0), 0))}
                      </TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground">
                        Bank In: {amount(filteredHistoryRows.reduce((a, d) => a + d.register_bank_received, 0))}
                      </TableCell>
                      <TableCell className="hidden xl:table-cell" />
                      <TableCell className="hidden lg:table-cell" />
                      <TableCell />
                    </TableRow>
                  </TableFooter>
                </Table>
              )}
            </Card>

            {/* Saved Daily Snapshots */}
            <Card className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">Saved Day Start / Closing Snapshots ({filteredSnapshots.length})</h3>
                  <p className="text-xs text-muted-foreground">
                    Audited opening and closing records stored in the reconciliation register.
                  </p>
                </div>
                {canVoid ? (
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-xs text-muted-foreground select-none hover:bg-muted/40">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={showVoided}
                      onChange={(e) => setShowVoided(e.target.checked)}
                    />
                    Show voided
                  </label>
                ) : null}
              </div>

              <FilterBar
                search={snapSearch}
                onSearch={setSnapSearch}
                searchPlaceholder="Search date, user, notes…"
                searchLabel="Search saved snapshots"
                userFilter={snapUserFilter}
                onUserFilter={setSnapUserFilter}
                userOptions={snapUserOptions}
                roleFilter={snapRoleFilter}
                onRoleFilter={setSnapRoleFilter}
                roleOptions={snapRoleOptions}
                onReset={() => {
                  setSnapSearch("");
                  setSnapUserFilter("all");
                  setSnapRoleFilter("all");
                }}
              />

              {snapSort.rows.length === 0 ? (
                <EmptyState
                  title="No saved Day Start / Closing snapshots"
                  description="Use Start Day or Close Day on Tab 1 to save an opening and closing cash count record."
                />
              ) : (
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Date" sortKey="date" sort={snapSort.sort} onSort={snapSort.onSort} />
                      <SortableHead label="Open Cash" sortKey="opening_cash" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Cash In" sortKey="cash_received" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Cash Out" sortKey="cash_paid" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Actual Cash" sortKey="actual_closing_cash" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Actual Bank" sortKey="actual_closing_bank" sort={snapSort.sort} onSort={snapSort.onSort} align="right" className="hidden md:table-cell" />
                      <SortableHead label="Handed / Retained" sortKey="retained" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Entered By / Role" sortKey="entered_by" sort={snapSort.sort} onSort={snapSort.onSort} className="hidden lg:table-cell" />
                      <SortableHead label="Notes" sortKey="notes" sort={snapSort.sort} onSort={snapSort.onSort} className="hidden xl:table-cell" />
                      {(canEdit || canVoid) ? <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapSort.rows.map((row) => {
                      const dRep = dayReportByDate.get(String(row.date ?? ""));
                      const handed = (dRep?.transfers_cash_out ?? 0) + (dRep?.transfers_bank_out ?? 0);
                      const retainedVal = dRep?.retained_cash ?? (row.actual_closing_cash != null ? num(row.actual_closing_cash) : null);
                      const uname = String(row.created_by_name || row.checked_by || "—");
                      const urole = String(row.created_by_role || "");
                      return (
                        <TableRow key={row.id} className={cn(row.voided && "opacity-55")}>
                          <TableCell className="font-medium whitespace-nowrap">
                            {formatDate(row.date)}
                            {row.voided ? <StatusBadge value="voided" className="ml-1.5" /> : null}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{amount(row.opening_cash)}</TableCell>
                          <TableCell className="text-right tabular-nums">{amount(row.cash_received)}</TableCell>
                          <TableCell className="text-right tabular-nums">{amount(row.cash_paid)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {row.actual_closing_cash != null ? amount(row.actual_closing_cash) : "Open"}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums md:table-cell">
                            {row.actual_closing_bank != null ? amount(row.actual_closing_bank) : "Open"}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            <div className="font-semibold text-primary">
                              {retainedVal != null ? amount(retainedVal) : "—"}
                            </div>
                            {handed > 0 ? (
                              <div className="text-[11px] text-sky-600 dark:text-sky-400">
                                Handed: {amount(handed)}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell className="hidden text-xs lg:table-cell">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-muted-foreground">{uname}</span>
                              {urole ? <RoleBadge role={urole} label={roleLabel(urole)} /> : null}
                            </div>
                          </TableCell>
                          <TableCell className="hidden max-w-[200px] truncate text-xs text-muted-foreground xl:table-cell">
                            {String(row.notes || "—")}
                          </TableCell>
                          {(canEdit || canVoid) ? (
                            <TableCell className="text-right">
                              <div className="inline-flex items-center gap-1">
                                {canEditRecord(user, row, canEdit) ? (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Edit snapshot ${String(row.date)}`}
                                    onClick={() =>
                                      setModal({ mode: "close", date: String(row.date), existing: row })
                                    }
                                  >
                                    <Pencil />
                                  </Button>
                                ) : null}
                                {canEditRecord(user, row, canVoid) ? (
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-label={`Void snapshot ${String(row.date)}`}
                                    className="text-destructive hover:text-destructive"
                                    onClick={() => setVoidTarget(row)}
                                  >
                                    <Trash2 />
                                  </Button>
                                ) : null}
                              </div>
                            </TableCell>
                          ) : null}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </Card>
          </TabsContent>
        </Tabs>
      )}

      {/* ==================== DIALOGS ==================== */}
      {modal ? (
        <DayStartClosingDialog
          modal={modal}
          allSnapshots={activeSnapshots}
          days={days}
          transfers={transfers}
          accounts={accounts}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
            void load();
          }}
        />
      ) : null}

      {transferModal ? (
        <HandoverTransferDialog
          state={transferModal}
          selectedDate={selectedDate}
          accounts={accounts}
          upperUsers={upperUsers}
          transfers={transfers}
          isCashier={isCashier}
          isCashClosed={isCashClosed}
          isBankClosed={isBankClosed}
          closingCashBase={closingCashBase}
          closingBankBase={closingBankBase}
          acceptedOutCash={txCashOut}
          acceptedOutBank={txBankOut}
          onClose={() => setTransferModal(null)}
          onSaved={() => {
            setTransferModal(null);
            void load();
          }}
        />
      ) : null}

      {accountModal ? (
        <AccountFormDialog
          state={accountModal}
          onClose={() => setAccountModal(null)}
          onSaved={() => {
            setAccountModal(null);
            void load();
          }}
        />
      ) : null}

      <ResourceFormDialog
        open={cashInOpen}
        onOpenChange={setCashInOpen}
        mode="create"
        resource="income"
        row={null}
        onSaved={() => {
          toast.success("Daily cash-in entry recorded");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title="Void day snapshot?"
        description={
          voidTarget
            ? `This voids the saved Day Start / Closing snapshot for ${formatDate(voidTarget.date)}. Register figures remain intact.`
            : undefined
        }
        confirmLabel="Void Snapshot"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("daily_reconciliation", voidTarget.id);
          toast.success("Snapshot voided");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(voidTransferTarget)}
        onOpenChange={(next) => { if (!next) setVoidTransferTarget(null); }}
        title="Void transfer / handover?"
        description={
          voidTransferTarget
            ? `This voids the ${transferKindLabel(voidTransferTarget.transfer_kind).toLowerCase()} of ${money(voidTransferTarget.amount)} dated ${formatDate(voidTransferTarget.date)}.`
            : undefined
        }
        confirmLabel="Void Transfer"
        destructive
        onConfirm={async () => {
          if (!voidTransferTarget) return;
          await api.voidRow("register_transfers", voidTransferTarget.id);
          toast.success("Transfer voided");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(voidAccountTarget)}
        onOpenChange={(next) => { if (!next) setVoidAccountTarget(null); }}
        title="Void office account?"
        description={
          voidAccountTarget
            ? `This voids account "${voidAccountTarget.name}" (${voidAccountTarget.code}). Prefer deactivating an account if it has historical transfers.`
            : undefined
        }
        confirmLabel="Void Account"
        destructive
        onConfirm={async () => {
          if (!voidAccountTarget) return;
          await api.voidRow("accounts", voidAccountTarget.id);
          toast.success("Account voided");
          void load();
        }}
      />
    </div>
  );
}

/* ==================== SHARED COMPACT FILTER BAR ==================== */
function FilterBar({
  search,
  onSearch,
  searchPlaceholder,
  searchLabel,
  userFilter,
  onUserFilter,
  userOptions,
  roleFilter,
  onRoleFilter,
  roleOptions,
  extra,
  hasExtraFilter = false,
  onReset,
}: {
  search: string;
  onSearch: (v: string) => void;
  searchPlaceholder: string;
  searchLabel: string;
  userFilter: string;
  onUserFilter: (v: string) => void;
  userOptions: string[];
  roleFilter: string;
  onRoleFilter: (v: string) => void;
  roleOptions: string[];
  extra?: React.ReactNode;
  hasExtraFilter?: boolean;
  onReset: () => void;
}) {
  const active = Boolean(search.trim() || userFilter !== "all" || roleFilter !== "all" || hasExtraFilter);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-background/60 px-4 py-2.5">
      <div className="relative min-w-[160px] flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label={searchLabel}
          placeholder={searchPlaceholder}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          className="h-8 pl-8 text-xs sm:text-sm"
        />
      </div>
      {userOptions.length > 0 ? (
        <Select value={userFilter} onValueChange={onUserFilter}>
          <SelectTrigger className="h-8 w-full text-xs sm:w-36" aria-label={`${searchLabel} by user`}>
            <SelectValue placeholder="All users" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All users</SelectItem>
            {userOptions.map((u) => (
              <SelectItem key={u} value={u}>{u}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {roleOptions.length > 0 ? (
        <Select value={roleFilter} onValueChange={onRoleFilter}>
          <SelectTrigger className="h-8 w-full text-xs sm:w-32" aria-label={`${searchLabel} by role`}>
            <SelectValue placeholder="All roles" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All roles</SelectItem>
            {roleOptions.map((r) => (
              <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {extra}
      {active ? (
        <Button type="button" variant="ghost" size="xs" onClick={onReset}>
          Reset
        </Button>
      ) : null}
    </div>
  );
}

function VariancePill({ diff }: { diff: number | null }) {
  if (diff === null) return <span className="text-xs text-muted-foreground">Pending</span>;
  const tone = diffTone(diff);
  const label = Math.abs(diff) < 0.01 ? "Balanced (0)" : diff > 0 ? `+${amount(diff)} Excess` : `${amount(diff)} Short`;
  return (
    <Badge
      variant="outline"
      className={cn(
        "font-medium tabular-nums",
        tone === "positive" && "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        tone === "warning" && "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
        tone === "negative" && "border-destructive/30 bg-destructive/10 text-destructive",
      )}
    >
      {label}
    </Badge>
  );
}

/* ==================== DAY START & CLOSING DIALOG ==================== */
function DayStartClosingDialog({
  modal,
  allSnapshots,
  days,
  transfers,
  accounts,
  onClose,
  onSaved,
}: {
  modal: DayModalState;
  allSnapshots: Row[];
  days: ReconciliationRow[];
  transfers: RegisterTransfer[];
  accounts: AccountRegisterSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const personal = user?.role === "cashier";
  const { existing } = modal;
  const [date, setDate] = useState(modal.date);
  const [openingCash, setOpeningCash] = useState(() => moneyStr(existing?.opening_cash ?? 0));
  const [openingBank, setOpeningBank] = useState(() => moneyStr(existing?.opening_bank ?? 0));
  const [cashReceived, setCashReceived] = useState(() => moneyStr(existing?.cash_received ?? 0));
  const [cashPaid, setCashPaid] = useState(() => moneyStr(existing?.cash_paid ?? 0));
  const [bankReceived, setBankReceived] = useState(() => moneyStr(existing?.bank_received ?? 0));
  const [bankPaid, setBankPaid] = useState(() => moneyStr(existing?.bank_paid ?? 0));
  const [actualCash, setActualCash] = useState(() =>
    existing?.actual_closing_cash != null ? String(num(existing.actual_closing_cash)) : "",
  );
  const [actualBank, setActualBank] = useState(() =>
    existing?.actual_closing_bank != null ? String(num(existing.actual_closing_bank)) : "",
  );
  const [notes, setNotes] = useState(() => String(existing?.notes ?? ""));

  const [regHint, setRegHint] = useState<ReconciliationRow | null>(null);
  const [priorHint, setPriorHint] = useState<{ date: string; cash: number; bank: number; hadHandover: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        const prior = allSnapshots.find((r) => String(r.date ?? "") < date) ?? null;
        const [res, priorRes] = await Promise.all([
          api.reconciliation(date, date),
          prior ? api.reconciliation(String(prior.date), String(prior.date)) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const day = res.rows[0] ?? null;
        setRegHint(day);

        if (prior) {
          const priorServerDay = priorRes?.rows[0] ?? null;
          const fallback = computeRetainedForPriorSnapshot(prior, days, transfers, accounts, user);
          const carry = priorServerDay
            ? {
                date: String(prior.date),
                cash: priorServerDay.retained_cash ?? fallback.cash,
                bank: priorServerDay.retained_bank ?? fallback.bank,
                hadHandover:
                  ((priorServerDay.transfers_cash_out ?? 0) + (priorServerDay.transfers_bank_out ?? 0) +
                    (priorServerDay.transfers_cash_in ?? 0) + (priorServerDay.transfers_bank_in ?? 0)) > 0,
              }
            : fallback;
          setPriorHint(carry);
          if (!existing) {
            setOpeningCash(String(carry.cash));
            setOpeningBank(String(carry.bank));
          }
        } else {
          setPriorHint(null);
        }

        const unclosedZeroed = Boolean(
          existing &&
          existing.actual_closing_cash == null &&
          existing.actual_closing_bank == null &&
          num(existing.cash_received) === 0 &&
          num(existing.cash_paid) === 0 &&
          num(existing.bank_received) === 0 &&
          num(existing.bank_paid) === 0,
        );
        if (day && (personal || !existing || (modal.mode === "close" && unclosedZeroed))) {
          setCashReceived(String(day.register_cash_received));
          setCashPaid(String(day.register_cash_paid));
          setBankReceived(String(day.register_bank_received));
          setBankPaid(String(day.register_bank_paid));
        }
      } catch {
        // Non-fatal; user can still edit manually
      }
    }
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [date, existing, modal.mode, allSnapshots, days, transfers, accounts, user, personal]);

  function applyRegisterTotals() {
    if (!regHint) return;
    setCashReceived(String(regHint.register_cash_received));
    setCashPaid(String(regHint.register_cash_paid));
    setBankReceived(String(regHint.register_bank_received));
    setBankPaid(String(regHint.register_bank_paid));
    toast.success("Synced Cash In, Account In, Expenses & Salaries");
  }

  const expCash = num(openingCash) + num(cashReceived) - num(cashPaid);
  const expBank = num(openingBank) + num(bankReceived) - num(bankPaid);
  const actCashNum = optionalMoney(actualCash);
  const actBankNum = optionalMoney(actualBank);
  const cashVar = actCashNum == null ? null : actCashNum - expCash;
  const bankVar = actBankNum == null ? null : actBankNum - expBank;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      const payload = {
        date,
        opening_cash: num(openingCash),
        cash_received: num(cashReceived),
        cash_paid: num(cashPaid),
        actual_closing_cash: actCashNum,
        opening_bank: num(openingBank),
        bank_received: num(bankReceived),
        bank_paid: num(bankPaid),
        actual_closing_bank: actBankNum,
        notes: notes.trim(),
      };
      if (existing) {
        await api.update("daily_reconciliation", existing.id, {
          ...payload,
          version: num(existing.version) || 1,
        });
        toast.success(actCashNum != null || actBankNum != null ? "Day Closing updated" : "Day Start updated");
      } else {
        await api.create("daily_reconciliation", payload, newIdempotencyKey());
        toast.success(actCashNum != null || actBankNum != null ? "Day Closing saved" : "Day Start recorded");
      }
      onSaved();
    } catch (error) {
      setErr(messageFor(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {modal.mode === "start"
              ? existing ? `Edit Day Start · ${formatDate(date)}` : `Day Start · ${formatDate(date)}`
              : existing ? `Day Closing · ${formatDate(date)}` : `Start & Close Day · ${formatDate(date)}`}
          </DialogTitle>
          <DialogDescription>
            {priorHint && !existing
              ? priorHint.hadHandover
                ? `Opening balances pre-filled from ${formatDate(priorHint.date)} retained closing balance (after accepted handovers).`
                : `Opening balances pre-filled from ${formatDate(priorHint.date)} closing. Live Cash In & Paid Out auto-pulled from registers.`
              : "Review Day Start opening balances, Daily Cash In & Paid Out, and enter physical counted closing amounts."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="dc-date">Date</Label>
              <Input
                id="dc-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={Boolean(existing)}
                required
              />
            </div>
            {regHint ? (
              <Button type="button" variant="outline" size="sm" onClick={applyRegisterTotals}>
                <RefreshCw /> Sync from Register
              </Button>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {/* Cash Column */}
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3.5">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Cash Drawer (Rs.)
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="open-cash">Day Start · Opening Cash</Label>
                <Input
                  id="open-cash"
                  type="number"
                  step="any"
                  min="0"
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="in-cash">Daily Cash In</Label>
                  <Input
                    id="in-cash"
                    readOnly={personal}
                    type="number"
                    step="any"
                    min="0"
                    value={cashReceived}
                    onChange={(e) => setCashReceived(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="out-cash">Cash Paid Out</Label>
                  <Input
                    id="out-cash"
                    readOnly={personal}
                    type="number"
                    step="any"
                    min="0"
                    value={cashPaid}
                    onChange={(e) => setCashPaid(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="flex items-center justify-between rounded-md bg-background/70 px-2.5 py-1.5 text-xs">
                <span className="text-muted-foreground">Expected Closing Cash</span>
                <span className="font-semibold tabular-nums">{amount(expCash)}</span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="act-cash">Actual Counted Closing Cash</Label>
                  <VariancePill diff={cashVar} />
                </div>
                <Input
                  id="act-cash"
                  type="number"
                  step="any"
                  min="0"
                  placeholder={modal.mode === "start" ? "Leave blank until Day Closing" : String(expCash)}
                  value={actualCash}
                  onChange={(e) => setActualCash(e.target.value)}
                />
              </div>
            </div>

            {/* Account / Bank Column */}
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3.5">
              <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Account / Bank / Digital (Rs.)
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="open-bank">Day Start · Opening Bank / Account</Label>
                <Input
                  id="open-bank"
                  type="number"
                  step="any"
                  min="0"
                  value={openingBank}
                  onChange={(e) => setOpeningBank(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="in-bank">Account / Bank In</Label>
                  <Input
                    id="in-bank"
                    readOnly={personal}
                    type="number"
                    step="any"
                    min="0"
                    value={bankReceived}
                    onChange={(e) => setBankReceived(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="out-bank">Bank Paid Out</Label>
                  <Input
                    id="out-bank"
                    readOnly={personal}
                    type="number"
                    step="any"
                    min="0"
                    value={bankPaid}
                    onChange={(e) => setBankPaid(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className="flex items-center justify-between rounded-md bg-background/70 px-2.5 py-1.5 text-xs">
                <span className="text-muted-foreground">Expected Closing Bank</span>
                <span className="font-semibold tabular-nums">{amount(expBank)}</span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="act-bank">Actual Closing Bank / Account</Label>
                  <VariancePill diff={bankVar} />
                </div>
                <Input
                  id="act-bank"
                  type="number"
                  step="any"
                  min="0"
                  placeholder={modal.mode === "start" ? "Leave blank until Day Closing" : String(expBank)}
                  value={actualBank}
                  onChange={(e) => setActualBank(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="dc-notes">Shift / Closing Notes</Label>
            <Input
              id="dc-notes"
              placeholder="Optional handover notes, denomination count, or variance reason…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {err ? (
            <p className="text-sm text-destructive" role="alert">{err}</p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {modal.mode === "start" && actCashNum == null && actBankNum == null
                ? "Save Day Start"
                : "Save Day Closing"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== HANDOVER & CONTRA TRANSFER DIALOG ==================== */
function HandoverTransferDialog({
  state,
  selectedDate,
  accounts,
  upperUsers,
  transfers,
  isCashier,
  isCashClosed,
  isBankClosed,
  closingCashBase,
  closingBankBase,
  acceptedOutCash,
  acceptedOutBank,
  onClose,
  onSaved,
}: {
  state: TransferModalState;
  selectedDate: string;
  accounts: AccountRegisterSummary[];
  upperUsers: UpperUserOption[];
  transfers: RegisterTransfer[];
  isCashier: boolean;
  isCashClosed: boolean;
  isBankClosed: boolean;
  closingCashBase: number;
  closingBankBase: number;
  acceptedOutCash: number;
  acceptedOutBank: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const editing = state.mode === "edit" ? state.transfer ?? null : null;
  const activeAccounts = useMemo(() => accounts.filter((a) => a.is_active !== false), [accounts]);

  const defaultCashAcct = useMemo(
    () => activeAccounts.find((a) => a.code === "CASH-OFFICE") ?? activeAccounts.find((a) => a.account_type === "cash") ?? activeAccounts[0] ?? null,
    [activeAccounts],
  );
  const defaultBankAcct = useMemo(
    () => activeAccounts.find((a) => a.code === "BANK-MAIN") ?? activeAccounts.find((a) => a.account_type === "bank") ?? activeAccounts.find((a) => a.account_type !== "cash") ?? activeAccounts[0] ?? null,
    [activeAccounts],
  );

  const [transferKind, setTransferKind] = useState<TransferKind>(
    editing?.transfer_kind ?? (isCashier ? "cashier_handover" : state.initialKind),
  );
  const [date, setDate] = useState<string>(editing?.date ?? selectedDate);
  const [channel, setChannel] = useState<TransferChannel>(
    editing?.channel ?? state.initialChannel ?? "Cash",
  );
  const [fromAccountId, setFromAccountId] = useState<string>(() => {
    if (editing?.from_account_id) return editing.from_account_id;
    if (!isCashier && (state.initialKind === "contra" || state.initialKind === "upper_handover")) {
      return defaultCashAcct?.id ?? "";
    }
    return "";
  });
  const [toAccountId, setToAccountId] = useState<string>(() => {
    if (editing?.to_account_id) return editing.to_account_id;
    if (!isCashier && state.initialKind === "contra") {
      return (defaultBankAcct && defaultBankAcct.id !== defaultCashAcct?.id)
        ? defaultBankAcct.id
        : activeAccounts.find((a) => a.id !== defaultCashAcct?.id)?.id ?? activeAccounts[0]?.id ?? "";
    }
    const ch = state.initialChannel ?? "Cash";
    return (ch === "Cash" ? defaultCashAcct?.id : defaultBankAcct?.id) ?? activeAccounts[0]?.id ?? "";
  });
  const [toUserId, setToUserId] = useState<string>(editing?.to_user_id ?? "");

  // Compute cashier available retained balance for the selected date & channel (excluding the transfer being edited).
  const cashierAvailability = useMemo(() => {
    if (!isCashier) return null;
    const isSameDay = date === selectedDate;
    const otherPending = transfers
      .filter((t) =>
        !t.voided &&
        t.status === "pending" &&
        t.date === date &&
        t.from_register_owner === user?.id &&
        (t.channel || "Cash") === channel &&
        t.id !== editing?.id,
      )
      .reduce((acc, t) => acc + num(t.amount), 0);
    if (!isSameDay) {
      return { known: false, closed: false, retained: 0, otherPending, available: 0 };
    }
    const base = channel === "Cash" ? closingCashBase : closingBankBase;
    const acceptedOut = channel === "Cash" ? acceptedOutCash : acceptedOutBank;
    const closed = channel === "Cash" ? isCashClosed : isBankClosed;
    const retained = Math.max(0, round2(base - acceptedOut));
    const available = Math.max(0, round2(retained - otherPending));
    return { known: true, closed, retained, otherPending, available };
  }, [
    isCashier, date, selectedDate, transfers, user?.id, channel, editing?.id,
    closingCashBase, closingBankBase, acceptedOutCash, acceptedOutBank, isCashClosed, isBankClosed,
  ]);

  const [amountRaw, setAmountRaw] = useState<string>(() => {
    if (editing) return String(num(editing.amount));
    if (isCashier) {
      const ch = state.initialChannel ?? "Cash";
      const base = ch === "Cash" ? closingCashBase : closingBankBase;
      const acceptedOut = ch === "Cash" ? acceptedOutCash : acceptedOutBank;
      const otherPend = transfers
        .filter((t) => !t.voided && t.status === "pending" && t.date === selectedDate && t.from_register_owner === user?.id && (t.channel || "Cash") === ch)
        .reduce((acc, t) => acc + num(t.amount), 0);
      const avail = Math.max(0, round2(base - acceptedOut - otherPend));
      return avail > 0 ? String(avail) : "";
    }
    return "";
  });
  const [reference, setReference] = useState<string>(editing?.reference ?? "");
  const [notes, setNotes] = useState<string>(editing?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function handleChannelChange(next: TransferChannel) {
    setChannel(next);
    if (!editing && isCashier) {
      const targetAcct = next === "Cash" ? defaultCashAcct : defaultBankAcct;
      if (targetAcct) setToAccountId(targetAcct.id);
      if (date === selectedDate) {
        const base = next === "Cash" ? closingCashBase : closingBankBase;
        const acceptedOut = next === "Cash" ? acceptedOutCash : acceptedOutBank;
        const otherPend = transfers
          .filter((t) => !t.voided && t.status === "pending" && t.date === selectedDate && t.from_register_owner === user?.id && (t.channel || "Cash") === next)
          .reduce((acc, t) => acc + num(t.amount), 0);
        const avail = Math.max(0, round2(base - acceptedOut - otherPend));
        setAmountRaw(avail > 0 ? String(avail) : "");
      }
    }
  }

  const parsedAmount = num(amountRaw);
  const exceedsAvailable = Boolean(
    isCashier &&
    cashierAvailability?.known &&
    parsedAmount > cashierAvailability.available + 0.005,
  );
  const blockedByClosedBalance = Boolean(exceedsAvailable && cashierAvailability?.closed);

  const fromAccountObj = useMemo(
    () => activeAccounts.find((a) => a.id === fromAccountId) ?? null,
    [activeAccounts, fromAccountId],
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);

    if (!(parsedAmount > 0)) {
      setErr("Enter an amount greater than 0.");
      return;
    }
    if (!toAccountId) {
      setErr("Select a destination office account.");
      return;
    }
    if (blockedByClosedBalance && cashierAvailability) {
      setErr(
        `Amount (${money(parsedAmount)}) exceeds your available retained ${channel.toLowerCase()} balance (${money(cashierAvailability.available)}) on closed day ${formatDate(date)}.`,
      );
      return;
    }
    if (transferKind === "contra") {
      if (!fromAccountId) {
        setErr("Select a source office account for contra transfer.");
        return;
      }
      if (fromAccountId === toAccountId) {
        setErr("Source and destination accounts must be different.");
        return;
      }
    }
    if (transferKind === "upper_handover" && fromAccountId && fromAccountId === toAccountId) {
      setErr("Source and destination accounts must be different.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        date,
        transfer_kind: transferKind,
        channel,
        amount: round2(parsedAmount),
        from_account_id: transferKind === "cashier_handover" ? null : (fromAccountId || null),
        to_account_id: toAccountId,
        to_user_id: transferKind === "contra" ? null : (toUserId || null),
        reference: reference.trim(),
        notes: notes.trim(),
      };

      if (editing) {
        await api.update("register_transfers", editing.id, {
          ...payload,
          version: editing.version,
        });
        toast.success(
          transferKind === "cashier_handover"
            ? "Handover updated and sent for upper-role acceptance."
            : "Transfer updated.",
        );
      } else {
        await api.create("register_transfers", payload, newIdempotencyKey());
        if (transferKind === "cashier_handover") {
          toast.success("Handover submitted — Pending Upper-Role Receipt.");
        } else if (transferKind === "contra") {
          toast.success("Contra transfer posted between office accounts (0 P&L impact).");
        } else {
          const needsAccept = Boolean(toUserId && toUserId !== user?.id);
          toast.success(needsAccept ? "Upper handover submitted for recipient acceptance." : "Upper handover posted.");
        }
      }
      onSaved();
    } catch (error) {
      setErr(messageFor(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {transferKind === "contra" ? (
              <ArrowRightLeft className="size-5 text-primary" />
            ) : (
              <HandCoins className="size-5 text-primary" />
            )}
            {editing
              ? editing.status === "rejected"
                ? "Correct & Resubmit Handover"
                : `Edit ${transferKindLabel(transferKind)}`
              : transferKind === "cashier_handover"
                ? "Hand Over to Upper Role"
                : transferKind === "contra"
                  ? "Office Contra Transfer"
                  : "Upper-Role Handover"}
          </DialogTitle>
          <DialogDescription>
            {transferKind === "cashier_handover"
              ? "Hand over cash or bank collections to an office account. Starts as Pending Upper-Role Receipt until an Accountant or Admin accepts it."
              : "Contra transfers and upper handovers move custody between office accounts with zero Profit & Loss impact."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!isCashier && !editing ? (
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant={transferKind === "contra" ? "default" : "outline"}
                onClick={() => {
                  setTransferKind("contra");
                  if (!fromAccountId || fromAccountId === toAccountId) {
                    const alt = activeAccounts.find((a) => a.id !== toAccountId);
                    if (alt) setFromAccountId(alt.id);
                  }
                }}
              >
                <ArrowRightLeft className="size-3.5" /> Contra Transfer
              </Button>
              <Button
                type="button"
                size="sm"
                variant={transferKind === "upper_handover" ? "default" : "outline"}
                onClick={() => setTransferKind("upper_handover")}
              >
                <HandCoins className="size-3.5" /> Upper Handover
              </Button>
            </div>
          ) : null}

          {editing?.status === "rejected" && editing.review_note ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <span className="font-semibold">Previous rejection note:</span> {editing.review_note}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tx-date">Date</Label>
              <Input
                id="tx-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tx-channel">Channel</Label>
              <Select value={channel} onValueChange={(v) => handleChannelChange(v as TransferChannel)}>
                <SelectTrigger id="tx-channel" aria-label="Transfer channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Cash">Cash</SelectItem>
                  <SelectItem value="Bank">Bank</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {transferKind !== "cashier_handover" ? (
            <div className="space-y-1.5">
              <Label htmlFor="tx-from-acct">
                Source Account {transferKind === "contra" ? "(required)" : "(optional)"}
              </Label>
              <Select
                value={fromAccountId || "none"}
                onValueChange={(v) => setFromAccountId(v === "none" ? "" : v)}
              >
                <SelectTrigger id="tx-from-acct" aria-label="Source office account">
                  <SelectValue placeholder="Select source account" />
                </SelectTrigger>
                <SelectContent>
                  {transferKind === "upper_handover" ? (
                    <SelectItem value="none">Direct / No source account</SelectItem>
                  ) : null}
                  {activeAccounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name} ({a.code}) · Bal {amount(a.balance ?? 0)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fromAccountObj ? (
                <p className="text-[11px] text-muted-foreground">
                  Current source balance: <span className="font-semibold tabular-nums">{money(fromAccountObj.balance ?? 0)}</span>
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="tx-to-acct">Destination Office Account</Label>
            <Select value={toAccountId} onValueChange={setToAccountId}>
              <SelectTrigger id="tx-to-acct" aria-label="Destination office account">
                <SelectValue placeholder="Select destination account" />
              </SelectTrigger>
              <SelectContent>
                {activeAccounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name} ({a.code}) — {accountTypeLabel(a.account_type)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {transferKind !== "contra" ? (
            <div className="space-y-1.5">
              <Label htmlFor="tx-to-user">Target Upper-Role Recipient (optional)</Label>
              <Select
                value={toUserId || "any"}
                onValueChange={(v) => setToUserId(v === "any" ? "" : v)}
              >
                <SelectTrigger id="tx-to-user" aria-label="Target upper-role recipient">
                  <SelectValue placeholder="Any Accountant or Admin" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">Any Upper Role (Accountant / Admin)</SelectItem>
                  {upperUsers
                    .filter((u) => transferKind === "cashier_handover" || u.id !== user?.id)
                    .map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.display_name || u.username} · {roleLabel(u.role)}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <Label htmlFor="tx-amount">Amount (Rs.)</Label>
              {isCashier && cashierAvailability?.known ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  Available {channel}: <strong className="text-foreground">{money(cashierAvailability.available)}</strong>
                  {cashierAvailability.otherPending > 0 ? ` (${money(cashierAvailability.otherPending)} pending)` : ""}
                </span>
              ) : null}
            </div>
            <Input
              id="tx-amount"
              type="number"
              step="any"
              min="0.01"
              value={amountRaw}
              onChange={(e) => setAmountRaw(e.target.value)}
              placeholder="Enter handover amount"
              required
            />
            {exceedsAvailable && cashierAvailability ? (
              <div
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
                  blockedByClosedBalance
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300",
                )}
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {blockedByClosedBalance
                    ? `Blocked: Day ${formatDate(date)} is closed. You cannot hand over more than your available retained ${channel.toLowerCase()} balance (${money(cashierAvailability.available)}).`
                    : `Warning: This exceeds your current expected retained ${channel.toLowerCase()} balance (${money(cashierAvailability.available)}). Double-check your drawer count before submitting.`}
                </span>
              </div>
            ) : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tx-ref">Reference / Slip #</Label>
              <Input
                id="tx-ref"
                maxLength={120}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="e.g. Deposit slip or bag #"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tx-notes">Notes</Label>
              <Input
                id="tx-notes"
                maxLength={500}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional handover details…"
              />
            </div>
          </div>

          {err ? (
            <p className="text-sm text-destructive" role="alert">{err}</p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || blockedByClosedBalance}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {editing
                ? editing.status === "rejected"
                  ? "Resubmit Handover"
                  : "Save Changes"
                : transferKind === "cashier_handover"
                  ? "Submit Handover"
                  : transferKind === "contra"
                    ? "Post Contra Transfer"
                    : "Submit Upper Handover"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ==================== ACCOUNT CREATE / EDIT DIALOG ==================== */
function AccountFormDialog({
  state,
  onClose,
  onSaved,
}: {
  state: AccountModalState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = state.mode === "edit" ? state.account ?? null : null;
  const [code, setCode] = useState(editing?.code ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [accountType, setAccountType] = useState<AccountType>(editing?.account_type ?? "bank");
  const [openingBalance, setOpeningBalance] = useState(String(editing?.opening_balance ?? 0));
  const [isActive, setIsActive] = useState<boolean>(editing ? editing.is_active !== false : true);
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!code.trim() || !name.trim()) {
      setErr("Account code and name are required.");
      return;
    }
    const openNum = Number(openingBalance);
    if (!Number.isFinite(openNum) || openNum < 0) {
      setErr("Opening balance must be 0 or greater.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        code: code.trim().toUpperCase(),
        name: name.trim(),
        account_type: accountType,
        opening_balance: round2(openNum),
        is_active: isActive,
        notes: notes.trim(),
      };
      if (editing) {
        await api.update("accounts", editing.id, {
          ...payload,
          version: editing.version ?? 1,
        });
        toast.success(`Account "${payload.name}" updated.`);
      } else {
        await api.create("accounts", payload, newIdempotencyKey());
        toast.success(`Account "${payload.name}" created.`);
      }
      onSaved();
    } catch (error) {
      setErr(messageFor(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="size-5 text-primary" />
            {editing ? `Edit Account · ${editing.name}` : "Add Office Account"}
          </DialogTitle>
          <DialogDescription>
            Configure a cash safe, bank account, or digital wallet for tracking office balances and contra transfers.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="acct-code">Account Code</Label>
              <Input
                id="acct-code"
                maxLength={40}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="e.g. BANK-MEEZAN"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="acct-type">Account Type</Label>
              <Select value={accountType} onValueChange={(v) => setAccountType(v as AccountType)}>
                <SelectTrigger id="acct-type" aria-label="Account type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash Safe</SelectItem>
                  <SelectItem value="bank">Bank Account</SelectItem>
                  <SelectItem value="wallet">Wallet / Digital</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="acct-name">Account Name</Label>
            <Input
              id="acct-name"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Meezan Bank Business Account"
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="acct-opening">Opening Balance (Rs.)</Label>
            <Input
              id="acct-opening"
              type="number"
              step="any"
              min="0"
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="acct-notes">Notes (optional)</Label>
            <Input
              id="acct-notes"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Branch, account number tail, or custody note…"
            />
          </div>

          {editing ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-sm select-none">
              <input
                type="checkbox"
                className="accent-primary"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              <span>Account is active (accepts new handovers &amp; contra transfers)</span>
            </label>
          ) : null}

          {err ? (
            <p className="text-sm text-destructive" role="alert">{err}</p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {editing ? "Save Account" : "Create Account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
