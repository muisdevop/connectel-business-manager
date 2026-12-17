import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft, CheckCircle2, Clock, Loader2, RefreshCw, Search, ShieldCheck, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError, api, messageFor } from "@/lib/api";
import { amount, formatDate, money, num } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type { RegisterTransfer } from "@/lib/types";

export interface HandoverApprovalsProps {
  /** Optional revision token (e.g., from Dashboard live polling) to trigger standalone reload */
  revision?: unknown;
  /** Optional pre-loaded pending handovers (e.g., passed from Reconciliation.tsx) */
  handovers?: RegisterTransfer[];
  /** Callback fired after an accept/reject decision or manual refresh */
  onChange?: () => void;
  /** When true (default), renders nothing if there are 0 actionable pending handovers */
  hideWhenEmpty?: boolean;
}

function transferKindLabel(kind: string): string {
  if (kind === "cashier_handover") return "Cashier Handover";
  if (kind === "upper_handover") return "Upper Handover";
  if (kind === "contra") return "Contra Transfer";
  return kind;
}

export function HandoverApprovals({
  revision,
  handovers,
  onChange,
  hideWhenEmpty = true,
}: HandoverApprovalsProps) {
  const { user, can } = useAuth();
  const isControlled = handovers !== undefined;

  const eligible = Boolean(
    user &&
    (user.role === "admin" || user.role === "accountant") &&
    !user.assigned_customers_only &&
    !user.limited_visibility &&
    can("reconciliation", "view") &&
    can("reconciliation", "edit"),
  );

  const [fetched, setFetched] = useState<RegisterTransfer[]>([]);
  const [loading, setLoading] = useState(!isControlled);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);

  const [search, setSearch] = useState("");
  const [userFilter, setUserFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");

  const [target, setTarget] = useState<{ transfer: RegisterTransfer; intent: "accepted" | "rejected" } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const loadStandalone = useCallback(async () => {
    if (!eligible || isControlled) return;
    setLoading(true);
    try {
      const report = await api.accountRegisters();
      setFetched(report.pending_handovers ?? []);
      setError("");
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [eligible, isControlled]);

  useEffect(() => {
    if (!eligible || isControlled) return;
    void loadStandalone();
  }, [eligible, isControlled, loadStandalone, revision, nonce, user?.id]);

  // Only pending, non-voided transfers created by someone else can be accepted/rejected.
  const actionable = useMemo(() => {
    const raw = isControlled ? (handovers ?? []) : fetched;
    return raw.filter((t) => !t.voided && t.status === "pending" && t.created_by !== user?.id);
  }, [isControlled, handovers, fetched, user?.id]);

  const userOptions = useMemo(() => {
    const names = new Set<string>();
    for (const t of actionable) {
      const n = String(t.created_by_name || t.created_by_username || "").trim();
      if (n) names.add(n);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [actionable]);

  const roleOptions = useMemo(() => {
    const roles = new Set<string>();
    for (const t of actionable) {
      const r = String(t.created_by_role || "").trim();
      if (r) roles.add(r);
    }
    return [...roles].sort((a, b) => a.localeCompare(b));
  }, [actionable]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return actionable.filter((t) => {
      const creatorName = String(t.created_by_name || t.created_by_username || "").trim();
      const creatorRole = String(t.created_by_role || "").trim();
      if (userFilter !== "all" && creatorName !== userFilter) return false;
      if (roleFilter !== "all" && creatorRole !== roleFilter) return false;
      if (!q) return true;
      const haystack = [
        t.date,
        formatDate(t.date),
        creatorName,
        t.created_by_username,
        creatorRole,
        roleLabel(creatorRole),
        t.channel,
        t.to_account_name,
        t.to_account_code,
        t.to_user_name || "Any Upper Role",
        t.reference,
        t.notes,
        t.amount,
        transferKindLabel(t.transfer_kind),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [actionable, search, userFilter, roleFilter]);

  const sorted = useSort(filtered, {
    date: (t) => t.date,
    from: (t) => String(t.created_by_name || t.created_by_username || ""),
    role: (t) => String(t.created_by_role || ""),
    channel: (t) => t.channel,
    to_account: (t) => String(t.to_account_name || ""),
    to_user: (t) => String(t.to_user_name || "Any Upper Role"),
    reference: (t) => String(t.reference || t.notes || ""),
    amount: (t) => num(t.amount),
  });

  const totalPendingAmount = useMemo(
    () => filtered.reduce((acc, t) => acc + num(t.amount), 0),
    [filtered],
  );

  const hasFilters = Boolean(search.trim() || userFilter !== "all" || roleFilter !== "all");
  const showFilterBar = actionable.length > 1 || hasFilters;

  function openReview(transfer: RegisterTransfer, intent: "accepted" | "rejected") {
    setNote("");
    setTarget({ transfer, intent });
  }

  function triggerReload() {
    if (isControlled) {
      onChange?.();
    } else {
      setNonce((n) => n + 1);
      onChange?.();
    }
  }

  async function submitDecision(decision: "accepted" | "rejected") {
    if (!target || busy) return;
    if (decision === "rejected" && !note.trim()) {
      toast.error("Please enter a reason before rejecting a handover.");
      return;
    }
    setBusy(true);
    try {
      await api.reviewTransfer(target.transfer.id, target.transfer.version, decision, note.trim() || undefined);
      if (decision === "accepted") {
        const acctLabel = target.transfer.to_account_name || "office register";
        toast.success(`Accepted ${money(target.transfer.amount)} handover into ${acctLabel}.`);
      } else {
        toast.success("Handover rejected and returned to sender.");
      }
      if (!isControlled) {
        setFetched((old) => old.filter((v) => v.id !== target.transfer.id));
      }
      setTarget(null);
      setNote("");
      triggerReload();
    } catch (err) {
      const isConflict = err instanceof ApiError && err.code === "write_conflict";
      toast.error(
        isConflict
          ? "This handover was already updated elsewhere. Reloading latest queue…"
          : messageFor(err),
      );
      if (isConflict) {
        setTarget(null);
        setNote("");
        triggerReload();
      }
    } finally {
      setBusy(false);
    }
  }

  if (!eligible) return null;
  if (!isControlled && loading && actionable.length === 0 && !error) return null;
  if (hideWhenEmpty && !error && actionable.length === 0) return null;

  return (
    <Card
      className="gap-3 overflow-hidden border-amber-500/35 bg-amber-500/[0.03] py-4 shadow-xs"
      aria-label="Pending handover approvals"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex size-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400">
              <ArrowRightLeft className="size-4" />
            </span>
            <h2 className="text-sm font-semibold sm:text-base">
              Pending Handover Approvals ({actionable.length})
            </h2>
            {actionable.length > 0 ? (
              <Badge
                variant="outline"
                className="border-amber-500/30 bg-amber-500/10 font-semibold text-amber-800 tabular-nums dark:text-amber-300"
              >
                {money(totalPendingAmount)}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Accepting a handover posts funds into the target office account and deducts them from the sender&apos;s retained float. Zero P&amp;L impact.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-8 shrink-0"
          onClick={triggerReload}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </div>

      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 text-sm text-destructive" role="alert">
          <span>{error}</span>
          <Button size="xs" variant="outline" onClick={triggerReload}>Retry</Button>
        </div>
      ) : null}

      {showFilterBar ? (
        <div className="flex flex-wrap items-center gap-2 border-y border-border/60 bg-background/60 px-4 py-2.5">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search pending handovers"
              placeholder="Search sender, account, reference, notes…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 pl-8 text-xs sm:text-sm"
            />
          </div>
          {userOptions.length > 1 ? (
            <Select value={userFilter} onValueChange={setUserFilter}>
              <SelectTrigger className="h-8 w-full text-xs sm:w-40" aria-label="Filter pending handovers by user">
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
          {roleOptions.length > 1 ? (
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="h-8 w-full text-xs sm:w-36" aria-label="Filter pending handovers by role">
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
          {hasFilters ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setSearch("");
                setUserFilter("all");
                setRoleFilter("all");
              }}
            >
              Reset
            </Button>
          ) : null}
        </div>
      ) : null}

      {actionable.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">No pending handovers waiting for acceptance.</p>
      ) : sorted.rows.length === 0 ? (
        <p className="px-4 text-sm text-muted-foreground">No pending handovers match your current filters.</p>
      ) : (
        <div className="max-h-96 overflow-auto">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Date" sortKey="date" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="From" sortKey="from" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="Channel" sortKey="channel" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="Destination Account" sortKey="to_account" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="Target Recipient" sortKey="to_user" sort={sorted.sort} onSort={sorted.onSort} className="hidden md:table-cell" />
                <SortableHead label="Ref / Notes" sortKey="reference" sort={sorted.sort} onSort={sorted.onSort} className="hidden lg:table-cell" />
                <SortableHead label="Amount (Rs)" sortKey="amount" sort={sorted.sort} onSort={sorted.onSort} align="right" />
                <TableHead className="w-px text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.rows.map((t) => {
                const senderName = t.created_by_name || t.created_by_username || "Unknown";
                const senderRole = t.created_by_role || "cashier";
                const isTargetedToMe = Boolean(t.to_user_id && t.to_user_id === user?.id);
                return (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium whitespace-nowrap">
                      <div>{formatDate(t.date)}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {transferKindLabel(t.transfer_kind)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{senderName}</span>
                        <RoleBadge role={senderRole} label={roleLabel(senderRole)} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-normal">
                        {t.channel}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{t.to_account_name || "Office Account"}</div>
                      {t.to_account_code ? (
                        <div className="text-[11px] text-muted-foreground">{t.to_account_code}</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <span className={isTargetedToMe ? "font-medium text-primary" : "text-muted-foreground"}>
                        {t.to_user_name || "Any Upper Role"}
                      </span>
                      {isTargetedToMe ? (
                        <Badge variant="outline" className="ml-1.5 border-primary/30 bg-primary/10 text-[10px] text-primary">
                          You
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden max-w-[200px] whitespace-normal text-xs text-muted-foreground lg:table-cell">
                      {t.reference ? <div className="font-medium text-foreground">{t.reference}</div> : null}
                      {t.notes ? <div className="line-clamp-2">{t.notes}</div> : null}
                      {!t.reference && !t.notes ? "—" : null}
                    </TableCell>
                    <TableCell className="text-right font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                      {amount(t.amount)}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          size="xs"
                          className="bg-emerald-600 text-white hover:bg-emerald-700"
                          onClick={() => openReview(t, "accepted")}
                        >
                          <CheckCircle2 className="size-3.5" /> Accept
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          className="border-destructive/35 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => openReview(t, "rejected")}
                        >
                          <XCircle className="size-3.5" /> Reject
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!busy && !open) setTarget(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          {target ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  {target.intent === "accepted" ? (
                    <ShieldCheck className="size-5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <XCircle className="size-5 text-destructive" />
                  )}
                  {target.intent === "accepted" ? "Accept Handover Receipt" : "Reject Handover"}
                </DialogTitle>
                <DialogDescription>
                  {target.intent === "accepted"
                    ? "Confirm you have physically or digitally received these funds. The destination account balance will increase and the sender's retained float will decrease."
                    : "Provide a clear reason for rejecting this handover so the sender can correct or void it."}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Handover Amount</p>
                    <p className="text-lg font-semibold tabular-nums">{money(target.transfer.amount)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{target.transfer.channel}</Badge>
                    <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
                      <Clock className="mr-1 size-3" /> Pending v{target.transfer.version}
                    </Badge>
                  </div>
                </div>

                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border p-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">Date</dt>
                    <dd className="font-medium">{formatDate(target.transfer.date)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Type</dt>
                    <dd className="font-medium">{transferKindLabel(target.transfer.transfer_kind)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">From</dt>
                    <dd className="flex flex-wrap items-center gap-1.5 font-medium">
                      <span>{target.transfer.created_by_name || target.transfer.created_by_username || "Unknown"}</span>
                      {target.transfer.created_by_role ? (
                        <RoleBadge
                          role={target.transfer.created_by_role}
                          label={roleLabel(target.transfer.created_by_role)}
                        />
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Destination Account</dt>
                    <dd className="font-medium">
                      {target.transfer.to_account_name || "Office Account"}
                      {target.transfer.to_account_code ? ` (${target.transfer.to_account_code})` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Target Recipient</dt>
                    <dd className="font-medium">{target.transfer.to_user_name || "Any Upper Role"}</dd>
                  </div>
                  {target.transfer.reference ? (
                    <div>
                      <dt className="text-xs text-muted-foreground">Reference</dt>
                      <dd className="break-words font-medium">{target.transfer.reference}</dd>
                    </div>
                  ) : null}
                  {target.transfer.notes ? (
                    <div className="sm:col-span-2">
                      <dt className="text-xs text-muted-foreground">Sender Notes</dt>
                      <dd className="break-words text-muted-foreground">{target.transfer.notes}</dd>
                    </div>
                  ) : null}
                </dl>

                <div className="space-y-1.5">
                  <Label htmlFor="handover-review-note">
                    {target.intent === "rejected" ? "Rejection Reason (required)" : "Receipt Note (optional)"}
                  </Label>
                  <Input
                    id="handover-review-note"
                    maxLength={300}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={
                      target.intent === "rejected"
                        ? "e.g. Amount mismatch — counted Rs 500 less"
                        : "Optional confirmation note or slip number…"
                    }
                  />
                </div>
              </div>

              <DialogFooter className="flex-wrap gap-2 sm:justify-between">
                <Button type="button" variant="outline" disabled={busy} onClick={() => setTarget(null)}>
                  Cancel
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant={target.intent === "rejected" ? "destructive" : "outline"}
                    disabled={busy || !note.trim()}
                    onClick={() => void submitDecision("rejected")}
                  >
                    {busy && target.intent === "rejected" ? <Loader2 className="animate-spin" /> : <XCircle />}
                    Reject Handover
                  </Button>
                  <Button
                    type="button"
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                    disabled={busy}
                    onClick={() => void submitDecision("accepted")}
                  >
                    {busy && target.intent === "accepted" ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
                    Accept &amp; Post
                  </Button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
