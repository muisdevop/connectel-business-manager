import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Banknote, Building2, Landmark, Loader2, Pencil, Plus, RefreshCw, Repeat,
  Smartphone, Trash2, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { UserRoleFilterControls, useUserRoleFilter } from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { api, messageFor, newIdempotencyKey, notifyRegisterChanged } from "@/lib/api";
import { currentMonth, formatDate, money, monthEnd, monthStart, num, todayISO } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { Link } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type { AccountRegisterReport, AccountRegisterSummary, AccountType } from "@/lib/types";
import { cn } from "@/lib/utils";

function accountIcon(type: AccountType) {
  if (type === "cash") return Banknote;
  if (type === "wallet") return Smartphone;
  return Building2;
}

function AccountFormDialog({
  open,
  onOpenChange,
  editing,
  isAdmin,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: AccountRegisterSummary | null;
  isAdmin: boolean;
  onSaved: () => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("bank");
  const [openingBalance, setOpeningBalance] = useState("0");
  const [openingDate, setOpeningDate] = useState(todayISO());
  const [isActive, setIsActive] = useState(true);
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);
    if (editing) {
      setCode(editing.code);
      setName(editing.name);
      setType(editing.account_type);
      setOpeningBalance(String(editing.opening_balance ?? 0));
      setOpeningDate(editing.opening_date || todayISO());
      setIsActive(editing.is_active !== false);
      setNotes(editing.notes ?? "");
    } else {
      setCode("");
      setName("");
      setType(isAdmin ? "bank" : "wallet");
      setOpeningBalance("0");
      setOpeningDate(todayISO());
      setIsActive(true);
      setNotes("");
    }
  }, [open, editing, isAdmin]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim() || !name.trim()) {
      setError("Code and account name are required.");
      return;
    }
    const ob = Number(openingBalance || 0);
    if (!Number.isFinite(ob) || ob < 0) {
      setError("Opening balance must be zero or positive.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (editing) {
        const body: Record<string, unknown> = {
          version: editing.version ?? 1,
          code: code.trim().toUpperCase(),
          name: name.trim(),
          account_type: type,
          is_active: isActive,
          notes: notes.trim(),
        };
        if (isAdmin) {
          body.opening_balance = ob;
          body.opening_date = openingDate || null;
        }
        await api.update("accounts", editing.id, body);
        toast.success(`Updated account ${name.trim()}.`);
      } else {
        await api.create("accounts", {
          code: code.trim().toUpperCase(),
          name: name.trim(),
          account_type: type,
          opening_balance: ob,
          opening_date: openingDate || todayISO(),
          is_active: isActive,
          notes: notes.trim(),
        }, keyRef.current);
        toast.success(`Created account ${name.trim()}.`);
      }
      onSaved();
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
          <DialogTitle>{editing ? `Edit Account — ${editing.code}` : "Add Cash, Bank or Wallet Account"}</DialogTitle>
          <DialogDescription>
            Opening balances automatically post a balanced journal entry against <strong>3000 Opening Balance Equity</strong>.
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p> : null}
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1">
            <Label htmlFor="acc-code">Account Code<span className="text-destructive">*</span></Label>
            <Input id="acc-code" maxLength={40} value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. JAZZCASH-1" disabled={Boolean(editing?.is_system)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="acc-type">Type<span className="text-destructive">*</span></Label>
            <Select value={type} onValueChange={(v) => setType(v as AccountType)} disabled={Boolean(editing?.is_system)}>
              <SelectTrigger id="acc-type" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {isAdmin ? <SelectItem value="cash">Cash (Office Safe / Petty Cash)</SelectItem> : null}
                <SelectItem value="bank">Bank Account (HBL, Meezan, etc.)</SelectItem>
                <SelectItem value="wallet">Mobile Wallet (JazzCash, Easypaisa)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="acc-name">Account Name<span className="text-destructive">*</span></Label>
            <Input id="acc-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. JazzCash Merchant" />
          </div>
          {(!editing || isAdmin) ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="acc-ob">Opening Balance (Rs)</Label>
                <Input id="acc-ob" type="number" step="0.01" min="0" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="acc-od">Opening Date</Label>
                <Input id="acc-od" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground sm:col-span-2">Only Admin can modify an account&apos;s opening balance after creation.</p>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs sm:col-span-2">
            <Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(Boolean(v))} disabled={Boolean(editing?.is_system)} />
            Account is active (selectable on new vouchers and transfers)
          </label>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="acc-notes">Notes</Label>
            <Textarea id="acc-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Account number, branch, IBAN…" />
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {editing ? "Save Changes" : "Create Account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Accounts() {
  const { user, can, settings } = useAuth();
  const isAdmin = user?.role === "admin";
  const allowed = Boolean(isAdmin && can("reconciliation", "view") && !user.assigned_customers_only);
  const canManage = isAdmin && can("reconciliation", "create");
  const canPermanentDelete = Boolean(isAdmin && settings.allow_permanent_delete);

  const [from, setFrom] = useState(() => monthStart(currentMonth()));
  const [to, setTo] = useState(() => monthEnd(currentMonth()));
  const [report, setReport] = useState<AccountRegisterReport | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AccountRegisterSummary | null>(null);
  const [voidTarget, setVoidTarget] = useState<AccountRegisterSummary | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<AccountRegisterSummary | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState("");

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
      const rep = await api.accountRegisters({ from, to });
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setReport(rep);
      setSelectedId((prev) => (prev && rep.accounts.some((a) => a.id === prev) ? prev : rep.accounts[0]?.id ?? null));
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
  }, [allowed, from, to]);

  useEffect(() => { void load(); }, [load]);

  const selected = useMemo(
    () => report?.accounts.find((a) => a.id === selectedId) ?? report?.accounts[0] ?? null,
    [report, selectedId],
  );

  const ledgerFilter = useUserRoleFilter(selected?.ledger ?? [], {
    userResolver: (r) => r.actor_name || "",
    roleResolver: (r) => r.actor_role || "",
  });

  const filteredLedger = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return ledgerFilter.filtered.filter((r) => {
      if (!q) return true;
      return `${r.voucher_no || ""} ${r.date} ${r.source} ${r.description} ${r.reference} ${r.actor_name || ""}`.toLowerCase().includes(q);
    });
  }, [ledgerFilter.filtered, ledgerSearch]);

  const ledgerSort = useSort(filteredLedger, {
    date: (r) => `${r.date} ${r.created_at}`,
    voucher: (r) => r.voucher_no || "",
    source: (r) => r.source,
    description: (r) => r.description,
    inflow: (r) => r.inflow,
    outflow: (r) => r.outflow,
    balance: (r) => r.running_balance,
  });

  if (!allowed) return <Forbidden section="Cash & Bank Accounts" />;

  const ct = report?.consolidated_totals;
  const collectors = (report?.collector_registers ?? []).filter((c) => num(c.gl_cash_balance) !== 0 || num(c.gl_bank_balance) !== 0);
  const legacyParts = ct ? [
    ct.accountants_cash !== 0 ? `legacy accountant ${money(ct.accountants_cash)}` : "",
    ct.collectors_clearing !== 0 ? `legacy clearing ${money(ct.collectors_clearing)}` : "",
  ].filter(Boolean) : [];

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Cash & Bank Accounts"
        description="Company treasury accounts (safe, banks, mobile wallets) and consolidated custody position across Office and Cashier drawers."
        actions={
          canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link to="/transfers"><Repeat /> Contra / Transfer</Link>
              </Button>
              <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}>
                <Plus /> Add Account
              </Button>
            </div>
          ) : null
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <DateRangeFilter from={from} to={to} allowAll={false} onChange={(f, t) => { setFrom(f); setTo(t); }} />
        <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>
          <RefreshCw className={cn("size-3.5", (loading || refreshing) && "animate-spin")} /> Refresh
        </Button>
      </div>

      {loading && !report ? (
        <Loading label="Loading accounts and GL balances…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <>
          {/* Consolidated Company Funds */}
          {ct ? (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <KpiCard
                label="Total Company Funds"
                value={money(ct.grand_total_funds)}
                icon={Landmark}
                tone="positive"
                hint={legacyParts.length > 0 ? `Includes ${legacyParts.join(", ")}` : "Strictly conserved across transfers"}
              />
              <KpiCard
                label="Office Treasury"
                value={money(ct.office_total)}
                icon={Wallet}
                hint={`Cash ${money(ct.office_cash)} · Bank ${money(ct.office_bank)} · Wallet ${money(ct.office_wallet)}`}
              />
              <KpiCard
                label="Cashier Drawers"
                value={money(ct.cashiers_cash + ct.cashiers_bank)}
                icon={Banknote}
                hint={`Cash ${money(ct.cashiers_cash)} · Bank ${money(ct.cashiers_bank)}`}
              />
              <KpiCard
                label="Funds in Transit"
                value={money(ct.in_transit)}
                icon={Repeat}
                tone={ct.in_transit > 0 ? "warning" : "default"}
                hint="GL 1090 · pending handovers/float"
              />
            </div>
          ) : null}

          {/* Account Cards */}
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {(report?.accounts ?? []).map((acct) => {
              const Icon = accountIcon(acct.account_type);
              const isSelected = selected?.id === acct.id;
              return (
                <Card
                  key={acct.id}
                  onClick={() => setSelectedId(acct.id)}
                  className={cn(
                    "cursor-pointer gap-3 py-4 transition-all hover:border-primary/50",
                    isSelected && "border-primary ring-1 ring-primary/30",
                    acct.is_active === false && "opacity-65",
                  )}
                >
                  <div className="flex items-start justify-between gap-2 px-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-muted-foreground">{acct.code}</span>
                        <StatusBadge value={acct.account_type} className="text-[10px] uppercase" />
                        {acct.is_active === false ? <StatusBadge value="Inactive" className="text-[10px]" /> : null}
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold">{acct.name}</p>
                    </div>
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Icon className="size-4" />
                    </span>
                  </div>
                  <div className="space-y-1.5 px-4">
                    <p className="text-2xl font-semibold tracking-tight tabular-nums">{money(acct.balance)}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      In {money(acct.total_in)} · Out {money(acct.total_out)}
                      {num(acct.pending_in) > 0 ? ` · Pending in ${money(acct.pending_in)}` : ""}
                    </p>
                  </div>
                  {canManage ? (
                    <div className="flex items-center justify-end gap-1.5 border-t px-4 pt-2.5" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setEditing(acct); setFormOpen(true); }}>
                        <Pencil className="size-3" /> Edit
                      </Button>
                      {isAdmin && !acct.is_system ? (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive hover:text-destructive" onClick={() => setVoidTarget(acct)}>
                          <Trash2 className="size-3" /> Void
                        </Button>
                      ) : null}
                      {canPermanentDelete && !acct.is_system ? (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive hover:text-destructive" onClick={() => setPurgeTarget(acct)}>
                          <XCircle className="size-3" /> Delete permanently
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>

          {/* Selected Account Running Ledger */}
          {selected ? (
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex flex-col gap-3 border-b bg-muted/30 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-base">{selected.code} — {selected.name} (Running Ledger)</CardTitle>
                  <CardDescription className="tabular-nums">
                    Period opening: {money(selected.period_opening)} · Debit (In): {money(selected.total_in)} · Credit (Out): {money(selected.total_out)} · Closing: {money(selected.balance)}
                  </CardDescription>
                </div>
                <UserRoleFilterControls
                  search={ledgerSearch}
                  onSearchChange={setLedgerSearch}
                  searchPlaceholder="Search voucher, description…"
                  searchLabel="Search account ledger"
                  userFilter={ledgerFilter.userFilter}
                  onUserFilterChange={ledgerFilter.setUserFilter}
                  users={ledgerFilter.users}
                  roleFilter={ledgerFilter.roleFilter}
                  onRoleFilterChange={ledgerFilter.setRoleFilter}
                  roles={ledgerFilter.roles}
                />
              </CardHeader>
              {ledgerSort.rows.length === 0 ? (
                <EmptyState title="No movements in this period" description="Transactions posted to this account will appear here with running balances." icon={<Landmark />} />
              ) : (
                <div role="region" tabIndex={0} aria-label={`${selected.name} running ledger`} className="overflow-x-auto">
                  <Table className="min-w-[820px]">
                    <TableHeader className="bg-muted/40">
                      <TableRow className="hover:bg-transparent">
                        <SortableHead label="Date" sortKey="date" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <SortableHead label="Voucher" sortKey="voucher" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <SortableHead label="Source" sortKey="source" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <SortableHead label="Description" sortKey="description" sort={ledgerSort.sort} onSort={ledgerSort.onSort} />
                        <TableHead>Actor</TableHead>
                        <SortableHead label="Debit (In)" sortKey="inflow" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                        <SortableHead label="Credit (Out)" sortKey="outflow" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                        <SortableHead label="Running Balance" sortKey="balance" sort={ledgerSort.sort} onSort={ledgerSort.onSort} align="right" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledgerSort.rows.map((r) => (
                        <TableRow key={r.id} className={cn("tabular-nums", r.is_reversed && "opacity-60 line-through")}>
                          <TableCell className="whitespace-nowrap">{formatDate(r.date)}</TableCell>
                          <TableCell className="font-mono text-xs">{r.voucher_no || "—"}</TableCell>
                          <TableCell><Badge variant="secondary" className="text-[10px] capitalize">{r.source.replaceAll("_", " ")}</Badge></TableCell>
                          <TableCell className="max-w-[260px] truncate">{r.description}</TableCell>
                          <TableCell className="text-xs">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>{r.actor_name || "—"}</span>
                              {r.actor_role ? <RoleBadge role={r.actor_role} label={roleLabel(r.actor_role)} /> : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right text-emerald-600 dark:text-emerald-400">{r.inflow > 0 ? money(r.inflow) : "—"}</TableCell>
                          <TableCell className="text-right text-rose-600 dark:text-rose-400">{r.outflow > 0 ? money(r.outflow) : "—"}</TableCell>
                          <TableCell className="text-right font-semibold">{money(r.running_balance)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Card>
          ) : null}

          {/* Legacy Clearing Balances (shown only if non-zero) */}
          {collectors.length > 0 ? (
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b bg-muted/30 py-3.5">
                <div>
                  <CardTitle className="text-base">Legacy Clearing (GL 1030 / 1035)</CardTitle>
                  <CardDescription>Historical unsettled balances from retired collector accounts. Clear via manual journal entry if needed.</CardDescription>
                </div>
              </CardHeader>
              <div role="region" tabIndex={0} aria-label="Collector clearing balances" className="overflow-x-auto">
                <Table className="min-w-[540px]">
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Collector</TableHead>
                      <TableHead className="text-right">Cash Clearing</TableHead>
                      <TableHead className="text-right">Bank Clearing</TableHead>
                      <TableHead className="text-right">Total Unsettled</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {collectors.map((c) => (
                      <TableRow key={c.owner_id || c.cashier_id} className="tabular-nums">
                        <TableCell className="font-medium">{c.name || c.cashier_name} <span className="text-xs text-muted-foreground">@{c.username || c.cashier_username}</span></TableCell>
                        <TableCell className="text-right">{money(c.gl_cash_balance)}</TableCell>
                        <TableCell className="text-right">{money(c.gl_bank_balance)}</TableCell>
                        <TableCell className="text-right font-semibold">{money(num(c.gl_cash_balance) + num(c.gl_bank_balance))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
          ) : null}
        </>
      )}

      <AccountFormDialog open={formOpen} onOpenChange={setFormOpen} editing={editing} isAdmin={isAdmin} onSaved={() => void load()} />

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title={`Void account ${voidTarget?.code}?`}
        description="Voiding hides the account and reverses its opening balance journal entry. Default system accounts cannot be voided."
        confirmLabel="Void Account"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("accounts", voidTarget.id);
          toast.success(`Voided account ${voidTarget.code}.`);
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(next) => { if (!next) setPurgeTarget(null); }}
        title={`Permanently delete account ${purgeTarget?.code}?`}
        description="This permanently removes the account and its opening balance journal entry. Accounts with recorded transactions or transfers cannot be deleted. A snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("accounts", purgeTarget.id);
          notifyRegisterChanged();
          toast.success(`Permanently deleted account ${purgeTarget.code}.`);
          void load();
        }}
      />
    </div>
  );
}
