import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banknote, Coins, Eye, MoreHorizontal, Pencil, Plus, Receipt, RefreshCw,
  Search, Trash2, TrendingUp, Users, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { formatDate, money, num, todayISO } from "@/lib/format";
import { canEditRecord, roleLabel } from "@/lib/roles";
import { Link } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type { OutstandingReport, OutstandingRow, PendingDueGroup, Row } from "@/lib/types";
import { IncomeSettings } from "@/components/IncomeSettings";
import { CashierReviews } from "@/components/CashierReviews";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { QuickPaymentDialog, paymentMethodLabel } from "@/components/LedgerDialogs";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import {
  resolveRowRole, resolveRowUser, UserRoleFilterControls, useUserRoleFilter,
} from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const ALL = "__all__";

function dueBadge(dueDate: string | null) {
  if (!dueDate) return null;
  const today = todayISO();
  if (dueDate < today) return <StatusBadge value="Overdue" className="text-[11px]" />;
  if (dueDate === today) return <StatusBadge value="Due today" className="text-[11px]" />;
  return null;
}

export function Income() {
  const { user, can, meta, settings } = useAuth();
  const limited = Boolean(user?.limited_visibility);
  const canView = can("income", "view");
  const canCreate = can("income", "create");
  const canEdit = can("income", "edit");
  const canDelete = can("income", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);
  const canLedgerCreate = can("ledger", "create");
  const canCustomersView = can("customers", "view");

  const [rows, setRows] = useState<Row[]>([]);
  const [outstanding, setOutstanding] = useState<OutstandingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const [tab, setTab] = useState("receivings");
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [typeFilter, setTypeFilter] = useState(ALL);
  const [distributorFilter, setDistributorFilter] = useState(ALL);
  const [methodFilter, setMethodFilter] = useState(ALL);
  const [kindFilter, setKindFilter] = useState(ALL);
  const [includeVoided, setIncludeVoided] = useState(false);

  const [payOpen, setPayOpen] = useState(false);
  const [payCustomerId, setPayCustomerId] = useState<string | undefined>(undefined);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualMode, setManualMode] = useState<"create" | "edit">("create");
  const [editRow, setEditRow] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Row | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    const seq = ++loadSeqRef.current;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const [inc, out] = await Promise.all([
        api.list("income", { from: from || undefined, to: to || undefined, include_voided: includeVoided ? true : undefined }),
        canCustomersView ? api.outstanding().catch(() => null) : Promise.resolve(null),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setRows(inc);
      setOutstanding(out);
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
  }, [canView, canCustomersView, from, to, includeVoided]);

  useEffect(() => { void load(); }, [load]);

  const userRole = useUserRoleFilter(rows);

  const visibleReceivings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((r) => {
      if (mine && r.created_by !== user?.id) return false;
      if (typeFilter !== ALL && r.income_type !== typeFilter) return false;
      if (distributorFilter !== ALL && r.distributor !== distributorFilter) return false;
      if (methodFilter !== ALL && String(r.payment_method ?? "") !== methodFilter) return false;
      if (!q) return true;
      const role = resolveRowRole(r);
      const text = [
        r.customer_name, r.income_type, r.distributor, r.payment_method, r.received_by,
        r.created_by_name, r.created_by_username, role, role ? roleLabel(role) : "",
        r.receipt_ref, r.notes,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [userRole.filtered, mine, user?.id, methodFilter, typeFilter, distributorFilter, search]);

  const receivingStats = useMemo(() => {
    const active = visibleReceivings.filter((r) => !r.voided);
    let service = 0;
    let other = 0;
    let cash = 0;
    let bank = 0;
    const byCollector = new Map<string, { name: string; cash: number; bank: number; total: number }>();

    for (const r of active) {
      const s = num(r.service_amount);
      const o = num(r.other_amount);
      const tot = s + o;
      service += s;
      other += o;
      if ((r.payment_method || "Cash") === "Cash") cash += tot;
      else bank += tot;

      const who = String(r.received_by || "Unassigned").trim() || "Unassigned";
      if (!byCollector.has(who)) byCollector.set(who, { name: who, cash: 0, bank: 0, total: 0 });
      const entry = byCollector.get(who)!;
      if ((r.payment_method || "Cash") === "Cash") entry.cash += tot;
      else entry.bank += tot;
      entry.total += tot;
    }

    return {
      total: service + other,
      service,
      other,
      cash,
      bank,
      collectors: [...byCollector.values()].sort((a, b) => b.total - a.total),
    };
  }, [visibleReceivings]);

  const filteredByDue: PendingDueGroup[] = useMemo(() => {
    const groups = outstanding?.by_due ?? [];
    const q = search.trim().toLowerCase();
    return groups
      .map((g) => {
        const filtered = g.rows.filter((b) => {
          if (kindFilter !== ALL && (b.customer_kind || "Existing") !== kindFilter) return false;
          if (!q) return true;
          return [b.code, b.name, b.phone, b.package_speed].join(" ").toLowerCase().includes(q);
        });
        return { ...g, rows: filtered, total: filtered.reduce((a, r) => a + r.outstanding, 0) };
      })
      .filter((g) => g.rows.length > 0);
  }, [outstanding, kindFilter, search]);

  const receivingsSort = useSort(visibleReceivings, {
    date: (r) => r.date,
    customer_name: (r) => r.customer_name,
    income_type: (r) => r.income_type,
    service_amount: (r) => num(r.service_amount),
    other_amount: (r) => num(r.other_amount),
    total: (r) => num(r.service_amount) + num(r.other_amount),
    payment_method: (r) => r.payment_method,
    received_by: (r) => r.received_by,
    created_by_name: (r) => {
      const u = resolveRowUser(r);
      const role = resolveRowRole(r);
      return role ? `${u} ${roleLabel(role)}` : u;
    },
    source: (r) => (r.ledger_entry_id ? "Auto · Ledger" : "Manual"),
  });

  if (!canView) return <Forbidden section="Income" />;

  const paymentMethods = meta?.payment_methods ?? ["Cash", "Bank Transfer", "Card", "Other"];
  const customerKinds = meta?.customer_kinds ?? ["Existing", "New", "Shifted"];
  const pendingTotal = outstanding?.total ?? 0;
  const pendingCount = outstanding?.summary?.pending_count ?? (outstanding?.rows.filter((r) => r.outstanding > 0).length ?? 0);

  function openManualCreate() {
    setEditRow(null);
    setManualMode("create");
    setManualOpen(true);
  }
  function openManualEdit(row: Row) {
    setEditRow(row);
    setManualMode("edit");
    setManualOpen(true);
  }
  function openReceivePayment(customerId?: string) {
    setPayCustomerId(customerId);
    setPayOpen(true);
  }
  async function confirmVoid() {
    if (!voidTarget) return;
    await api.voidRow("income", voidTarget.id);
    toast.success("Income entry voided.");
    setVoidTarget(null);
    await load();
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Income &amp; Pendings"
        badge={mine && tab === "receivings" ? "My entries" : undefined}
        description={canCreate ? "Record subscriber bills, installation fees, recharges and distributor receipts. Selecting a saved customer in Add Income also posts a payment to their Customer Ledger." : "Receipts and outstanding balances within your access."}
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}>
              <RefreshCw className={cn(refreshing && "animate-spin")} />
            </Button>
            {user?.role === "admin" && can("customers", "edit") && <IncomeSettings />}
            {canCreate ? (
              <Button variant="outline" onClick={openManualCreate}>
                <Plus /> Add Income
              </Button>
            ) : null}
            {canLedgerCreate ? (
              <Button onClick={() => openReceivePayment()}>
                <Wallet /> Record customer payment
              </Button>
            ) : null}
          </>
        }
      />
      <CashierReviews onChange={() => void load()} resource="income" revision={rows} onEdit={openManualEdit} />

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <KpiCard
          label="Total Received"
          value={money(receivingStats.total)}
          icon={TrendingUp}
          tone="positive"
          loading={loading}
          hint={`Service ${money(receivingStats.service)} · Other/Install ${money(receivingStats.other)}`}
        />
        <KpiCard
          label="Via Cash"
          value={money(receivingStats.cash)}
          icon={Banknote}
          tone="positive"
          loading={loading}
          hint="Cash collections"
        />
        <KpiCard
          label="Via Account / Bank"
          value={money(receivingStats.bank)}
          icon={Coins}
          tone="info"
          loading={loading}
          hint="Bank / account transfers"
        />
        <KpiCard
          label="Total Pending"
          value={money(pendingTotal)}
          icon={Receipt}
          tone={pendingTotal > 0 ? "warning" : "positive"}
          loading={loading}
          hint={`${pendingCount} customer(s) with payable bill`}
        />
      </div>

      {receivingStats.collectors.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs">
          <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
            <Users className="size-3.5" /> Received by:
          </span>
          {receivingStats.collectors.map((c) => (
            <Badge key={c.name} variant="secondary" className="font-normal">
              <span className="font-medium">{c.name}</span>: {money(c.total)}
              {c.cash > 0 && c.bank > 0 ? ` (Cash ${money(c.cash)} / Acc ${money(c.bank)})` : ""}
            </Badge>
          ))}
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger value="receivings">Receivings ({visibleReceivings.filter((r) => !r.voided).length})</TabsTrigger>
            <TabsTrigger value="pendings">Pendings Date by Date ({pendingCount})</TabsTrigger>
          </TabsList>

          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, receipt, user, role…" className="pl-9" aria-label="Search income and pendings"
            />
          </div>
        </div>

        <TabsContent value="receivings" className="space-y-4">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger aria-label="Filter income type" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-44 sm:flex-none"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All income types</SelectItem>
                  {Array.from(new Set(rows.map((r) => String(r.income_type || "")).filter(Boolean))).sort().map((v) =>
                    <SelectItem key={v} value={v}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              {!limited && <Select value={distributorFilter} onValueChange={setDistributorFilter}>
                <SelectTrigger aria-label="Filter distributor" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-44 sm:flex-none"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All distributors</SelectItem>
                  {Array.from(new Set(rows.map((r) => String(r.distributor || "")).filter(Boolean))).sort().map((v) =>
                    <SelectItem key={v} value={v}>{v}</SelectItem>)}
                </SelectContent>
              </Select>}
              <Select value={methodFilter} onValueChange={setMethodFilter}>
                <SelectTrigger aria-label="Filter payment method" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-44 sm:flex-none"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All Payment Methods</SelectItem>
                  {paymentMethods.map((m) => <SelectItem key={m} value={m}>{paymentMethodLabel(m)}</SelectItem>)}
                </SelectContent>
              </Select>
              <UserRoleFilterControls
                userFilter={userRole.userFilter}
                onUserFilterChange={userRole.setUserFilter}
                users={userRole.users}
                roleFilter={userRole.roleFilter}
                onRoleFilterChange={userRole.setRoleFilter}
                roles={userRole.roles}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <DateRangeFilter from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant={mine ? "secondary" : "outline"} aria-pressed={mine} onClick={() => setMine(!mine)}>My entries</Button>
                {canDelete ? (
                  <Button
                    variant={includeVoided ? "secondary" : "outline"} size="sm" className="h-8"
                    onClick={() => setIncludeVoided((v) => !v)} aria-pressed={includeVoided}
                  >
                    <Eye /> {includeVoided ? "Hide voided" : "Show voided"}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          <Card className="gap-0 overflow-hidden py-0 shadow-xs">
            {loading ? (
              <Loading />
            ) : error ? (
              <ErrorState message={error} onRetry={() => void load()} />
            ) : visibleReceivings.length === 0 ? (
              <EmptyState
                title="No receivings found"
                description="Payments entered in Customer Ledger auto-appear here, or record one now."
                action={canLedgerCreate ? <Button size="sm" onClick={() => openReceivePayment()}><Wallet /> Record payment</Button> : undefined}
              />
            ) : (
              <div role="region" tabIndex={0} aria-label="Income receivings" className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Date" sortKey="date" sort={receivingsSort.sort} onSort={receivingsSort.onSort} />
                      <SortableHead label="Customer" sortKey="customer_name" sort={receivingsSort.sort} onSort={receivingsSort.onSort} />
                      <SortableHead label="Type" sortKey="income_type" sort={receivingsSort.sort} onSort={receivingsSort.onSort} />
                      <SortableHead label="Service (Rs)" sortKey="service_amount" sort={receivingsSort.sort} onSort={receivingsSort.onSort} align="right" />
                      <SortableHead label="Other (Rs)" sortKey="other_amount" sort={receivingsSort.sort} onSort={receivingsSort.onSort} align="right" />
                      <SortableHead label="Total (Rs)" sortKey="total" sort={receivingsSort.sort} onSort={receivingsSort.onSort} align="right" />
                      <SortableHead label="Method" sortKey="payment_method" sort={receivingsSort.sort} onSort={receivingsSort.onSort} className="hidden md:table-cell" />
                      <SortableHead label="Received By" sortKey="received_by" sort={receivingsSort.sort} onSort={receivingsSort.onSort} className="hidden md:table-cell" />
                      <SortableHead label="Entered By" sortKey="created_by_name" sort={receivingsSort.sort} onSort={receivingsSort.onSort} className="hidden lg:table-cell" />
                      <SortableHead label="Source" sortKey="source" sort={receivingsSort.sort} onSort={receivingsSort.onSort} className="hidden xl:table-cell" />
                      <TableHead scope="col" className="w-px"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {receivingsSort.rows.map((r) => {
                      const total = num(r.service_amount) + num(r.other_amount);
                      const fromLedger = Boolean(r.ledger_entry_id);
                      const editable = !fromLedger && canEditRecord(user, r, canEdit);
                      const voidable = !fromLedger && canDelete && !r.voided;
                      const enteredBy = resolveRowUser(r);
                      const enteredRole = resolveRowRole(r);

                      return (
                        <TableRow key={r.id} className={cn(Boolean(r.voided) && "opacity-55")}>
                          <TableCell className="whitespace-nowrap">{formatDate(r.date)}</TableCell>
                          <TableCell>
                            {r.customer_id ? (
                              <Link to={`/customers/${String(r.customer_id)}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                                {String(r.customer_name || "—")}
                              </Link>
                            ) : (
                              <span className="block font-medium">{String(r.customer_name || "—")}</span>
                            )}
                            {r.receipt_ref ? <span className="block text-xs text-muted-foreground">Ref: {String(r.receipt_ref)}</span> : null}
                          </TableCell>
                          <TableCell>{String(r.income_type || "—")}{r.distributor ? <div className="text-xs text-muted-foreground">{String(r.distributor)}</div> : null}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(r.service_amount).replace("Rs ", "")}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(r.other_amount).replace("Rs ", "")}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                            {money(total)}
                          </TableCell>
                          <TableCell className="hidden md:table-cell">{paymentMethodLabel(String(r.payment_method || "Cash"))}</TableCell>
                          <TableCell className="hidden md:table-cell text-muted-foreground">{String(r.received_by || "—")}</TableCell>
                          <TableCell className="hidden lg:table-cell">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs text-muted-foreground">{enteredBy || "—"}</span>
                              {enteredRole ? <RoleBadge role={enteredRole} label={roleLabel(enteredRole)} /> : null}
                            </div>
                          </TableCell>
                          <TableCell className="hidden xl:table-cell">
                            {fromLedger ? <StatusBadge value="Auto · Ledger" /> : <Badge variant="outline">Manual</Badge>}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {fromLedger ? (
                                <Link
                                  to={r.customer_id ? `/customers/${String(r.customer_id)}` : "/ledger"}
                                  className="text-[11px] text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
                                  title="Edit or void in Customer Ledger"
                                >
                                  Ledger
                                </Link>
                              ) : null}
                              {(editable || voidable || canPermanentDelete) ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" size="icon-sm" aria-label="Income row actions"><MoreHorizontal /></Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    {editable ? <DropdownMenuItem onClick={() => openManualEdit(r)}><Pencil /> Edit</DropdownMenuItem> : null}
                                    {voidable ? <DropdownMenuItem variant="destructive" onClick={() => setVoidTarget(r)}><Trash2 /> Void</DropdownMenuItem> : null}
                                    {canPermanentDelete ? <DropdownMenuItem variant="destructive" onClick={() => setPurgeTarget(r)}><XCircle /> Delete permanently</DropdownMenuItem> : null}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : null}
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
        </TabsContent>

        <TabsContent value="pendings" className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant={kindFilter === ALL ? "secondary" : "outline"} className="h-8" onClick={() => setKindFilter(ALL)}>
              All Sections
            </Button>
            {customerKinds.map((kind) => (
              <Button
                key={kind} size="sm" className="h-8"
                variant={kindFilter === kind ? "secondary" : "outline"}
                onClick={() => setKindFilter(kind)}
              >
                {kind}
              </Button>
            ))}
          </div>

          {loading ? (
            <Card><Loading /></Card>
          ) : filteredByDue.length === 0 ? (
            <Card>
              <EmptyState
                title="No payable bills pending"
                description="Every customer balance is settled."
              />
            </Card>
          ) : (
            <div className="space-y-4">
              {filteredByDue.map((group) => (
                <IncomePendingGroupCard
                  key={group.label}
                  group={group}
                  canLedgerCreate={canLedgerCreate}
                  limited={limited}
                  onReceive={openReceivePayment}
                />
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {canLedgerCreate ? (
        <QuickPaymentDialog
          open={payOpen}
          onOpenChange={setPayOpen}
          balances={outstanding?.rows ?? []}
          preselectedCustomerId={payCustomerId}
          onSaved={() => void load()}
        />
      ) : null}

      {canCreate || canEdit ? (
        <ResourceFormDialog
          resource="income"
          open={manualOpen}
          onOpenChange={setManualOpen}
          mode={manualMode}
          row={editRow}
          onSaved={() => void load()}
          onStale={() => void load()}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => { if (!open) setVoidTarget(null); }}
        title="Void this income entry?"
        description="Voiding hides this manual income record from totals while keeping it for audit."
        confirmLabel="Void entry"
        destructive
        onConfirm={confirmVoid}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(open) => { if (!open) setPurgeTarget(null); }}
        title="Permanently delete this income entry?"
        description={purgeTarget?.ledger_entry_id
          ? "This permanently removes this receipt, its linked Customer Ledger payment row, and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail."
          : "This permanently removes this income entry and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail."}
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("income", purgeTarget.id);
          notifyRegisterChanged();
          toast.success("Income entry permanently deleted.");
          setPurgeTarget(null);
          void load();
        }}
      />
    </div>
  );
}

function IncomePendingGroupCard({
  group,
  canLedgerCreate,
  limited,
  onReceive,
}: {
  group: PendingDueGroup;
  canLedgerCreate: boolean;
  limited: boolean;
  onReceive: (customerId: string) => void;
}) {
  const { sort, onSort, rows } = useSort<OutstandingRow>(group.rows, {
    name: (b) => b.name,
    package_speed: (b) => b.package_speed,
    installation_date: (b) => b.installation_date,
    bills: (b) => b.bills,
    payments: (b) => b.payments,
    outstanding: (b) => b.outstanding,
    status: (b) => (b.is_active !== false ? 1 : 0),
  });

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="flex flex-row items-center justify-between border-b bg-muted/30 py-3">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-semibold">
            {group.due_date ? `Billing Date: ${formatDate(group.due_date)}` : "No Billing Date Set"}
          </CardTitle>
          {dueBadge(group.due_date)}
        </div>
        <span className="text-sm font-semibold tabular-nums text-amber-600 dark:text-amber-400">
          Payable: {money(group.total)}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div role="region" tabIndex={0} aria-label={group.due_date ? `Pending dues for ${formatDate(group.due_date)}` : "Pending dues without billing date"} className="overflow-x-auto">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Customer" sortKey="name" sort={sort} onSort={onSort} />
                <SortableHead label="Section & Package" sortKey="package_speed" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                {!limited ? <SortableHead label="Installed" sortKey="installation_date" sort={sort} onSort={onSort} className="hidden md:table-cell" /> : null}
                <SortableHead label="Billed" sortKey="bills" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Received" sortKey="payments" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Pending (Baqi)" sortKey="outstanding" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Status" sortKey="status" sort={sort} onSort={onSort} className="hidden sm:table-cell" />
                {canLedgerCreate ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((b) => (
                <TableRow key={b.customer_id}>
                  <TableCell>
                    <Link to={`/customers/${b.customer_id}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                      {b.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">{b.code}{b.phone ? ` · ${b.phone}` : ""}</span>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <span className="block text-sm">{b.package_speed || "—"}</span>
                    <StatusBadge value={b.customer_kind || "Existing"} className="mt-0.5 text-[11px]" />
                  </TableCell>
                  {!limited ? <TableCell className="hidden whitespace-nowrap text-sm md:table-cell">{formatDate(b.installation_date)}</TableCell> : null}
                  <TableCell className="text-right tabular-nums">{money(b.bills)}</TableCell>
                  <TableCell className="text-right tabular-nums text-emerald-600 dark:text-emerald-400">{money(b.payments)}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums text-amber-600 dark:text-amber-400">{money(b.outstanding)}</TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <StatusBadge value={b.is_active === false ? "Inactive" : "Pending"} />
                  </TableCell>
                  {canLedgerCreate ? (
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onReceive(b.customer_id)}>
                        Receive
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
