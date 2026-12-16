import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { formatDate, money, num } from "@/lib/format";
import type { CashierDay, Row, Submission } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableFooter } from "@/components/ui/table";

const titles = { income: "Income", expenses: "Expense", ledger: "Customer ledger" };
function label(item: Submission) {
  const r = item.row;
  return String(r.description || r.customer_name || item.subscriber || r.distributor || r.income_type || r.charge_kind);
}
function amount({ row: r, resource }: Submission) {
  if (resource === "ledger") return "Bill " + money(r.bill_amount) + " · Paid " + money(r.payment_amount);
  return resource === "expenses" ? money(r.amount) : money(num(r.service_amount) + num(r.other_amount));
}

export function CashierReviews({ revision, resource, onEdit, onChange }: {
  revision: unknown; resource?: Submission["resource"]; onEdit?: (r: Row) => void; onChange?: () => void;
}) {
  const { user, can } = useAuth();
  const reviewer = (user?.role === "admin" || user?.role === "accountant") &&
    !user.assigned_customers_only && !user.limited_visibility;
  const enabled = resource ? user?.role === "cashier" : reviewer || user?.role === "cashier";
  const [items, setItems] = useState<Submission[]>([]);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<Submission | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [nonce, reload] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.reviews().then((list) => {
      if (live) {
        setItems(list.filter((v) => !resource || resource === v.resource));
        setError("");
      }
    }).catch((err) => { if (live) setError(messageFor(err)); });
    return () => { live = false; };
  }, [enabled, resource, revision, nonce, user?.id]);
  async function decide(decision: "approved" | "rejected") {
    if (!target || busy) return;
    setBusy(true);
    try {
      await api.review(target.resource, target.row, decision, note);
      toast.success(decision === "approved" ? "Entry approved and posted." : "Entry returned to cashier.");
      setItems((old) => old.filter((v) => v.row.id !== target.row.id || v.resource !== target.resource));
      onChange?.();
    } catch (err) { toast.error(messageFor(err)); }
    finally { setTarget(null); setBusy(false); reload((x) => x + 1); }
  }
  if (!enabled || (!items.length && !error && !reviewer)) return null;
  return (
    <Card className="gap-3 overflow-hidden py-4" aria-label="Cashier approvals">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4">
        {/* The review queue spans dates even when a dashboard month is selected. */}
        <div>
          <h2 className="font-semibold">{reviewer ? "Cashier approvals" : "My submissions"} ({items.length})</h2>
          <p className="text-xs text-muted-foreground">All dates · Only approved entries count toward balances and reports.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => { reload((x) => x + 1); if (resource) onChange?.(); }}>Refresh submissions</Button>
      </div>
      {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
      {items.length > 0 && <div className="max-h-80 overflow-auto">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Date</TableHead><TableHead>Entry</TableHead><TableHead>Amount</TableHead>
            <TableHead>{reviewer ? "Cashier" : "Status"}</TableHead><TableHead>Action</TableHead>
          </TableRow></TableHeader>
          <TableBody>{items.map((item) => {
            const r = item.row;
            const rejected = r.approval_status === "rejected";
            return <TableRow key={item.resource + r.id}>
              <TableCell>{formatDate(r.date)}</TableCell>
              <TableCell><strong>{label(item)}</strong><div className="text-xs text-muted-foreground">{titles[item.resource]} · {String(r.charge_kind || r.income_type || r.category || r.payment_method)}</div></TableCell>
              <TableCell>{amount(item)}</TableCell>
              <TableCell>{reviewer ? item.cashier : rejected
                ? <div className="max-w-60 whitespace-normal break-words text-destructive">Rejected · {String(r.review_note)}</div>
                : "Pending approval"}</TableCell>
              <TableCell>{reviewer ? <Button size="sm" onClick={() => { setNote(""); setTarget(item); }}>Review</Button>
                : onEdit && can(item.resource, "edit") ? <Button size="sm" variant="outline" onClick={() => onEdit(r)}>{rejected ? "Correct" : "Edit"}</Button>
                : <a className="underline" href={"#/" + item.resource}>Open register</a>}</TableCell>
            </TableRow>;
          })}</TableBody>
        </Table>
      </div>}
      <Dialog open={!!target} onOpenChange={(v) => { if (!busy && !v) setTarget(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {target && <>
            <DialogHeader>
              <DialogTitle>Review {titles[target.resource].toLowerCase()}</DialogTitle>
              <DialogDescription>{target.cashier} · {formatDate(target.row.date)} · Version {target.row.version}</DialogDescription>
            </DialogHeader>
            <div className="rounded-lg bg-muted p-3 font-medium">{label(target)} · {amount(target)}</div>
            <dl className="grid grid-cols-[1fr_2fr] gap-2 text-sm">
              {["entry_type","income_type","charge_kind","category","distributor","payment_method","service_amount","other_amount","wire_charge","router_charge","shifting_charge","package_from","package_to","amount_impact","due_date","invoice_ref","receipt_ref","voucher_ref","received_by","notes"].map((key) =>
                target.row[key] ? <div key={key} className="contents">
                  <dt className="capitalize text-muted-foreground">{key.replaceAll("_", " ")}</dt>
                  <dd className="break-words">{String(target.row[key])}</dd>
                </div> : null)}
            </dl>
            <Input aria-label="Review note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason required for rejection" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy || !note.trim()} onClick={() => void decide("rejected")}>Reject</Button>
              <Button disabled={busy} onClick={() => void decide("approved")}>Approve</Button>
            </div>
          </>}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export function CashierTotals({ days }: { days: CashierDay[] }) {
  const [filter, setFilter] = useState("");
  const shown = days.filter((d) => !filter || d.cashier.toLowerCase().includes(filter.trim().toLowerCase()));
  const income = shown.reduce((n, d) => n + d.income, 0);
  const expenses = shown.reduce((n, d) => n + d.expenses, 0);
  return <Card className="gap-3 overflow-hidden py-4" aria-label="Cashier day totals">
    <div className="flex flex-wrap items-center justify-between gap-2 px-4">
      <div><h2 className="font-semibold">Cashier day totals</h2>
        <p className="text-xs text-muted-foreground">Approved entries in the selected month · Cash and bank combined</p></div>
      <Input className="w-44" placeholder="Filter by cashier" aria-label="Filter by cashier" value={filter} onChange={(e) => setFilter(e.target.value)} />
    </div>
    {!shown.length ? <p className="px-4 text-sm text-muted-foreground">No matching cashier activity.</p> :
    <div className="max-h-80 overflow-auto"><Table>
      <TableHeader><TableRow>{["Date","Cashier","Opening","Income","Expenses","Net","Counted close","Variance"].map((label, i) =>
        <TableHead key={label} className={i > 1 ? "text-right" : ""}>{label}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{shown.map((d) => <TableRow key={d.date + d.cashier} className="text-right tabular-nums">
        <TableCell className="text-left">{formatDate(d.date)}</TableCell><TableCell className="text-left">{d.cashier}</TableCell>
        <TableCell>{d.opening == null ? "—" : money(d.opening)}</TableCell>
        <TableCell>{money(d.income)}</TableCell><TableCell>{money(d.expenses)}</TableCell><TableCell>{money(d.income - d.expenses)}</TableCell>
        <TableCell>{d.closing == null ? d.opening == null ? "Not started" : "Open" : money(d.closing)}</TableCell>
        <TableCell>{d.closing == null ? "—" : money(d.closing - num(d.opening) - d.income + d.expenses)}</TableCell>
      </TableRow>)}</TableBody>
      <TableFooter><TableRow className="text-right"><TableCell colSpan={3} className="text-left">Total</TableCell>
        <TableCell>{money(income)}</TableCell><TableCell>{money(expenses)}</TableCell><TableCell>{money(income - expenses)}</TableCell><TableCell colSpan={2} /></TableRow></TableFooter>
    </Table></div>}
  </Card>;
}
