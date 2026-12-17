import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle, BookOpen, BookText, CheckCircle2, ChevronRight, Loader2,
  Plus, RefreshCw, RotateCcw, Scale, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api, messageFor } from "@/lib/api";
import { currentMonth, formatDate, money, monthEnd, monthStart, num, todayISO } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type {
  CashbookReport, ChartOfAccountItem, JournalEntry, JournalReport, TrialBalanceReport,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const SOURCE_LABELS: Record<string, string> = {
  opening: "Opening Balance",
  opening_override: "Opening Override",
  income: "Income Receipt",
  expense: "Expense",
  salary: "Salary / Advance",
  invoice: "Customer Invoice",
  transfer_pending: "Transfer (In Transit)",
  transfer_accepted: "Transfer Accepted",
  transfer_direct: "Direct Transfer",
  variance: "Cash Short / Over",
  manual: "Manual Journal",
  reversal: "Reversal",
};

interface DraftLine {
  gl_code: string;
  debit: string;
  credit: string;
  memo: string;
}

function ManualJournalDialog({
  open,
  onOpenChange,
  coa,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  coa: ChartOfAccountItem[];
  onCreated: () => void;
}) {
  const allowedCoa = useMemo(() => coa.filter((a) => a.manual_allowed), [coa]);
  const [date, setDate] = useState(todayISO());
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([
    { gl_code: "", debit: "", credit: "", memo: "" },
    { gl_code: "", debit: "", credit: "", memo: "" },
  ]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDate(todayISO());
    setDescription("");
    setReference("");
    setLines([
      { gl_code: allowedCoa[0]?.gl_code ?? "", debit: "", credit: "", memo: "" },
      { gl_code: allowedCoa.find((a) => a.gl_code === "3100")?.gl_code ?? allowedCoa[1]?.gl_code ?? "", debit: "", credit: "", memo: "" },
    ]);
    setError(null);
  }, [open, allowedCoa]);

  const totalDr = useMemo(() => round2(lines.reduce((a, l) => a + num(l.debit), 0)), [lines]);
  const totalCr = useMemo(() => round2(lines.reduce((a, l) => a + num(l.credit), 0)), [lines]);
  const diff = round2(totalDr - totalCr);
  const balanced = totalDr > 0 && diff === 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!description.trim()) { setError("Description is required."); return; }
    const cleaned = lines
      .map((l) => ({ gl_code: l.gl_code, debit: round2(num(l.debit)), credit: round2(num(l.credit)), memo: l.memo.trim() }))
      .filter((l) => l.debit > 0 || l.credit > 0);
    if (cleaned.length < 2) { setError("Enter at least two lines (one debit, one credit)."); return; }
    if (cleaned.some((l) => !l.gl_code)) { setError("Select a GL account on every active line."); return; }
    if (cleaned.some((l) => l.debit > 0 && l.credit > 0)) { setError("Each line must have either a Debit or a Credit, not both."); return; }
    if (!balanced) { setError(`Entry is out of balance by ${money(Math.abs(diff))}. Total Debit must equal Total Credit.`); return; }

    setPending(true);
    try {
      const saved = await api.createJournal({ date, description: description.trim(), reference: reference.trim(), lines: cleaned });
      toast.success(`Posted manual journal voucher ${saved.voucher_no}.`);
      onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New Manual Journal Entry</DialogTitle>
          <DialogDescription>
            Record a balanced double-entry adjustment (e.g. Owner Capital, Drawings, Equipment, Bank Charges). Your register for the selected date must be open.
          </DialogDescription>
        </DialogHeader>
        {error ? <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert> : null}
        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="je-date">Date<span className="text-destructive">*</span></Label>
              <Input id="je-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="je-desc">Description<span className="text-destructive">*</span></Label>
              <Input id="je-desc" maxLength={240} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Owner capital injection into HBL" required />
            </div>
            <div className="space-y-1 sm:col-span-3">
              <Label htmlFor="je-ref">Reference (optional)</Label>
              <Input id="je-ref" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Cheque #, slip #, memo ref" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Journal Lines</Label>
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setLines((ls) => [...ls, { gl_code: allowedCoa[0]?.gl_code ?? "", debit: "", credit: "", memo: "" }])}>
                <Plus className="size-3" /> Add Line
              </Button>
            </div>
            <div className="space-y-2">
              {lines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-2 rounded-lg border bg-muted/15 p-2">
                  <div className="col-span-12 sm:col-span-5">
                    <Select value={line.gl_code} onValueChange={(v) => setLines((ls) => ls.map((x, i) => (i === idx ? { ...x, gl_code: v } : x)))}>
                      <SelectTrigger className="h-8 w-full text-xs"><SelectValue placeholder="Select account…" /></SelectTrigger>
                      <SelectContent>
                        {allowedCoa.map((a) => (
                          <SelectItem key={a.gl_code} value={a.gl_code}>{a.gl_code} — {a.gl_name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-5 sm:col-span-3">
                    <Input
                      type="number" step="0.01" min="0" placeholder="Debit"
                      value={line.debit}
                      onChange={(e) => setLines((ls) => ls.map((x, i) => (i === idx ? { ...x, debit: e.target.value, credit: e.target.value ? "" : x.credit } : x)))}
                      className="h-8 text-right text-xs tabular-nums"
                    />
                  </div>
                  <div className="col-span-5 sm:col-span-3">
                    <Input
                      type="number" step="0.01" min="0" placeholder="Credit"
                      value={line.credit}
                      onChange={(e) => setLines((ls) => ls.map((x, i) => (i === idx ? { ...x, credit: e.target.value, debit: e.target.value ? "" : x.debit } : x)))}
                      className="h-8 text-right text-xs tabular-nums"
                    />
                  </div>
                  <div className="col-span-2 flex justify-end sm:col-span-1">
                    <Button type="button" size="icon-sm" variant="ghost" disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((_, i) => i !== idx))} aria-label="Remove line">
                      <Trash2 className="size-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <div className={cn(
              "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold tabular-nums",
              balanced
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                : "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300",
            )}>
              <span>{balanced ? "Balanced (Dr = Cr)" : `Difference: ${money(Math.abs(diff))}`}</span>
              <span>Total Dr: {money(totalDr)} · Total Cr: {money(totalCr)}</span>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending || !balanced}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Post Journal Entry
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReverseJournalDialog({
  open,
  onOpenChange,
  entry,
  onReversed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: JournalEntry | null;
  onReversed: () => void;
}) {
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(todayISO());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason("");
    setDate(entry?.date || todayISO());
    setError(null);
  }, [open, entry]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!entry || !reason.trim()) { setError("Enter a reversal reason."); return; }
    setPending(true);
    setError(null);
    try {
      const rev = await api.reverseJournal(entry.id, reason.trim(), date);
      toast.success(`Posted reversal voucher ${rev.voucher_no}.`);
      onReversed();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reverse Manual Entry {entry?.voucher_no}</DialogTitle>
          <DialogDescription>
            Manual journal entries are immutable. Reversing creates an exact mirror entry swapping Debits and Credits.
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p> : null}
        <form className="space-y-3" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1">
            <Label htmlFor="rj-date">Reversal Date</Label>
            <Input id="rj-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rj-reason">Reason<span className="text-destructive">*</span></Label>
            <Textarea id="rj-reason" rows={2} maxLength={240} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this entry being reversed?" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              Post Reversal
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Cashbook() {
  const { user, can } = useAuth();
  const allowed = (can("cashbook", "view") || can("reconciliation", "view")) && !user?.assigned_customers_only;
  const isCashier = user?.role === "cashier" || user?.role === "custom";
  const canPostManual = (user?.role === "admin" || user?.role === "accountant") && can("cashbook", "create");

  const [tab, setTab] = useState("cashbook");
  const [from, setFrom] = useState(() => monthStart(currentMonth()));
  const [to, setTo] = useState(() => monthEnd(currentMonth()));
  const [asOf, setAsOf] = useState(() => todayISO());
  const [selectedGl, setSelectedGl] = useState("");
  const [cbSearch, setCbSearch] = useState("");
  const [jeSearch, setJeSearch] = useState("");
  const [jeSource, setJeSource] = useState(ALL);
  const [jeGl, setJeGl] = useState(ALL);

  const [cb, setCb] = useState<CashbookReport | null>(null);
  const [je, setJe] = useState<JournalReport | null>(null);
  const [tb, setTb] = useState<TrialBalanceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [manualOpen, setManualOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<JournalEntry | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      const [cbRes, jeRes, tbRes] = await Promise.all([
        api.cashbook({ from: from || undefined, to: to || undefined, gl_code: selectedGl || undefined }),
        api.journal({
          from: from || undefined,
          to: to || undefined,
          source_type: jeSource === ALL ? undefined : jeSource,
          gl_code: jeGl === ALL ? undefined : jeGl,
          q: jeSearch.trim() || undefined,
          limit: 200,
        }),
        !isCashier ? api.trialBalance({ as_of: asOf }) : Promise.resolve(null),
      ]);
      setCb(cbRes);
      if (!selectedGl && cbRes.selected_book) setSelectedGl(cbRes.selected_book.gl_code);
      setJe(jeRes);
      setTb(tbRes);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [allowed, from, to, selectedGl, jeSource, jeGl, jeSearch, isCashier, asOf]);

  useEffect(() => { void load(); }, [load]);

  const filteredCb = useMemo(() => {
    const q = cbSearch.trim().toLowerCase();
    return (cb?.rows ?? []).filter((r) => {
      if (!q) return true;
      return `${r.voucher_no} ${r.date} ${r.source_type} ${r.description} ${r.reference} ${r.actor_name}`.toLowerCase().includes(q);
    });
  }, [cb, cbSearch]);

  const cbSort = useSort(filteredCb, {
    date: (r) => `${r.date} ${r.created_at}`,
    voucher: (r) => r.voucher_no,
    source: (r) => r.source_type,
    description: (r) => r.description,
    debit: (r) => r.debit,
    credit: (r) => r.credit,
    balance: (r) => r.running_balance,
  });

  if (!allowed) return <Forbidden section="Cashbook & Journal" />;

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Cashbook, Journal & Trial Balance"
        description={isCashier
          ? "Your personal drawer running-balance cashbook and double-entry journal vouchers."
          : "Double-entry accounting ledger (Debit = Credit), chronological cashbook per account/register, manual journal entries, and Trial Balance."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Refresh
            </Button>
            {canPostManual ? (
              <Button size="sm" onClick={() => setManualOpen(true)}>
                <Plus /> Manual Journal Entry
              </Button>
            ) : null}
          </div>
        }
      />

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0">
          <TabsList className="flex h-auto! w-full max-w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="cashbook" className="gap-1.5">
              <BookText className="size-3.5" /> Cashbook Ledger
            </TabsTrigger>
            <TabsTrigger value="journal" className="gap-1.5">
              <BookOpen className="size-3.5" /> General Journal
              {je ? <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{je.total}</Badge> : null}
            </TabsTrigger>
            {!isCashier ? (
              <TabsTrigger value="trial" className="gap-1.5">
                <Scale className="size-3.5" /> Trial Balance
              </TabsTrigger>
            ) : null}
          </TabsList>

          {/* TAB 1: CASHBOOK */}
          <TabsContent value="cashbook" className="mt-4 min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {cb && cb.books.length > 0 ? (
                <Select value={selectedGl || cb.selected_book?.gl_code || ""} onValueChange={setSelectedGl}>
                  <SelectTrigger className="h-8 w-full sm:w-80" aria-label="Select cashbook register"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {cb.books.map((b) => <SelectItem key={b.gl_code} value={b.gl_code}>{b.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null}
              <DateRangeFilter from={from} to={to} allowAll onChange={(f, t) => { setFrom(f); setTo(t); }} />
              <Input
                value={cbSearch}
                onChange={(e) => setCbSearch(e.target.value)}
                placeholder="Search voucher or description…"
                aria-label="Search cashbook"
                className="h-8 w-full sm:w-56"
              />
            </div>

            {cb ? (
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <KpiCard label="Opening Balance" value={money(cb.opening_balance)} icon={BookText} />
                <KpiCard label="Total Debit (In)" value={money(cb.total_in)} icon={BookText} tone="positive" />
                <KpiCard label="Total Credit (Out)" value={money(cb.total_out)} icon={BookText} tone="negative" />
                <KpiCard label="Closing Balance" value={money(cb.closing_balance)} icon={Scale} tone="info" />
              </div>
            ) : null}

            <Card className="gap-0 overflow-hidden py-0">
              {loading && !cb ? <Loading /> : cbSort.rows.length === 0 ? (
                <EmptyState title="No cashbook entries" description="No posted movements match the selected book and date range." icon={<BookText />} />
              ) : (
                <div role="region" tabIndex={0} aria-label="Cashbook running ledger" className="overflow-x-auto">
                  <Table className="min-w-[820px]">
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Date" sortKey="date" sort={cbSort.sort} onSort={cbSort.onSort} />
                        <SortableHead label="Voucher" sortKey="voucher" sort={cbSort.sort} onSort={cbSort.onSort} />
                        <SortableHead label="Source" sortKey="source" sort={cbSort.sort} onSort={cbSort.onSort} />
                        <SortableHead label="Description" sortKey="description" sort={cbSort.sort} onSort={cbSort.onSort} />
                        <TableHead>Ref</TableHead>
                        <SortableHead label="Debit (In)" sortKey="debit" sort={cbSort.sort} onSort={cbSort.onSort} align="right" />
                        <SortableHead label="Credit (Out)" sortKey="credit" sort={cbSort.sort} onSort={cbSort.onSort} align="right" />
                        <SortableHead label="Balance" sortKey="balance" sort={cbSort.sort} onSort={cbSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cbSort.rows.map((r) => (
                        <TableRow key={r.id} className={cn("tabular-nums", r.is_reversed && "opacity-60 line-through")}>
                          <TableCell className="whitespace-nowrap">{formatDate(r.date)}</TableCell>
                          <TableCell className="font-mono text-xs">{r.voucher_no}</TableCell>
                          <TableCell><Badge variant="secondary" className="text-[10px]">{SOURCE_LABELS[r.source_type] ?? r.source_type}</Badge></TableCell>
                          <TableCell className="max-w-[260px] truncate">{r.description}</TableCell>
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
          </TabsContent>

          {/* TAB 2: GENERAL JOURNAL */}
          <TabsContent value="journal" className="mt-4 min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <DateRangeFilter from={from} to={to} allowAll onChange={(f, t) => { setFrom(f); setTo(t); }} />
              <Input
                value={jeSearch}
                onChange={(e) => setJeSearch(e.target.value)}
                placeholder="Search voucher, account, description…"
                aria-label="Search journal"
                className="h-8 w-full sm:w-56"
              />
              <Select value={jeSource} onValueChange={setJeSource}>
                <SelectTrigger size="sm" className="h-8 w-44" aria-label="Filter by source"><SelectValue placeholder="All sources" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All sources</SelectItem>
                  {Object.entries(SOURCE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              {je && je.chart_of_accounts.length > 0 ? (
                <Select value={jeGl} onValueChange={setJeGl}>
                  <SelectTrigger size="sm" className="h-8 w-52" aria-label="Filter by GL account"><SelectValue placeholder="All GL accounts" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All GL accounts</SelectItem>
                    {je.chart_of_accounts.map((a) => <SelectItem key={a.gl_code} value={a.gl_code}>{a.gl_code} — {a.gl_name}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null}
            </div>

            {je ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3.5 py-2 text-xs tabular-nums">
                <span className="flex items-center gap-1.5 font-medium">
                  {je.is_balanced ? <CheckCircle2 className="size-3.5 text-emerald-600" /> : <AlertTriangle className="size-3.5 text-destructive" />}
                  Showing {je.rows.length} of {je.total} journal voucher(s) · {je.is_balanced ? "All balanced" : "Out of balance"}
                </span>
                <span className="font-semibold">Total Dr: {money(je.total_debit)} · Total Cr: {money(je.total_credit)}</span>
              </div>
            ) : null}

            <Card className="gap-0 overflow-hidden py-0">
              {loading && !je ? <Loading /> : !je || je.rows.length === 0 ? (
                <EmptyState title="No journal entries" description="Every posted receipt, expense, salary, invoice, transfer, and variance creates a balanced voucher here." icon={<BookOpen />} />
              ) : (
                <ul className="divide-y">
                  {je.rows.map((entry) => (
                    <li key={entry.id}>
                      <details className="group">
                        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-muted/40">
                          <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span className="font-mono text-xs font-semibold text-primary">{entry.voucher_no}</span>
                              <span className="text-xs text-muted-foreground">{formatDate(entry.date)}</span>
                              <Badge variant="secondary" className="text-[10px]">{SOURCE_LABELS[entry.source_type] ?? entry.source_type}</Badge>
                              {entry.is_reversed ? <StatusBadge value="Reversed" className="text-[10px]" /> : null}
                              <span className={cn("truncate font-medium", entry.is_reversed && "line-through opacity-65")}>{entry.description}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span>{entry.created_by_name}</span>
                              {entry.created_by_role ? <RoleBadge role={entry.created_by_role} label={roleLabel(entry.created_by_role)} /> : null}
                              {entry.reference ? <span>· Ref: {entry.reference}</span> : null}
                            </div>
                          </div>
                          <span className="shrink-0 font-semibold tabular-nums">{money(entry.total_debit)}</span>
                        </summary>
                        <div className="border-t bg-muted/15 px-4 py-3">
                          <div role="region" tabIndex={0} aria-label={`Lines for ${entry.voucher_no}`} className="overflow-x-auto">
                            <Table className="min-w-[540px] text-xs">
                              <TableHeader>
                                <TableRow>
                                  <TableHead>GL Code</TableHead>
                                  <TableHead>Account</TableHead>
                                  <TableHead>Type</TableHead>
                                  <TableHead>Memo</TableHead>
                                  <TableHead className="text-right">Debit</TableHead>
                                  <TableHead className="text-right">Credit</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {entry.lines.map((l) => (
                                  <TableRow key={l.id} className="tabular-nums">
                                    <TableCell className="font-mono font-medium">{l.gl_code}</TableCell>
                                    <TableCell>{l.gl_name}</TableCell>
                                    <TableCell><StatusBadge value={l.gl_type} className="text-[10px] capitalize" /></TableCell>
                                    <TableCell className="text-muted-foreground">{l.memo || "—"}</TableCell>
                                    <TableCell className="text-right">{l.debit > 0 ? money(l.debit) : "—"}</TableCell>
                                    <TableCell className="text-right">{l.credit > 0 ? money(l.credit) : "—"}</TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                              <TableFooter>
                                <TableRow className="font-semibold tabular-nums">
                                  <TableCell colSpan={4}>Total</TableCell>
                                  <TableCell className="text-right">{money(entry.total_debit)}</TableCell>
                                  <TableCell className="text-right">{money(entry.total_credit)}</TableCell>
                                </TableRow>
                              </TableFooter>
                            </Table>
                          </div>
                          {canPostManual && entry.source_type === "manual" && !entry.is_reversed ? (
                            <div className="mt-2 flex justify-end">
                              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setReverseTarget(entry)}>
                                <RotateCcw className="size-3" /> Reverse Entry
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </TabsContent>

          {/* TAB 3: TRIAL BALANCE */}
          {!isCashier ? (
            <TabsContent value="trial" className="mt-4 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Label htmlFor="tb-asof" className="text-xs text-muted-foreground">As of date:</Label>
                  <Input id="tb-asof" type="date" value={asOf} onChange={(e) => { if (e.target.value) setAsOf(e.target.value); }} className="h-8 w-40" />
                </div>
                {tb ? (
                  <Badge
                    variant="outline"
                    className={cn(
                      "gap-1.5 px-3 py-1 text-xs font-semibold",
                      tb.totals.is_balanced
                        ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                        : "border-destructive/40 bg-destructive/12 text-destructive",
                    )}
                  >
                    {tb.totals.is_balanced ? <CheckCircle2 className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
                    {tb.totals.is_balanced ? "Trial Balance Matched (Dr = Cr)" : `Out of Balance: ${money(tb.totals.difference)}`}
                  </Badge>
                ) : null}
              </div>

              <Card className="gap-0 overflow-hidden py-0">
                <CardHeader className="border-b bg-muted/30 py-3.5">
                  <CardTitle className="text-base">Trial Balance as of {formatDate(asOf)}</CardTitle>
                  <CardDescription>Cumulative double-entry totals and net closing debit/credit balances across all visible GL accounts.</CardDescription>
                </CardHeader>
                {loading && !tb ? <Loading /> : !tb || tb.rows.length === 0 ? (
                  <EmptyState title="No trial balance rows" description="No posted journal lines on or before this date." icon={<Scale />} />
                ) : (
                  <div role="region" tabIndex={0} aria-label="Trial balance table" className="overflow-x-auto">
                    <Table className="min-w-[760px]">
                      <TableHeader className="bg-muted/40">
                        <TableRow className="hover:bg-transparent">
                          <TableHead>GL Code</TableHead>
                          <TableHead>Account Name</TableHead>
                          <TableHead>Class</TableHead>
                          <TableHead className="text-right">Total Debit</TableHead>
                          <TableHead className="text-right">Total Credit</TableHead>
                          <TableHead className="text-right">Closing Debit</TableHead>
                          <TableHead className="text-right">Closing Credit</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {tb.rows.map((r) => (
                          <TableRow key={r.gl_code} className="tabular-nums">
                            <TableCell className="font-mono text-xs font-medium">{r.gl_code}</TableCell>
                            <TableCell className="font-medium">{r.gl_name}</TableCell>
                            <TableCell><StatusBadge value={r.gl_type} className="text-[10px] capitalize" /></TableCell>
                            <TableCell className="text-right text-muted-foreground">{money(r.total_debit)}</TableCell>
                            <TableCell className="text-right text-muted-foreground">{money(r.total_credit)}</TableCell>
                            <TableCell className="text-right font-semibold">{r.net_debit > 0 ? money(r.net_debit) : "—"}</TableCell>
                            <TableCell className="text-right font-semibold">{r.net_credit > 0 ? money(r.net_credit) : "—"}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                      <TableFooter>
                        <TableRow className="font-bold tabular-nums">
                          <TableCell colSpan={3}>Grand Total</TableCell>
                          <TableCell className="text-right">{money(tb.totals.total_debit)}</TableCell>
                          <TableCell className="text-right">{money(tb.totals.total_credit)}</TableCell>
                          <TableCell className="text-right">{money(tb.totals.net_debit)}</TableCell>
                          <TableCell className="text-right">{money(tb.totals.net_credit)}</TableCell>
                        </TableRow>
                      </TableFooter>
                    </Table>
                  </div>
                )}
              </Card>
            </TabsContent>
          ) : null}
        </Tabs>
      )}

      {canPostManual && je ? (
        <ManualJournalDialog
          open={manualOpen}
          onOpenChange={setManualOpen}
          coa={je.chart_of_accounts}
          onCreated={() => void load()}
        />
      ) : null}

      <ReverseJournalDialog
        open={Boolean(reverseTarget)}
        onOpenChange={(next) => { if (!next) setReverseTarget(null); }}
        entry={reverseTarget}
        onReversed={() => void load()}
      />
    </div>
  );
}
