import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError, messageFor, newIdempotencyKey } from "@/lib/api";
import { daysBetween, formatDate, money, num, todayISO } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Row } from "@/lib/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { paymentMethodLabel } from "@/components/LedgerDialogs";
import { AccountSelect } from "@/components/AccountSelect";
import { RegisterGateNotice } from "@/components/RegisterGateNotice";

export function RechargeBadge({
  date,
  status,
  days,
  compact = false,
}: {
  date?: unknown;
  status?: unknown;
  days?: unknown;
  compact?: boolean;
}) {
  if (!date && (!status || status === "On Time")) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const st = String(status || "On Time");
  const dCount = Math.max(0, Math.trunc(num(days)));
  const tone =
    st === "Advance"
      ? "border-emerald-500/25 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
      : st === "Late"
        ? "border-rose-500/25 bg-rose-500/12 text-rose-700 dark:text-rose-400"
        : "border-sky-500/25 bg-sky-500/12 text-sky-700 dark:text-sky-400";

  const label = st === "Advance" && dCount > 0
    ? `Advance (${dCount}d)`
    : st === "Late" && dCount > 0
      ? `Late (${dCount}d)`
      : st;

  return (
    <div className={cn("inline-flex flex-col gap-0.5", compact && "flex-row items-center gap-1.5")}>
      {date ? <span className="text-xs font-medium whitespace-nowrap">{formatDate(date)}</span> : null}
      <Badge variant="outline" className={cn("w-fit text-[11px] font-medium", tone)}>
        {label}
      </Badge>
    </div>
  );
}

function addOneMonthISO(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split("-").map(Number);
  const nextMonthLastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const targetDay = Math.min(d, nextMonthLastDay);
  return new Date(Date.UTC(y, m, targetDay)).toISOString().slice(0, 10);
}

export function deriveRechargeTiming(
  rechargeDate: string,
  agreedBillingDate?: string | null,
): { status: "Advance" | "On Time" | "Late"; days: number } {
  if (!rechargeDate || !agreedBillingDate) return { status: "On Time", days: 0 };
  const diff = daysBetween(agreedBillingDate, rechargeDate);
  if (diff === null) return { status: "On Time", days: 0 };
  if (diff < 0) return { status: "Advance", days: Math.abs(diff) };
  if (diff > 0) return { status: "Late", days: diff };
  return { status: "On Time", days: 0 };
}

