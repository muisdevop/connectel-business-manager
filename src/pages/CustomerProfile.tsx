import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, CalendarClock, CheckCircle2, Coins, Network, Pencil, Plus,
  Receipt, RefreshCw, Router, Tag, Trash2, UserCheck, Users, UserX, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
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
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, messageFor } from "@/lib/api";
import { formatDate, money, num } from "@/lib/format";
import { canEditRecord } from "@/lib/roles";
import { navigate } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type { OutstandingRow, Row } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CustomerDialog } from "@/pages/Customers";

export function CustomerProfile({ customerId }: { customerId: string }) {
  const { user, can } = useAuth();
  const canView = can("customers", "view");
  const canEdit = can("customers", "edit");
  const canDelete = can("customers", "delete");
  const canViewLedger = can("ledger", "view");
  const canLedgerCreate = can("ledger", "create");
  const canLedgerEdit = can("ledger", "edit");
  const canLedgerDelete = can("ledger", "delete");
  const showCollectorAdmin = can("employees", "view") && !user?.assigned_customers_only;
  const limited = Boolean(user?.limited_visibility);

  const [customer, setCustomer] = useState<Row | null>(null);
  const [balance, setBalance] = useState<OutstandingRow | null>(null);
  const [ledgerRows, setLedgerRows] = useState<Row[]>([]);
  const [allBalances, setAllBalances] = useState<OutstandingRow[]>([]);
  const [collectorName, setCollectorName] = useState<string>("");
  const [showVoided, setShowVoided] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [chargeOpen, setChargeOpen] = useState(false);
  const [chargeMode, setChargeMode] = useState<"create" | "edit">("create");
  const [editLedgerRow, setEditLedgerRow] = useState<Row | null>(null);
  const [voidLedgerTarget, setVoidLedgerTarget] = useState<Row | null>(null);
  const [voidCustomerOpen, setVoidCustomerOpen] = useState(false);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const [cust, out, led, emps] = await Promise.all([
        api.get("customers", customerId),
        api.outstanding().catch(() => ({ rows: [] as OutstandingRow[], total: 0 })),
        canViewLedger
          ? api.list("ledger", { include_voided: canLedgerDelete && showVoided ? true : undefined })
          : Promise.resolve([] as Row[]),
        showCollectorAdmin ? api.list("employees").catch(() => [] as Row[]) : Promise.resolve([] as Row[]),
      ]);
      setCustomer(cust);
      setAllBalances(out.rows);
      setBalance(out.rows.find((r) => r.customer_id === customerId) ?? null);
      setLedgerRows(led.filter((r) => r.customer_id === customerId));
      const matched = cust.assigned_employee_id
        ? emps.find((e) => e.id === cust.assigned_employee_id && !e.voided)
        : null;
      setCollectorName(matched ? String(matched.name ?? "") : "");
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [customerId, canView, canViewLedger, canLedgerDelete, showVoided, showCollectorAdmin]);

  useEffect(() => { void load(); }, [load]);

  const { sort, onSort, rows: sortedLedger } = useSort(ledgerRows, {
    date: (r) => r.date,
    entry_type: (r) => r.entry_type,
    charge_kind: (r) => r.charge_kind,
    bill_amount: (r) => num(r.bill_amount),
    payment_amount: (r) => num(r.payment_amount),
    payment_method: (r) => r.payment_method,
    received_by: (r) => r.received_by,
  });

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
  if (loading) return <Loading label="Loading customer profile…" />;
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

        {!customer.voided ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="icon-sm" onClick={() => void load()} aria-label="Refresh">
              <RefreshCw />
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
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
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

      {/* Ledger History Table */}
      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        <CardHeader className="flex flex-row items-center justify-between border-b bg-muted/35 py-3">
          <div>
            <CardTitle className="text-base">Customer Ledger History ({totals.count})</CardTitle>
            <CardDescription>All bills, installation/shifting charges, recharges, and Cash/Account receipts.</CardDescription>
          </div>
          {canLedgerDelete ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} className="accent-primary" />
              Show voided
            </label>
          ) : null}
        </CardHeader>
        <CardContent className="p-0">
          {!canViewLedger ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Your account does not have Ledger view permission.</p>
          ) : sortedLedger.length === 0 ? (
            <EmptyState
              title="No ledger entries for this customer yet"
              description="Add a monthly bill, installation charge, or record a payment."
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                    <SortableHead label="Type" sortKey="entry_type" sort={sort} onSort={onSort} />
                    <SortableHead label="Charge Kind" sortKey="charge_kind" sort={sort} onSort={onSort} />
                    <TableHead className="hidden md:table-cell">Details / Notes</TableHead>
                    <SortableHead label="Bill (Rs)" sortKey="bill_amount" sort={sort} onSort={onSort} align="right" />
                    <SortableHead label="Paid (Rs)" sortKey="payment_amount" sort={sort} onSort={onSort} align="right" />
                    <SortableHead label="Method" sortKey="payment_method" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                    <SortableHead label="Collected By" sortKey="received_by" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                    {(canLedgerEdit || canLedgerDelete) ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedLedger.map((r) => {
                    const editable = canEditRecord(user, r, canLedgerEdit);
                    const voidable = canLedgerDelete && !r.voided;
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
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    <TableCell colSpan={4} className="font-medium">Active Ledger Summary</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{money(totals.billed)}</TableCell>
                    <TableCell className="text-right font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">{money(totals.paid)}</TableCell>
                    <TableCell colSpan={(canLedgerEdit || canLedgerDelete) ? 3 : 2} className="text-xs text-muted-foreground">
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
            onOpenChange={setEditOpen}
            mode="edit"
            row={customer}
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
    </div>
  );
}
