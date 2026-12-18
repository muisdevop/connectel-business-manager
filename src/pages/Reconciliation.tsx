import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle, BookText, Calendar, CheckCircle2, Lock, Plus, RefreshCw,
  Repeat, RotateCcw, Sunrise, Sunset, Users,
} from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { HandoverApprovals } from "@/components/HandoverApprovals";
import { PageHeader } from "@/components/PageHeader";
import { CloseDayWizardDialog, ReopenShiftDialog, StartDayDialog } from "@/components/RegisterDialogs";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { UserRoleFilterControls, useUserRoleFilter } from "@/components/TableFilterBar";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { currentMonth, formatDate, formatDateTime, money, monthEnd, monthStart, num, todayISO } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { Link, useRouteSearch } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type {
  AccountRegisterReport, CashbookReport, ReconciliationRow, RegisterStatus, ShiftStatus,
} from "@/lib/types";
import { cn } from "@/lib/utils";

function statusLabel(s?: ShiftStatus): string {
  if (s === "open") return "Open";
  if (s === "closed") return "Closed";
  return "Not Started";
}

function WaterfallLine({
  label,
  value,
  tone = "default",
  bold = false,
  divider = false,
  hint,
}: {
  label: string;
  value: number | null;
  tone?: "default" | "positive" | "negative" | "warning" | "muted";
  bold?: boolean;
  divider?: boolean;
  hint?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-1.5 text-sm", divider && "border-t border-border/70 pt-2 mt-1")}>
      <span className={cn("min-w-0", bold ? "font-semibold text-foreground" : "text-muted-foreground")}>
        {label}
        {hint ? <span className="ml-1.5 text-xs font-normal text-muted-foreground/80">({hint})</span> : null}
      </span>
      <span className={cn(
        "shrink-0 tabular-nums",
        bold ? "font-semibold" : "font-medium",
        tone === "positive" && "text-emerald-600 dark:text-emerald-400",
        tone === "negative" && "text-rose-600 dark:text-rose-400",
        tone === "warning" && "text-amber-600 dark:text-amber-400",
        tone === "muted" && "text-muted-foreground",
      )}>
        {value == null ? "—" : money(value)}
      </span>
    </div>
  );
}

