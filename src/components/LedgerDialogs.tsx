import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError, messageFor, newIdempotencyKey } from "@/lib/api";
import { formatDate, money, num, todayISO } from "@/lib/format";
import type { OutstandingRow, Row } from "@/lib/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AccountSelect } from "@/components/AccountSelect";
import { RegisterGateNotice } from "@/components/RegisterGateNotice";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const METHOD_LABELS: Record<string, string> = {
  Cash: "Cash",
  "Bank Transfer": "Account / Bank Transfer",
  Card: "Card",
  Other: "Other",
};

export function paymentMethodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method;
}

export function QuickPaymentDialog({
  open,
  onOpenChange,
  balances,
  preselectedCustomerId,
  defaultChargeKind,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  balances: OutstandingRow[];
  preselectedCustomerId?: string;
  defaultChargeKind?: string;
  onSaved: () => void;
}) {
  const { user, meta } = useAuth();
  const paymentMethods = meta?.payment_methods ?? ["Cash", "Bank Transfer", "Card", "Other"];
  const chargeKinds = meta?.charge_kinds ?? [
    "Monthly Billing", "Installation", "Wire Charge", "Router Charge", "Shifting Charge", "Package Migration", "Other",
  ];

  const [customerId, setCustomerId] = useState("");
  const [date, setDate] = useState(todayISO());
  const [chargeKind, setChargeKind] = useState("Monthly Billing");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [accountId, setAccountId] = useState("");
  const [receivedBy, setReceivedBy] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string>(newIdempotencyKey());

  const sortedBalances = useMemo(
    () => [...balances].sort((a, b) => b.outstanding - a.outstanding || a.name.localeCompare(b.name)),
    [balances],
  );
  const selected = useMemo(
    () => balances.find((b) => b.customer_id === customerId) ?? null,
    [balances, customerId],
  );

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);
    setDate(todayISO());
    setPaymentMethod("Cash");
    setAccountId("");
    setReceivedBy(user?.display_name || user?.username || "");
    setInvoiceRef("");
    setNotes("");

    const initialCust = preselectedCustomerId
      ? balances.find((b) => b.customer_id === preselectedCustomerId)
      : sortedBalances.find((b) => b.outstanding > 0) ?? sortedBalances[0];
    setCustomerId(initialCust?.customer_id ?? "");
    const suggestedAmt = initialCust
      ? (initialCust.outstanding > 0 ? initialCust.outstanding : initialCust.agreed_bill_amount || 0)
      : 0;
    setPaymentAmount(suggestedAmt > 0 ? String(suggestedAmt) : "");
    if (defaultChargeKind) {
      setChargeKind(defaultChargeKind);
    } else if (initialCust?.customer_kind === "New" && (initialCust.wire_charges || initialCust.router_charges)) {
      setChargeKind("Installation");
    } else if (initialCust?.customer_kind === "Shifted") {
      setChargeKind("Shifting Charge");
    } else {
      setChargeKind("Monthly Billing");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectedCustomerId, defaultChargeKind]);

  function onCustomerSelect(id: string) {
    setCustomerId(id);
    const cust = balances.find((b) => b.customer_id === id);
    if (cust) {
      const amt = cust.outstanding > 0 ? cust.outstanding : cust.agreed_bill_amount || 0;
      setPaymentAmount(amt > 0 ? String(amt) : "");
      if (cust.customer_kind === "Shifted") setChargeKind("Shifting Charge");
      else if (cust.customer_kind === "New" && (cust.wire_charges || cust.router_charges)) setChargeKind("Installation");
      else setChargeKind("Monthly Billing");
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!customerId) { setError("Select a customer."); return; }
    const amt = Number(paymentAmount);
    if (!Number.isFinite(amt) || amt <= 0) { setError("Enter a valid received amount greater than 0."); return; }
    if (!receivedBy.trim()) { setError("Enter who received the payment."); return; }

    setPending(true);
    setError(null);
    try {
      const { replayed, row: submitted } = await api.create("ledger", {
        date,
        customer_id: customerId,
        entry_type: "Payment",
        charge_kind: chargeKind,
        due_date: selected?.agreed_billing_date ?? null,
        bill_amount: 0,
        payment_amount: amt,
        payment_method: paymentMethod,
        account_id: accountId || null,
        received_by: receivedBy.trim(),
        invoice_ref: invoiceRef.trim(),
        notes: notes.trim(),
      }, keyRef.current);
      toast.success(submitted.approval_status === "pending" ? "Payment submitted for approval." : replayed ? "Already recorded — duplicate prevented." : "Payment recorded & synced to Income.");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "idempotency_conflict") {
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
          <DialogTitle>Record Customer Payment</DialogTitle>
          <DialogDescription>
            {user?.role === "cashier"
              ? "An Admin, Owner or Accountant must approve this payment before it appears in Income and reduces the subscriber balance."
              : "Saves to Customer Ledger and automatically updates Income and pending balances."}
          </DialogDescription>
        </DialogHeader>

        <RegisterGateNotice date={date} enabled={open} onNavigate={() => onOpenChange(false)} />

        {error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="qp-customer">Customer<span className="text-destructive">*</span></Label>
            <Select value={customerId} onValueChange={onCustomerSelect}>
              <SelectTrigger id="qp-customer" className="w-full"><SelectValue placeholder="Select customer…" /></SelectTrigger>
              <SelectContent>
                {sortedBalances.map((b) => (
                  <SelectItem key={b.customer_id} value={b.customer_id}>
                    {b.code} — {b.name}{b.outstanding > 0 ? ` (Pending: ${money(b.outstanding)})` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selected ? (
              <p className="text-xs text-muted-foreground">
                Package: {selected.package_speed || "—"} · Agreed bill: {money(selected.agreed_bill_amount)} ·{" "}
                  <span className={selected.outstanding > 0 ? "font-medium text-amber-600 dark:text-amber-400" : ""}>
                    Pending: {money(selected.outstanding)}
                  </span>
                  {selected.agreed_billing_date ? ` · Billing ${formatDate(selected.agreed_billing_date)}` : ""}
                </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qp-date">Date<span className="text-destructive">*</span></Label>
            <Input id="qp-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qp-charge">Charge / Purpose</Label>
            <Select value={chargeKind} onValueChange={setChargeKind}>
              <SelectTrigger id="qp-charge" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {chargeKinds.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qp-amount">Amount Received (Rs)<span className="text-destructive">*</span></Label>
            <Input
              id="qp-amount" type="number" inputMode="decimal" step="0.01" min="0.01"
              value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} placeholder="0" required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qp-method">Payment Method<span className="text-destructive">*</span></Label>
            <Select value={paymentMethod} onValueChange={setPaymentMethod}>
              <SelectTrigger id="qp-method" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {paymentMethods.map((m) => <SelectItem key={m} value={m}>{paymentMethodLabel(m)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <AccountSelect id="qp-account" paymentMethod={paymentMethod} value={accountId} onChange={setAccountId} />

          <div className="space-y-1.5">
            <Label htmlFor="qp-received-by">Received By (Collector)<span className="text-destructive">*</span></Label>
            <Input
              id="qp-received-by" value={receivedBy} maxLength={160}
              onChange={(e) => setReceivedBy(e.target.value)} placeholder="e.g. Waqas / Bilal / Office" required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="qp-ref">Receipt Ref</Label>
            <Input id="qp-ref" value={invoiceRef} maxLength={120} onChange={(e) => setInvoiceRef(e.target.value)} placeholder="Optional receipt #" />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="qp-notes">Notes</Label>
            <Textarea id="qp-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Optional payment notes…" />
          </div>

          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {user?.role === "cashier" ? "Submit for approval" : "Save Payment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export type ChargePreset = "monthly" | "new_install" | "shifted" | "migration" | "payment";

export function LedgerEntryDialog({
  open,
  onOpenChange,
  mode,
  row,
  preset = "monthly",
  preselectedCustomerId,
  customers,
  balances,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  row: Row | null;
  preset?: ChargePreset;
  preselectedCustomerId?: string;
  customers: Row[];
  balances: OutstandingRow[];
  onSaved: () => void;
}) {
  const { user, meta } = useAuth();
  const paymentMethods = meta?.payment_methods ?? ["Cash", "Bank Transfer", "Card", "Other"];
  const chargeKinds = meta?.charge_kinds ?? [
    "Monthly Billing", "Installation", "Wire Charge", "Router Charge", "Shifting Charge", "Package Migration", "Other",
  ];
  const entryTypes = meta?.ledger_entry_types ?? ["Invoice", "Payment"];

  const [customerId, setCustomerId] = useState("");
  const [date, setDate] = useState(todayISO());
  const [dueDate, setDueDate] = useState("");
  const [entryType, setEntryType] = useState("Invoice");
  const [chargeKind, setChargeKind] = useState("Monthly Billing");
  const [billAmount, setBillAmount] = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [accountId, setAccountId] = useState("");
  const [receivedBy, setReceivedBy] = useState("");
  const [wireInstalled, setWireInstalled] = useState(false);
  const [routerInstalled, setRouterInstalled] = useState(false);
  const [onlyShifting, setOnlyShifting] = useState(false);
  const [wireCharge, setWireCharge] = useState("");
  const [routerCharge, setRouterCharge] = useState("");
  const [shiftingCharge, setShiftingCharge] = useState("");
  const [serviceFee, setServiceFee] = useState("");
  const [packageFrom, setPackageFrom] = useState("");
  const [packageTo, setPackageTo] = useState("");
  const [amountImpact, setAmountImpact] = useState("");
  const [invoiceRef, setInvoiceRef] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string>(newIdempotencyKey());

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const balanceMap = useMemo(() => new Map(balances.map((b) => [b.customer_id, b])), [balances]);
  const selectedCust = customerMap.get(customerId);
  const selectedBal = balanceMap.get(customerId);

  const filteredCustomers = useMemo(() => {
    if (mode === "edit") return customers;
    if (preset === "new_install") {
      const news = customers.filter((c) => c.customer_kind === "New");
      return news.length > 0 ? [...news, ...customers.filter((c) => c.customer_kind !== "New")] : customers;
    }
    if (preset === "shifted") {
      const shifted = customers.filter((c) => c.customer_kind === "Shifted");
      return shifted.length > 0 ? [...shifted, ...customers.filter((c) => c.customer_kind !== "Shifted")] : customers;
    }
    return customers;
  }, [customers, preset, mode]);

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);

    if (mode === "edit" && row) {
      setCustomerId(String(row.customer_id ?? ""));
      setDate(String(row.date ?? todayISO()));
      setAccountId(String(row.account_id ?? ""));
      setDueDate(String(row.due_date ?? ""));
      setEntryType(String(row.entry_type ?? "Invoice"));
      setChargeKind(String(row.charge_kind ?? "Monthly Billing"));
      setBillAmount(num(row.bill_amount) > 0 ? String(row.bill_amount) : "");
      setPaymentAmount(num(row.payment_amount) > 0 ? String(row.payment_amount) : "");
      setPaymentMethod(String(row.payment_method ?? "Cash"));
      setReceivedBy(String(row.received_by ?? ""));
      setWireInstalled(Boolean(row.wire_installed));
      setRouterInstalled(Boolean(row.router_installed));
      setOnlyShifting(Boolean(row.only_shifting));
      const wc = num(row.wire_charge);
      const rc = num(row.router_charge);
      const sc = num(row.shifting_charge);
      setWireCharge(wc > 0 ? String(wc) : "");
      setRouterCharge(rc > 0 ? String(rc) : "");
      setShiftingCharge(sc > 0 ? String(sc) : "");
      const remainder = Math.max(0, num(row.bill_amount) - wc - rc - sc);
      setServiceFee(remainder > 0 ? String(remainder) : "");
      setPackageFrom(String(row.package_from ?? ""));
      setPackageTo(String(row.package_to ?? ""));
      setAmountImpact(row.amount_impact !== undefined && row.amount_impact !== null ? String(row.amount_impact) : "");
      setInvoiceRef(String(row.invoice_ref ?? ""));
      setNotes(String(row.notes ?? ""));
      return;
    }

    const defaultCust = (preselectedCustomerId ? customerMap.get(preselectedCustomerId) : null) ?? filteredCustomers[0] ?? null;
    const cid = defaultCust?.id ?? "";
    setCustomerId(cid);
    setDate(todayISO());
    setDueDate(String(defaultCust?.agreed_billing_date ?? todayISO()));
    setPaymentAmount("");
    setPaymentMethod("Cash");
    setAccountId("");
    setReceivedBy(user?.display_name || user?.username || "");
    setPackageFrom(String(defaultCust?.package_speed ?? ""));
    setPackageTo("");
    setAmountImpact("");
    setInvoiceRef("");
    setNotes("");

    if (preset === "new_install") {
      setEntryType("Invoice");
      setChargeKind("Installation");
      setWireInstalled(true);
      setRouterInstalled(true);
      setOnlyShifting(false);
      setWireCharge("");
      setRouterCharge("");
      setShiftingCharge("");
      const agreed = num(defaultCust?.agreed_bill_amount);
      setServiceFee(agreed > 0 ? String(agreed) : "");
      setBillAmount(agreed > 0 ? String(agreed) : "");
    } else if (preset === "shifted") {
      setEntryType("Invoice");
      setChargeKind("Shifting Charge");
      setWireInstalled(false);
      setRouterInstalled(false);
      setOnlyShifting(true);
      setWireCharge("");
      setRouterCharge("");
      setShiftingCharge("");
      setServiceFee("");
      setBillAmount("");
    } else if (preset === "migration") {
      setEntryType("Invoice");
      setChargeKind("Package Migration");
      setWireInstalled(false);
      setRouterInstalled(false);
      setOnlyShifting(false);
      setWireCharge("");
      setRouterCharge("");
      setShiftingCharge("");
      setServiceFee("");
      setBillAmount("");
    } else if (preset === "payment") {
      setEntryType("Payment");
      setChargeKind("Monthly Billing");
      setWireInstalled(false);
      setRouterInstalled(false);
      setOnlyShifting(false);
      setWireCharge("");
      setRouterCharge("");
      setShiftingCharge("");
      setServiceFee("");
      setBillAmount("");
      const bal = cid ? balanceMap.get(cid) : null;
      const amt = bal && bal.outstanding > 0 ? bal.outstanding : num(defaultCust?.agreed_bill_amount);
      setPaymentAmount(amt > 0 ? String(amt) : "");
    } else {
      setEntryType("Invoice");
      setChargeKind("Monthly Billing");
      setWireInstalled(false);
      setRouterInstalled(false);
      setOnlyShifting(false);
      setWireCharge("");
      setRouterCharge("");
      setShiftingCharge("");
      setServiceFee("");
      const agreed = num(defaultCust?.agreed_bill_amount);
      setBillAmount(agreed > 0 ? String(agreed) : "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, row?.id, preset, preselectedCustomerId]);

  const showInstallFields = entryType === "Invoice" && ["Installation", "Wire Charge", "Router Charge"].includes(chargeKind);
  const showShiftFields = entryType === "Invoice" && chargeKind === "Shifting Charge";
  const showMigrationFields = chargeKind === "Package Migration";

  function syncItemizedBill(nextWire: string, nextRouter: string, nextShift: string, nextFee: string) {
    const total = num(nextWire) + num(nextRouter) + num(nextShift) + num(nextFee);
    setBillAmount(total > 0 ? String(total) : "");
  }

  function onCustomerChange(id: string) {
    setCustomerId(id);
    const c = customerMap.get(id);
    if (!c) return;
    setDueDate(String(c.agreed_billing_date ?? todayISO()));
    setPackageFrom(String(c.package_speed ?? ""));
    if (entryType === "Invoice" && chargeKind === "Monthly Billing") {
      setBillAmount(num(c.agreed_bill_amount) > 0 ? String(c.agreed_bill_amount) : "");
    } else if (entryType === "Payment") {
      const bal = balanceMap.get(id);
      const amt = bal && bal.outstanding > 0 ? bal.outstanding : num(c.agreed_bill_amount);
      setPaymentAmount(amt > 0 ? String(amt) : "");
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!customerId) { setError("Select a customer."); return; }
    const bill = billAmount === "" ? 0 : Number(billAmount);
    const paid = paymentAmount === "" ? 0 : Number(paymentAmount);
    if (!Number.isFinite(bill) || bill < 0) { setError("Enter a valid non-negative bill amount."); return; }
    if (!Number.isFinite(paid) || paid < 0) { setError("Enter a valid non-negative payment amount."); return; }
    if (paid > 0 && !receivedBy.trim()) { setError("Enter who received the payment."); return; }

    setPending(true);
    setError(null);
    const payload = {
      date,
      customer_id: customerId,
      entry_type: entryType,
      charge_kind: chargeKind,
      due_date: dueDate || null,
      bill_amount: bill,
      payment_amount: paid,
      payment_method: paymentMethod,
      account_id: paid > 0 ? (accountId || null) : null,
      received_by: receivedBy.trim(),
      wire_charge: wireCharge === "" ? 0 : Number(wireCharge),
      router_charge: routerCharge === "" ? 0 : Number(routerCharge),
      shifting_charge: shiftingCharge === "" ? 0 : Number(shiftingCharge),
      wire_installed: wireInstalled,
      router_installed: routerInstalled,
      only_shifting: onlyShifting,
      package_from: packageFrom.trim(),
      package_to: packageTo.trim(),
      amount_impact: amountImpact === "" ? 0 : Number(amountImpact),
      invoice_ref: invoiceRef.trim(),
      notes: notes.trim(),
    };

    try {
      if (mode === "create") {
        const { replayed, row: submitted } = await api.create("ledger", payload, keyRef.current);
        toast.success(
          submitted.approval_status === "pending" ? "Ledger entry submitted for approval." : replayed
            ? "Already recorded — duplicate prevented."
            : paid > 0
              ? "Ledger entry saved & payment synced to Income."
              : "Ledger entry added.",
        );
      } else if (row) {
        const updated = await api.update("ledger", row.id, { ...payload, version: row.version });
        toast.success(updated.approval_status === "pending" ? "Submitted for approval." : "Ledger entry updated.");
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && (err.code === "write_conflict" || err.code === "idempotency_conflict")) {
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
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {mode === "edit"
              ? "Edit ledger entry"
              : preset === "new_install"
                ? "New Customer — Installation & Billing"
                : preset === "shifted"
                  ? "Shifted Customer — Wire / Router / Shifting"
                  : preset === "migration"
                    ? "Package Migration Entry"
                    : "Add Customer Ledger Entry"}
          </DialogTitle>
          <DialogDescription>
            {user?.role === "cashier"
              ? "Submit charges and payments for review. Approval updates the subscriber balance and posts receipts to Income."
              : "Record billing charges, installation or shifting details and payments. Receipts post automatically to Income."}
          </DialogDescription>
        </DialogHeader>

        <RegisterGateNotice date={date} enabled={open} onNavigate={() => onOpenChange(false)} />

        {error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="le-customer">Customer<span className="text-destructive">*</span></Label>
            <Select value={customerId} onValueChange={onCustomerChange}>
              <SelectTrigger id="le-customer" className="w-full"><SelectValue placeholder="Select customer…" /></SelectTrigger>
              <SelectContent>
                {filteredCustomers.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {String(c.code)} — {String(c.name)} ({String(c.customer_kind || "Existing")})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedCust ? (
              <p className="text-xs text-muted-foreground">
                {!user?.limited_visibility ? `Installed: ${formatDate(selectedCust.installation_date)} · ` : ""}Agreed bill: {money(selectedCust.agreed_bill_amount)} ·{" "}
                <span className={selectedBal && selectedBal.outstanding > 0 ? "font-medium text-amber-600 dark:text-amber-400" : ""}>
                  Current pending: {money(selectedBal?.outstanding ?? 0)}
                </span>
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="le-date">Entry Date<span className="text-destructive">*</span></Label>
            <Input id="le-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="le-due">Agreed Billing Date</Label>
            <Input id="le-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="le-type">Entry Type<span className="text-destructive">*</span></Label>
            <Select value={entryType} onValueChange={setEntryType}>
              <SelectTrigger id="le-type" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {entryTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="le-kind">Charge Kind</Label>
            <Select value={chargeKind} onValueChange={setChargeKind}>
              <SelectTrigger id="le-kind" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {chargeKinds.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {showInstallFields ? (
            <div className="space-y-3 rounded-lg border bg-muted/25 p-3 sm:col-span-2">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                New Customer Installation Details (Wire / Router)
              </p>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={wireInstalled} onCheckedChange={(v) => setWireInstalled(Boolean(v))} />
                  Wire charged / installed
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={routerInstalled} onCheckedChange={(v) => setRouterInstalled(Boolean(v))} />
                  Router charged / installed
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="le-wire" className="text-xs">Wire Charge (Rs)</Label>
                  <Input
                    id="le-wire" type="number" min="0" step="0.01" placeholder="0"
                    value={wireCharge}
                    onChange={(e) => {
                      const v = e.target.value;
                      setWireCharge(v);
                      if (num(v) > 0) setWireInstalled(true);
                      syncItemizedBill(v, routerCharge, shiftingCharge, serviceFee);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="le-router" className="text-xs">Router Charge (Rs)</Label>
                  <Input
                    id="le-router" type="number" min="0" step="0.01" placeholder="0"
                    value={routerCharge}
                    onChange={(e) => {
                      const v = e.target.value;
                      setRouterCharge(v);
                      if (num(v) > 0) setRouterInstalled(true);
                      syncItemizedBill(wireCharge, v, shiftingCharge, serviceFee);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="le-fee" className="text-xs">Install / Monthly Fee (Rs)</Label>
                  <Input
                    id="le-fee" type="number" min="0" step="0.01" placeholder="0"
                    value={serviceFee}
                    onChange={(e) => {
                      const v = e.target.value;
                      setServiceFee(v);
                      syncItemizedBill(wireCharge, routerCharge, shiftingCharge, v);
                    }}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {showShiftFields ? (
            <div className="space-y-3 rounded-lg border bg-muted/25 p-3 sm:col-span-2">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Shifted Customer Work Details
              </p>
              <div className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={wireInstalled}
                    onCheckedChange={(v) => {
                      const checked = Boolean(v);
                      setWireInstalled(checked);
                      if (checked) setOnlyShifting(false);
                    }}
                  />
                  New wire installed
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={routerInstalled}
                    onCheckedChange={(v) => {
                      const checked = Boolean(v);
                      setRouterInstalled(checked);
                      if (checked) setOnlyShifting(false);
                    }}
                  />
                  Router installed
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={onlyShifting}
                    onCheckedChange={(v) => {
                      const checked = Boolean(v);
                      setOnlyShifting(checked);
                      if (checked) {
                        setWireInstalled(false);
                        setRouterInstalled(false);
                        setWireCharge("");
                        setRouterCharge("");
                        syncItemizedBill("", "", shiftingCharge, "");
                      }
                    }}
                  />
                  Only shifting charge
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="le-swire" className="text-xs">New Wire Charge (Rs)</Label>
                  <Input
                    id="le-swire" type="number" min="0" step="0.01" placeholder="0"
                    disabled={onlyShifting}
                    value={wireCharge}
                    onChange={(e) => {
                      const v = e.target.value;
                      setWireCharge(v);
                      if (num(v) > 0) { setWireInstalled(true); setOnlyShifting(false); }
                      syncItemizedBill(v, routerCharge, shiftingCharge, "");
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="le-srouter" className="text-xs">Router Charge (Rs)</Label>
                  <Input
                    id="le-srouter" type="number" min="0" step="0.01" placeholder="0"
                    disabled={onlyShifting}
                    value={routerCharge}
                    onChange={(e) => {
                      const v = e.target.value;
                      setRouterCharge(v);
                      if (num(v) > 0) { setRouterInstalled(true); setOnlyShifting(false); }
                      syncItemizedBill(wireCharge, v, shiftingCharge, "");
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="le-sshift" className="text-xs">Shifting Charge (Rs)</Label>
                  <Input
                    id="le-sshift" type="number" min="0" step="0.01" placeholder="0"
                    value={shiftingCharge}
                    onChange={(e) => {
                      const v = e.target.value;
                      setShiftingCharge(v);
                      syncItemizedBill(wireCharge, routerCharge, v, "");
                    }}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {showMigrationFields ? (
            <div className="grid gap-3 rounded-lg border bg-muted/25 p-3 sm:col-span-2 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="le-pfrom" className="text-xs">Package From</Label>
                <Input id="le-pfrom" value={packageFrom} onChange={(e) => setPackageFrom(e.target.value)} placeholder="e.g. 4 Mbps" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="le-pto" className="text-xs">Package To</Label>
                <Input id="le-pto" value={packageTo} onChange={(e) => setPackageTo(e.target.value)} placeholder="e.g. 10 Mbps" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="le-impact" className="text-xs">Monthly Recovery Impact (+/- Rs)</Label>
                <Input
                  id="le-impact" type="number" step="0.01" value={amountImpact}
                  onChange={(e) => setAmountImpact(e.target.value)} placeholder="+1500 or -1000"
                />
              </div>
            </div>
          ) : null}

          {entryType === "Invoice" ? (
            <div className="space-y-1.5">
              <Label htmlFor="le-bill">Total Bill Amount (Rs)</Label>
              <Input
                id="le-bill" type="number" inputMode="decimal" step="0.01" min="0"
                value={billAmount} onChange={(e) => setBillAmount(e.target.value)} placeholder="0"
              />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="le-paid">
              {entryType === "Invoice" ? "Amount Received Now (Rs, optional)" : "Amount Received (Rs)"}
            </Label>
            <Input
              id="le-paid" type="number" inputMode="decimal" step="0.01" min="0"
              value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} placeholder="0"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="le-method">Payment Method (Cash / Account)</Label>
            <Select value={paymentMethod} onValueChange={setPaymentMethod}>
              <SelectTrigger id="le-method" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {paymentMethods.map((m) => <SelectItem key={m} value={m}>{paymentMethodLabel(m)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <AccountSelect id="le-account" paymentMethod={paymentMethod} value={accountId} onChange={setAccountId} />

          <div className="space-y-1.5">
            <Label htmlFor="le-recby">Received By</Label>
            <Input
              id="le-recby" value={receivedBy} maxLength={160}
              onChange={(e) => setReceivedBy(e.target.value)} placeholder="Who collected cash/bank"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="le-ref">Invoice / Receipt Ref</Label>
            <Input id="le-ref" value={invoiceRef} maxLength={120} onChange={(e) => setInvoiceRef(e.target.value)} placeholder="e.g. INV-101" />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="le-notes">Notes</Label>
            <Textarea id="le-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </div>

          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {user?.role === "cashier" ? "Submit for approval" : mode === "create" ? "Save Entry" : "Save Changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
