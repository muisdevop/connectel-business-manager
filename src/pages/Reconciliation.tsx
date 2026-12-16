import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle, ArrowDownUp, ArrowLeftRight, Calendar, CheckCircle2,
  Landmark, Loader2, Pencil, Plus, RefreshCw, Sunrise, Sunset, Trash2, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { canEditRecord } from "@/lib/roles";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { SortableHead } from "@/components/SortableHead";
import { StatusBadge } from "@/components/StatusBadge";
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
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, messageFor } from "@/lib/api";
import { amount, currentMonth, formatDate, monthEnd, monthStart, num } from "@/lib/format";
import { useSort } from "@/lib/sort";
import { cn } from "@/lib/utils";
import type { ReconciliationRow, Row } from "@/lib/types";

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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

interface DayModalState {
  mode: "start" | "close";
  date: string;
  existing: Row | null;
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

  const month = currentMonth();
  const [selectedDate, setSelectedDate] = useState(localToday);
  const [from, setFrom] = useState(() => monthStart(month));
  const [to, setTo] = useState(() => monthEnd(month));
  const [showVoided, setShowVoided] = useState(false);

  const [days, setDays] = useState<ReconciliationRow[]>([]);
  const [snapshots, setSnapshots] = useState<Row[]>([]);
  const [allSnapshots, setAllSnapshots] = useState<Row[]>([]);
  const [selectedDayReport, setSelectedDayReport] = useState<ReconciliationRow | null>(null);
  const [dayIncomeRows, setDayIncomeRows] = useState<Row[]>([]);
  const [dayOutRows, setDayOutRows] = useState<Array<{ id: string; kind: string; title: string; method: string; amount: number; by: string }>>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modal, setModal] = useState<DayModalState | null>(null);
  const [cashInOpen, setCashInOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      const [rangeRes, snapList, allSnapList, selRes, incList, expList, salList] = await Promise.all([
        api.reconciliation(from, to),
        api.list("daily_reconciliation", {
          from: from || undefined,
          to: to || undefined,
          include_voided: canVoid && showVoided,
        }),
        api.list("daily_reconciliation"),
        api.reconciliation(selectedDate, selectedDate),
        canViewIncome ? api.list("income", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
        canViewExpenses ? api.list("expenses", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
        canViewSalaries ? api.list("salaries", { from: selectedDate, to: selectedDate }) : Promise.resolve([] as Row[]),
      ]);

      setDays(rangeRes.rows);
      setSnapshots(snapList);
      setAllSnapshots(allSnapList);
      setSelectedDayReport(selRes.rows[0] ?? null);
      const personal = (r: Row) => user?.role !== "cashier" || r.created_by === user.id;
      setDayIncomeRows(incList.filter((r) => !r.voided && personal(r)));

      const outItems: Array<{ id: string; kind: string; title: string; method: string; amount: number; by: string }> = [];
      for (const e of expList) {
        if (e.voided || !personal(e)) continue;
        outItems.push({
          id: `exp-${e.id}`,
          kind: `Expense · ${String(e.category ?? "Other")}`,
          title: String(e.description ?? "—"),
          method: String(e.payment_method ?? "Cash"),
          amount: num(e.amount),
          by: String(e.approved_by ?? ""),
        });
      }
      for (const s of salList) {
        if (s.voided || !personal(s)) continue;
        outItems.push({
          id: `sal-${s.id}`,
          kind: `Salary · ${String(s.kind ?? "Monthly")}`,
          title: String(s.employee_name ?? "—"),
          method: String(s.payment_method ?? "Cash"),
          amount: num(s.amount_paid),
          by: String(s.paid_by ?? ""),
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

  const activeSnapshots = useMemo(
    () => [...allSnapshots].filter((r) => !r.voided).sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? ""))),
    [allSnapshots],
  );

  const existingSnapshot = useMemo(
    () => activeSnapshots.find((r) => String(r.date) === selectedDate) ?? null,
    [activeSnapshots, selectedDate],
  );

  // Suggest Day Start opening balances from the most recent prior closing snapshot (< selectedDate).
  const previousClosing = useMemo(() => {
    const prior = activeSnapshots.find((r) => String(r.date ?? "") < selectedDate);
    if (!prior) return null;
    const expectedCash = num(prior.opening_cash) + num(prior.cash_received) - num(prior.cash_paid);
    const expectedBank = num(prior.opening_bank) + num(prior.bank_received) - num(prior.bank_paid);
    return {
      date: String(prior.date),
      cash: prior.actual_closing_cash != null ? num(prior.actual_closing_cash) : expectedCash,
      bank: prior.actual_closing_bank != null ? num(prior.actual_closing_bank) : expectedBank,
    };
  }, [activeSnapshots, selectedDate]);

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

  const liveExpectedCash = displayOpeningCash + regCashIn - regCashOut;
  const liveExpectedBank = displayOpeningBank + regBankIn - regBankOut;

  const isClosed = Boolean(
    existingSnapshot &&
    (existingSnapshot.actual_closing_cash != null || existingSnapshot.actual_closing_bank != null),
  );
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

  const inSort = useSort(dayIncomeRows, {
    customer_name: (r) => String(r.customer_name || r.notes || r.income_type || ""),
    payment_method: (r) => r.payment_method,
    received_by: (r) => r.received_by,
    amount: (r) => num(r.service_amount) + num(r.other_amount),
  });
  const outSort = useSort(dayOutRows, {
    title: (r) => r.title,
    method: (r) => r.method,
    by: (r) => r.by,
    amount: (r) => r.amount,
  });
  const historyRows = useMemo(() => [...days].reverse(), [days]);
  const historySort = useSort(historyRows, {
    date: (d) => d.date,
    opening_cash: (d) => d.opening_cash,
    cash_received: (d) => d.cash_received,
    cash_paid: (d) => d.cash_paid,
    expected_cash: (d) => d.expected_cash,
    actual_closing_cash: (d) => d.actual_closing_cash,
    cash_difference: (d) => d.cash_difference,
    bank_received: (d) => d.bank_received,
    checked_by: (d) => d.checked_by,
  });
  const snapSort = useSort(snapshots, {
    date: (r) => r.date,
    opening_cash: (r) => num(r.opening_cash),
    cash_received: (r) => num(r.cash_received),
    cash_paid: (r) => num(r.cash_paid),
    actual_closing_cash: (r) => r.actual_closing_cash == null ? null : num(r.actual_closing_cash),
    actual_closing_bank: (r) => r.actual_closing_bank == null ? null : num(r.actual_closing_bank),
    checked_by: (r) => r.checked_by,
  });

  if (!allowed) return <Forbidden section="day start & closing" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Day Start & Closing"
        description={user?.role === "cashier"
          ? "Your register only. Opening and closing counts are separate for each cashier. Only approved receipts and payouts enter register totals."
          : "Office register with consolidated receipts and payouts. See individual cashier counts on the dashboard."}
        badge={statusBadge}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canCreateIncome ? (
              <Button variant="outline" size="sm" onClick={() => setCashInOpen(true)}>
                <Plus /> Record Cash In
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

      {/* Selected Date Workspace */}
      <Card className="gap-4 py-5 shadow-xs">
        <CardHeader className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calendar className="size-4 text-primary" />
              Daily Control Sheet · {formatDate(selectedDate)}
            </CardTitle>
            <CardDescription className="mt-1">
              Step 1: Set Day Start opening funds → Step 2: Review Daily Cash In & Payouts → Step 3: Enter physical Day Closing count.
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
                    Live register shows {amount(regCashIn)} Cash In / {amount(regBankIn)} Account In and {amount(regCashOut + regBankOut)} Paid Out.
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
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                    <Sunrise className="size-3.5 text-amber-600 dark:text-amber-400" /> 1. Day Start
                  </span>
                  <Badge variant="outline" className="text-[11px]">
                    {existingSnapshot ? "Saved" : previousClosing ? `Carry-fwd ${formatDate(previousClosing.date)}` : "Fresh Day"}
                  </Badge>
                </div>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Opening Cash</span>
                    <span className="font-semibold tabular-nums">{amount(displayOpeningCash)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Opening Account / Bank</span>
                    <span className="font-semibold tabular-nums">{amount(displayOpeningBank)}</span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/60 pt-2">
                    <span className="font-medium">Total Day Start Funds</span>
                    <span className="font-semibold tabular-nums">
                      {amount(displayOpeningCash + displayOpeningBank)}
                    </span>
                  </div>
                </div>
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
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                    <ArrowDownUp className="size-3.5 text-emerald-600 dark:text-emerald-400" /> 2. Daily Cash In & Out
                  </span>
                  <Badge variant="outline" className="text-[11px]">
                    {dayIncomeRows.length} receipts
                  </Badge>
                </div>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Cash In (Ledger & Income)</span>
                    <span className="font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                      +{amount(regCashIn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Account / Bank / Digital In</span>
                    <span className="font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                      +{amount(regBankIn)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Paid Out (Expenses & Salaries)</span>
                    <span className="font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                      −{amount(regCashOut + regBankOut)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/60 pt-2">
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
                <div className="flex items-center justify-between">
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
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Expected Cash Closing</span>
                    <span className="font-semibold tabular-nums">{amount(liveExpectedCash)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Actual Counted Cash</span>
                    <span className="font-semibold tabular-nums">
                      {existingSnapshot?.actual_closing_cash != null
                        ? amount(existingSnapshot.actual_closing_cash)
                        : <span className="text-muted-foreground">Not counted</span>}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Expected Account / Bank</span>
                    <span className="font-semibold tabular-nums">{amount(liveExpectedBank)}</span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/60 pt-2">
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
        </CardContent>
      </Card>

      {/* Period Summary KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Range Cash In"
          value={amount(rangeSummary.totalCashIn)}
          icon={Wallet}
          tone="positive"
          loading={loading}
          hint={`${formatDate(from)} – ${formatDate(to)}`}
        />
        <KpiCard
          label="Range Account / Bank In"
          value={amount(rangeSummary.totalBankIn)}
          icon={Landmark}
          tone="info"
          loading={loading}
          hint="Bank Transfer & digital receipts"
        />
        <KpiCard
          label="Range Paid Out"
          value={amount(rangeSummary.totalPaidOut)}
          icon={ArrowLeftRight}
          tone="negative"
          loading={loading}
          hint="Expenses + Salaries combined"
        />
        <KpiCard
          label="Closed Days Logged"
          value={`${rangeSummary.closedCount} / ${days.length}`}
          icon={CheckCircle2}
          tone="default"
          loading={loading}
          hint="Days with counted closing"
        />
      </div>

      {/* Activity & History Tabs */}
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
      </div>

      {loading ? (
        <Loading label="Loading daily register & closing logs…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <Tabs defaultValue="activity">
          <TabsList className="max-w-full flex-wrap h-auto!">
            <TabsTrigger value="activity">
              Cash In & Out ({formatDate(selectedDate)})
            </TabsTrigger>
            <TabsTrigger value="history">
              Daily Register History ({days.length})
            </TabsTrigger>
            <TabsTrigger value="snapshots">
              Saved Snapshots ({snapshots.length})
            </TabsTrigger>
          </TabsList>

          {/* Tab 1: Selected Day Breakdown */}
          <TabsContent value="activity" className="mt-4 space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex items-center justify-between border-b bg-muted/25 px-4 py-3">
                  <div>
                    <h3 className="text-sm font-semibold">Daily Cash In ({formatDate(selectedDate)})</h3>
                    <p className="text-xs text-muted-foreground">Auto-synced from Customer Ledger & direct Income entries</p>
                  </div>
                  <span className="text-sm font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                    {amount(regCashIn + regBankIn)}
                  </span>
                </div>
                {dayIncomeRows.length === 0 ? (
                  <EmptyState
                    title="No cash or bank received on this date"
                    description="Customer payments recorded in Customer Ledger auto-appear here immediately."
                  />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Customer / Source" sortKey="customer_name" sort={inSort.sort} onSort={inSort.onSort} />
                        <SortableHead label="Method" sortKey="payment_method" sort={inSort.sort} onSort={inSort.onSort} />
                        <SortableHead label="Collected By" sortKey="received_by" sort={inSort.sort} onSort={inSort.onSort} className="hidden sm:table-cell" />
                        <SortableHead label="Amount" sortKey="amount" sort={inSort.sort} onSort={inSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {inSort.rows.map((row) => {
                        const rowTotal = num(row.service_amount) + num(row.other_amount);
                        return (
                          <TableRow key={row.id}>
                            <TableCell>
                              <p className="truncate font-medium">{String(row.customer_name || row.notes || row.income_type || "Receipt")}</p>
                              <p className="text-xs text-muted-foreground">{String(row.income_type ?? "Collection")}</p>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className="font-normal">
                                {String(row.payment_method ?? "Cash")}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                              {String(row.received_by || "—")}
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

              <Card className="gap-0 overflow-hidden py-0 shadow-xs">
                <div className="flex items-center justify-between border-b bg-muted/25 px-4 py-3">
                  <div>
                    <h3 className="text-sm font-semibold">Daily Paid Out ({formatDate(selectedDate)})</h3>
                    <p className="text-xs text-muted-foreground">Expenses and Salary disbursements for the selected day</p>
                  </div>
                  <span className="text-sm font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                    {amount(regCashOut + regBankOut)}
                  </span>
                </div>
                {dayOutRows.length === 0 ? (
                  <EmptyState
                    title="No payouts recorded on this date"
                    description="Expenses and Salary payments dated on this day appear here automatically."
                  />
                ) : (
                  <Table>
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Description / Staff" sortKey="title" sort={outSort.sort} onSort={outSort.onSort} />
                        <SortableHead label="Method" sortKey="method" sort={outSort.sort} onSort={outSort.onSort} />
                        <SortableHead label="By" sortKey="by" sort={outSort.sort} onSort={outSort.onSort} className="hidden sm:table-cell" />
                        <SortableHead label="Amount" sortKey="amount" sort={outSort.sort} onSort={outSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {outSort.rows.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>
                            <p className="truncate font-medium">{item.title}</p>
                            <p className="text-xs text-muted-foreground">{item.kind}</p>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-normal">{item.method}</Badge>
                          </TableCell>
                          <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                            {item.by || "—"}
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

          {/* Tab 2: Multi-Day Reconciliation Table */}
          <TabsContent value="history" className="mt-4">
            {days.length === 0 ? (
              <Card className="shadow-xs">
                <EmptyState
                  title="No daily activity in this date range"
                  description="Start a day above or pick a date range with Income, Expenses, Salaries, or Day Closing records."
                />
              </Card>
            ) : (
              <Card className="gap-0 overflow-hidden py-0 shadow-xs">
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
                      <SortableHead label="Bank In / Out" sortKey="bank_received" sort={historySort.sort} onSort={historySort.onSort} align="right" className="hidden lg:table-cell" />
                      <SortableHead label="Checked By" sortKey="checked_by" sort={historySort.sort} onSort={historySort.onSort} className="hidden md:table-cell" />
                      <TableHead className="w-px text-right"><span className="sr-only">Action</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {historySort.rows.map((d) => (
                      <TableRow
                        key={d.date}
                        className={cn(d.date === selectedDate && "bg-primary/5")}
                      >
                        <TableCell className="font-medium whitespace-nowrap">
                          <button
                            type="button"
                            className="text-left underline-offset-4 hover:underline"
                            onClick={() => setSelectedDate(d.date)}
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
                        <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums lg:table-cell">
                          +{amount(d.bank_received)} / −{amount(d.bank_paid)}
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                          {d.checked_by || "—"}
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
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell className="font-medium">Range Register Totals</TableCell>
                      <TableCell />
                      <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                        {amount(rangeSummary.totalCashIn)}
                      </TableCell>
                      <TableCell className="text-right font-semibold text-rose-600 tabular-nums dark:text-rose-400">
                        {amount(days.reduce((a, d) => a + d.register_cash_paid, 0))}
                      </TableCell>
                      <TableCell colSpan={6} className="text-xs text-muted-foreground">
                        Account / Bank In: {amount(rangeSummary.totalBankIn)}
                      </TableCell>
                    </TableRow>
                  </TableFooter>
                </Table>
              </Card>
            )}
          </TabsContent>

          {/* Tab 3: Saved Daily Snapshots */}
          <TabsContent value="snapshots" className="mt-4 space-y-3">
            {canVoid ? (
              <div className="flex justify-end">
                <label className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs text-muted-foreground select-none hover:bg-muted/40">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={showVoided}
                    onChange={(e) => setShowVoided(e.target.checked)}
                  />
                  Show voided
                </label>
              </div>
            ) : null}

            {snapshots.length === 0 ? (
              <Card className="shadow-xs">
                <EmptyState
                  title="No saved Day Start / Closing snapshots yet"
                  description="Use Start Day or Close Day above to save an opening and closing cash count record."
                />
              </Card>
            ) : (
              <Card className="gap-0 overflow-hidden py-0 shadow-xs">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Date" sortKey="date" sort={snapSort.sort} onSort={snapSort.onSort} />
                      <SortableHead label="Open Cash" sortKey="opening_cash" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Cash In" sortKey="cash_received" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Cash Out" sortKey="cash_paid" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Actual Cash" sortKey="actual_closing_cash" sort={snapSort.sort} onSort={snapSort.onSort} align="right" />
                      <SortableHead label="Actual Bank" sortKey="actual_closing_bank" sort={snapSort.sort} onSort={snapSort.onSort} align="right" className="hidden md:table-cell" />
                      <SortableHead label="Checked By" sortKey="checked_by" sort={snapSort.sort} onSort={snapSort.onSort} className="hidden lg:table-cell" />
                      <TableHead className="hidden xl:table-cell">Notes</TableHead>
                      {(canEdit || canVoid) ? <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {snapSort.rows.map((row) => (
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
                        <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                          {String(row.checked_by || "—")}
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
                    ))}
                  </TableBody>
                </Table>
              </Card>
            )}
          </TabsContent>
        </Tabs>
      )}

      {modal ? (
        <DayStartClosingDialog
          modal={modal}
          allSnapshots={activeSnapshots}
          onClose={() => setModal(null)}
          onSaved={() => {
            setModal(null);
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

function DayStartClosingDialog({
  modal,
  allSnapshots,
  onClose,
  onSaved,
}: {
  modal: DayModalState;
  allSnapshots: Row[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const personal = useAuth().user?.role === "cashier";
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
  const [priorHint, setPriorHint] = useState<{ date: string; cash: number; bank: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Fetch live register figures for the selected date whenever dialog opens or date changes.
  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        const res = await api.reconciliation(date, date);
        if (cancelled) return;
        const day = res.rows[0] ?? null;
        setRegHint(day);

        const prior = allSnapshots.find((r) => String(r.date ?? "") < date);
        if (prior) {
          const prevExpCash = num(prior.opening_cash) + num(prior.cash_received) - num(prior.cash_paid);
          const prevExpBank = num(prior.opening_bank) + num(prior.bank_received) - num(prior.bank_paid);
          const carry = {
            date: String(prior.date),
            cash: prior.actual_closing_cash != null ? num(prior.actual_closing_cash) : prevExpCash,
            bank: prior.actual_closing_bank != null ? num(prior.actual_closing_bank) : prevExpBank,
          };
          setPriorHint(carry);
          if (!existing) {
            setOpeningCash(String(carry.cash));
            setOpeningBank(String(carry.bank));
          }
        } else {
          setPriorHint(null);
        }

        // Auto-sync register cash/bank flows for new days OR open (unclosed) days whose flow fields are still zero.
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
  }, [date, existing, modal.mode, allSnapshots, personal]);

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
        await api.create("daily_reconciliation", payload, crypto.randomUUID());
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
              ? `Opening balances pre-filled from ${formatDate(priorHint.date)} closing. Live Cash In & Paid Out auto-pulled from Income, Expenses, and Salaries.`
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
