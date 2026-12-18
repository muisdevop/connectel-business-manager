import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, CheckCircle2, Loader2, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge } from "@/components/StatusBadge";
import { UserRoleFilterControls, useUserRoleFilter } from "@/components/TableFilterBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { formatDate, money, num } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type { RegisterTransfer } from "@/lib/types";

export interface HandoverApprovalsProps {
  revision?: unknown;
  handovers?: RegisterTransfer[];
  onChange?: () => void;
  hideWhenEmpty?: boolean;
}

const KIND_LABELS: Record<string, string> = {
  cashier_handover: "Cashier Handover",
  accountant_handover: "Accountant Handover",
  float_funding: "Opening Float",
  upper_handover: "Upper Handover",
  contra: "Contra Transfer",
};

export function HandoverApprovals({
  revision,
  handovers,
  onChange,
  hideWhenEmpty = true,
}: HandoverApprovalsProps) {
  const { user, can, settings } = useAuth();
  const isControlled = handovers !== undefined;

  const eligible = Boolean(
    user &&
    ["admin", "cashier", "custom"].includes(user.role) &&
    !user.assigned_customers_only &&
    !user.limited_visibility &&
    can("reconciliation", "view"),
  );

  const [fetched, setFetched] = useState<RegisterTransfer[]>([]);
  const [openShiftDate, setOpenShiftDate] = useState<string | null>(null);
  const [statusShiftGateActive, setStatusShiftGateActive] = useState<boolean | undefined>(undefined);
  const shiftGateActive = settings.shift_gate_active && (statusShiftGateActive ?? true);
  const [loading, setLoading] = useState(!isControlled);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  const [search, setSearch] = useState("");

  const [target, setTarget] = useState<{ transfer: RegisterTransfer; intent: "accepted" | "rejected" } | null>(null);
  const [settlementDate, setSettlementDate] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const loadStandalone = useCallback(async () => {
    if (!eligible) return;
    if (!isControlled) setLoading(true);
    try {
      const [rep, st] = await Promise.all([
        !isControlled ? api.accountRegisters() : Promise.resolve(null),
        api.registerStatus().catch(() => null),
      ]);
      if (rep) setFetched(rep.pending_handovers ?? []);
      setOpenShiftDate(st?.open_session?.date ?? null);
      setStatusShiftGateActive(st?.shift_gate_active);
      setError("");
    } catch (err) {
      if (!isControlled) setError(messageFor(err));
    } finally {
      if (!isControlled) setLoading(false);
    }
  }, [eligible, isControlled]);

  useEffect(() => {
    if (!eligible) return;
    void loadStandalone();
  }, [eligible, loadStandalone, revision, nonce, user?.id]);

  const actionable = useMemo(() => {
    const raw = isControlled ? (handovers ?? []) : fetched;
    return raw.filter((t) => {
      if (t.voided || t.status !== "pending" || t.created_by === user?.id) return false;
      if (typeof t.can_review === "boolean") return t.can_review;
      if (t.transfer_kind === "float_funding") return t.to_user_id === user?.id;
      if (t.to_user_id) return t.to_user_id === user?.id;
      if (t.transfer_kind === "accountant_handover") return user?.role === "admin";
      if (t.to_register_owner && t.to_register_owner !== "office") return t.to_register_owner === user?.id;
      return user?.role === "admin";
    });
  }, [isControlled, handovers, fetched, user]);

  const userRole = useUserRoleFilter(actionable);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((t) => {
      if (!q) return true;
      return `${t.date} ${KIND_LABELS[t.transfer_kind] ?? t.transfer_kind} ${t.from_label || ""} ${t.to_label || ""} ${t.created_by_name || ""} ${t.reference} ${t.notes} ${t.amount}`
        .toLowerCase().includes(q);
    });
  }, [userRole.filtered, search]);

  const sorted = useSort(filtered, {
    date: (t) => t.date,
    kind: (t) => KIND_LABELS[t.transfer_kind] ?? t.transfer_kind,
    from: (t) => t.from_label || t.created_by_name || "",
    to: (t) => t.to_label || "",
    amount: (t) => num(t.amount),
  });

  const totalPending = useMemo(() => filtered.reduce((a, t) => a + num(t.amount), 0), [filtered]);

  function openReview(transfer: RegisterTransfer, intent: "accepted" | "rejected") {
    setNote("");
    // Suggest the user's open shift date if it is on or after transfer.date (for overnight handovers)
    const suggested = openShiftDate && openShiftDate >= transfer.date ? openShiftDate : transfer.date;
    setSettlementDate(suggested);
    setTarget({ transfer, intent });
  }

  function triggerReload() {
    notifyRegisterChanged();
    setNonce((n) => n + 1);
    onChange?.();
  }

  async function submitDecision() {
    if (!target || busy) return;
    if (target.intent === "rejected" && !note.trim()) {
      toast.error("Please enter a reason before rejecting.");
      return;
    }
    setBusy(true);
    try {
      await api.reviewTransfer(
        target.transfer.id,
        target.transfer.version,
        target.intent,
        note.trim() || undefined,
        target.intent === "accepted" ? (settlementDate || target.transfer.date) : undefined,
      );
      toast.success(
        target.intent === "accepted"
          ? `Accepted ${money(target.transfer.amount)} into ${target.transfer.to_label || "register"}.`
          : "Transfer rejected and returned to sender's balance.",
      );
      if (!isControlled) setFetched((old) => old.filter((v) => v.id !== target.transfer.id));
      setTarget(null);
      setNote("");
      triggerReload();
    } catch (err) {
      const isConflict = err instanceof ApiError && err.code === "write_conflict";
      toast.error(isConflict ? "This transfer was already updated elsewhere." : messageFor(err));
      if (isConflict) {
        setTarget(null);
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
              Pending Handover &amp; Float Approvals ({actionable.length})
            </h2>
            {actionable.length > 0 ? (
              <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 font-semibold text-amber-800 tabular-nums dark:text-amber-300">
                {money(totalPending)}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {shiftGateActive
              ? "Only the designated recipient can accept into their open register. Accepting clears GL 1090 Funds in Transit with zero P&L impact."
              : "Only the designated recipient can accept this transfer. Accepting clears GL 1090 Funds in Transit with zero P&L impact."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actionable.length > 1 || search ? (
            <UserRoleFilterControls
              search={search}
              onSearchChange={setSearch}
              searchPlaceholder="Search pending…"
              searchLabel="Search pending handovers"
              userFilter={userRole.userFilter}
              onUserFilterChange={userRole.setUserFilter}
              users={userRole.users}
              showRoleFilter={false}
            />
          ) : null}
          <Button size="sm" variant="outline" className="h-8" onClick={() => setNonce((n) => n + 1)}>
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
      </div>

      {error ? (
        <p className="px-4 text-xs text-destructive">{error}</p>
      ) : sorted.rows.length === 0 ? (
        <p className="px-4 text-xs text-muted-foreground">No pending handovers or opening floats awaiting your confirmation.</p>
      ) : (
        <div role="region" tabIndex={0} aria-label="Pending handover approvals table" className="overflow-x-auto">
          <Table className="min-w-[760px]">
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Date" sortKey="date" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="Type" sortKey="kind" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="From" sortKey="from" sort={sorted.sort} onSort={sorted.onSort} />
                <SortableHead label="To" sortKey="to" sort={sorted.sort} onSort={sorted.onSort} />
                <TableHead>Ref</TableHead>
                <SortableHead label="Amount" sortKey="amount" sort={sorted.sort} onSort={sorted.onSort} align="right" />
                <TableHead className="text-right">Decision</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.rows.map((t) => (
                <TableRow key={t.id} className="tabular-nums">
                  <TableCell className="whitespace-nowrap">{formatDate(t.date)}</TableCell>
                  <TableCell><Badge variant="outline" className="text-[11px]">{KIND_LABELS[t.transfer_kind] ?? t.transfer_kind}</Badge></TableCell>
                  <TableCell className="text-xs">
                    <p className="font-medium">{t.from_label || t.created_by_name}</p>
                    {t.created_by_role ? <RoleBadge role={t.created_by_role} label={roleLabel(t.created_by_role)} /> : null}
                  </TableCell>
                  <TableCell className="text-xs">{t.to_label || "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{t.reference || t.notes || "—"}</TableCell>
                  <TableCell className="text-right font-semibold">{money(t.amount)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1.5">
                      <Button size="sm" variant="outline" className="h-7 text-xs text-destructive hover:text-destructive" onClick={() => openReview(t, "rejected")}>
                        <XCircle className="size-3.5" /> Reject
                      </Button>
                      <Button size="sm" className="h-7 text-xs" onClick={() => openReview(t, "accepted")}>
                        <CheckCircle2 className="size-3.5" /> Accept
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={Boolean(target)} onOpenChange={(next) => { if (!busy && !next) setTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {target?.intent === "accepted" ? "Accept Transfer" : "Reject Transfer"}
            </DialogTitle>
            <DialogDescription>
              {target ? `${KIND_LABELS[target.transfer.transfer_kind] ?? target.transfer.transfer_kind} · ${money(target.transfer.amount)} from ${target.transfer.from_label || target.transfer.created_by_name} → ${target.transfer.to_label || "register"}` : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {target?.intent === "accepted" ? (
              <div className="space-y-1">
                <Label htmlFor="handover-settle-date">
                  {shiftGateActive ? "Settlement Date (your open shift date)" : "Settlement Date"}
                </Label>
                <Input
                  id="handover-settle-date"
                  type="date"
                  min={target.transfer.date}
                  value={settlementDate}
                  onChange={(e) => setSettlementDate(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground">
                  {!shiftGateActive
                    ? "Start/Close Day is currently paused — you can accept without an open shift."
                    : openShiftDate
                      ? `Your currently open shift is ${formatDate(openShiftDate)}.`
                      : "You do not have an open shift yet — open your register first before accepting."}
                </p>
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="handover-review-note">
                {target?.intent === "rejected" ? "Rejection Reason*" : "Note (optional)"}
              </Label>
              <Textarea
                id="handover-review-note"
                rows={2}
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={target?.intent === "rejected" ? "Explain count mismatch or why it is rejected…" : "Optional receipt note…"}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setTarget(null)} disabled={busy}>Cancel</Button>
            <Button
              type="button"
              variant={target?.intent === "rejected" ? "destructive" : "default"}
              onClick={() => void submitDecision()}
              disabled={busy || (target?.intent === "rejected" && !note.trim())}
            >
              {busy ? <Loader2 className="animate-spin" /> : null}
              {target?.intent === "accepted" ? "Accept Handover" : "Reject Handover"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
