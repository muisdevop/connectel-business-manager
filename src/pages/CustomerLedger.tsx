import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightLeft, BookOpen, CheckCircle2, Coins, Eye, MoreHorizontal, Pencil, Plus,
  Receipt, RefreshCw, Search, Trash2, UserPlus, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor, newIdempotencyKey, notifyRegisterChanged } from "@/lib/api";
import { formatDate, money, num, todayISO } from "@/lib/format";
import { canEditRecord, roleLabel } from "@/lib/roles";
import { Link } from "@/lib/router";
import { CUSTOMERS_PAGE_SIZE_KEY, usePageSize, usePagination } from "@/lib/pagination";
import { useSort } from "@/lib/sort";
import type { OutstandingReport, OutstandingRow, PendingDueGroup, Row, User } from "@/lib/types";
import { CashierReviews } from "@/components/CashierReviews";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LedgerEntryDialog, QuickPaymentDialog, paymentMethodLabel, type ChargePreset } from "@/components/LedgerDialogs";
import { RechargeBadge } from "@/components/RechargeDialogs";
import { SortableHead } from "@/components/SortableHead";
import { StatusBadge } from "@/components/StatusBadge";
import { TablePagination } from "@/components/TablePagination";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

export function CustomerLedger() {
  const { user, can, meta, settings } = useAuth();
  const limited = Boolean(user?.limited_visibility);
  const canView = can("ledger", "view");
  const canCreate = can("ledger", "create");
  const canEdit = can("ledger", "edit");
  const canDelete = can("ledger", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);

  const [ledgerRows, setLedgerRows] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [outstanding, setOutstanding] = useState<OutstandingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const [pageSize, setPageSize] = usePageSize(CUSTOMERS_PAGE_SIZE_KEY, 25);

  const [tab, setTab] = useState("old");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const [chargeFilter, setChargeFilter] = useState(ALL);
  const [methodFilter, setMethodFilter] = useState(ALL);
  const [userFilter, setUserFilter] = useState(ALL);
  const [roleFilter, setRoleFilter] = useState(ALL);

  const [payOpen, setPayOpen] = useState(false);
  const [payCustId, setPayCustId] = useState<string | undefined>(undefined);
  const [entryOpen, setEntryOpen] = useState(false);
  const [entryMode, setEntryMode] = useState<"create" | "edit">("create");
  const [entryPreset, setEntryPreset] = useState<ChargePreset>("monthly");
  const [entryCustId, setEntryCustId] = useState<string | undefined>(undefined);
  const [editRow, setEditRow] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Row | null>(null);
  const [quickBillingId, setQuickBillingId] = useState<string | null>(null);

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
      const [led, custs, out] = await Promise.all([
        api.list("ledger", { from: from || undefined, to: to || undefined, include_voided: includeVoided ? true : undefined }),
        api.list("customers", canDelete ? { include_voided: true } : {}),
        api.outstanding(),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setLedgerRows(led);
      setCustomers(custs);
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
  }, [canView, canDelete, from, to, includeVoided]);

  useEffect(() => { void load(); }, [load]);

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const balances = outstanding?.rows ?? [];
  const summary = outstanding?.summary;

  const matchesSearch = useCallback((b: OutstandingRow) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const cust = customerMap.get(b.customer_id);
    const cnic = (b as OutstandingRow & { cnic?: string }).cnic ?? cust?.cnic;
    const roleText = cust?.created_by_role ? roleLabel(String(cust.created_by_role)) : "";
    return [
      b.code, b.name, b.phone, cnic, b.package_speed, b.last_received_by,
      cust?.created_by_name, cust?.created_by_role, roleText,
    ].map((v) => String(v ?? "")).join(" ").toLowerCase().includes(q);
  }, [search, customerMap]);

  const ledgerUsers = useMemo(() => {
    const set = new Set<string>();
    for (const r of ledgerRows) {
      const u = String(r.created_by_name ?? "").trim();
      if (u) set.add(u);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [ledgerRows]);

  const ledgerRoles = useMemo(() => {
    const set = new Set<string>();
    for (const r of ledgerRows) {
      const role = String(r.created_by_role ?? "").trim();
      if (role) set.add(role);
    }
    return Array.from(set).sort((a, b) => roleLabel(a).localeCompare(roleLabel(b)));
  }, [ledgerRows]);

  const oldBalances = useMemo(
    () => balances.filter((b) => (b.customer_kind || "Existing") === "Existing" && matchesSearch(b)),
    [balances, matchesSearch],
  );
  const newBalances = useMemo(
    () => balances.filter((b) => b.customer_kind === "New" && matchesSearch(b)),
    [balances, matchesSearch],
  );
  const shiftedBalances = useMemo(
    () => balances.filter((b) => b.customer_kind === "Shifted" && matchesSearch(b)),
    [balances, matchesSearch],
  );

  const filteredByDue: PendingDueGroup[] = useMemo(() => {
    const groups = outstanding?.by_due ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => {
        const rows = g.rows.filter(matchesSearch);
        return { ...g, rows, total: rows.reduce((a, r) => a + r.outstanding, 0) };
      })
      .filter((g) => g.rows.length > 0);
  }, [outstanding, search, matchesSearch]);

  const searchedTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ledgerRows;
    return ledgerRows.filter((r) => {
      const c = customerMap.get(String(r.customer_id ?? ""));
      const roleText = r.created_by_role ? roleLabel(String(r.created_by_role)) : "";
      const text = [
        c?.code, c?.name, c?.phone, c?.cnic, r.charge_kind, r.entry_type, r.received_by,
        r.payment_method, r.invoice_ref, r.notes, r.created_by_name, r.created_by_role, roleText,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [ledgerRows, search, customerMap]);

  const filteredTransactions = useMemo(() => {
    return searchedTransactions.filter((r) => {
      if (chargeFilter !== ALL && String(r.charge_kind ?? "") !== chargeFilter) return false;
      if (methodFilter !== ALL && String(r.payment_method ?? "") !== methodFilter) return false;
      if (userFilter !== ALL && String(r.created_by_name ?? "").trim() !== userFilter) return false;
      if (roleFilter !== ALL && String(r.created_by_role ?? "").trim() !== roleFilter) return false;
      return true;
    });
  }, [searchedTransactions, chargeFilter, methodFilter, userFilter, roleFilter]);

  const newEntries = useMemo(
    () => searchedTransactions.filter((r) => {
      const c = customerMap.get(String(r.customer_id ?? ""));
      return c?.customer_kind === "New" || ["Installation", "Wire Charge", "Router Charge"].includes(String(r.charge_kind ?? ""));
    }),
    [searchedTransactions, customerMap],
  );
  const shiftedEntries = useMemo(
    () => searchedTransactions.filter((r) => {
      const c = customerMap.get(String(r.customer_id ?? ""));
      return c?.customer_kind === "Shifted" || String(r.charge_kind ?? "") === "Shifting Charge";
    }),
    [searchedTransactions, customerMap],
  );

  if (!canView) return <Forbidden section="Customer Ledger" />;

  function openCreateEntry(preset: ChargePreset, custId?: string) {
    setEditRow(null);
    setEntryMode("create");
    setEntryPreset(preset);
    setEntryCustId(custId);
    setEntryOpen(true);
  }
  function openEditEntry(row: Row) {
    setEditRow(row);
    setEntryMode("edit");
    setEntryOpen(true);
  }
  function openReceivePayment(custId?: string) {
    setPayCustId(custId);
    setPayOpen(true);
  }
  async function billMonthlyNow(b: OutstandingRow) {
    if (!canCreate) return;
    if (b.agreed_bill_amount == null || b.agreed_bill_amount <= 0) {
      openCreateEntry("monthly", b.customer_id);
      return;
    }
    setQuickBillingId(b.customer_id);
    try {
      const { row: submitted } = await api.create("ledger", {
        date: todayISO(),
        customer_id: b.customer_id,
        entry_type: "Invoice",
        charge_kind: "Monthly Billing",
        due_date: b.agreed_billing_date ?? todayISO(),
        bill_amount: b.agreed_bill_amount,
        payment_amount: 0,
        payment_method: "Cash",
        received_by: "",
        notes: `Monthly bill (${b.package_speed || "package"})`,
      }, newIdempotencyKey());
      toast.success(submitted.approval_status === "pending" ? "Subscriber bill submitted for approval." : `Billed ${b.name} (${money(b.agreed_bill_amount)}).`);
      await load();
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setQuickBillingId(null);
    }
  }
  async function confirmVoid() {
    if (!voidTarget) return;
    await api.voidRow("ledger", voidTarget.id);
    toast.success("Ledger entry voided.");
    setVoidTarget(null);
    await load();
  }

  const chargeKinds = meta?.charge_kinds ?? [];
  const paymentMethods = meta?.payment_methods ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Customer Ledger"
        badge={`${ledgerRows.filter((r) => !r.voided).length} entries`}
        description="Old continuous monthly billing, new customer wire/router installations, shifted details, cash/account receipts & pendings."
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}>
              <RefreshCw className={cn(refreshing && "animate-spin")} />
            </Button>
            {canCreate ? (
              <>
                <Button variant="outline" onClick={() => openCreateEntry("monthly")}>
                  <Plus /> Add charge
                </Button>
                <Button onClick={() => openReceivePayment()}>
                  <Wallet /> Receive payment
                </Button>
              </>
            ) : null}
          </>
        }
      />
      <CashierReviews onChange={() => void load()} resource="ledger" revision={ledgerRows} onEdit={openEditEntry} />

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <KpiCard label="Total Billed" value={money(summary?.total_billed)} icon={BookOpen} tone="info" loading={loading} />
        <KpiCard
          label="Total Received"
          value={money(summary?.total_received)}
          icon={Coins}
          tone="positive"
          loading={loading}
          hint={`Cash ${money(summary?.total_cash)} · Account ${money(summary?.total_bank)}`}
        />
        <KpiCard
          label="Total Pending (Baqi)"
          value={money(outstanding?.total)}
          icon={Receipt}
          tone={(outstanding?.total ?? 0) > 0 ? "warning" : "positive"}
          loading={loading}
          hint={`${summary?.pending_count ?? 0} customer(s) with payable balance`}
        />
        <KpiCard
          label="Ledger Transactions"
          value={String(ledgerRows.filter((r) => !r.voided).length)}
          icon={Wallet}
          loading={loading}
          hint={`Old ${oldBalances.length} · New ${newBalances.length} · Shifted ${shiftedBalances.length}`}
        />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <TabsList className="max-w-full flex-wrap h-auto!">
            <TabsTrigger value="old">Old Customers (Monthly)</TabsTrigger>
            <TabsTrigger value="new">New Customers ({newBalances.length})</TabsTrigger>
            <TabsTrigger value="shifted">Shifted Customers ({shiftedBalances.length})</TabsTrigger>
            <TabsTrigger value="pending">Pending ({summary?.pending_count ?? 0})</TabsTrigger>
            <TabsTrigger value="entries">All Entries</TabsTrigger>
          </TabsList>

          <div className="relative w-full lg:max-w-xs">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer, phone, CNIC, user, collector…" className="pl-9" aria-label="Search ledger"
            />
          </div>
        </div>

        {/* 1. OLD CUSTOMERS CONTINUOUS MONTHLY BILLING */}
        <TabsContent value="old" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Continuous monthly billing for existing customers — bill agreed rate or record Cash / Account collections.
            </p>
            {canCreate ? (
              <Button size="sm" variant="outline" onClick={() => openCreateEntry("monthly")}>
                <Plus /> Add monthly bill / charge
              </Button>
            ) : null}
          </div>
          <CustomerSectionTable
            rows={oldBalances}
            customerMap={customerMap}
            loading={loading}
            error={error}
            onRetry={() => void load()}
            mode="old"
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
            resetKey={search}
            canCreate={canCreate}
            limited={limited}
            quickBillingId={quickBillingId}
            onBillMonthly={(b) => void billMonthlyNow(b)}
            onAddCharge={(b) => openCreateEntry("monthly", b.customer_id)}
            onReceive={(b) => openReceivePayment(b.customer_id)}
          />
        </TabsContent>

        {/* 2. NEW CUSTOMERS SEPARATE SECTION */}
        <TabsContent value="new" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              New customers with installation date, agreed billing/due date, and wire / router installation charges.
            </p>
            {canCreate ? (
              <Button size="sm" onClick={() => openCreateEntry("new_install")}>
                <UserPlus /> Add New Customer Charge
              </Button>
            ) : null}
          </div>
          <CustomerSectionTable
            rows={newBalances}
            customerMap={customerMap}
            loading={loading}
            error={error}
            onRetry={() => void load()}
            mode="new"
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
            resetKey={search}
            canCreate={canCreate}
            limited={limited}
            quickBillingId={quickBillingId}
            onBillMonthly={(b) => void billMonthlyNow(b)}
            onAddCharge={(b) => openCreateEntry("new_install", b.customer_id)}
            onReceive={(b) => openReceivePayment(b.customer_id)}
          />
          <LedgerTransactionCard
            title="New Customer & Installation Entries"
            rows={newEntries}
            customerMap={customerMap}
            user={user}
            limited={limited}
            showUserRoleFilters
            canEdit={canEdit}
            canDelete={canDelete}
            canPermanentDelete={canPermanentDelete}
            onEdit={openEditEntry}
            onVoid={setVoidTarget}
            onPermanentDelete={setPurgeTarget}
          />
        </TabsContent>

        {/* 3. SHIFTED CUSTOMERS SECTION */}
        <TabsContent value="shifted" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Shifted customers — track whether new wire was laid, router was installed, or only shifting fee applied.
            </p>
            {canCreate ? (
              <Button size="sm" onClick={() => openCreateEntry("shifted")}>
                <ArrowRightLeft /> Add Shifted Customer Entry
              </Button>
            ) : null}
          </div>
          <CustomerSectionTable
            rows={shiftedBalances}
            customerMap={customerMap}
            loading={loading}
            error={error}
            onRetry={() => void load()}
            mode="shifted"
            pageSize={pageSize}
            onPageSizeChange={setPageSize}
            resetKey={search}
            canCreate={canCreate}
            limited={limited}
            quickBillingId={quickBillingId}
            onBillMonthly={(b) => void billMonthlyNow(b)}
            onAddCharge={(b) => openCreateEntry("shifted", b.customer_id)}
            onReceive={(b) => openReceivePayment(b.customer_id)}
          />
          <LedgerTransactionCard
            title="Shifted Customer Entries"
            rows={shiftedEntries}
            customerMap={customerMap}
            user={user}
            limited={limited}
            showUserRoleFilters
            canEdit={canEdit}
            canDelete={canDelete}
            canPermanentDelete={canPermanentDelete}
            onEdit={openEditEntry}
            onVoid={setVoidTarget}
            onPermanentDelete={setPurgeTarget}
          />
        </TabsContent>

        {/* 4. PENDING SECTION DATE BY DATE */}
        <TabsContent value="pending" className="space-y-4">
          {loading ? (
            <Card><Loading /></Card>
          ) : filteredByDue.length === 0 ? (
            <Card>
              <EmptyState
                title="No pending balances"
                description="All customer ledger balances are cleared."
              />
            </Card>
          ) : (
            <div className="space-y-4">
              {filteredByDue.map((group) => (
                <LedgerPendingGroupCard
                  key={group.label}
                  group={group}
                  customerMap={customerMap}
                  canCreate={canCreate}
                  limited={limited}
                  onReceive={openReceivePayment}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {/* 5. ALL LEDGER ENTRIES */}
        <TabsContent value="entries" className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Select value={chargeFilter} onValueChange={setChargeFilter}>
                <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All Charge Kinds</SelectItem>
                  {chargeKinds.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={methodFilter} onValueChange={setMethodFilter}>
                <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All Methods</SelectItem>
                  {paymentMethods.map((m) => <SelectItem key={m} value={m}>{paymentMethodLabel(m)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={userFilter} onValueChange={setUserFilter}>
                <SelectTrigger className="h-8 w-40" aria-label="Filter by user">
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All users</SelectItem>
                  {ledgerUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger className="h-8 w-40" aria-label="Filter by role">
                  <SelectValue placeholder="All roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All roles</SelectItem>
                  {ledgerRoles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
                </SelectContent>
              </Select>
              {(chargeFilter !== ALL || methodFilter !== ALL || userFilter !== ALL || roleFilter !== ALL) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8"
                  onClick={() => {
                    setChargeFilter(ALL);
                    setMethodFilter(ALL);
                    setUserFilter(ALL);
                    setRoleFilter(ALL);
                  }}
                >
                  Reset filters
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <DateRangeFilter from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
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

          <LedgerTransactionCard
            title="All Customer Ledger Entries"
            description="Complete log of bills, installation/shifting details, package migrations, and Cash / Account payments."
            rows={filteredTransactions}
            customerMap={customerMap}
            user={user}
            limited={limited}
            canEdit={canEdit}
            canDelete={canDelete}
            canPermanentDelete={canPermanentDelete}
            onEdit={openEditEntry}
            onVoid={setVoidTarget}
            onPermanentDelete={setPurgeTarget}
          />
        </TabsContent>
      </Tabs>

      {canCreate || canEdit ? (
        <>
          <QuickPaymentDialog
            open={payOpen}
            onOpenChange={setPayOpen}
            balances={balances}
            preselectedCustomerId={payCustId}
            onSaved={() => void load()}
          />
          <LedgerEntryDialog
            open={entryOpen}
            onOpenChange={setEntryOpen}
            mode={entryMode}
            row={editRow}
            preset={entryPreset}
            preselectedCustomerId={entryCustId}
            customers={customers.filter((c) => !c.voided)}
            balances={balances}
            onSaved={() => void load()}
          />
        </>
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => { if (!open) setVoidTarget(null); }}
        title="Void this ledger entry?"
        description="Voiding removes this entry from customer balances and automatically voids any linked Income receipt."
        confirmLabel="Void entry"
        destructive
        onConfirm={confirmVoid}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(open) => { if (!open) setPurgeTarget(null); }}
        title="Permanently delete this ledger entry?"
        description="This permanently removes this ledger entry, any linked Income mirror receipt, and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("ledger", purgeTarget.id);
          notifyRegisterChanged();
          toast.success("Ledger entry permanently deleted.");
          setPurgeTarget(null);
          void load();
        }}
      />
    </div>
  );
}

function LedgerPendingGroupCard({
  group,
  customerMap,
  canCreate,
  limited,
  onReceive,
}: {
  group: PendingDueGroup;
  customerMap: Map<string, Row>;
  canCreate: boolean;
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
          Pending: {money(group.total)}
        </span>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Customer" sortKey="name" sort={sort} onSort={onSort} />
                <SortableHead label="Package & Section" sortKey="package_speed" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                {!limited ? <SortableHead label="Installed" sortKey="installation_date" sort={sort} onSort={onSort} className="hidden md:table-cell" /> : null}
                <SortableHead label="Billed" sortKey="bills" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Received" sortKey="payments" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Pending" sortKey="outstanding" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Status" sortKey="status" sort={sort} onSort={onSort} className="hidden sm:table-cell" />
                {canCreate ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((b) => {
                const cnic = !limited ? ((b as OutstandingRow & { cnic?: string }).cnic ?? String(customerMap.get(b.customer_id)?.cnic ?? "")) : "";
                return (
                <TableRow key={b.customer_id}>
                  <TableCell>
                    <Link to={`/customers/${b.customer_id}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                      {b.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">{b.code}{b.phone ? ` · ${b.phone}` : ""}</span>
                    {cnic ? <span className="block font-mono text-[11px] text-muted-foreground">{cnic}</span> : null}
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
                  {canCreate ? (
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onReceive(b.customer_id)}>
                        Receive
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

function CustomerSectionTable({
  rows,
  customerMap,
  loading,
  error,
  onRetry,
  mode,
  pageSize,
  onPageSizeChange,
  resetKey,
  canCreate,
  limited,
  quickBillingId,
  onBillMonthly,
  onAddCharge,
  onReceive,
}: {
  rows: OutstandingRow[];
  customerMap: Map<string, Row>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  mode: "old" | "new" | "shifted";
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  resetKey: string;
  canCreate: boolean;
  limited: boolean;
  quickBillingId: string | null;
  onBillMonthly: (b: OutstandingRow) => void;
  onAddCharge: (b: OutstandingRow) => void;
  onReceive: (b: OutstandingRow) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const { sort, onSort, rows: sorted } = useSort(rows, {
    name: (b) => b.name,
    package_speed: (b) => b.package_speed,
    installation_date: (b) => b.agreed_billing_date ?? b.installation_date,
    wire_router: (b) => (b.wire_charges ?? 0) + (b.router_charges ?? 0),
    shift_details: (b) => (b.shifting_charges ?? 0) + (b.wire_charges ?? 0) + (b.router_charges ?? 0),
    agreed_bill_amount: (b) => b.agreed_bill_amount ?? 0,
    bills: (b) => b.bills,
    payments: (b) => b.payments,
    last_received_by: (b) => b.last_received_by,
    outstanding: (b) => b.outstanding,
  });

  const pagination = usePagination(sorted, {
    pageSize,
    resetKey: `${mode}|${resetKey}|${sort?.key ?? ""}|${sort?.dir ?? ""}`,
  });
  const sectionLabel = mode === "old" ? "Old customer" : mode === "new" ? "New customer" : "Shifted customer";

  return (
    <Card ref={cardRef} className="gap-0 overflow-hidden py-0 shadow-xs">
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorState message={error} onRetry={onRetry} />
      ) : sorted.length === 0 ? (
        <EmptyState
          title={`No ${mode === "old" ? "existing" : mode} customers found`}
          description="Customers matching this section will appear here."
        />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Customer" sortKey="name" sort={sort} onSort={onSort} />
                <SortableHead label="Package" sortKey="package_speed" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                <SortableHead label={limited ? "Agreed Billing" : "Installed / Billing"} sortKey="installation_date" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                {mode === "new" && !limited ? <SortableHead label="Wire / Router" sortKey="wire_router" sort={sort} onSort={onSort} /> : null}
                {mode === "shifted" && !limited ? <SortableHead label="Shift Work Details" sortKey="shift_details" sort={sort} onSort={onSort} /> : null}
                {mode === "old" ? <SortableHead label="Agreed Bill" sortKey="agreed_bill_amount" sort={sort} onSort={onSort} align="right" /> : null}
                <SortableHead label="Billed" sortKey="bills" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Received" sortKey="payments" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Via & By" sortKey="last_received_by" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                <SortableHead label="Pending" sortKey="outstanding" sort={sort} onSort={onSort} align="right" />
                {canCreate ? <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {pagination.pageRows.map((b) => {
                const cnic = !limited ? ((b as OutstandingRow & { cnic?: string }).cnic ?? String(customerMap.get(b.customer_id)?.cnic ?? "")) : "";
                return (
                <TableRow key={b.customer_id} className={cn(b.is_active === false && "opacity-65")}>
                  <TableCell className="align-top">
                    <Link to={`/customers/${b.customer_id}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                      {b.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">{b.code}{b.phone ? ` · ${b.phone}` : ""}</span>
                    {cnic ? <span className="block font-mono text-[11px] text-muted-foreground">{cnic}</span> : null}
                    {b.is_active === false ? <StatusBadge value="Inactive" className="mt-1 text-[10px]" /> : null}
                  </TableCell>
                  <TableCell className="hidden align-top md:table-cell">
                    <span>{b.package_speed || "—"}</span>
                    {b.recharge_date ? (
                      <div className="mt-1">
                        <RechargeBadge date={b.recharge_date} status={b.recharge_status} days={b.recharge_days} compact />
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap align-top text-xs md:table-cell">
                    {!limited ? <span className="block">Inst: {formatDate(b.installation_date)}</span> : null}
                    <span className={cn("block", !limited && "text-muted-foreground")}>{!limited ? "Billing: " : ""}{formatDate(b.agreed_billing_date)}</span>
                  </TableCell>
                  {mode === "new" && !limited ? (
                    <TableCell className="align-top text-xs">
                      <span className="block">Wire: <span className="font-medium tabular-nums">{money(b.wire_charges)}</span></span>
                      <span className="block text-muted-foreground">Router: <span className="font-medium tabular-nums text-foreground">{money(b.router_charges)}</span></span>
                    </TableCell>
                  ) : null}
                  {mode === "shifted" && !limited ? (
                    <TableCell className="align-top text-xs">
                      <div className="flex flex-wrap gap-1">
                        {b.wire_installed ? <Badge variant="outline" className="text-[11px]">New Wire ({money(b.wire_charges)})</Badge> : null}
                        {b.router_installed ? <Badge variant="outline" className="text-[11px]">Router ({money(b.router_charges)})</Badge> : null}
                        {b.only_shifting ? <Badge variant="secondary" className="text-[11px]">Only Shifting</Badge> : null}
                        {!b.wire_installed && !b.router_installed && !b.only_shifting ? <span className="text-muted-foreground">No shift entry yet</span> : null}
                      </div>
                      {(b.shifting_charges ?? 0) > 0 ? (
                        <span className="mt-1 block text-muted-foreground">Shift fee: {money(b.shifting_charges)}</span>
                      ) : null}
                    </TableCell>
                  ) : null}
                  {mode === "old" ? (
                    <TableCell className="text-right align-top tabular-nums">{money(b.agreed_bill_amount)}</TableCell>
                  ) : null}
                  <TableCell className="text-right align-top tabular-nums">{money(b.bills)}</TableCell>
                  <TableCell className="text-right align-top tabular-nums text-emerald-600 dark:text-emerald-400">
                    <span className="block font-medium">{money(b.payments)}</span>
                    {(b.cash_received || b.bank_received) ? (
                      <span className="block text-[11px] text-muted-foreground">
                        {b.cash_received ? `C:${money(b.cash_received).replace("Rs ", "")}` : ""}
                        {b.cash_received && b.bank_received ? " · " : ""}
                        {b.bank_received ? `A:${money(b.bank_received).replace("Rs ", "")}` : ""}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden align-top text-xs md:table-cell">
                    {b.payments > 0 ? (
                      <>
                        <span className="block font-medium">{b.last_received_by || "Office"}</span>
                        <span className="block text-muted-foreground">{paymentMethodLabel(b.last_payment_method || "Cash")}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    {b.outstanding > 0 ? (
                      <span className="font-semibold text-amber-600 dark:text-amber-400">{money(b.outstanding)}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="size-3.5" /> Clear
                      </span>
                    )}
                  </TableCell>
                  {canCreate ? (
                    <TableCell className="text-right align-top">
                      <div className="flex justify-end gap-1">
                        {mode === "old" ? (
                          <Button
                            size="sm" variant="ghost" className="h-7 px-2 text-xs"
                            disabled={quickBillingId === b.customer_id}
                            onClick={() => onBillMonthly(b)}
                            title="Bill agreed monthly amount"
                          >
                            {quickBillingId === b.customer_id ? "…" : "+ Bill"}
                          </Button>
                        ) : (
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onAddCharge(b)}>
                            + Charge
                          </Button>
                        )}
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onReceive(b)}>
                          Receive
                        </Button>
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {!loading && !error ? (
        <TablePagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          pageSize={pageSize}
          total={pagination.total}
          start={pagination.start}
          end={pagination.end}
          itemLabel="customers"
          ariaLabel={`${sectionLabel} pages`}
          onPageChange={pagination.setPage}
          onPageSizeChange={onPageSizeChange}
          scrollTargetRef={cardRef}
        />
      ) : null}
    </Card>
  );
}

function LedgerTransactionCard({
  title,
  description,
  rows,
  customerMap,
  user,
  limited = false,
  showUserRoleFilters = false,
  canEdit,
  canDelete,
  canPermanentDelete = false,
  onEdit,
  onVoid,
  onPermanentDelete,
}: {
  title: string;
  description?: string;
  rows: Row[];
  customerMap: Map<string, Row>;
  user: User | null;
  limited?: boolean;
  showUserRoleFilters?: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canPermanentDelete?: boolean;
  onEdit: (r: Row) => void;
  onVoid: (r: Row) => void;
  onPermanentDelete?: (r: Row) => void;
}) {
  const [cardUserFilter, setCardUserFilter] = useState(ALL);
  const [cardRoleFilter, setCardRoleFilter] = useState(ALL);

  const cardUsers = useMemo(() => {
    if (!showUserRoleFilters) return [];
    const set = new Set<string>();
    for (const r of rows) {
      const u = String(r.created_by_name ?? "").trim();
      if (u) set.add(u);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rows, showUserRoleFilters]);

  const cardRoles = useMemo(() => {
    if (!showUserRoleFilters) return [];
    const set = new Set<string>();
    for (const r of rows) {
      const role = String(r.created_by_role ?? "").trim();
      if (role) set.add(role);
    }
    return Array.from(set).sort((a, b) => roleLabel(a).localeCompare(roleLabel(b)));
  }, [rows, showUserRoleFilters]);

  const filtered = useMemo(() => {
    if (!showUserRoleFilters) return rows;
    return rows.filter((r) => {
      if (cardUserFilter !== ALL && String(r.created_by_name ?? "").trim() !== cardUserFilter) return false;
      if (cardRoleFilter !== ALL && String(r.created_by_role ?? "").trim() !== cardRoleFilter) return false;
      return true;
    });
  }, [rows, showUserRoleFilters, cardUserFilter, cardRoleFilter]);

  const { sort, onSort, rows: sorted } = useSort(filtered, {
    date: (r) => r.date,
    customer: (r) => customerMap.get(String(r.customer_id ?? ""))?.name ?? "",
    charge_kind: (r) => `${String(r.entry_type ?? "")} ${String(r.charge_kind ?? "")}`,
    details: (r) => String(r.notes || r.invoice_ref || r.package_to || ""),
    bill_amount: (r) => num(r.bill_amount),
    payment_amount: (r) => num(r.payment_amount),
    received_by: (r) => r.received_by || r.payment_method,
    entered_by: (r) => `${String(r.created_by_name ?? "")} ${String(r.created_by_role ?? "")}`,
    due_date: (r) => r.due_date,
  });

  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader className="flex flex-col gap-2 border-b bg-muted/35 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="text-sm font-semibold">
            {title} ({filtered.length}{filtered.length !== rows.length ? ` of ${rows.length}` : ""})
          </CardTitle>
          {description ? <CardDescription className="text-xs">{description}</CardDescription> : null}
        </div>
        {showUserRoleFilters ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={cardUserFilter} onValueChange={setCardUserFilter}>
              <SelectTrigger className="h-8 w-[145px] text-xs" aria-label="Filter entries by user">
                <SelectValue placeholder="All users" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All users</SelectItem>
                {cardUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={cardRoleFilter} onValueChange={setCardRoleFilter}>
              <SelectTrigger className="h-8 w-[145px] text-xs" aria-label="Filter entries by role">
                <SelectValue placeholder="All roles" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All roles</SelectItem>
                {cardRoles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
              </SelectContent>
            </Select>
            {(cardUserFilter !== ALL || cardRoleFilter !== ALL) ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => { setCardUserFilter(ALL); setCardRoleFilter(ALL); }}
              >
                Reset
              </Button>
            ) : null}
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="p-0">
        {sorted.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No matching ledger entries.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/25">
                <TableRow className="hover:bg-transparent">
                  <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                  <SortableHead label="Customer" sortKey="customer" sort={sort} onSort={onSort} />
                  <SortableHead label="Type / Charge" sortKey="charge_kind" sort={sort} onSort={onSort} />
                  <SortableHead label="Details" sortKey="details" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortableHead label="Bill (Rs)" sortKey="bill_amount" sort={sort} onSort={onSort} align="right" />
                  <SortableHead label="Received (Rs)" sortKey="payment_amount" sort={sort} onSort={onSort} align="right" />
                  <SortableHead label="Method & By" sortKey="received_by" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortableHead label="Entered By / Role" sortKey="entered_by" sort={sort} onSort={onSort} className="hidden xl:table-cell" />
                  <SortableHead label="Billing Date" sortKey="due_date" sort={sort} onSort={onSort} className="hidden sm:table-cell" />
                  {(canEdit || canDelete) ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((r) => {
                  const cust = customerMap.get(String(r.customer_id ?? ""));
                  const editable = canEditRecord(user, r, canEdit);
                  const voidable = canEditRecord(user, r, canDelete);
                  const wc = num(r.wire_charge);
                  const rc = num(r.router_charge);
                  const sc = num(r.shifting_charge);

                  return (
                    <TableRow key={r.id} className={cn(Boolean(r.voided) && "opacity-55")}>
                      <TableCell className="whitespace-nowrap align-top text-sm">{formatDate(r.date)}</TableCell>
                      <TableCell className="align-top">
                        {r.customer_id ? (
                          <Link to={`/customers/${String(r.customer_id)}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                            {cust ? `${String(cust.name)}${cust.voided ? " (Voided)" : ""}` : "Customer"}
                          </Link>
                        ) : (
                          <span className="block font-medium">{cust ? `${String(cust.name)}${cust.voided ? " (Voided)" : ""}` : "Customer"}</span>
                        )}
                        <span className="block text-xs text-muted-foreground">{String(cust?.code ?? "")}</span>
                        {!limited && cust?.cnic ? (
                          <span className="block font-mono text-[11px] text-muted-foreground">{String(cust.cnic)}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge value={String(r.entry_type ?? "")} />
                          <StatusBadge value={String(r.charge_kind ?? "")} />
                        </div>
                      </TableCell>
                      <TableCell className="hidden max-w-[30ch] align-top text-xs text-muted-foreground md:table-cell">
                        <div className="space-y-0.5">
                          {r.wire_installed ? <span className="mr-1.5 inline-block text-foreground">New Wire{wc > 0 ? `: ${money(wc)}` : ""}</span> : null}
                          {r.router_installed ? <span className="mr-1.5 inline-block text-foreground">Router{rc > 0 ? `: ${money(rc)}` : ""}</span> : null}
                          {r.only_shifting ? <span className="mr-1.5 inline-block text-foreground">Only Shifting{sc > 0 ? `: ${money(sc)}` : ""}</span> : null}
                          {!r.only_shifting && sc > 0 ? <span className="mr-1.5 inline-block text-foreground">Shift: {money(sc)}</span> : null}
                          {String(r.charge_kind ?? "") === "Package Migration" ? (
                            <span className="block text-foreground">
                              {String(r.package_from || "?")} → {String(r.package_to || "?")} ({num(r.amount_impact) > 0 ? "+" : ""}{money(r.amount_impact)})
                            </span>
                          ) : null}
                          {r.notes ? <span className="block truncate">{String(r.notes)}</span> : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-right align-top tabular-nums">{num(r.bill_amount) > 0 ? money(r.bill_amount) : "—"}</TableCell>
                      <TableCell className="text-right align-top font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                        {num(r.payment_amount) > 0 ? money(r.payment_amount) : "—"}
                      </TableCell>
                      <TableCell className="hidden align-top text-xs md:table-cell">
                        {num(r.payment_amount) > 0 ? (
                          <>
                            <span className="block font-medium">{paymentMethodLabel(String(r.payment_method || "Cash"))}</span>
                            <span className="block text-muted-foreground">{String(r.received_by || "—")}</span>
                          </>
                        ) : "—"}
                      </TableCell>
                      <TableCell className="hidden align-top text-xs xl:table-cell">
                        {r.created_by_name ? (
                          <>
                            <span className="block font-medium">{String(r.created_by_name)}</span>
                            {r.created_by_role ? (
                              <span className="block text-[11px] text-muted-foreground">{roleLabel(String(r.created_by_role))}</span>
                            ) : null}
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap align-top text-xs sm:table-cell">{formatDate(r.due_date)}</TableCell>
                      {(canEdit || canDelete || canPermanentDelete) ? (
                        <TableCell className="text-right align-top">
                          {(editable || voidable || canPermanentDelete) ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-sm" aria-label="Entry actions"><MoreHorizontal /></Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {editable ? <DropdownMenuItem onClick={() => onEdit(r)}><Pencil /> Edit</DropdownMenuItem> : null}
                                {voidable ? <DropdownMenuItem variant="destructive" onClick={() => onVoid(r)}><Trash2 /> Void</DropdownMenuItem> : null}
                                {canPermanentDelete && onPermanentDelete ? (
                                  <DropdownMenuItem variant="destructive" onClick={() => onPermanentDelete(r)}><XCircle /> Delete permanently</DropdownMenuItem>
                                ) : null}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : null}
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