export function RechargeDialog({
  open,
  onOpenChange,
  customer,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer: Row;
  onSaved: () => void;
}) {
  const { user, can, meta } = useAuth();
  const canLedgerCreate = can("ledger", "create");
  const paymentMethods = meta?.payment_methods ?? ["Cash", "Bank Transfer", "Card", "Other"];
  const rechargeStatuses = meta?.recharge_statuses ?? ["On Time", "Advance", "Late"];
  const agreedBillingDate = typeof customer.agreed_billing_date === "string" ? customer.agreed_billing_date : null;

  const [rechargeDate, setRechargeDate] = useState(todayISO());
  const [status, setStatus] = useState("On Time");
  const [days, setDays] = useState("0");
  const [recordPayment, setRecordPayment] = useState(true);
  const [amountPaid, setAmountPaid] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [accountId, setAccountId] = useState("");
  const [receivedBy, setReceivedBy] = useState("");
  const [advanceCycle, setAdvanceCycle] = useState(false);
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    const today = todayISO();
    const derived = deriveRechargeTiming(today, agreedBillingDate);
    setRechargeDate(today);
    setStatus(derived.status);
    setDays(String(derived.days));
    setRecordPayment(canLedgerCreate);
    const agreedAmt = num(customer.agreed_bill_amount);
    setAmountPaid(agreedAmt > 0 ? String(agreedAmt) : "");
    setPaymentMethod("Cash");
    setAccountId("");
    setReceivedBy(user?.display_name || user?.username || "");
    setAdvanceCycle(false);
    setNotes("");
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer.id]);

  function onDateChange(next: string) {
    setRechargeDate(next);
    const derived = deriveRechargeTiming(next, agreedBillingDate);
    setStatus(derived.status);
    setDays(String(derived.days));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!rechargeDate) { setError("Select recharge date."); return; }
    const dayInt = Math.max(0, Math.trunc(Number(days || 0)));
    const payAmt = recordPayment && canLedgerCreate ? Number(amountPaid || 0) : 0;
    if (recordPayment && canLedgerCreate && payAmt > 0 && !receivedBy.trim()) {
      setError("Enter who received the recharge payment.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const patch: Record<string, unknown> = {
        version: customer.version,
        recharge_date: rechargeDate,
        recharge_status: status,
        recharge_days: dayInt,
      };
      if (advanceCycle && agreedBillingDate) {
        patch.agreed_billing_date = addOneMonthISO(agreedBillingDate);
      }
      await api.update("customers", customer.id, patch);

      if (recordPayment && canLedgerCreate && payAmt > 0) {
        const timingNote = status === "On Time"
          ? `Recharge (${formatDate(rechargeDate)} · On Time)`
          : `Recharge (${formatDate(rechargeDate)} · ${status}${dayInt > 0 ? ` ${dayInt}d` : ""})`;
        await api.create("ledger", {
          date: rechargeDate,
          customer_id: customer.id,
          entry_type: "Payment",
          charge_kind: "Recharge",
          due_date: agreedBillingDate || rechargeDate,
          bill_amount: 0,
          payment_amount: payAmt,
          payment_method: paymentMethod,
          account_id: accountId || null,
          received_by: receivedBy.trim(),
          notes: notes.trim() ? `${timingNote} — ${notes.trim()}` : timingNote,
        }, keyRef.current);
      }

      toast.success(`Recharge recorded (${status}${dayInt > 0 ? ` · ${dayInt}d` : ""}).`);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "write_conflict") {
        toast.error(messageFor(err));
        onSaved();
        onOpenChange(false);
        return;
      }
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 text-primary" />
            Record Recharge — {String(customer.name ?? "")}
          </DialogTitle>
          <DialogDescription>
            Log recharge date and Advance / On Time / Late timing{agreedBillingDate ? ` (Agreed billing date: ${formatDate(agreedBillingDate)})` : ""}.
          </DialogDescription>
        </DialogHeader>

        {recordPayment && canLedgerCreate ? <RegisterGateNotice date={rechargeDate} enabled={open} onNavigate={() => onOpenChange(false)} /> : null}

        {error ? (
          <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="rec-date">Recharge Date<span className="text-destructive">*</span></Label>
              <Input id="rec-date" type="date" value={rechargeDate} onChange={(e) => onDateChange(e.target.value)} required />
              <p className="text-[11px] text-muted-foreground">{formatDate(rechargeDate)}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rec-status">Timing</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="rec-status" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {rechargeStatuses.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rec-days">{status === "Advance" ? "Days Early" : status === "Late" ? "Days Late" : "Days Offset"}</Label>
              <Input
                id="rec-days"
                type="number"
                min="0"
                max="365"
                value={days}
                onChange={(e) => setDays(e.target.value)}
                disabled={status === "On Time"}
              />
            </div>
          </div>

          {agreedBillingDate ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs">
              <Checkbox checked={advanceCycle} onCheckedChange={(v) => setAdvanceCycle(Boolean(v))} />
              <span>
                Move Agreed Billing Date to next cycle ({formatDate(agreedBillingDate)} → {formatDate(addOneMonthISO(agreedBillingDate))})
              </span>
            </label>
          ) : null}

          {canLedgerCreate ? (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <Checkbox checked={recordPayment} onCheckedChange={(v) => setRecordPayment(Boolean(v))} />
                Also record recharge collection in Ledger &amp; Income
              </label>
              {recordPayment ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="rec-amt">Amount Received (Rs)</Label>
                    <Input
                      id="rec-amt" type="number" min="0" step="0.01"
                      placeholder={money(customer.agreed_bill_amount)}
                      value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="rec-method">Method</Label>
                    <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                      <SelectTrigger id="rec-method" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {paymentMethods.map((m) => <SelectItem key={m} value={m}>{paymentMethodLabel(m)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <AccountSelect id="rec-account" paymentMethod={paymentMethod} value={accountId} onChange={setAccountId} />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="rec-by">Received By</Label>
                    <Input id="rec-by" value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} placeholder="Collector name" />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="rec-notes">Notes</Label>
            <Textarea id="rec-notes" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Optional recharge note…" />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Save Recharge
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
