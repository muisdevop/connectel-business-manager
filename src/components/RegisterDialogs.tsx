import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle, Calculator, CheckCircle2, ChevronLeft, ChevronRight,
  Loader2, Lock, RotateCcw, Sunrise, Sunset,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { formatDate, money, num } from "@/lib/format";
import { Link } from "@/lib/router";
import type {
  AccountRegisterSummary, CloseBlocker, ReconciliationRow, RegisterDenominations, UpperUserOption,
} from "@/lib/types";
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
import { cn } from "@/lib/utils";

const PKR_NOTES = [5000, 1000, 500, 100, 50, 20, 10] as const;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function StartDayDialog({
  open,
  onOpenChange,
  date,
  expectedOpening,
  onOpened,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  date: string;
  expectedOpening: { cash: number; bank: number; source_date: string | null; source_label: string };
  onOpened: () => void;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const isAccountant = user?.role === "accountant";
  const [override, setOverride] = useState(false);
  const [openingCash, setOpeningCash] = useState("0");
  const [openingBank, setOpeningBank] = useState("0");
  const [overrideReason, setOverrideReason] = useState("");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOverride(false);
    setOpeningCash(String(expectedOpening.cash));
    setOpeningBank(String(expectedOpening.bank));
    setOverrideReason("");
    setNotes("");
    setError(null);
  }, [open, expectedOpening.cash, expectedOpening.bank, date]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const body: {
      date: string;
      opening_cash?: number;
      opening_bank?: number;
      opening_override_reason?: string;
      notes?: string;
    } = { date, notes: notes.trim() };

    if (isAdmin && override) {
      const c = Number(openingCash);
      const b = Number(openingBank);
      if (!Number.isFinite(c) || c < 0 || !Number.isFinite(b) || b < 0) {
        setError("Enter valid non-negative opening amounts.");
        return;
      }
      if (!overrideReason.trim()) {
        setError("Enter an audit reason to override the carried opening balance.");
        return;
      }
      body.opening_cash = round2(c);
      body.opening_bank = round2(b);
      body.opening_override_reason = overrideReason.trim();
    }

    setPending(true);
    try {
      await api.openRegister(body);
      notifyRegisterChanged();
      toast.success(`Register opened for ${formatDate(date)}.`);
      onOpened();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sunrise className="size-4 text-primary" />
            Start Day — {formatDate(date)}
          </DialogTitle>
          <DialogDescription>
            Opening balances are strictly carried forward from your prior closed shift. Once opened, you can post entries for this date until you close and lock the shift.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertTriangle className="size-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3.5 text-sm">
            <p className="text-xs font-medium text-muted-foreground">{expectedOpening.source_label}</p>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Locked Opening Cash</span>
              <span className="font-semibold tabular-nums">{money(expectedOpening.cash)}</span>
            </div>
            {!isAccountant ? (
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Locked Opening Bank / Wallet</span>
                <span className="font-semibold tabular-nums">{money(expectedOpening.bank)}</span>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Your non-cash (Bank/Wallet) entries post directly to the selected company account.
              </p>
            )}
          </div>

          {!isAdmin ? (
            <p className="text-xs text-muted-foreground">
              Need extra cash float for today? Open your shift first, then accept an <strong>Opening Float</strong> transfer issued by an {isAccountant ? "Admin" : "Accountant or Admin"}.
            </p>
          ) : (
            <div className="space-y-3 rounded-lg border p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                <Checkbox checked={override} onCheckedChange={(v) => setOverride(Boolean(v))} />
                Admin override opening balance (posts adjustment to 3000 Opening Balance Equity)
              </label>
              {override ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="sd-cash">Opening Cash (Rs)</Label>
                    <Input id="sd-cash" type="number" step="0.01" min="0" value={openingCash} onChange={(e) => setOpeningCash(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sd-bank">Opening Bank (Rs)</Label>
                    <Input id="sd-bank" type="number" step="0.01" min="0" value={openingBank} onChange={(e) => setOpeningBank(e.target.value)} />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="sd-reason">Override Reason<span className="text-destructive">*</span></Label>
                    <Input id="sd-reason" value={overrideReason} maxLength={300} onChange={(e) => setOverrideReason(e.target.value)} placeholder="e.g. Verified physical safe opening count" />
                  </div>
                </div>
              ) : null}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="sd-notes">Shift Notes (optional)</Label>
            <Textarea id="sd-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional morning note…" />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <Sunrise />}
              Confirm &amp; Open Register
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CloseDayWizardDialog({
  open,
  onOpenChange,
  session,
  blockers,
  targetAccounts,
  upperUsers,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: ReconciliationRow;
  blockers: CloseBlocker[];
  targetAccounts: AccountRegisterSummary[];
  upperUsers: UpperUserOption[];
  onClosed: () => void;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const isAccountant = user?.role === "accountant";
  const isCashier = !isAdmin && !isAccountant;
  const totalSteps = isAdmin ? 3 : 4;

  const [step, setStep] = useState(1);
  const [useDenoms, setUseDenoms] = useState(false);
  const [denoms, setDenoms] = useState<Record<string, string>>({});
  const [actualCash, setActualCash] = useState("");
  const [actualBank, setActualBank] = useState("");
  const [varianceReason, setVarianceReason] = useState("");
  const [handoverCash, setHandoverCash] = useState("");
  const [handoverCashDest, setHandoverCashDest] = useState(""); // "user:<id>" or "acct:<id>"
  const [handoverBank, setHandoverBank] = useState("");
  const [handoverBankAcct, setHandoverBankAcct] = useState("");
  const [handoverBankUser, setHandoverBankUser] = useState("__any__");
  const [handoverRef, setHandoverRef] = useState("");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cashAccounts = useMemo(() => targetAccounts.filter((a) => a.account_type === "cash" && a.is_active !== false), [targetAccounts]);
  const bankAccounts = useMemo(() => targetAccounts.filter((a) => a.account_type !== "cash" && a.is_active !== false), [targetAccounts]);
  const accountants = useMemo(() => upperUsers.filter((u) => u.role === "accountant"), [upperUsers]);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setUseDenoms(false);
    setDenoms({});
    setActualCash(String(Math.max(0, session.expected_cash)));
    setActualBank(String(Math.max(0, session.expected_bank)));
    setVarianceReason("");
    setHandoverCash("");
    setHandoverBank("");
    setHandoverRef("");
    setNotes(session.notes ?? "");
    setError(null);
    if (isCashier) {
      if (accountants[0]) setHandoverCashDest(`user:${accountants[0].id}`);
      else if (cashAccounts[0]) setHandoverCashDest(`acct:${cashAccounts[0].id}`);
    } else if (isAccountant) {
      if (cashAccounts[0]) setHandoverCashDest(`acct:${cashAccounts[0].id}`);
      else if (bankAccounts[0]) setHandoverCashDest(`acct:${bankAccounts[0].id}`);
    }
    if (bankAccounts[0]) setHandoverBankAcct(bankAccounts[0].id);
    setHandoverBankUser("__any__");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session.date, session.version]);

  const denomTotal = useMemo(() => {
    let sum = 0;
    for (const n of PKR_NOTES) sum += Math.max(0, Math.trunc(num(denoms[String(n)]))) * n;
    sum += Math.max(0, num(denoms.coins));
    return round2(sum);
  }, [denoms]);

  useEffect(() => {
    if (useDenoms) setActualCash(String(denomTotal));
  }, [useDenoms, denomTotal]);

  const parsedCash = actualCash === "" ? NaN : round2(Number(actualCash));
  const parsedBank = isAccountant ? 0 : (actualBank === "" ? 0 : round2(Number(actualBank)));
  const cashDiff = Number.isFinite(parsedCash) ? round2(parsedCash - session.expected_cash) : 0;
  const bankDiff = isAccountant || !Number.isFinite(parsedBank) ? 0 : round2(parsedBank - session.expected_bank);
  const hasVariance = cashDiff !== 0 || bankDiff !== 0;

  const existingHoCash = round2(num(session.handover_cash_accepted) + num(session.handover_cash_pending));
  const existingHoBank = round2(num(session.handover_bank_accepted) + num(session.handover_bank_pending));
  const availCashForHo = Number.isFinite(parsedCash) ? Math.max(0, round2(parsedCash - existingHoCash)) : 0;
  const availBankForHo = Number.isFinite(parsedBank) ? Math.max(0, round2(parsedBank - existingHoBank)) : 0;
  const hoCashAmt = round2(num(handoverCash));
  const hoBankAmt = isCashier ? round2(num(handoverBank)) : 0;
  const retainedCashPreview = Number.isFinite(parsedCash) ? round2(parsedCash - existingHoCash - hoCashAmt) : 0;
  const retainedBankPreview = Number.isFinite(parsedBank) ? round2(parsedBank - existingHoBank - hoBankAmt) : 0;

  function canAdvance(): boolean {
    if (step === 1) return blockers.length === 0;
    if (step === 2) {
      if (!Number.isFinite(parsedCash) || parsedCash < 0) return false;
      if (!isAccountant && (!Number.isFinite(parsedBank) || parsedBank < 0)) return false;
      return true;
    }
    if (step === 3) {
      if (hasVariance && !varianceReason.trim()) return false;
      return true;
    }
    return true;
  }

  function nextStep() {
    setError(null);
    if (!canAdvance()) {
      if (step === 1) setError("Resolve all blockers before closing.");
      else if (step === 2) setError("Enter valid non-negative counted closing amounts.");
      else if (step === 3) setError("Enter a variance reason before continuing.");
      return;
    }
    setStep((s) => Math.min(totalSteps, s + 1));
  }

  async function submitClose() {
    setError(null);
    if (!session.version) return;
    if (hasVariance && !varianceReason.trim()) {
      setError("Enter a variance reason to post the Cash Short & Over entry.");
      return;
    }
    if (hoCashAmt < 0 || hoCashAmt > availCashForHo) {
      setError(`Cash handover cannot exceed available ${money(availCashForHo)}.`);
      return;
    }
    if (hoBankAmt < 0 || hoBankAmt > availBankForHo) {
      setError(`Bank handover cannot exceed available ${money(availBankForHo)}.`);
      return;
    }

    let denomPayload: RegisterDenominations | null = null;
    if (useDenoms) {
      denomPayload = {};
      for (const n of PKR_NOTES) {
        const c = Math.trunc(num(denoms[String(n)]));
        if (c > 0) denomPayload[String(n) as keyof RegisterDenominations] = c;
      }
      const coins = round2(num(denoms.coins));
      if (coins > 0) denomPayload.coins = coins;
    }

    let cashToUser: string | null = null;
    let cashToAcct: string | null = null;
    if (hoCashAmt > 0) {
      if (handoverCashDest.startsWith("user:")) cashToUser = handoverCashDest.slice(5);
      else if (handoverCashDest.startsWith("acct:")) cashToAcct = handoverCashDest.slice(5);
      else {
        setError("Select a handover destination for cash.");
        return;
      }
    }

    setPending(true);
    try {
      const res = await api.closeRegister({
        date: session.date,
        version: session.version,
        actual_closing_cash: parsedCash,
        actual_closing_bank: isAccountant ? null : parsedBank,
        variance_reason: hasVariance ? varianceReason.trim() : undefined,
        denominations: denomPayload,
        handover_cash: hoCashAmt > 0 ? hoCashAmt : 0,
        handover_cash_to_user_id: cashToUser,
        handover_cash_to_account_id: cashToAcct,
        handover_bank: hoBankAmt > 0 ? hoBankAmt : 0,
        handover_bank_to_account_id: hoBankAmt > 0 ? (handoverBankAcct || null) : null,
        handover_bank_to_user_id: hoBankAmt > 0 && handoverBankUser !== "__any__" ? handoverBankUser : null,
        handover_reference: handoverRef.trim() || undefined,
        notes: notes.trim(),
      });
      notifyRegisterChanged();
      const extra = res.transfers.length > 0 ? ` ${res.transfers.length} handover(s) submitted (pending acceptance).` : "";
      const vNote = res.variance_entry ? ` Variance posted (${res.variance_entry.voucher_no}).` : "";
      toast.success(`Shift for ${formatDate(session.date)} closed and locked.${vNote}${extra}`);
      onClosed();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  const stepLabels = isAdmin
    ? ["1. Checks", "2. Count", "3. Reconcile & Lock"]
    : ["1. Checks", "2. Count", "3. Variance", "4. Handover & Lock"];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sunset className="size-4 text-primary" />
            Close &amp; Lock Shift — {formatDate(session.date)}
          </DialogTitle>
          <DialogDescription>
            Once closed, this shift is locked against new entries or edits until reopened by an authorized supervisor with an audit reason.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-1.5 border-b pb-3">
          {stepLabels.map((label, idx) => {
            const numStep = idx + 1;
            const active = step === numStep;
            const done = step > numStep;
            return (
              <Badge
                key={label}
                variant={active ? "default" : done ? "secondary" : "outline"}
                className={cn("text-[11px]", done && "text-emerald-700 dark:text-emerald-400")}
              >
                {label}
              </Badge>
            );
          })}
        </div>

        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertTriangle className="size-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {step === 1 ? (
          <div className="space-y-3">
            <p className="text-sm font-medium">Pre-close accounting checks</p>
            {blockers.length === 0 ? (
              <Alert className="border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="size-4" />
                <AlertDescription>
                  All checks passed: no pending unapproved entries, no pending incoming handovers, and no open subordinate registers blocking this close.
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-2">
                {blockers.map((b) => (
                  <Alert key={b.code} variant="destructive">
                    <AlertTriangle className="size-4" />
                    <AlertDescription>{b.message}</AlertDescription>
                  </Alert>
                ))}
                <div className="flex flex-wrap gap-2 pt-1 text-xs">
                  <Link to="/dashboard" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => onOpenChange(false)}>
                    Open Dashboard approvals →
                  </Link>
                  <Link to="/transfers" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => onOpenChange(false)}>
                    Open Handovers &amp; Transfers →
                  </Link>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/25 p-3 text-xs">
              <div>
                <p className="text-muted-foreground">Expected Cash</p>
                <p className="text-base font-semibold tabular-nums">{money(session.expected_cash)}</p>
              </div>
              {!isAccountant ? (
                <div>
                  <p className="text-muted-foreground">Expected Bank / Wallet</p>
                  <p className="text-base font-semibold tabular-nums">{money(session.expected_bank)}</p>
                </div>
              ) : (
                <div>
                  <p className="text-muted-foreground">Bank/Wallet Posted Today</p>
                  <p className="text-sm font-medium tabular-nums">
                    In {money(session.bank_activity_received)} · Out {money(session.bank_activity_paid)}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">Enter physical counted balance</p>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Checkbox checked={useDenoms} onCheckedChange={(v) => setUseDenoms(Boolean(v))} />
                <Calculator className="size-3.5" /> PKR denomination counter
              </label>
            </div>

            {useDenoms ? (
              <div className="grid grid-cols-2 gap-2.5 rounded-lg border bg-muted/20 p-3 sm:grid-cols-4">
                {PKR_NOTES.map((note) => {
                  const count = Math.max(0, Math.trunc(num(denoms[String(note)])));
                  return (
                    <div key={note} className="space-y-1">
                      <Label htmlFor={`denom-${note}`} className="text-xs">Rs {note}</Label>
                      <Input
                        id={`denom-${note}`}
                        type="number"
                        min="0"
                        step="1"
                        placeholder="0"
                        value={denoms[String(note)] ?? ""}
                        onChange={(e) => setDenoms((d) => ({ ...d, [String(note)]: e.target.value }))}
                        className="h-8 text-sm tabular-nums"
                      />
                      <p className="text-[11px] text-muted-foreground tabular-nums">= {money(count * note)}</p>
                    </div>
                  );
                })}
                <div className="space-y-1">
                  <Label htmlFor="denom-coins" className="text-xs">Coins / Change</Label>
                  <Input
                    id="denom-coins"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0"
                    value={denoms.coins ?? ""}
                    onChange={(e) => setDenoms((d) => ({ ...d, coins: e.target.value }))}
                    className="h-8 text-sm tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground tabular-nums">Total: {money(denomTotal)}</p>
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cd-cash">
                  Actual Counted Cash (Rs)<span className="text-destructive">*</span>
                </Label>
                <Input
                  id="cd-cash"
                  type="number"
                  step="0.01"
                  min="0"
                  value={actualCash}
                  readOnly={useDenoms}
                  onChange={(e) => setActualCash(e.target.value)}
                  className="tabular-nums"
                />
                <p className="text-xs text-muted-foreground tabular-nums">Expected: {money(session.expected_cash)}</p>
              </div>

              {!isAccountant ? (
                <div className="space-y-1.5">
                  <Label htmlFor="cd-bank">
                    Actual Bank / Wallet Closing (Rs){session.expected_bank !== 0 ? <span className="text-destructive">*</span> : null}
                  </Label>
                  <Input
                    id="cd-bank"
                    type="number"
                    step="0.01"
                    min="0"
                    value={actualBank}
                    onChange={(e) => setActualBank(e.target.value)}
                    className="tabular-nums"
                  />
                  <p className="text-xs text-muted-foreground tabular-nums">Expected: {money(session.expected_bank)}</p>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-4">
            <div className="space-y-2 rounded-lg border p-3.5 text-sm">
              <div className="grid grid-cols-4 gap-2 border-b pb-1.5 text-xs font-semibold text-muted-foreground">
                <span>Channel</span>
                <span className="text-right">Expected</span>
                <span className="text-right">Actual</span>
                <span className="text-right">Variance</span>
              </div>
              <div className="grid grid-cols-4 gap-2 tabular-nums">
                <span className="font-medium">Cash</span>
                <span className="text-right">{money(session.expected_cash)}</span>
                <span className="text-right">{money(parsedCash)}</span>
                <span className={cn(
                  "text-right font-semibold",
                  cashDiff < 0 ? "text-destructive" : cashDiff > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
                )}>
                  {cashDiff === 0 ? "Balanced" : `${cashDiff > 0 ? "+" : ""}${money(cashDiff)}`}
                </span>
              </div>
              {!isAccountant ? (
                <div className="grid grid-cols-4 gap-2 tabular-nums">
                  <span className="font-medium">Bank / Wallet</span>
                  <span className="text-right">{money(session.expected_bank)}</span>
                  <span className="text-right">{money(parsedBank)}</span>
                  <span className={cn(
                    "text-right font-semibold",
                    bankDiff < 0 ? "text-destructive" : bankDiff > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
                  )}>
                    {bankDiff === 0 ? "Balanced" : `${bankDiff > 0 ? "+" : ""}${money(bankDiff)}`}
                  </span>
                </div>
              ) : null}
            </div>

            {hasVariance ? (
              <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  Automatic Cash Short &amp; Over Journal Entry Preview
                </p>
                <div className="space-y-1 font-mono text-xs">
                  {cashDiff < 0 ? <p>DR 5200 Cash Short &amp; Over (Loss) {money(Math.abs(cashDiff))} / CR Cash Register {money(Math.abs(cashDiff))}</p> : null}
                  {cashDiff > 0 ? <p>DR Cash Register {money(cashDiff)} / CR 4200 Cash Short &amp; Over (Gain) {money(cashDiff)}</p> : null}
                  {bankDiff < 0 ? <p>DR 5200 Cash Short &amp; Over (Loss) {money(Math.abs(bankDiff))} / CR Bank Register {money(Math.abs(bankDiff))}</p> : null}
                  {bankDiff > 0 ? <p>DR Bank Register {money(bankDiff)} / CR 4200 Cash Short &amp; Over (Gain) {money(bankDiff)}</p> : null}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="cd-var-reason">Variance Reason<span className="text-destructive">*</span></Label>
                  <Textarea
                    id="cd-var-reason"
                    rows={2}
                    maxLength={300}
                    value={varianceReason}
                    onChange={(e) => setVarianceReason(e.target.value)}
                    placeholder="Explain the shortage or overage for audit records…"
                  />
                </div>
              </div>
            ) : (
              <Alert className="border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="size-4" />
                <AlertDescription>Physical count matches expected balance with zero variance.</AlertDescription>
              </Alert>
            )}

            {isAdmin ? (
              <div className="space-y-1.5">
                <Label htmlFor="cd-notes">Closing Notes (optional)</Label>
                <Textarea id="cd-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional closing note…" />
              </div>
            ) : null}
          </div>
        ) : null}

        {step === 4 && !isAdmin ? (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Split your counted closing into <strong>Handover</strong> (moves to 1090 Funds in Transit until accepted by the receiver) and <strong>Retained Float</strong> (locked opening balance for your next shift).
            </p>

            <div className="space-y-3 rounded-lg border p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">Cash Handover</span>
                <span className="text-muted-foreground tabular-nums">Available: {money(availCashForHo)}</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="cd-ho-cash">Amount to Hand Over (Rs)</Label>
                  <Input
                    id="cd-ho-cash"
                    type="number"
                    step="0.01"
                    min="0"
                    max={availCashForHo}
                    placeholder="0"
                    value={handoverCash}
                    onChange={(e) => setHandoverCash(e.target.value)}
                    className="tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cd-ho-dest">Hand Over To</Label>
                  <Select value={handoverCashDest} onValueChange={setHandoverCashDest}>
                    <SelectTrigger id="cd-ho-dest" className="w-full"><SelectValue placeholder="Select destination…" /></SelectTrigger>
                    <SelectContent>
                      {isCashier ? accountants.map((u) => (
                        <SelectItem key={`user:${u.id}`} value={`user:${u.id}`}>
                          {u.display_name || u.username} (Accountant Register)
                        </SelectItem>
                      )) : null}
                      {cashAccounts.map((a) => (
                        <SelectItem key={`acct:${a.id}`} value={`acct:${a.id}`}>
                          {a.code} — {a.name} (Admin)
                        </SelectItem>
                      ))}
                      {isAccountant ? bankAccounts.map((a) => (
                        <SelectItem key={`acct:${a.id}`} value={`acct:${a.id}`}>
                          {a.code} — {a.name} (Bank Deposit)
                        </SelectItem>
                      )) : null}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="flex items-center justify-between rounded bg-muted/40 px-2.5 py-1.5 text-xs tabular-nums">
                <span className="text-muted-foreground">Retained Cash Float (next shift opening)</span>
                <span className={cn("font-semibold", retainedCashPreview < 0 && "text-destructive")}>{money(retainedCashPreview)}</span>
              </div>
            </div>

            {isCashier && availBankForHo > 0 ? (
              <div className="space-y-3 rounded-lg border p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold">Bank / Wallet Clearing Handover</span>
                  <span className="text-muted-foreground tabular-nums">Available: {money(availBankForHo)}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="cd-ho-bank">Amount (Rs)</Label>
                    <Input
                      id="cd-ho-bank"
                      type="number"
                      step="0.01"
                      min="0"
                      max={availBankForHo}
                      placeholder="0"
                      value={handoverBank}
                      onChange={(e) => setHandoverBank(e.target.value)}
                      className="tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cd-ho-bank-acct">Target Bank / Wallet</Label>
                    <Select value={handoverBankAcct} onValueChange={setHandoverBankAcct}>
                      <SelectTrigger id="cd-ho-bank-acct" className="w-full"><SelectValue placeholder="Select account…" /></SelectTrigger>
                      <SelectContent>
                        {bankAccounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>{a.code} — {a.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex items-center justify-between rounded bg-muted/40 px-2.5 py-1.5 text-xs tabular-nums">
                  <span className="text-muted-foreground">Retained Bank Clearing</span>
                  <span className={cn("font-semibold", retainedBankPreview < 0 && "text-destructive")}>{money(retainedBankPreview)}</span>
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="cd-ref">Handover Slip / Bag Ref</Label>
                <Input id="cd-ref" maxLength={120} value={handoverRef} onChange={(e) => setHandoverRef(e.target.value)} placeholder="e.g. BAG-101" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cd-notes">Closing Notes</Label>
                <Input id="cd-notes" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional note…" />
              </div>
            </div>
          </div>
        ) : null}

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div>
            {step > 1 ? (
              <Button type="button" variant="outline" onClick={() => { setError(null); setStep((s) => s - 1); }} disabled={pending}>
                <ChevronLeft /> Back
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
                Cancel
              </Button>
            )}
          </div>
          <div>
            {step < totalSteps ? (
              <Button type="button" onClick={nextStep} disabled={step === 1 && blockers.length > 0}>
                Continue <ChevronRight />
              </Button>
            ) : (
              <Button type="button" onClick={() => void submitClose()} disabled={pending}>
                {pending ? <Loader2 className="animate-spin" /> : <Lock />}
                Confirm &amp; Lock Shift
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ReopenShiftDialog({
  open,
  onOpenChange,
  target,
  onReopened,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: { id: string; version: number; date: string; ownerLabel: string } | null;
  onReopened: () => void;
}) {
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setReason("");
    setError(null);
  }, [open, target?.id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!target) return;
    if (!reason.trim()) {
      setError("Enter a reason for reopening this locked shift.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api.reopenRegister(target.id, target.version, reason.trim());
      notifyRegisterChanged();
      toast.success(`Reopened shift ${formatDate(target.date)} (${target.ownerLabel}).`);
      onReopened();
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
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="size-4 text-amber-600" />
            Reopen Locked Shift
          </DialogTitle>
          <DialogDescription>
            {target ? `Reopening ${target.ownerLabel} for ${formatDate(target.date)} reverses any Cash Short & Over variance entry posted at close and logs your reason in the Audit Trail.` : ""}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertTriangle className="size-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="ro-reason">Supervisor Audit Reason<span className="text-destructive">*</span></Label>
            <Textarea
              id="ro-reason"
              rows={3}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Missed late customer receipt, recounting drawer…"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              Reopen Shift
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