export function Reconciliation() {
  const { user, can, settings } = useAuth();
  const qs = useRouteSearch();
  const allowed = can("reconciliation", "view") && !user?.assigned_customers_only;
  const canCreate = can("reconciliation", "create") && !user?.assigned_customers_only && !user?.limited_visibility;
  const canEdit = can("reconciliation", "edit") && !user?.assigned_customers_only && !user?.limited_visibility;
  const canCreateIncome = can("income", "create");
  const isAdmin = user?.role === "admin";
  const isCashier = !isAdmin;

  const initialDate = (() => {
    const qd = qs.get("date");
    return qd && /^\d{4}-\d{2}-\d{2}$/.test(qd) ? qd : todayISO();
  })();

  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [from, setFrom] = useState(() => monthStart(currentMonth()));
  const [to, setTo] = useState(() => monthEnd(currentMonth()));

  useEffect(() => {
    const qd = qs.get("date");
    if (qd && /^\d{4}-\d{2}-\d{2}$/.test(qd) && qd !== selectedDate) {
      setSelectedDate(qd);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qs.get("date")]);

  const [status, setStatus] = useState<RegisterStatus | null>(null);
  const [report, setReport] = useState<AccountRegisterReport | null>(null);
  const [myHistory, setMyHistory] = useState<ReconciliationRow[]>([]);
  const [dayLedger, setDayLedger] = useState<CashbookReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const [startOpen, setStartOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [reopenTarget, setReopenTarget] = useState<{ id: string; version: number; date: string; ownerLabel: string } | null>(null);
  const [cashInOpen, setCashInOpen] = useState(false);

  const [teamSearch, setTeamSearch] = useState("");
  const [histSearch, setHistSearch] = useState("");

  const load = useCallback(async () => {
    if (!allowed) return;
    const seq = ++loadSeqRef.current;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const [st, rep, rec, cb] = await Promise.all([
        api.registerStatus(selectedDate),
        api.accountRegisters({ from, to, date: selectedDate }),
        api.reconciliation(from, to),
        can("cashbook", "view") ? api.cashbook({ from: selectedDate, to: selectedDate }).catch(() => null) : Promise.resolve(null),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setStatus(st);
      setReport(rep);
      setMyHistory(rec.rows);
      setDayLedger(cb);
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const msg = messageFor(err);
      if (isInitial) setError(msg);
      else toast.error(msg);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [allowed, selectedDate, from, to, can]);

  useEffect(() => { void load(); }, [load]);

  const session = status?.current_session ?? null;
  const openSession = status?.open_session ?? null;
  const hasOtherOpen = Boolean(openSession && openSession.date !== selectedDate);
  const isOpen = session?.status === "open";
  const isClosed = session?.status === "closed";
  const canReopenOwn = Boolean(isClosed && isAdmin && session?.session_id && session?.version);
  const shiftGateActive = settings.shift_gate_active && (status?.shift_gate_active ?? true);
  const pauseUntil = status?.shift_gate_paused_until ?? settings.shift_gate_paused_until;

  const teamRows = useMemo(() => {
    if (!report) return [];
    return report.cashier_registers ?? [];
  }, [report]);

  const teamFilter = useUserRoleFilter(teamRows, {
    userResolver: (r) => r.name || r.cashier_name,
    roleResolver: (r) => r.owner_role || "cashier",
  });

  const filteredTeam = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    return teamFilter.filtered.filter((r) => {
      if (!q) return true;
      return `${r.name || r.cashier_name} ${r.username || r.cashier_username} ${r.owner_role || ""} ${statusLabel(r.status)}`
        .toLowerCase().includes(q);
    });
  }, [teamFilter.filtered, teamSearch]);

  const teamSort = useSort(filteredTeam, {
    name: (r) => r.name || r.cashier_name,
    role: (r) => r.owner_role || "cashier",
    status: (r) => r.status || "not_started",
    opening: (r) => r.opening_cash + r.opening_bank,
    inflow: (r) => r.income_cash + r.income_bank + num(r.transfers_cash_in) + num(r.transfers_bank_in),
    outflow: (r) => r.expenses_cash + r.expenses_bank + num(r.operating_cash_out) + num(r.operating_bank_out),
    expected: (r) => num(r.expected_cash) + num(r.expected_bank),
    actual: (r) => (r.closing_cash == null && r.closing_bank == null ? null : num(r.closing_cash) + num(r.closing_bank)),
    variance: (r) => (r.cash_difference == null && r.bank_difference == null ? null : num(r.cash_difference) + num(r.bank_difference)),
    retained: (r) => r.retained_cash + r.retained_bank,
  });

  const historySource = useMemo(() => {
    if (isAdmin) return report?.team_shifts ?? myHistory;
    return myHistory;
  }, [isAdmin, report?.team_shifts, myHistory]);

  const histFilter = useUserRoleFilter(historySource, {
    userResolver: (r) => r.owner_name || r.checked_by || user?.display_name || user?.username || "",
    roleResolver: (r) => r.owner_role || user?.role || "",
  });

  const filteredHist = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    return histFilter.filtered.filter((r) => {
      if (!q) return true;
      return `${r.date} ${formatDate(r.date)} ${r.owner_name || ""} ${r.owner_role || ""} ${r.status} ${r.notes || ""} ${r.variance_reason || ""}`
        .toLowerCase().includes(q);
    });
  }, [histFilter.filtered, histSearch]);

  const histSort = useSort(filteredHist, {
    date: (r) => r.date,
    owner: (r) => r.owner_name || r.checked_by || "",
    status: (r) => r.status,
    opening: (r) => r.opening_cash + r.opening_bank,
    expected: (r) => r.expected_cash + r.expected_bank,
    actual: (r) => (r.actual_closing_cash == null && r.actual_closing_bank == null ? null : num(r.actual_closing_cash) + num(r.actual_closing_bank)),
    variance: (r) => (r.cash_difference == null && r.bank_difference == null ? null : num(r.cash_difference) + num(r.bank_difference)),
    retained: (r) => num(r.retained_cash) + num(r.retained_bank),
  });

  if (!allowed) return <Forbidden section="Registers & Shifts" />;

  const title = isAdmin
    ? "Registers & Office Shifts"
    : "My Register & Daily Shifts";

  const description = isAdmin
    ? "Open and lock the daily Office Treasury shift, monitor Cashier registers, and enforce carry-forward controls."
    : "Start Day → Record Entries → Close & Lock → Hand Over to Admin. Opening float carries forward from your last closed shift.";

  const ledgerRows = dayLedger?.rows ?? [];

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title={title}
        description={description}
        badge={session ? `${statusLabel(session.status)} · ${formatDate(selectedDate)}` : formatDate(selectedDate)}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canCreateIncome && (isOpen || !shiftGateActive) ? (
              <Button variant="outline" size="sm" onClick={() => setCashInOpen(true)}>
                <Plus /> Record Income
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <Link to="/transfers"><Repeat /> Handovers</Link>
            </Button>
            {canCreate && !isOpen && !isClosed ? (
              <Button size="sm" onClick={() => setStartOpen(true)} disabled={hasOtherOpen}>
                <Sunrise /> Start Day
              </Button>
            ) : null}
            {canEdit && isOpen ? (
              <Button size="sm" onClick={() => setCloseOpen(true)}>
                <Sunset /> Close Day
              </Button>
            ) : null}
            {canReopenOwn && session?.session_id && session?.version ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setReopenTarget({ id: session.session_id!, version: session.version!, date: session.date, ownerLabel: "Office Treasury" })}
              >
                <RotateCcw /> Reopen Shift
              </Button>
            ) : null}
          </div>
        }
      />

      {/* Date controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border bg-card px-2 py-1 shadow-2xs">
            <Calendar className="size-3.5 text-muted-foreground" />
            <span className="text-xs font-medium text-muted-foreground">Working date:</span>
            <Input
              type="date"
              aria-label="Working date"
              value={selectedDate}
              onChange={(e) => { if (e.target.value) setSelectedDate(e.target.value); }}
              className="h-7 w-[9.5rem] border-0 bg-transparent px-1 text-sm shadow-none focus-visible:ring-0"
            />
          </div>
          <Button variant="outline" size="sm" className="h-8" onClick={() => setSelectedDate(todayISO())}>Today</Button>
          <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>
            <RefreshCw className={cn("size-3.5", (loading || refreshing) && "animate-spin")} /> Refresh
          </Button>
        </div>
        <DateRangeFilter from={from} to={to} allowAll={false} onChange={(f, t) => { setFrom(f); setTo(t); }} />
      </div>

      {!shiftGateActive ? (
        <Alert className="border-sky-500/40 bg-sky-500/10 text-sky-950 dark:text-sky-200">
          <Calendar className="size-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              <strong>Start / Close Day is temporarily paused</strong>
              {pauseUntil ? ` through ${formatDate(pauseUntil)}` : " until turned off"}. Entries and handovers can be posted without opening a shift; you can still open or close shifts here manually.
            </span>
            {isAdmin ? (
              <Link to="/settings" className="font-semibold text-primary underline-offset-4 hover:underline">
                Manage in Settings →
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {hasOtherOpen && openSession ? (
        <Alert className="border-amber-500/45 bg-amber-500/12 text-amber-950 dark:text-amber-200">
          <AlertTriangle className="size-4" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Your shift for <strong>{formatDate(openSession.date)}</strong> is still open. Close it first so its retained balance carries forward cleanly.
            </span>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setSelectedDate(openSession.date)}>
              Go to {formatDate(openSession.date)} →
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <HandoverApprovals
        handovers={report?.pending_handovers}
        onChange={() => { notifyRegisterChanged(); void load(); }}
      />

      {loading && !session ? (
        <Loading label="Loading register session and custody balances…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : session ? (
        <>
          {/* Daily Control Sheet */}
          <Card className="gap-4 overflow-hidden py-5 shadow-xs">
            <CardHeader className="flex flex-col gap-3 border-b pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                  <span>
                    {isAdmin ? "Office Treasury Sheet" : "My Cashier Drawer"} · {formatDate(selectedDate)}
                  </span>
                  <StatusBadge value={statusLabel(session.status)} />
                  {isClosed ? (
                    <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
                      <Lock className="size-3" /> Locked
                    </Badge>
                  ) : null}
                  {num(session.reopen_count) > 0 ? (
                    <Badge variant="outline" className="border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300">
                      Reopened {session.reopen_count}×
                    </Badge>
                  ) : null}
                </CardTitle>
                <CardDescription className="mt-1">
                  {session.status === "not_started"
                    ? `${(status?.expected_opening.source_label ?? "Ready to open").replace(/\.$/, "")}. ${shiftGateActive ? `Start Day before posting entries for ${formatDate(selectedDate)}.` : `Start/Close Day is paused — you can post entries directly or Start Day optionally.`}`
                    : session.status === "open"
                      ? `Opened ${formatDateTime(session.opened_at)}. Movements are derived strictly from posted entries and accepted transfers.`
                      : `Opened ${formatDateTime(session.opened_at)} · Closed & locked ${formatDateTime(session.closed_at)}.`}
                </CardDescription>
              </div>
              {isClosed && isCashier && (num(session.retained_cash) > 0 || num(session.retained_bank) > 0) ? (
                <Button size="sm" variant="outline" asChild>
                  <Link to="/transfers"><Repeat /> Hand Over Retained Balance</Link>
                </Button>
              ) : null}
            </CardHeader>

            <CardContent className="space-y-4">
              {status && status.blockers.length > 0 && isOpen ? (
                <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-200">
                  <p className="font-semibold">Pending items before closing this shift:</p>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {status.blockers.map((b) => <li key={b.code}>{b.message}</li>)}
                  </ul>
                </div>
              ) : null}

              <div className="grid gap-5 lg:grid-cols-2">
                {/* Cash Waterfall */}
                <div className="rounded-xl border bg-card p-4">
                  <h3 className="mb-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                    {isAdmin ? "Office Cash (CASH-OFFICE & Cash Accounts)" : "Cash Drawer"}
                  </h3>
                  <WaterfallLine
                    label="Opening Balance (Carried Float)"
                    value={session.has_record ? session.opening_cash : (status?.expected_opening.cash ?? 0)}
                    hint={status?.expected_opening.source_date && !session.has_record ? `from ${formatDate(status.expected_opening.source_date)}` : undefined}
                  />
                  <WaterfallLine label="+ Direct Cash Receipts" value={session.cash_received} tone="positive" />
                  <WaterfallLine label="+ Accepted Handovers / Float In" value={num(session.transfers_cash_in)} tone={num(session.transfers_cash_in) > 0 ? "positive" : "muted"} />
                  <WaterfallLine label="− Direct Cash Payouts" value={session.cash_paid} tone={session.cash_paid > 0 ? "negative" : "muted"} />
                  <WaterfallLine label="− Float Issued / Contra Out" value={num(session.operating_cash_out)} tone={num(session.operating_cash_out) > 0 ? "negative" : "muted"} />
                  {num(session.journal_cash_net) !== 0 ? (
                    <WaterfallLine label="± Manual Journal Adjustments" value={num(session.journal_cash_net)} tone={num(session.journal_cash_net) > 0 ? "positive" : "negative"} />
                  ) : null}
                  <WaterfallLine label="Expected Physical Cash" value={session.has_record ? session.expected_cash : (status?.expected_opening.cash ?? 0)} bold divider />
                  <WaterfallLine label="Actual Counted Closing" value={session.actual_closing_cash} bold />
                  <WaterfallLine
                    label="Variance (Short / Over)"
                    value={session.cash_difference}
                    tone={session.cash_difference == null ? "muted" : session.cash_difference < 0 ? "negative" : session.cash_difference > 0 ? "warning" : "positive"}
                    hint={session.cash_difference === 0 ? "Balanced" : session.cash_difference != null && session.cash_difference < 0 ? "Short" : session.cash_difference != null ? "Over" : undefined}
                  />
                  {!isAdmin ? (
                    <>
                      <WaterfallLine label="− Handed Over (Accepted)" value={num(session.handover_cash_accepted)} tone={num(session.handover_cash_accepted) > 0 ? "negative" : "muted"} divider />
                      <WaterfallLine label="− Handed Over (Pending in Transit)" value={num(session.handover_cash_pending)} tone={num(session.handover_cash_pending) > 0 ? "warning" : "muted"} />
                    </>
                  ) : null}
                  <WaterfallLine
                    label={isAdmin ? "Closing Retained Cash" : "Retained Cash Float (Next Shift Opening)"}
                    value={session.has_record ? num(session.retained_cash) : (status?.expected_opening.cash ?? 0)}
                    bold
                    divider
                    tone="positive"
                  />
                </div>

                {/* Bank / Wallet Waterfall */}
                <div className="rounded-xl border bg-card p-4">
                    <h3 className="mb-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {isAdmin ? "Bank & Wallet Accounts (Combined)" : "Bank / Wallet Clearing"}
                    </h3>
                    <WaterfallLine
                      label="Opening Balance"
                      value={session.has_record ? session.opening_bank : (status?.expected_opening.bank ?? 0)}
                    />
                    <WaterfallLine label="+ Direct Non-Cash Receipts" value={session.bank_received} tone="positive" />
                    <WaterfallLine label="+ Accepted Transfers / Capital In" value={num(session.transfers_bank_in)} tone={num(session.transfers_bank_in) > 0 ? "positive" : "muted"} />
                    <WaterfallLine label="− Direct Non-Cash Payouts" value={session.bank_paid} tone={session.bank_paid > 0 ? "negative" : "muted"} />
                    <WaterfallLine label="− Contra Transfers Out" value={num(session.operating_bank_out)} tone={num(session.operating_bank_out) > 0 ? "negative" : "muted"} />
                    {num(session.journal_bank_net) !== 0 ? (
                      <WaterfallLine label="± Manual Journal Adjustments" value={num(session.journal_bank_net)} tone={num(session.journal_bank_net) > 0 ? "positive" : "negative"} />
                    ) : null}
                    <WaterfallLine label="Expected Bank / Wallet" value={session.has_record ? session.expected_bank : (status?.expected_opening.bank ?? 0)} bold divider />
                    <WaterfallLine label="Actual Closing Balance" value={session.actual_closing_bank} bold />
                    <WaterfallLine
                      label="Variance"
                      value={session.bank_difference}
                      tone={session.bank_difference == null ? "muted" : session.bank_difference < 0 ? "negative" : session.bank_difference > 0 ? "warning" : "positive"}
                    />
                    {!isAdmin ? (
                      <>
                        <WaterfallLine label="− Handed Over (Accepted)" value={num(session.handover_bank_accepted)} tone="muted" divider />
                        <WaterfallLine label="− Handed Over (Pending)" value={num(session.handover_bank_pending)} tone="muted" />
                      </>
                    ) : null}
                    <WaterfallLine
                      label={isAdmin ? "Closing Retained Bank / Wallet" : "Retained Bank Clearing"}
                      value={session.has_record ? num(session.retained_bank) : (status?.expected_opening.bank ?? 0)}
                      bold
                      divider
                    />
                  </div>
              </div>

              {(session.variance_reason || session.opening_override_reason || session.reopen_reason || session.notes || session.denominations) ? (
                <div className="grid gap-2 rounded-lg border bg-muted/20 p-3 text-xs sm:grid-cols-2">
                  {session.variance_reason ? <p><strong>Variance reason:</strong> {session.variance_reason}</p> : null}
                  {session.opening_override_reason ? <p><strong>Opening override:</strong> {session.opening_override_reason}</p> : null}
                  {session.reopen_reason ? <p><strong>Last reopen reason:</strong> {session.reopen_reason}</p> : null}
                  {session.notes ? <p><strong>Notes:</strong> {session.notes}</p> : null}
                  {session.denominations ? (
                    <p className="sm:col-span-2">
                      <strong>PKR count:</strong>{" "}
                      {Object.entries(session.denominations)
                        .filter(([k, v]) => k !== "total" && num(v) > 0)
                        .sort(([a], [b]) => (a === "coins" ? 1 : b === "coins" ? -1 : Number(b) - Number(a)))
                        .map(([k, v]) => (k === "coins" ? `Coins ${money(v)}` : `${k}×${v}`))
                        .join(" · ")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* Personal Drawer / Shift Ledger */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b bg-muted/30 py-3.5">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookText className="size-4 text-primary" />
                  {dayLedger?.selected_book?.label || "Shift Running Ledger"} · {formatDate(selectedDate)}
                </CardTitle>
                <CardDescription>
                  Posted double-entry movements on your register for {formatDate(selectedDate)}.
                  {dayLedger ? ` Opening ${money(dayLedger.opening_balance)} → Closing ${money(dayLedger.closing_balance)}.` : ""}
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" className="h-8 text-xs" asChild>
                <Link to="/cashbook">Full Cashbook &amp; Journal →</Link>
              </Button>
            </CardHeader>
            {ledgerRows.length === 0 ? (
              <CardContent className="py-8 text-center text-sm text-muted-foreground">
                No posted journal movements on this register for {formatDate(selectedDate)}.
              </CardContent>
            ) : (
              <div role="region" tabIndex={0} aria-label="Shift running ledger" className="overflow-x-auto">
                <Table className="min-w-[680px]">
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Voucher</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Ref</TableHead>
                      <TableHead className="text-right">Debit (In)</TableHead>
                      <TableHead className="text-right">Credit (Out)</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ledgerRows.map((r) => (
                      <TableRow key={r.id} className={cn("tabular-nums", r.is_reversed && "opacity-60 line-through")}>
                        <TableCell className="font-mono text-xs">{r.voucher_no}</TableCell>
                        <TableCell><Badge variant="secondary" className="text-[10px] capitalize">{r.source_type.replaceAll("_", " ")}</Badge></TableCell>
                        <TableCell className="max-w-[260px] truncate text-sm">{r.description}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{r.reference || "—"}</TableCell>
                        <TableCell className="text-right text-emerald-600 dark:text-emerald-400">{r.debit > 0 ? money(r.debit) : "—"}</TableCell>
                        <TableCell className="text-right text-rose-600 dark:text-rose-400">{r.credit > 0 ? money(r.credit) : "—"}</TableCell>
                        <TableCell className="text-right font-semibold">{money(r.running_balance)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Card>
        </>
      ) : null}

      {/* Cashier Registers (Admin only) */}
      {isAdmin ? (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="flex flex-col gap-3 border-b bg-muted/30 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="size-4 text-primary" />
                Cashier Registers · {formatDate(selectedDate)}
              </CardTitle>
              <CardDescription>
                Live shift status, custody balances, variances, and Admin reopen controls.
              </CardDescription>
            </div>
            <UserRoleFilterControls
              search={teamSearch}
              onSearchChange={setTeamSearch}
              searchPlaceholder="Search staff or status…"
              searchLabel="Search team registers"
              showUserFilter={false}
              showRoleFilter={false}
              roleFilter={teamFilter.roleFilter}
              onRoleFilterChange={teamFilter.setRoleFilter}
              roles={teamFilter.roles}
            />
          </CardHeader>
          {teamSort.rows.length === 0 ? (
            <EmptyState title="No cashier registers" description="Active cashiers will appear here." icon={<Users />} />
          ) : (
            <div role="region" tabIndex={0} aria-label="Team registers table" className="overflow-x-auto">
              <Table className="min-w-[880px]">
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <SortableHead label="Staff" sortKey="name" sort={teamSort.sort} onSort={teamSort.onSort} />
                    <SortableHead label="Role" sortKey="role" sort={teamSort.sort} onSort={teamSort.onSort} />
                    <SortableHead label="Status" sortKey="status" sort={teamSort.sort} onSort={teamSort.onSort} />
                    <SortableHead label="Opening" sortKey="opening" sort={teamSort.sort} onSort={teamSort.onSort} align="right" />
                    <SortableHead label="Expected" sortKey="expected" sort={teamSort.sort} onSort={teamSort.onSort} align="right" />
                    <SortableHead label="Actual" sortKey="actual" sort={teamSort.sort} onSort={teamSort.onSort} align="right" />
                    <SortableHead label="Variance" sortKey="variance" sort={teamSort.sort} onSort={teamSort.onSort} align="right" />
                    <SortableHead label="Retained" sortKey="retained" sort={teamSort.sort} onSort={teamSort.onSort} align="right" />
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {teamSort.rows.map((r) => {
                    const actual = r.closing_cash == null && r.closing_bank == null ? null : num(r.closing_cash) + num(r.closing_bank);
                    const variance = r.cash_difference == null && r.bank_difference == null ? null : num(r.cash_difference) + num(r.bank_difference);
                    const role = r.owner_role || "cashier";
                    const canReopen = r.status === "closed" && r.session_id && r.version && isAdmin;
                    return (
                      <TableRow key={r.owner_id || r.cashier_id} className="tabular-nums">
                        <TableCell>
                          <p className="font-medium">{r.name || r.cashier_name}</p>
                          <p className="text-xs text-muted-foreground">@{r.username || r.cashier_username}</p>
                        </TableCell>
                        <TableCell><RoleBadge role={role} label={roleLabel(role)} /></TableCell>
                        <TableCell>
                          <StatusBadge value={statusLabel(r.status)} />
                          {r.open_date && r.open_date !== selectedDate ? (
                            <p className="mt-0.5 text-[10px] text-amber-600 dark:text-amber-400">Open: {formatDate(r.open_date)}</p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">{money(r.opening_cash + r.opening_bank)}</TableCell>
                        <TableCell className="text-right">{money(num(r.expected_cash) + num(r.expected_bank))}</TableCell>
                        <TableCell className="text-right">{actual == null ? "—" : money(actual)}</TableCell>
                        <TableCell className={cn(
                          "text-right font-medium",
                          variance != null && variance < 0 && "text-destructive",
                          variance != null && variance > 0 && "text-amber-600 dark:text-amber-400",
                          variance === 0 && "text-emerald-600 dark:text-emerald-400",
                        )}>
                          {variance == null ? "—" : variance === 0 ? "0" : `${variance > 0 ? "+" : ""}${money(variance)}`}
                        </TableCell>
                        <TableCell className="text-right font-semibold">{money(r.retained_cash + r.retained_bank)}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1.5">
                            {canReopen ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => setReopenTarget({
                                  id: r.session_id!,
                                  version: r.version!,
                                  date: selectedDate,
                                  ownerLabel: r.name || r.cashier_name,
                                })}
                              >
                                <RotateCcw className="size-3" /> Reopen
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {r.status === "open" ? <CheckCircle2 className="inline size-3.5 text-emerald-600" /> : "—"}
                              </span>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>
      ) : null}

      {/* Shift History */}
      <Card className="gap-0 overflow-hidden py-0">
        <CardHeader className="flex flex-col gap-3 border-b bg-muted/30 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base">Shift History ({filteredHist.length})</CardTitle>
            <CardDescription>Closed and open shift sessions from {formatDate(from)} to {formatDate(to)}.</CardDescription>
          </div>
          <UserRoleFilterControls
            search={histSearch}
            onSearchChange={setHistSearch}
            searchPlaceholder="Search date, owner, note…"
            searchLabel="Search shift history"
            showUserFilter={isAdmin}
            userFilter={histFilter.userFilter}
            onUserFilterChange={histFilter.setUserFilter}
            users={histFilter.users}
            showRoleFilter={isAdmin}
            roleFilter={histFilter.roleFilter}
            onRoleFilterChange={histFilter.setRoleFilter}
            roles={histFilter.roles}
          />
        </CardHeader>
        {histSort.rows.length === 0 ? (
          <EmptyState title="No shifts in this range" description="Open a shift to start recording daily registers." icon={<Calendar />} />
        ) : (
          <div role="region" tabIndex={0} aria-label="Shift history table" className="overflow-x-auto">
            <Table className="min-w-[820px]">
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <SortableHead label="Date" sortKey="date" sort={histSort.sort} onSort={histSort.onSort} />
                  {isAdmin ? <SortableHead label="Register Owner" sortKey="owner" sort={histSort.sort} onSort={histSort.onSort} /> : null}
                  <SortableHead label="Status" sortKey="status" sort={histSort.sort} onSort={histSort.onSort} />
                  <SortableHead label="Opening" sortKey="opening" sort={histSort.sort} onSort={histSort.onSort} align="right" />
                  <SortableHead label="Expected" sortKey="expected" sort={histSort.sort} onSort={histSort.onSort} align="right" />
                  <SortableHead label="Actual" sortKey="actual" sort={histSort.sort} onSort={histSort.onSort} align="right" />
                  <SortableHead label="Variance" sortKey="variance" sort={histSort.sort} onSort={histSort.onSort} align="right" />
                  <SortableHead label="Retained" sortKey="retained" sort={histSort.sort} onSort={histSort.onSort} align="right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {histSort.rows.map((r) => {
                  const actual = r.actual_closing_cash == null && r.actual_closing_bank == null ? null : num(r.actual_closing_cash) + num(r.actual_closing_bank);
                  const variance = r.cash_difference == null && r.bank_difference == null ? null : num(r.cash_difference) + num(r.bank_difference);
                  return (
                    <TableRow key={`${r.date}:${r.register_owner || "me"}`} className="tabular-nums">
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => setSelectedDate(r.date)}
                          className="font-medium text-primary underline-offset-4 hover:underline"
                        >
                          {formatDate(r.date)}
                        </button>
                      </TableCell>
                      {isAdmin ? (
                        <TableCell>
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium">{r.owner_name || r.checked_by}</span>
                            {r.owner_role ? <RoleBadge role={r.owner_role} label={roleLabel(r.owner_role)} /> : null}
                          </div>
                        </TableCell>
                      ) : null}
                      <TableCell>
                        <StatusBadge value={statusLabel(r.status)} />
                      </TableCell>
                      <TableCell className="text-right">{money(r.opening_cash + r.opening_bank)}</TableCell>
                      <TableCell className="text-right">{money(r.expected_cash + r.expected_bank)}</TableCell>
                      <TableCell className="text-right">{actual == null ? "—" : money(actual)}</TableCell>
                      <TableCell className={cn(
                        "text-right",
                        variance != null && variance < 0 && "text-destructive",
                        variance != null && variance > 0 && "text-amber-600 dark:text-amber-400",
                        variance === 0 && "text-emerald-600 dark:text-emerald-400",
                      )}>
                        {variance == null ? "—" : money(variance)}
                      </TableCell>
                      <TableCell className="text-right font-semibold">{money(num(r.retained_cash) + num(r.retained_bank))}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {status ? (
        <StartDayDialog
          open={startOpen}
          onOpenChange={setStartOpen}
          date={selectedDate}
          expectedOpening={status.expected_opening}
          onOpened={() => void load()}
        />
      ) : null}

      {session && status ? (
        <CloseDayWizardDialog
          open={closeOpen}
          onOpenChange={setCloseOpen}
          session={session}
          blockers={status.blockers}
          targetAccounts={report?.target_accounts ?? report?.accounts ?? []}
          upperUsers={report?.upper_users ?? []}
          onClosed={() => void load()}
        />
      ) : null}

      <ReopenShiftDialog
        open={Boolean(reopenTarget)}
        onOpenChange={(next) => { if (!next) setReopenTarget(null); }}
        target={reopenTarget}
        onReopened={() => void load()}
      />

      <ResourceFormDialog
        resource="income"
        open={cashInOpen}
        onOpenChange={setCashInOpen}
        mode="create"
        createDefaults={{ date: selectedDate }}
        onSaved={() => void load()}
      />
    </div>
  );
}
