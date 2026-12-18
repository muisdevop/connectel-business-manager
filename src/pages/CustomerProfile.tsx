import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, CalendarClock, CheckCircle2, Coins, CreditCard, Network, Pencil, Plus,
  Receipt, RefreshCw, Router, Search, Tag, Trash2, UserCheck, Users, UserX, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { CnicCardSection } from "@/components/CnicFields";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { KpiCard } from "@/components/KpiCard";
import { LedgerEntryDialog, QuickPaymentDialog, paymentMethodLabel } from "@/components/LedgerDialogs";
import { RechargeBadge, RechargeDialog } from "@/components/RechargeDialogs";
import { SortableHead } from "@/components/SortableHead";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { saveCustomerCnicImages } from "@/lib/cnic";
import { formatDate, money, num } from "@/lib/format";
import { canEditRecord, roleLabel } from "@/lib/roles";
import { navigate } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type { OutstandingRow, Row } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CustomerDialog } from "@/pages/Customers";

const ALL = "__all__";

export function CustomerProfile({ customerId }: { customerId: string }) {
  const { user, can, settings } = useAuth();
  const canView = can("customers", "view");
  const canEdit = can("customers", "edit");
  const canDelete = can("customers", "delete");
  const canViewLedger = can("ledger", "view");
  const canLedgerCreate = can("ledger", "create");
  const canLedgerEdit = can("ledger", "edit");
  const canLedgerDelete = can("ledger", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);
  const showCollectorAdmin = can("employees", "view") && !user?.assigned_customers_only;
  const limited = Boolean(user?.limited_visibility);

  const [customer, setCustomer] = useState<Row | null>(null);
  const [balance, setBalance] = useState<OutstandingRow | null>(null);
  const [ledgerRows, setLedgerRows] = useState<Row[]>([]);
  const [allBalances, setAllBalances] = useState<OutstandingRow[]>([]);
  const [collectorName, setCollectorName] = useState<string>("");
  const [showVoided, setShowVoided] = useState(false);
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerUserFilter, setLedgerUserFilter] = useState(ALL);
  const [ledgerRoleFilter, setLedgerRoleFilter] = useState(ALL);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);

  const [editOpen, setEditOpen] = useState(false);
  const [editOpenCnic, setEditOpenCnic] = useState(false);
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [chargeMode, setChargeMode] = useState<"create" | "edit">("create");
  const [editLedgerRow, setEditLedgerRow] = useState<Row | null>(null);
  const [voidLedgerTarget, setVoidLedgerTarget] = useState<Row | null>(null);
  const [purgeLedgerTarget, setPurgeLedgerTarget] = useState<Row | null>(null);
  const [voidCustomerOpen, setVoidCustomerOpen] = useState(false);
  const [purgeCustomerOpen, setPurgeCustomerOpen] = useState(false);

  const load = useCallback(async () => {
    if (!canView) return;
    const seq = ++loadSeqRef.current;
    const isInitial = loadedIdRef.current !== customerId;
    if (isInitial) {
      setLoading(true);
      setError(null);
      setCustomer(null);
    } else {
      setRefreshing(true);
    }
    try {
      const [cust, out, led, emps] = await Promise.all([
        api.get("customers", customerId),
        api.outstanding().catch(() => ({ rows: [] as OutstandingRow[], total: 0 })),
        canViewLedger
          ? api.list("ledger", { include_voided: canLedgerDelete && showVoided ? true : undefined })
          : Promise.resolve([] as Row[]),
        showCollectorAdmin ? api.list("employees").catch(() => [] as Row[]) : Promise.resolve([] as Row[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedIdRef.current = customerId;
      setCustomer(cust);
      setAllBalances(out.rows);
      setBalance(out.rows.find((r) => r.customer_id === customerId) ?? null);
      setLedgerRows(led.filter((r) => r.customer_id === customerId));
      const matched = cust.assigned_employee_id
        ? emps.find((e) => e.id === cust.assigned_employee_id && !e.voided)
        : null;
      setCollectorName(matched ? String(matched.name ?? "") : "");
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
  }, [customerId, canView, canViewLedger, canLedgerDelete, showVoided, showCollectorAdmin]);

  useEffect(() => { void load(); }, [load]);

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

  const filteredLedgerRows = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return ledgerRows.filter((r) => {
      if (ledgerUserFilter !== ALL && String(r.created_by_name ?? "").trim() !== ledgerUserFilter) return false;
      if (ledgerRoleFilter !== ALL && String(r.created_by_role ?? "").trim() !== ledgerRoleFilter) return false;
      if (!q) return true;
      const roleText = r.created_by_role ? roleLabel(String(r.created_by_role)) : "";
      const text = [
        r.date, r.entry_type, r.charge_kind, r.notes, r.invoice_ref,
        r.payment_method, r.received_by, r.created_by_name, r.created_by_role, roleText,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [ledgerRows, ledgerSearch, ledgerUserFilter, ledgerRoleFilter]);

  const { sort, onSort, rows: sortedLedger } = useSort(filteredLedgerRows, {
    date: (r) => r.date,
    entry_type: (r) => r.entry_type,
    charge_kind: (r) => r.charge_kind,
    details: (r) => String(r.notes || r.invoice_ref || ""),
    bill_amount: (r) => num(r.bill_amount),
    payment_amount: (r) => num(r.payment_amount),
    payment_method: (r) => r.payment_method,
    received_by: (r) => r.received_by,
    entered_by: (r) => r.created_by_name,
  });

  const filteredTotals = useMemo(() => {
    const active = filteredLedgerRows.filter((r) => !r.voided);
    return {
      count: active.length,
      billed: active.reduce((a, r) => a + num(r.bill_amount), 0),
      paid: active.reduce((a, r) => a + num(r.payment_amount), 0),
    };
  }, [filteredLedgerRows]);

  const totals = useMemo(() => {
    const active = ledgerRows.filter((r) => !r.voided);
    return {
      count: active.length,
      billed: active.reduce((a, r) => a + num(r.bill_amount), 0),
      paid: active.reduce((a, r) => a + num(r.payment_amount), 0),
      wire: active.reduce((a, r) => a + num(r.wire_charge), 0),
      router: active.reduce((a, r) => a + num(r.router_charge), 0),
      shifting: active.reduce((a, r) => a + num(r.shifting_charge), 0),
    };
  }, [ledgerRows]);

  if (!canView) return <Forbidden section="Customer Profile" />;
  if (loading || (loadedIdRef.current !== customerId && !error)) return <Loading label="Loading customer profile…" />;
  if (error || !customer) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" onClick={() => navigate("/customers")}>
          <ArrowLeft /> Back to Customers
        </Button>
        <ErrorState message={error || "Customer not found."} onRetry={() => void load()} />
      </div>
    );
  }

  const isActive = customer.is_active !== false;
  const listPrice = limited ? 0 : num(customer.package_list_price);
  const agreedBill = num(customer.agreed_bill_amount);
  const uplift = !limited && listPrice > 0 && agreedBill > listPrice ? agreedBill - listPrice : 0;
  const pending = balance?.outstanding ?? Math.max(0, totals.billed - totals.paid);

  async function toggleActive() {
    if (!canEdit || !customer) return;
    try {
      await api.update("customers", customer.id, { version: customer.version, is_active: !isActive });
      toast.success(`${String(customer.name)} marked ${!isActive ? "Active" : "Inactive"}.`);
      void load();
    } catch (err) {
      toast.error(messageFor(err));
    }
  }

  async function handleQuickSaveCnicImages(patch: { cnic_front_image?: string; cnic_back_image?: string }) {
    if (!canEdit || !customer || limited) return;
    try {
      const updated = await saveCustomerCnicImages(customer.id, {
        version: customer.version,
        ...patch,
      });
      setCustomer(updated);
      toast.success("CNIC image updated.");
    } catch (err) {
      const msg = messageFor(err);
      toast.error(msg);
      throw new Error(msg);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <Button variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-xs text-muted-foreground" onClick={() => navigate("/customers")}>
            <ArrowLeft /> Back to Customers
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{String(customer.name)}</h1>
            <Badge variant="outline" className="font-mono text-xs">{String(customer.code)}</Badge>
            {!limited && customer.cnic ? (
              <Badge variant="outline" className="gap-1 font-mono text-xs">
                <CreditCard className="size-3 text-muted-foreground" aria-hidden="true" />
                {String(customer.cnic)}
              </Badge>
            ) : null}
            <StatusBadge value={isActive ? "Active" : "Inactive"} />
            <StatusBadge value={String(customer.customer_kind || "Existing")} />
            {collectorName ? (
              <Badge variant="secondary" className="gap-1 text-xs font-normal">
                <Users className="size-3" /> Collector: {collectorName}
              </Badge>
            ) : null}
            {!limited && customer.distributor ? (
              <Badge variant="secondary" className="gap-1 text-xs font-normal">
                <Tag className="size-3" /> {String(customer.distributor)}
              </Badge>
            ) : null}
            {customer.voided ? <StatusBadge value="voided" /> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {customer.phone ? String(customer.phone) : "No phone"} · {customer.address ? String(customer.address) : "No address saved"}
          </p>
        </div>

        {(!customer.voided || canPermanentDelete) ? (
          <div className="flex flex-wrap items-center gap-2">
            {!customer.voided ? (
              <>
                <Button variant="outline" size="icon-sm" onClick={() => void load()} aria-label="Refresh" disabled={refreshing}>
                  <RefreshCw className={cn(refreshing && "animate-spin")} />
                </Button>
                {canEdit ? (
                  <Button variant="outline" size="sm" onClick={() => setRechargeOpen(true)}>
                    <CalendarClock /> Recharge
                  </Button>
                ) : null}
                {canLedgerCreate ? (
                  <Button size="sm" onClick={() => setPayOpen(true)}>
                    <Wallet /> Receive Payment
                  </Button>
                ) : null}
                {canLedgerCreate && !limited ? (
                  <Button variant="outline" size="sm" onClick={() => { setEditLedgerRow(null); setChargeMode("create"); setChargeOpen(true); }}>
                    <Plus /> Add Charge
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button variant="outline" size="sm" onClick={() => { setEditOpenCnic(false); setEditOpen(true); }}>
                    <Pencil /> Edit
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button variant="outline" size="sm" onClick={() => void toggleActive()}>
                    {isActive ? <UserX /> : <UserCheck />}
                    {isActive ? "Deactivate" : "Activate"}
                  </Button>
                ) : null}
                {canDelete ? (
                  <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setVoidCustomerOpen(true)}>
                    <Trash2 /> Void
                  </Button>
                ) : null}
              </>
            ) : null}
            {canPermanentDelete ? (
              <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setPurgeCustomerOpen(true)}>
                <XCircle /> Delete permanently
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <KpiCard
          label="Agreed Monthly Bill"
          value={money(agreedBill)}
          icon={Wallet}
          tone="info"
          hint={uplift > 0 ? `+${money(uplift)} dedicated uplift (list ${money(listPrice)})` : `${String(customer.package_speed || "No package")}`}
        />
        <KpiCard
          label="Pending Balance (Baqi)"
          value={pending > 0 ? money(pending) : "Clear"}
          icon={pending > 0 ? Receipt : CheckCircle2}
          tone={pending > 0 ? "warning" : "positive"}
          hint={`Total billed: ${money(totals.billed)}`}
        />
        <KpiCard
          label="Total Paid"
          value={money(totals.paid)}
          icon={Coins}
          tone="positive"
          hint={`Cash ${money(balance?.cash_received ?? 0)} · Account ${money(balance?.bank_received ?? 0)}`}
        />
        <KpiCard
          label="Recharge Status"
          value={customer.recharge_date ? formatDate(customer.recharge_date) : "Not Set"}
          icon={CalendarClock}
          tone={customer.recharge_status === "Advance" ? "positive" : customer.recharge_status === "Late" ? "negative" : "default"}
          hint={`${String(customer.recharge_status || "On Time")}${num(customer.recharge_days) > 0 ? ` (${num(customer.recharge_days)}d)` : ""}`}
        />
      </div>

      {/* Account & Technical Detail Cards */}
      <div className={cn("grid gap-5", !limited && "lg:grid-cols-2")}>
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <CardHeader className="border-b bg-muted/35 py-3">
            <CardTitle className="text-sm font-semibold">Account, Billing &amp; Recharge Details</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">Status</p>
              <div className="mt-1"><StatusBadge value={isActive ? "Active" : "Inactive"} /></div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Bandwidth / Package</p>
              <p className="mt-1 font-semibold">{String(customer.package_speed || "—")}</p>
            </div>
            {!limited ? (
              <>
                <div>
                  <p className="text-xs text-muted-foreground">CNIC Number</p>
                  <p className="mt-1 font-mono text-sm font-medium">{String(customer.cnic || "—")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Distributor Label</p>
                  <p className="mt-1 font-medium">{String(customer.distributor || "—")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Date of Installation</p>
                  <p className="mt-1 font-medium">{formatDate(customer.installation_date)}</p>
                </div>
              </>
            ) : null}
            <div>
              <p className="text-xs text-muted-foreground">Agreed Billing Date</p>
              <p className="mt-1 font-medium">{formatDate(customer.agreed_billing_date)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Latest Recharge</p>
              <div className="mt-1">
                <RechargeBadge date={customer.recharge_date} status={customer.recharge_status} days={customer.recharge_days} />
              </div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Customer Section</p>
              <div className="mt-1"><StatusBadge value={String(customer.customer_kind || "Existing")} /></div>
            </div>
            {!limited && customer.notes ? (
              <div className="col-span-2 border-t pt-2.5">
                <p className="text-xs text-muted-foreground">Notes</p>
                <p className="mt-0.5 text-sm">{String(customer.notes)}</p>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {!limited ? (
          <Card className="gap-0 overflow-hidden py-0 shadow-xs">
            <CardHeader className="border-b bg-muted/35 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Network className="size-4 text-primary" />
                Ports, Router, OLT &amp; Setup Charges
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Bandwidth / Package</p>
                <p className="mt-1 font-semibold">{String(customer.package_speed || "—")}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Client Router</p>
                <p className="mt-1 flex items-center gap-1.5 font-medium">
                  <Router className="size-3.5 text-muted-foreground" />
                  {String(customer.router_model || "—")}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Service Port</p>
                <div className="mt-1"><StatusBadge value={String(customer.service_port || "Unassigned")} /></div>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">OLT Type &amp; Port</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <StatusBadge value={String(customer.olt_type || "Unassigned")} />
                  <StatusBadge value={String(customer.olt_port || "Unassigned")} />
                </div>
              </div>
              <div className="col-span-2 grid grid-cols-3 gap-2 border-t pt-2.5">
                <div>
                  <p className="text-xs text-muted-foreground">Wire Charges</p>
                  <p className="font-medium tabular-nums">{money(totals.wire)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Router Charges</p>
                  <p className="font-medium tabular-nums">{money(totals.router)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Shifting Fees</p>
                  <p className="font-medium tabular-nums">{money(totals.shifting)}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>

      {/* CNIC & Identity Documents Card */}
      {!limited ? (
        <CnicCardSection
          key={customer.id}
          cnic={String(customer.cnic ?? "")}
          frontImage={String(customer.cnic_front_image ?? "")}
          backImage={String(customer.cnic_back_image ?? "")}
          customerName={String(customer.name ?? "Customer")}
          canEdit={canEdit && !customer.voided}
          onEdit={() => { setEditOpenCnic(true); setEditOpen(true); }}
          onQuickSaveImages={canEdit && !customer.voided ? handleQuickSaveCnicImages : undefined}
        />
      ) : null}

      {/* Ledger History Table */}
      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        <CardHeader className="flex flex-col gap-3 border-b bg-muted/35 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                Customer Ledger History ({filteredLedgerRows.length}{filteredLedgerRows.length !== ledgerRows.length ? ` of ${ledgerRows.length}` : ""})
              </CardTitle>
              <CardDescription>All bills, installation/shifting charges, recharges, and Cash/Account receipts.</CardDescription>
            </div>
            {canLedgerDelete ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} className="accent-primary" />
                Show voided
              </label>
            ) : null}
          </div>
          {canViewLedger ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:max-w-xs">
                <Search className="absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  placeholder="Search type, notes, collector, user…"
                  className="h-8 pl-8 text-xs"
                  aria-label="Search customer ledger history"
                />
              </div>
              <Select value={ledgerUserFilter} onValueChange={setLedgerUserFilter}>
                <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Filter ledger by user">
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All users</SelectItem>
                  {ledgerUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={ledgerRoleFilter} onValueChange={setLedgerRoleFilter}>
                <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Filter ledger by role">
                  <SelectValue placeholder="All roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All roles</SelectItem>
                  {ledgerRoles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
                </SelectContent>
              </Select>
              {(ledgerSearch || ledgerUserFilter !== ALL || ledgerRoleFilter !== ALL) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => {
                    setLedgerSearch("");
                    setLedgerUserFilter(ALL);
                    setLedgerRoleFilter(ALL);
                  }}
                >
                  Reset filters
                </Button>
              ) : null}
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="p-0">
          {!canViewLedger ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Your account does not have Ledger view permission.</p>
          ) : sortedLedger.length === 0 ? (
            <EmptyState
              title={ledgerSearch || ledgerUserFilter !== ALL || ledgerRoleFilter !== ALL ? "No matching ledger entries" : "No ledger entries for this customer yet"}
              description={ledgerSearch || ledgerUserFilter !== ALL || ledgerRoleFilter !== ALL ? "Try clearing your search or user/role filters." : "Add a monthly bill, installation charge, or record a payment."}
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                    <SortableHead label="Type" sortKey="entry_type" sort={sort} onSort={onSort} />
                    <SortableHead label="Charge Kind" sortKey="charge_kind" sort={sort} onSort={onSort} />
                    <SortableHead label="Details / Notes" sortKey="details" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                    <SortableHead label="Bill (Rs)" sortKey="bill_amount" sort={sort} onSort={onSort} align="right" />
                    <SortableHead label="Paid (Rs)" sortKey="payment_amount" sort={sort} onSort={onSort} align="right" />
                    <SortableHead label="Method" sortKey="payment_method" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                    <SortableHead label="Collected By" sortKey="received_by" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                    <SortableHead label="Entered By" sortKey="entered_by" sort={sort} onSort={onSort} className="hidden xl:table-cell" />
                    {(canLedgerEdit || canLedgerDelete) ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedLedger.map((r) => {
                    const editable = canEditRecord(user, r, canLedgerEdit);
                    const voidable = canEditRecord(user, r, canLedgerDelete);
                    return (
                      <TableRow key={r.id} className={cn(Boolean(r.voided) && "opacity-55")}>
                        <TableCell className="whitespace-nowrap text-sm">{formatDate(r.date)}</TableCell>
                        <TableCell><StatusBadge value={String(r.entry_type ?? "")} /></TableCell>
                        <TableCell>
                          <StatusBadge value={String(r.charge_kind ?? "")} />
                          {r.voided ? <StatusBadge value="voided" className="ml-1.5" /> : null}
                        </TableCell>
                        <TableCell className="hidden max-w-[30ch] truncate text-xs text-muted-foreground md:table-cell">
                          {String(r.notes || r.invoice_ref || "—")}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {num(r.bill_amount) > 0 ? money(r.bill_amount) : "—"}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                          {num(r.payment_amount) > 0 ? money(r.payment_amount) : "—"}
                        </TableCell>
                        <TableCell className="hidden text-xs md:table-cell">
                          {num(r.payment_amount) > 0 ? paymentMethodLabel(String(r.payment_method || "Cash")) : "—"}
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                          {String(r.received_by || "—")}
                        </TableCell>
                        <TableCell className="hidden text-xs xl:table-cell">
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
                        {(canLedgerEdit || canLedgerDelete) ? (
                          <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              {editable ? (
                                <Button variant="ghost" size="icon-xs" aria-label="Edit ledger entry" onClick={() => { setEditLedgerRow(r); setChargeMode("edit"); setChargeOpen(true); }}>
                                  <Pencil />
                                </Button>
                              ) : null}
                              {voidable ? (
                                <Button variant="ghost" size="icon-xs" aria-label="Void ledger entry" className="text-destructive hover:text-destructive" onClick={() => setVoidLedgerTarget(r)}>
                                  <Trash2 />
                                </Button>
                              ) : null}
                              {canPermanentDelete ? (
                                <Button variant="ghost" size="icon-xs" aria-label="Delete ledger entry permanently" title="Delete permanently" className="text-destructive hover:text-destructive" onClick={() => setPurgeLedgerTarget(r)}>
                                  <XCircle />
                                </Button>
                              ) : null}
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={3} className="font-medium">
                      {ledgerSearch || ledgerUserFilter !== ALL || ledgerRoleFilter !== ALL ? "Filtered Ledger Summary" : "Active Ledger Summary"}
                    </TableCell>
                    <TableCell className="hidden md:table-cell" />
                    <TableCell className="text-right font-semibold tabular-nums">{money(filteredTotals.billed)}</TableCell>
                    <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{money(filteredTotals.paid)}</TableCell>
                    <TableCell colSpan={(canLedgerEdit || canLedgerDelete) ? 4 : 3} className="hidden text-xs text-muted-foreground md:table-cell">
                      Balance: {money(pending)}
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {canEdit ? (
        <>
          <CustomerDialog
            open={editOpen}
            onOpenChange={(next) => { setEditOpen(next); if (!next) setEditOpenCnic(false); }}
            mode="edit"
            row={customer}
            initialCnicOpen={editOpenCnic}
            onSaved={() => void load()}
          />
          <RechargeDialog
            open={rechargeOpen}
            onOpenChange={setRechargeOpen}
            customer={customer}
            onSaved={() => void load()}
          />
        </>
      ) : null}

      {(canLedgerCreate || canLedgerEdit) ? (
        <>
          <QuickPaymentDialog
            open={payOpen}
            onOpenChange={setPayOpen}
            balances={allBalances}
            preselectedCustomerId={customer.id}
            onSaved={() => void load()}
          />
          <LedgerEntryDialog
            open={chargeOpen}
            onOpenChange={setChargeOpen}
            mode={chargeMode}
            row={editLedgerRow}
            preselectedCustomerId={customer.id}
            customers={[customer]}
            balances={allBalances}
            onSaved={() => void load()}
          />
        </>
      ) : null}

      <ConfirmDialog
        open={Boolean(voidLedgerTarget)}
        onOpenChange={(next) => { if (!next) setVoidLedgerTarget(null); }}
        title="Void ledger entry?"
        description="Voiding removes this entry from balances and voids any synced Income receipt."
        confirmLabel="Void Entry"
        destructive
        onConfirm={async () => {
          if (!voidLedgerTarget) return;
          await api.voidRow("ledger", voidLedgerTarget.id);
          toast.success("Ledger entry voided.");
          void load();
        }}
      />

      <ConfirmDialog
        open={voidCustomerOpen}
        onOpenChange={setVoidCustomerOpen}
        title={`Void customer ${String(customer.name)}?`}
        description="Voiding hides the customer from active directories while keeping ledger audit history."
        confirmLabel="Void Customer"
        destructive
        onConfirm={async () => {
          await api.voidRow("customers", customer.id);
          toast.success("Customer voided.");
          navigate("/customers");
        }}
      />

      <ConfirmDialog
        open={Boolean(purgeLedgerTarget)}
        onOpenChange={(next) => { if (!next) setPurgeLedgerTarget(null); }}
        title="Permanently delete ledger entry?"
        description="This permanently removes this ledger entry, any linked Income mirror receipt, and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeLedgerTarget) return;
          await api.deleteRowPermanently("ledger", purgeLedgerTarget.id);
          notifyRegisterChanged();
          toast.success("Ledger entry permanently deleted.");
          void load();
        }}
      />

      <ConfirmDialog
        open={purgeCustomerOpen}
        onOpenChange={setPurgeCustomerOpen}
        title={`Permanently delete customer ${String(customer.name)}?`}
        description="This permanently removes this customer record. Customers who still have ledger or income entries cannot be deleted. A snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          await api.deleteRowPermanently("customers", customer.id);
          toast.success("Customer permanently deleted.");
          navigate("/customers");
        }}
      />
    </div>
  );
}
