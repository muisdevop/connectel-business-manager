import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowRightLeft, Coins, HandCoins, Loader2, Pencil, RefreshCw, Repeat, Trash2, UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { HandoverApprovals } from "@/components/HandoverApprovals";
import { PageHeader } from "@/components/PageHeader";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { ALL_FILTER, UserRoleFilterControls, useUserRoleFilter } from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { useSort } from "@/lib/sort";
import type {
  AccountRegisterReport, RegisterTransfer, TransferChannel, TransferKind,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const KIND_LABELS: Record<string, string> = {
  cashier_handover: "Cashier Handover",
  accountant_handover: "Accountant Handover",
  float_funding: "Opening Float",
  contra: "Contra Transfer",
  collector_settlement: "Collector Settlement",
  upper_handover: "Upper Handover",
};

function TransferDialog({
  open,
  onOpenChange,
  kind,
  editing,
  report,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: TransferKind;
  editing: RegisterTransfer | null;
  report: AccountRegisterReport;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const isAccountant = user?.role === "accountant";
  const activeKind = editing ? editing.transfer_kind : kind;

  const [date, setDate] = useState(todayISO());
  const [channel, setChannel] = useState<TransferChannel>("Cash");
  const [amount, setAmount] = useState("");
  const [fromAcctId, setFromAcctId] = useState("");
  const [fromUserId, setFromUserId] = useState("");
  const [toDest, setToDest] = useState(""); // "user:<id>" or "acct:<id>"
  const [toUserId, setToUserId] = useState("");
  const [toAcctId, setToAcctId] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  const targetAccounts = useMemo(() => (report.target_accounts ?? report.accounts ?? []).filter((a) => a.is_active !== false), [report]);
  const cashAccounts = useMemo(() => targetAccounts.filter((a) => a.account_type === "cash"), [targetAccounts]);
  const bankAccounts = useMemo(() => targetAccounts.filter((a) => a.account_type !== "cash"), [targetAccounts]);
  const ownAccounts = useMemo(() => (report.accounts ?? []).filter((a) => a.is_active !== false), [report]);
  const accountants = useMemo(() => report.accountant_users ?? report.upper_users.filter((u) => u.role === "accountant"), [report]);
  const admins = useMemo(() => report.admin_users ?? report.upper_users.filter((u) => u.role === "admin"), [report]);
  const cashiers = useMemo(() => report.cashier_users ?? [], [report]);
  const collectors = useMemo(() => report.collector_users ?? [], [report]);

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);
    if (editing) {
      setDate(editing.date);
      setChannel(editing.channel);
      setAmount(String(editing.amount));
      setFromAcctId(editing.from_account_id ?? "");
      setFromUserId(editing.from_user_id ?? "");
      setToAcctId(editing.to_account_id ?? "");
      setToUserId(editing.to_user_id ?? "");
      if (editing.transfer_kind === "cashier_handover" && editing.channel === "Cash") {
        setToDest(editing.to_register_owner !== "office" ? `user:${editing.to_register_owner}` : `acct:${editing.to_account_id ?? ""}`);
      } else {
        setToDest(editing.to_account_id ? `acct:${editing.to_account_id}` : "");
      }
      setReference(editing.reference ?? "");
      setNotes(editing.notes ?? "");
      return;
    }
    setDate(report.date || todayISO());
    setChannel(activeKind === "contra" && isAccountant ? "Bank" : "Cash");
    setAmount("");
    setReference("");
    setNotes("");
    if (activeKind === "cashier_handover") {
      if (accountants[0]) setToDest(`user:${accountants[0].id}`);
      else if (cashAccounts[0]) setToDest(`acct:${cashAccounts[0].id}`);
      setToAcctId(bankAccounts[0]?.id ?? "");
      setToUserId("");
    } else if (activeKind === "accountant_handover") {
      setToAcctId(cashAccounts[0]?.id ?? bankAccounts[0]?.id ?? "");
      setToUserId(admins[0]?.id ?? "");
    } else if (activeKind === "float_funding") {
      setFromAcctId(cashAccounts[0]?.id ?? "");
      const recipients = isAdmin ? [...accountants, ...cashiers] : cashiers;
      setToUserId(recipients[0]?.id ?? "");
    } else if (activeKind === "contra") {
      const pool = isAdmin ? ownAccounts : bankAccounts;
      setFromAcctId(pool[0]?.id ?? "");
      setToAcctId(pool[1]?.id ?? "");
    } else if (activeKind === "collector_settlement") {
      setFromUserId(collectors[0]?.id ?? "");
      setToAcctId(cashAccounts[0]?.id ?? bankAccounts[0]?.id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id, activeKind]);

  const availableHint = useMemo(() => {
    if (activeKind === "contra") {
      const a = report.accounts.find((x) => x.id === fromAcctId);
      return a?.balance != null ? `Available in ${a.code}: ${money(a.balance)}` : null;
    }
    if (activeKind === "float_funding") {
      if (isAdmin) {
        const a = report.accounts.find((x) => x.id === fromAcctId);
        return a?.balance != null ? `Available in ${a.code}: ${money(a.balance)}` : null;
      }
      const b = report.accountant_summary?.gl_cash_balance;
      return b != null ? `Available in your Cash Register: ${money(b)}` : null;
    }
    if (activeKind === "collector_settlement") {
      const c = (report.collector_registers ?? []).find((x) => (x.owner_id || x.cashier_id) === fromUserId);
      if (!c) return null;
      const b = channel === "Cash" ? num(c.gl_cash_balance) : num(c.gl_bank_balance);
      return `Unsettled ${channel} clearing: ${money(b)}`;
    }
    if (activeKind === "cashier_handover") {
      return `Requires your shift on ${formatDate(date)} to be closed first. Server enforces amount ≤ retained balance.`;
    }
    if (activeKind === "accountant_handover") {
      return `Requires your Accountant shift on ${formatDate(date)} to be closed first. Server enforces amount ≤ retained cash.`;
    }
    return null;
  }, [activeKind, fromAcctId, fromUserId, channel, date, isAdmin, report]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("Enter a valid amount greater than 0.");
      return;
    }
    const body: Record<string, unknown> = {
      date,
      transfer_kind: activeKind,
      channel: activeKind === "float_funding" || activeKind === "accountant_handover" ? "Cash" : channel,
      amount: amt,
      reference: reference.trim(),
      notes: notes.trim(),
    };
    if (activeKind === "cashier_handover") {
      if (channel === "Cash") {
        if (toDest.startsWith("user:")) {
          body.to_user_id = toDest.slice(5);
          body.to_account_id = null;
        } else if (toDest.startsWith("acct:")) {
          body.to_account_id = toDest.slice(5);
          body.to_user_id = null;
        }
      } else {
        body.to_account_id = toAcctId || null;
        body.to_user_id = toUserId || null;
      }
    } else if (activeKind === "accountant_handover") {
      body.to_account_id = toAcctId || null;
      body.to_user_id = toUserId || null;
    } else if (activeKind === "float_funding") {
      body.from_account_id = isAdmin ? (fromAcctId || null) : null;
      body.to_user_id = toUserId || null;
      body.to_account_id = null;
    } else if (activeKind === "contra") {
      body.from_account_id = fromAcctId || null;
      body.to_account_id = toAcctId || null;
      body.channel = ownAccounts.find((a) => a.id === fromAcctId)?.account_type === "cash" ? "Cash" : "Bank";
    } else if (activeKind === "collector_settlement") {
      body.from_user_id = fromUserId || null;
      body.to_account_id = isAccountant && channel === "Cash" ? null : (toAcctId || null);
    }

    setPending(true);
    setError(null);
    try {
      if (editing) {
        await api.update("register_transfers", editing.id, { ...body, version: editing.version });
        toast.success("Transfer updated and resubmitted.");
      } else {
        await api.create("register_transfers", body, keyRef.current);
        toast.success(
          activeKind === "contra" || activeKind === "collector_settlement"
            ? `${KIND_LABELS[activeKind]} posted.`
            : `${KIND_LABELS[activeKind]} submitted (pending recipient acceptance).`,
        );
      }
      notifyRegisterChanged();
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  const contraPool = isAdmin ? ownAccounts : bankAccounts;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${KIND_LABELS[activeKind]}` : KIND_LABELS[activeKind]}</DialogTitle>
          <DialogDescription>
            {activeKind === "contra"
              ? "Internal movement between two company accounts. Zero P&L impact."
              : activeKind === "collector_settlement"
                ? "Settle collected funds from Collector Clearing (GL 1030/1035) into your register or account."
                : "Moves funds into 1090 Funds in Transit until the designated receiver accepts into their open shift. Zero P&L impact."}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1">
            <Label htmlFor="tx-date">Date<span className="text-destructive">*</span></Label>
            <Input id="tx-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={Boolean(editing)} required />
          </div>

          {(activeKind === "cashier_handover" || activeKind === "collector_settlement") ? (
            <div className="space-y-1">
              <Label htmlFor="tx-channel">Channel<span className="text-destructive">*</span></Label>
              <Select value={channel} onValueChange={(v) => setChannel(v as TransferChannel)}>
                <SelectTrigger id="tx-channel" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Cash">Cash</SelectItem>
                  <SelectItem value="Bank">Bank / Wallet</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="space-y-1">
              <Label>Channel</Label>
              <Input value={activeKind === "contra" ? "Account ↔ Account" : "Cash"} disabled />
            </div>
          )}

          {activeKind === "cashier_handover" && channel === "Cash" ? (
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="tx-to-dest">Hand Over To<span className="text-destructive">*</span></Label>
              <Select value={toDest} onValueChange={setToDest}>
                <SelectTrigger id="tx-to-dest" className="w-full"><SelectValue placeholder="Select destination…" /></SelectTrigger>
                <SelectContent>
                  {accountants.map((u) => (
                    <SelectItem key={`user:${u.id}`} value={`user:${u.id}`}>
                      {u.display_name || u.username} (Accountant Register)
                    </SelectItem>
                  ))}
                  {cashAccounts.map((a) => (
                    <SelectItem key={`acct:${a.id}`} value={`acct:${a.id}`}>
                      {a.code} — {a.name} (Admin)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {activeKind === "cashier_handover" && channel === "Bank" ? (
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="tx-to-bank">Target Bank / Wallet<span className="text-destructive">*</span></Label>
              <Select value={toAcctId} onValueChange={setToAcctId}>
                <SelectTrigger id="tx-to-bank" className="w-full"><SelectValue placeholder="Select account…" /></SelectTrigger>
                <SelectContent>
                  {bankAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {activeKind === "accountant_handover" ? (
            <>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tx-acct-to">Deposit / Safe Account<span className="text-destructive">*</span></Label>
                <Select value={toAcctId} onValueChange={setToAcctId}>
                  <SelectTrigger id="tx-acct-to" className="w-full"><SelectValue placeholder="Select account…" /></SelectTrigger>
                  <SelectContent>
                    {targetAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {admins.length > 0 ? (
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="tx-acct-admin">Admin Approver</Label>
                  <Select value={toUserId || "__any__"} onValueChange={(v) => setToUserId(v === "__any__" ? "" : v)}>
                    <SelectTrigger id="tx-acct-admin" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__any__">Any Admin</SelectItem>
                      {admins.map((u) => <SelectItem key={u.id} value={u.id}>{u.display_name || u.username}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </>
          ) : null}

          {activeKind === "float_funding" ? (
            <>
              {isAdmin ? (
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="tx-ff-from">From Cash Account<span className="text-destructive">*</span></Label>
                  <Select value={fromAcctId} onValueChange={setFromAcctId}>
                    <SelectTrigger id="tx-ff-from" className="w-full"><SelectValue placeholder="Select cash account…" /></SelectTrigger>
                    <SelectContent>
                      {cashAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tx-ff-to">Issue Float To<span className="text-destructive">*</span></Label>
                <Select value={toUserId} onValueChange={setToUserId}>
                  <SelectTrigger id="tx-ff-to" className="w-full"><SelectValue placeholder="Select staff…" /></SelectTrigger>
                  <SelectContent>
                    {(isAdmin ? [...accountants, ...cashiers] : cashiers).map((u) => (
                      <SelectItem key={u.id} value={u.id}>{u.display_name || u.username} ({roleLabel(u.role)})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}

          {activeKind === "contra" ? (
            <>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tx-c-from">From Account<span className="text-destructive">*</span></Label>
                <Select value={fromAcctId} onValueChange={setFromAcctId}>
                  <SelectTrigger id="tx-c-from" className="w-full"><SelectValue placeholder="Select source…" /></SelectTrigger>
                  <SelectContent>
                    {contraPool.map((a) => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tx-c-to">To Account<span className="text-destructive">*</span></Label>
                <Select value={toAcctId} onValueChange={setToAcctId}>
                  <SelectTrigger id="tx-c-to" className="w-full"><SelectValue placeholder="Select destination…" /></SelectTrigger>
                  <SelectContent>
                    {contraPool.map((a) => <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}

          {activeKind === "collector_settlement" ? (
            <>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="tx-cs-from">Collector<span className="text-destructive">*</span></Label>
                <Select value={fromUserId} onValueChange={setFromUserId}>
                  <SelectTrigger id="tx-cs-from" className="w-full"><SelectValue placeholder="Select collector…" /></SelectTrigger>
                  <SelectContent>
                    {collectors.map((u) => <SelectItem key={u.id} value={u.id}>{u.display_name || u.username}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {!(isAccountant && channel === "Cash") ? (
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="tx-cs-to">Receive Into Account<span className="text-destructive">*</span></Label>
                  <Select value={toAcctId} onValueChange={setToAcctId}>
                    <SelectTrigger id="tx-cs-to" className="w-full"><SelectValue placeholder="Select account…" /></SelectTrigger>
                    <SelectContent>
                      {(channel === "Cash" ? cashAccounts : bankAccounts).map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground sm:col-span-2">Cash will be deposited into your Accountant Cash Register.</p>
              )}
            </>
          ) : null}

          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="tx-amount">Amount (Rs)<span className="text-destructive">*</span></Label>
            <Input id="tx-amount" type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" required className="tabular-nums" />
            {availableHint ? <p className="text-xs text-muted-foreground">{availableHint}</p> : null}
          </div>

          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="tx-ref">Slip / Bag / Deposit Reference</Label>
            <Input id="tx-ref" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. BAG-01, DEP-22" />
          </div>

          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="tx-notes">Notes</Label>
            <Textarea id="tx-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional notes…" />
          </div>

          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {editing ? "Save & Resubmit" : "Submit Transfer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Transfers() {
  const { user, can } = useAuth();
  const allowed = can("reconciliation", "view") && !user?.assigned_customers_only;
  const canCreate = can("reconciliation", "create") && !user?.assigned_customers_only && !user?.limited_visibility;
  const isAdmin = user?.role === "admin";
  const isAccountant = user?.role === "accountant";
  const isCashier = user?.role === "cashier" || user?.role === "custom";

  const [from, setFrom] = useState(() => monthStart(currentMonth()));
  const [to, setTo] = useState(() => monthEnd(currentMonth()));
  const [report, setReport] = useState<AccountRegisterReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState(ALL_FILTER);
  const [statusFilter, setStatusFilter] = useState(ALL_FILTER);

  const [modal, setModal] = useState<{ kind: TransferKind; editing: RegisterTransfer | null } | null>(null);
  const [voidTarget, setVoidTarget] = useState<RegisterTransfer | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      setReport(await api.accountRegisters({ from, to }));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [allowed, from, to]);

  useEffect(() => { void load(); }, [load]);

  const userRole = useUserRoleFilter(report?.transfers ?? []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((t) => {
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (kindFilter !== ALL_FILTER && t.transfer_kind !== kindFilter) return false;
      if (statusFilter !== ALL_FILTER && t.status !== statusFilter) return false;
      if (!q) return true;
      return `${t.date} ${KIND_LABELS[t.transfer_kind] ?? t.transfer_kind} ${t.from_label || ""} ${t.to_label || ""} ${t.reference} ${t.notes} ${t.created_by_name || ""} ${t.status}`
        .toLowerCase().includes(q);
    });
  }, [userRole.filtered, from, to, kindFilter, statusFilter, search]);

  const sorted = useSort(filtered, {
    date: (t) => `${t.date} ${t.created_at}`,
    kind: (t) => KIND_LABELS[t.transfer_kind] ?? t.transfer_kind,
    from: (t) => t.from_label || "",
    to: (t) => t.to_label || "",
    status: (t) => t.status,
    amount: (t) => num(t.amount),
  });

  if (!allowed) return <Forbidden section="Handovers & Transfers" />;

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Handovers & Transfers"
        description="Custody-tracked transfers: Cashier → Accountant → Admin / Bank, Opening Float funding, internal Contra transfers, and Collector settlements. Every transfer is two-sided with zero P&L impact."
        actions={
          canCreate && report ? (
            <div className="flex flex-wrap items-center gap-2">
              {isCashier ? (
                <Button size="sm" onClick={() => setModal({ kind: "cashier_handover", editing: null })}>
                  <HandCoins /> Hand Over Closed Shift
                </Button>
              ) : null}
              {isAccountant ? (
                <Button size="sm" onClick={() => setModal({ kind: "accountant_handover", editing: null })}>
                  <HandCoins /> Hand Over to Admin / Bank
                </Button>
              ) : null}
              {(isAdmin || isAccountant) ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => setModal({ kind: "float_funding", editing: null })}>
                    <Coins /> Issue Opening Float
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setModal({ kind: "contra", editing: null })}>
                    <ArrowRightLeft /> Contra Transfer
                  </Button>
                  {(report.collector_users?.length ?? 0) > 0 ? (
                    <Button variant="outline" size="sm" onClick={() => setModal({ kind: "collector_settlement", editing: null })}>
                      <UserCheck /> Settle Collector
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <DateRangeFilter from={from} to={to} allowAll onChange={(f, t) => { setFrom(f); setTo(t); }} />
        <Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      </div>

      <HandoverApprovals
        handovers={report?.pending_handovers}
        hideWhenEmpty={false}
        onChange={() => { notifyRegisterChanged(); void load(); }}
      />

      {loading && !report ? (
        <Loading label="Loading handovers and transfers…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="flex flex-col gap-3 border-b bg-muted/30 py-3.5">
            <div>
              <CardTitle className="text-base">Transfer Register ({filtered.length})</CardTitle>
              <CardDescription>Pending transfers sit in GL 1090 Funds in Transit until accepted by the recipient.</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <UserRoleFilterControls
                search={search}
                onSearchChange={setSearch}
                searchPlaceholder="Search ref, account, user…"
                searchLabel="Search transfers"
                userFilter={userRole.userFilter}
                onUserFilterChange={userRole.setUserFilter}
                users={userRole.users}
                roleFilter={userRole.roleFilter}
                onRoleFilterChange={userRole.setRoleFilter}
                roles={userRole.roles}
              />
              <Select value={kindFilter} onValueChange={setKindFilter}>
                <SelectTrigger size="sm" className="h-8 w-44" aria-label="Filter by transfer type"><SelectValue placeholder="All types" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER}>All types</SelectItem>
                  {Object.entries(KIND_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger size="sm" className="h-8 w-36" aria-label="Filter by status"><SelectValue placeholder="All statuses" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER}>All statuses</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="accepted">Accepted</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardHeader>

          {sorted.rows.length === 0 ? (
            <EmptyState title="No transfers found" description="Handovers, opening floats, contra transfers, and collector settlements will appear here." icon={<Repeat />} />
          ) : (
            <div role="region" tabIndex={0} aria-label="Transfer register table" className="overflow-x-auto">
              <Table className="min-w-[960px]">
                <TableHeader className="bg-muted/40">
                  <TableRow className="hover:bg-transparent">
                    <SortableHead label="Date" sortKey="date" sort={sorted.sort} onSort={sorted.onSort} />
                    <SortableHead label="Type" sortKey="kind" sort={sorted.sort} onSort={sorted.onSort} />
                    <SortableHead label="From" sortKey="from" sort={sorted.sort} onSort={sorted.onSort} />
                    <SortableHead label="To" sortKey="to" sort={sorted.sort} onSort={sorted.onSort} />
                    <TableHead>Ref / Note</TableHead>
                    <TableHead>By</TableHead>
                    <SortableHead label="Status" sortKey="status" sort={sorted.sort} onSort={sorted.onSort} />
                    <SortableHead label="Amount" sortKey="amount" sort={sorted.sort} onSort={sorted.onSort} align="right" />
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.rows.map((t) => {
                    const isMine = t.created_by === user?.id;
                    const canEditRow = isMine && t.status !== "accepted";
                    const canVoidRow = (isMine && t.status !== "accepted") || isAdmin;
                    const stLabel = t.status === "accepted" ? "Accepted" : t.status === "rejected" ? "Rejected" : "Pending";
                    return (
                      <TableRow key={t.id} className="tabular-nums">
                        <TableCell className="whitespace-nowrap">
                          <p>{formatDate(t.date)}</p>
                          {t.settlement_date && t.settlement_date !== t.date ? (
                            <p className="text-[10px] text-muted-foreground">Settled {formatDate(t.settlement_date)}</p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[11px]">{KIND_LABELS[t.transfer_kind] ?? t.transfer_kind}</Badge>
                        </TableCell>
                        <TableCell className="max-w-[180px] truncate text-xs">{t.from_label || "—"}</TableCell>
                        <TableCell className="max-w-[180px] truncate text-xs">{t.to_label || "—"}</TableCell>
                        <TableCell className="max-w-[180px] text-xs">
                          <p className="truncate font-medium">{t.reference || "—"}</p>
                          {t.review_note ? <p className="truncate text-amber-700 dark:text-amber-400">{t.review_note}</p> : null}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{t.created_by_name || "—"}</span>
                            {t.created_by_role ? <RoleBadge role={t.created_by_role} label={roleLabel(t.created_by_role)} /> : null}
                          </div>
                        </TableCell>
                        <TableCell><StatusBadge value={stLabel} /></TableCell>
                        <TableCell className="text-right font-semibold">{money(t.amount)}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            {canEditRow ? (
                              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setModal({ kind: t.transfer_kind, editing: t })}>
                                <Pencil className="size-3" /> {t.status === "rejected" ? "Fix" : "Edit"}
                              </Button>
                            ) : null}
                            {canVoidRow ? (
                              <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-destructive hover:text-destructive" onClick={() => setVoidTarget(t)}>
                                <Trash2 className="size-3" />
                              </Button>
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
      )}

      {modal && report ? (
        <TransferDialog
          open={Boolean(modal)}
          onOpenChange={(next) => { if (!next) setModal(null); }}
          kind={modal.kind}
          editing={modal.editing}
          report={report}
          onSaved={() => void load()}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title="Void this transfer?"
        description={voidTarget ? `This reverses ${money(voidTarget.amount)} (${KIND_LABELS[voidTarget.transfer_kind] ?? voidTarget.transfer_kind}) in the journal and restores the sender's balance.` : undefined}
        confirmLabel="Void Transfer"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("register_transfers", voidTarget.id);
          notifyRegisterChanged();
          toast.success("Transfer voided and journal reversed.");
          void load();
        }}
      />
    </div>
  );
}
