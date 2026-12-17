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

export type RechargeBillingMode = "bill_pending" | "bill_and_paid" | "payment_only" | "date_only";

const BILLING_MODES: { value: RechargeBillingMode; label: string; hint: string; needsLedger: boolean }[] = [
  {
    value: "bill_pending",
    label: "Bill as Pending",
    hint: "Unpaid invoice — shows in Ledger & Pending (Baqi) for cashier/collector.",
    needsLedger: true,
  },
  {
    value: "bill_and_paid",
    label: "Bill & Mark Paid",
    hint: "Invoice + payment now (edit received amount for partial payment).",
    needsLedger: true,
  },
  {
    value: "payment_only",
    label: "Payment only",
    hint: "Collect against an existing pending bill.",
    needsLedger: true,
  },
  {
    value: "date_only",
    label: "Log date only",
    hint: "Update recharge date only; no ledger or journal entry.",
    needsLedger: false,
  },
];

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
  const [billingMode, setBillingMode] = useState<RechargeBillingMode>(canLedgerCreate ? "bill_pending" : "date_only");
  const [billAmount, setBillAmount] = useState("");
  const [amountPaid, setAmountPaid] = useState("");
  const [payTouched, setPayTouched] = useState(false);
  const [dueDate, setDueDate] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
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
    setBillingMode(canLedgerCreate ? "bill_pending" : "date_only");
    const agreedAmt = num(customer.agreed_bill_amount);
    const presetAmt = agreedAmt > 0 ? String(agreedAmt) : "";
    setBillAmount(presetAmt);
    setAmountPaid(presetAmt);
    setPayTouched(false);
    setDueDate(agreedBillingDate || today);
    setInvoiceRef("");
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
    if (!agreedBillingDate) setDueDate(next);
  }

  function onModeChange(next: RechargeBillingMode) {
    setBillingMode(next);
    setError(null);
    if (next === "bill_and_paid" && !payTouched) {
      setAmountPaid(billAmount);
    } else if (next === "payment_only" && !amountPaid && billAmount) {
      setAmountPaid(billAmount);
    }
  }

  const effectiveMode: RechargeBillingMode = canLedgerCreate ? billingMode : "date_only";
  const needsBill = effectiveMode === "bill_pending" || effectiveMode === "bill_and_paid";
  const needsPay = effectiveMode === "bill_and_paid" || effectiveMode === "payment_only";
  const billNum = num(billAmount);
  const payNum = num(amountPaid);
  const remainingNum = Math.round((billNum - payNum + Number.EPSILON) * 100) / 100;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!rechargeDate) { setError("Select recharge date."); return; }
    const dayInt = Math.max(0, Math.trunc(Number(days || 0)));
    if (needsBill && (!Number.isFinite(Number(billAmount)) || Number(billAmount) <= 0)) {
      setError("Enter a bill amount greater than 0.");
      return;
    }
    if (needsPay && (!Number.isFinite(Number(amountPaid)) || Number(amountPaid) <= 0)) {
      setError("Enter a payment amount greater than 0.");
      return;
    }
    if (needsPay && !receivedBy.trim()) {
      setError("Enter who received the recharge payment.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const res = await api.recordRecharge(
        customer.id,
        {
          version: customer.version,
          recharge_date: rechargeDate,
          recharge_status: status,
          recharge_days: dayInt,
          advance_cycle: advanceCycle && Boolean(agreedBillingDate),
          billing_mode: effectiveMode,
          ...(needsBill ? { bill_amount: Number(billAmount) } : {}),
          ...(needsPay ? {
            payment_amount: Number(amountPaid),
            payment_method: paymentMethod,
            account_id: accountId || null,
            received_by: receivedBy.trim(),
          } : {}),
          ...(effectiveMode !== "date_only" ? {
            due_date: dueDate || agreedBillingDate || rechargeDate,
            invoice_ref: invoiceRef.trim(),
          } : {}),
          notes: notes.trim(),
        },
        effectiveMode !== "date_only" ? keyRef.current : undefined,
      );

      const isPendingApproval = res.ledger_entries.some((r) => r.approval_status === "pending");
      const timingTag = `${status}${dayInt > 0 ? ` · ${dayInt}d` : ""}`;
      if (isPendingApproval) {
        toast.success(`Recharge logged (${timingTag}); ledger entry submitted for approval.`);
      } else if (effectiveMode === "bill_pending") {
        toast.success(`Recharge billed (${money(billAmount)} pending · ${timingTag}).`);
      } else if (effectiveMode === "bill_and_paid") {
        toast.success(
          remainingNum > 0
            ? `Recharge billed (${money(billAmount)}) & ${money(amountPaid)} received; ${money(remainingNum)} pending.`
            : `Recharge billed & marked paid (${money(amountPaid)} · ${timingTag}).`,
        );
      } else if (effectiveMode === "payment_only") {
        toast.success(`Recharge & payment recorded (${money(amountPaid)} · ${timingTag}).`);
      } else {
        toast.success(`Recharge date logged (${timingTag}).`);
      }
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
            Log recharge date and post billing to the Customer Ledger{agreedBillingDate ? ` (Agreed billing date: ${formatDate(agreedBillingDate)})` : ""}. Saved atomically — if billing is blocked, the recharge date is not changed.
          </DialogDescription>
        </DialogHeader>

        {effectiveMode !== "date_only" ? (
          <RegisterGateNotice date={rechargeDate} enabled={open} onNavigate={() => onOpenChange(false)} />
        ) : null}

        {error ? (
          <Alert variant="destructive" role="alert"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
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
            <fieldset className="space-y-2.5">
              <legend className="text-sm font-medium">Ledger &amp; Billing Action</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {BILLING_MODES.map((opt) => {
                  const selected = effectiveMode === opt.value;
                  return (
                    <label
                      key={opt.value}
                      className={cn(
                        "flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2 transition-colors",
                        selected
                          ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                          : "border-border bg-card hover:bg-muted/35",
                      )}
                    >
                      <span className="flex items-center gap-2 text-xs font-semibold">
                        <input
                          type="radio"
                          name="recharge-billing-mode"
                          value={opt.value}
                          checked={selected}
                          onChange={() => onModeChange(opt.value)}
                          className="accent-primary"
                        />
                        {opt.label}
                      </span>
                      <span className="pl-5 text-[11px] leading-snug text-muted-foreground">{opt.hint}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {effectiveMode !== "date_only" ? (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {needsBill ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="rec-bill">Bill Amount (Rs)<span className="text-destructive">*</span></Label>
                    <Input
                      id="rec-bill"
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder={money(customer.agreed_bill_amount)}
                      value={billAmount}
                      onChange={(e) => {
                        const v = e.target.value;
                        setBillAmount(v);
                        if (effectiveMode === "bill_and_paid" && !payTouched) setAmountPaid(v);
                      }}
                      required
                      className="tabular-nums"
                    />
                  </div>
                ) : null}

                {needsPay ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="rec-amt">Amount Received (Rs)<span className="text-destructive">*</span></Label>
                    <Input
                      id="rec-amt"
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder={money(customer.agreed_bill_amount)}
                      value={amountPaid}
                      onChange={(e) => {
                        setAmountPaid(e.target.value);
                        setPayTouched(true);
                      }}
                      required
                      className="tabular-nums"
                    />
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="rec-due">Due Date</Label>
                  <Input id="rec-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="rec-ref">Invoice / Receipt Ref</Label>
                  <Input id="rec-ref" maxLength={120} value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} placeholder="Optional ref #" />
                </div>

                {needsPay ? (
                  <>
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="rec-method">Payment Method<span className="text-destructive">*</span></Label>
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
                      <Label htmlFor="rec-by">Received By<span className="text-destructive">*</span></Label>
                      <Input id="rec-by" value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} placeholder="Collector or staff name" required />
                    </div>
                  </>
                ) : null}
              </div>

              {effectiveMode === "bill_pending" ? (
                <p className="text-[11px] text-muted-foreground">
                  {user?.role === "cashier"
                    ? "Cashier invoices wait for Admin/Accountant approval before appearing in Pending (Baqi)."
                    : "Posted immediately as an unpaid invoice (DR 1200 AR / CR 4010 Revenue) and visible in Customer Ledger & Pending (Baqi) for billing staff."}
                </p>
              ) : null}

              {effectiveMode === "bill_and_paid" && billNum > 0 && payNum > 0 ? (
                <p className={cn(
                  "text-[11px] font-medium tabular-nums",
                  remainingNum > 0 ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400",
                )}>
                  {remainingNum > 0
                    ? `Partial payment: ${money(remainingNum)} will remain pending on this recharge.`
                    : remainingNum === 0
                      ? "Fully settled: Rs 0 remains pending on this recharge."
                      : `Overpayment: ${money(Math.abs(remainingNum))} will apply toward prior balance / credit.`}
                </p>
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
              {effectiveMode === "bill_pending"
                ? "Save & Bill as Pending"
                : effectiveMode === "bill_and_paid"
                  ? "Save Bill & Payment"
                  : effectiveMode === "payment_only"
                    ? "Save Recharge & Payment"
                    : "Save Recharge Date"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
