import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { formatDate, money, num } from "@/lib/format";
import { Link } from "@/lib/router";
import { useSort } from "@/lib/sort";
import type { CashierDay, Row, Submission } from "@/lib/types";
import { SortableHead } from "@/components/SortableHead";
import {
  ALL_FILTER, UserRoleFilterControls, useUserRoleFilter,
} from "@/components/TableFilterBar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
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

function numericAmount({ row: r, resource }: Submission): number {
  if (resource === "ledger") return num(r.payment_amount) || num(r.bill_amount);
  return resource === "expenses" ? num(r.amount) : num(r.service_amount) + num(r.other_amount);
}

type ExtendedCashierDay = CashierDay & {
  transfers_in?: number | null;
  handed_over?: number | null;
  pending_handover?: number | null;
  retained?: number | null;
  variance?: number | null;
  status?: string;
};

export function CashierReviews({ revision, resource, onEdit, onChange }: {
  revision: unknown; resource?: Submission["resource"]; onEdit?: (r: Row) => void; onChange?: () => void;
}) {
  const { user, can } = useAuth();
  const reviewer = user?.role === "admin" &&
    !user.assigned_customers_only && !user.limited_visibility;
  const enabled = resource ? user?.role === "cashier" : reviewer || user?.role === "cashier";
  const [items, setItems] = useState<Submission[]>([]);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<Submission | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [nonce, reload] = useState(0);
  const [search, setSearch] = useState("");
  const [resourceFilter, setResourceFilter] = useState(ALL_FILTER);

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

  const userRole = useUserRoleFilter(items, {
    userResolver: (item) => item.cashier || String(item.row.created_by_name ?? item.row.created_by_username ?? ""),
    roleResolver: (item) => String(item.row.created_by_role ?? "cashier"),
  });

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((item) => {
      if (!resource && resourceFilter !== ALL_FILTER && item.resource !== resourceFilter) return false;
      if (!q) return true;
      const r = item.row;
      const text = [
        r.date,
        label(item),
        titles[item.resource],
        item.cashier,
        item.subscriber,
        r.charge_kind,
        r.income_type,
        r.category,
        r.payment_method,
        r.approval_status,
        r.review_note,
        r.notes,
      ]
        .map((v) => String(v ?? ""))
        .join(" ")
        .toLowerCase();
      return text.includes(q);
    });
  }, [userRole.filtered, resource, resourceFilter, search]);

  const { sort, onSort, rows: sortedItems } = useSort(filteredItems, {
    date: (item) => item.row.date,
    entry: (item) => label(item),
    amount: (item) => numericAmount(item),
    actor: (item) => (reviewer ? item.cashier : String(item.row.approval_status ?? "pending")),
  });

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
          <h2 className="font-semibold">
            {reviewer ? "Cashier approvals" : "My submissions"} ({sortedItems.length}
            {sortedItems.length !== items.length ? ` of ${items.length}` : ""})
          </h2>
          <p className="text-xs text-muted-foreground">All dates · Only approved entries count toward balances and reports.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => { reload((x) => x + 1); if (resource) onChange?.(); }}>
          Refresh submissions
        </Button>
      </div>

      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-4">
          <UserRoleFilterControls
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search submissions…"
            searchLabel="Search submissions"
            showUserFilter={reviewer}
            userFilter={userRole.userFilter}
            onUserFilterChange={userRole.setUserFilter}
            users={userRole.users}
            userAriaLabel="Filter by user"
            userAllLabel="All users"
            showRoleFilter={reviewer && userRole.roles.length > 0}
            roleFilter={userRole.roleFilter}
            onRoleFilterChange={userRole.setRoleFilter}
            roles={userRole.roles}
            roleAriaLabel="Filter by role"
            roleAllLabel="All roles"
            className="flex-1"
          />
          {!resource && (
            <Select value={resourceFilter} onValueChange={setResourceFilter}>
              <SelectTrigger size="sm" aria-label="Filter by module" className="h-8 min-w-[128px] max-w-full sm:w-40">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_FILTER}>All types</SelectItem>
                <SelectItem value="income">Income</SelectItem>
                <SelectItem value="expenses">Expense</SelectItem>
                <SelectItem value="ledger">Customer ledger</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
      {items.length > 0 && sortedItems.length === 0 && (
        <p className="px-4 text-sm text-muted-foreground">No matching submissions.</p>
      )}
      {sortedItems.length > 0 && (
        <div
          role="region"
          tabIndex={0}
          aria-label={reviewer ? "Cashier approvals table" : "My submissions table"}
          className="max-h-80 overflow-auto"
        >
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                <SortableHead label="Entry" sortKey="entry" sort={sort} onSort={onSort} />
                <SortableHead label="Amount" sortKey="amount" sort={sort} onSort={onSort} align="right" />
                <SortableHead label={reviewer ? "Cashier" : "Status"} sortKey="actor" sort={sort} onSort={onSort} />
                <TableHead scope="col" className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedItems.map((item) => {
                const r = item.row;
                const rejected = r.approval_status === "rejected";
                return (
                  <TableRow key={item.resource + r.id}>
                    <TableCell className="whitespace-nowrap">{formatDate(r.date)}</TableCell>
                    <TableCell>
                      <strong>{label(item)}</strong>
                      <div className="text-xs text-muted-foreground">
                        {titles[item.resource]} · {String(r.charge_kind || r.income_type || r.category || r.payment_method)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{amount(item)}</TableCell>
                    <TableCell>
                      {reviewer ? item.cashier : rejected
                        ? <div className="max-w-60 whitespace-normal break-words text-destructive">Rejected · {String(r.review_note)}</div>
                        : "Pending approval"}
                    </TableCell>
                    <TableCell className="text-right">
                      {reviewer ? (
                        <Button size="sm" onClick={() => { setNote(""); setTarget(item); }}>Review</Button>
                      ) : onEdit && can(item.resource, "edit") ? (
                        <Button size="sm" variant="outline" onClick={() => onEdit(r)}>{rejected ? "Correct" : "Edit"}</Button>
                      ) : (
                        <Link className="underline" to={"/" + item.resource}>Open register</Link>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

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

export function CashierTotals({
  days,
  title = "Cashier day totals",
  ariaLabel = "Cashier day totals",
  entityLabel = "Cashier",
}: {
  days: ExtendedCashierDay[];
  title?: string;
  ariaLabel?: string;
  entityLabel?: string;
}) {
  const [search, setSearch] = useState("");
  const entityLower = entityLabel.toLowerCase();
  const userRole = useUserRoleFilter(days, {
    userResolver: (d) => d.cashier,
    roleResolver: () => "",
  });

  const hasTransfersIn = useMemo(() => days.some((d) => num(d.transfers_in) > 0), [days]);
  const hasHandover = useMemo(
    () => days.some((d) => d.handed_over !== undefined || d.pending_handover !== undefined || d.retained !== undefined),
    [days],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((d) => {
      if (!q) return true;
      return `${d.cashier} ${d.date} ${formatDate(d.date)}`.toLowerCase().includes(q);
    });
  }, [userRole.filtered, search]);

  const { sort, onSort, rows: sorted } = useSort(shown, {
    date: (d) => d.date,
    cashier: (d) => d.cashier,
    opening: (d) => d.opening,
    income: (d) => d.income,
    expenses: (d) => d.expenses,
    net: (d) => d.income - d.expenses,
    transfers_in: (d) => num(d.transfers_in),
    closing: (d) => d.closing,
    handed_over: (d) => num(d.handed_over) + num(d.pending_handover),
    retained: (d) => d.retained,
    variance: (d) => (d.variance !== undefined ? d.variance : (d.closing == null ? null : d.closing - num(d.opening) - d.income + d.expenses)),
  });

  const income = shown.reduce((n, d) => n + d.income, 0);
  const expenses = shown.reduce((n, d) => n + d.expenses, 0);
  const transfersInTotal = shown.reduce((n, d) => n + num(d.transfers_in), 0);
  const handedOverTotal = shown.reduce((n, d) => n + num(d.handed_over), 0);
  const pendingHandoverTotal = shown.reduce((n, d) => n + num(d.pending_handover), 0);
  const retainedTotal = shown.reduce((n, d) => n + num(d.retained), 0);

  return (
    <Card className="gap-3 overflow-hidden py-4" aria-label={ariaLabel}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4">
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">Approved entries in the selected month · Cash and bank combined</p>
        </div>
        <UserRoleFilterControls
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder={`Search ${entityLower} or date…`}
          searchLabel={`Search ${entityLower} day totals`}
          showUserFilter
          userFilter={userRole.userFilter}
          onUserFilterChange={userRole.setUserFilter}
          users={userRole.users}
          userAriaLabel="Filter by user"
          userAllLabel={`All ${entityLower}s`}
          showRoleFilter={false}
        />
      </div>

      {!sorted.length ? (
        <p className="px-4 text-sm text-muted-foreground">No matching {entityLower} activity.</p>
      ) : (
        <div
          role="region"
          tabIndex={0}
          aria-label={`${title} table`}
          className="max-h-80 overflow-auto"
        >
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                <SortableHead label={entityLabel} sortKey="cashier" sort={sort} onSort={onSort} />
                <SortableHead label="Opening" sortKey="opening" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Income" sortKey="income" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Expenses" sortKey="expenses" sort={sort} onSort={onSort} align="right" />
                <SortableHead label="Net" sortKey="net" sort={sort} onSort={onSort} align="right" />
                {hasTransfersIn && <SortableHead label="Transfers in" sortKey="transfers_in" sort={sort} onSort={onSort} align="right" />}
                <SortableHead label="Counted close" sortKey="closing" sort={sort} onSort={onSort} align="right" />
                {hasHandover && (
                  <>
                    <SortableHead label="Handed over" sortKey="handed_over" sort={sort} onSort={onSort} align="right" />
                    <SortableHead label="Retained" sortKey="retained" sort={sort} onSort={onSort} align="right" />
                  </>
                )}
                <SortableHead label="Variance" sortKey="variance" sort={sort} onSort={onSort} align="right" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((d) => (
                <TableRow key={d.date + d.cashier} className="text-right tabular-nums">
                  <TableCell className="text-left">{formatDate(d.date)}</TableCell>
                  <TableCell className="text-left">{d.cashier}</TableCell>
                  <TableCell>{d.opening == null ? "—" : money(d.opening)}</TableCell>
                  <TableCell>{money(d.income)}</TableCell>
                  <TableCell>{money(d.expenses)}</TableCell>
                  <TableCell>{money(d.income - d.expenses)}</TableCell>
                  {hasTransfersIn && <TableCell>{num(d.transfers_in) > 0 ? money(d.transfers_in) : "—"}</TableCell>}
                  <TableCell>{d.closing == null ? (d.opening == null ? "Not started" : "Open") : money(d.closing)}</TableCell>
                  {hasHandover && (
                    <>
                      <TableCell>
                        <span>{d.handed_over == null ? "—" : money(d.handed_over)}</span>
                        {num(d.pending_handover) > 0 ? (
                          <span className="block text-[10px] text-amber-700 dark:text-amber-400">+{money(d.pending_handover)} pending</span>
                        ) : null}
                      </TableCell>
                      <TableCell>{d.retained == null ? "—" : money(d.retained)}</TableCell>
                    </>
                  )}
                  <TableCell>{d.closing == null ? "—" : money(d.variance !== undefined ? d.variance : (d.closing - num(d.opening) - d.income + d.expenses))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow className="text-right tabular-nums">
                <TableCell colSpan={3} className="text-left">Total</TableCell>
                <TableCell>{money(income)}</TableCell>
                <TableCell>{money(expenses)}</TableCell>
                <TableCell>{money(income - expenses)}</TableCell>
                {hasTransfersIn && <TableCell>{money(transfersInTotal)}</TableCell>}
                <TableCell />
                {hasHandover && (
                  <>
                    <TableCell>
                      <span>{money(handedOverTotal)}</span>
                      {pendingHandoverTotal > 0 ? (
                        <span className="block text-[10px] font-normal text-amber-700 dark:text-amber-400">+{money(pendingHandoverTotal)} pending</span>
                      ) : null}
                    </TableCell>
                    <TableCell>{money(retainedTotal)}</TableCell>
                  </>
                )}
                <TableCell />
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      )}
    </Card>
  );
}
