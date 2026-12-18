import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banknote, HandCoins, Landmark, Pencil, Plus, Trash2, Users, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import {
  resolveRowRole, resolveRowUser, UserRoleFilterControls, useUserRoleFilter,
} from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { amount, formatDate, num } from "@/lib/format";
import { canEditRecord, roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import { cn } from "@/lib/utils";
import type { Row } from "@/lib/types";

export function Salaries() {
  const { user, can, meta, settings } = useAuth();
  const allowed = can("salaries", "view");
  const canCreate = can("salaries", "create");
  const canEdit = can("salaries", "edit");
  const canVoid = can("salaries", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);

  const [rows, setRows] = useState<Row[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("ALL");
  const [methodFilter, setMethodFilter] = useState("ALL");
  const [showVoided, setShowVoided] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Row | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    const seq = ++loadSeqRef.current;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    }
    try {
      const list = await api.list("salaries", {
        from: from || undefined,
        to: to || undefined,
        include_voided: canVoid && showVoided,
      });
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setRows(list);
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const msg = messageFor(err);
      if (isInitial) setError(msg);
      else toast.error(msg);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [allowed, from, to, canVoid, showVoided]);

  useEffect(() => {
    void load();
  }, [load]);

  const kinds = useMemo(() => {
    const set = new Set<string>(meta?.salary_kinds ?? ["Monthly Salary", "Advance"]);
    for (const r of rows) {
      if (r.kind) set.add(String(r.kind));
    }
    return Array.from(set);
  }, [meta?.salary_kinds, rows]);

  const userRole = useUserRoleFilter(rows);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((r) => {
      if (kindFilter !== "ALL" && String(r.kind ?? "") !== kindFilter) return false;
      if (methodFilter === "CASH" && r.payment_method !== "Cash") return false;
      if (methodFilter === "BANK" && r.payment_method === "Cash") return false;
      if (!q) return true;
      const role = resolveRowRole(r);
      return [
        r.employee_name, r.kind, r.period, r.payment_method, r.paid_by,
        r.created_by_name, r.created_by_username, role, role ? roleLabel(role) : "", r.notes,
      ]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [userRole.filtered, search, kindFilter, methodFilter]);

  const stats = useMemo(() => {
    const active = filtered.filter((r) => !r.voided);
    let total = 0;
    let monthly = 0;
    let advance = 0;
    let cash = 0;
    let bank = 0;

    for (const r of active) {
      const amt = num(r.amount_paid);
      total += amt;
      if (r.kind === "Advance") advance += amt;
      else monthly += amt;
      if (r.payment_method === "Cash") cash += amt;
      else bank += amt;
    }

    return { count: active.length, total, monthly, advance, cash, bank };
  }, [filtered]);

  const { sort, onSort, rows: sortedRows } = useSort(filtered, {
    payment_date: (r) => r.payment_date,
    employee_name: (r) => r.employee_name,
    kind: (r) => r.kind,
    period: (r) => r.period,
    payment_method: (r) => r.payment_method,
    paid_by: (r) => {
      const u = resolveRowUser(r);
      const role = resolveRowRole(r);
      return role ? `${u} ${roleLabel(role)}` : u;
    },
    amount_paid: (r) => num(r.amount_paid),
  });

  if (!allowed) return <Forbidden section="salaries" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Salaries"
        description="Record staff monthly salaries and salary advances via Cash or Bank / Account transfer."
        badge={`${stats.count} active`}
        actions={
          canCreate ? (
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus /> Add Salary Payment
            </Button>
          ) : null
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Total Paid"
          value={amount(stats.total)}
          icon={Banknote}
          tone="negative"
          loading={loading}
          hint={`${stats.count} salary ${stats.count === 1 ? "payment" : "payments"}`}
        />
        <KpiCard
          label="Monthly Salaries"
          value={amount(stats.monthly)}
          icon={Users}
          tone="info"
          loading={loading}
          hint="Regular monthly payroll"
        />
        <KpiCard
          label="Salary Advances"
          value={amount(stats.advance)}
          icon={HandCoins}
          tone="warning"
          loading={loading}
          hint="Mid-month advances"
        />
        <KpiCard
          label="Cash Disbursed"
          value={amount(stats.cash)}
          icon={Landmark}
          tone="default"
          loading={loading}
          hint={`Account / Bank: ${amount(stats.bank)}`}
        />
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DateRangeFilter
            from={from}
            to={to}
            onChange={(nextFrom, nextTo) => {
              setFrom(nextFrom);
              setTo(nextTo);
            }}
          />
          {canVoid ? (
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs text-muted-foreground select-none hover:bg-muted/40">
              <input
                type="checkbox"
                className="accent-primary"
                checked={showVoided}
                onChange={(e) => setShowVoided(e.target.checked)}
              />
              Show voided
            </label>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <UserRoleFilterControls
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search staff name, period, user, role…"
            searchLabel="Search salary payments"
            userFilter={userRole.userFilter}
            onUserFilterChange={userRole.setUserFilter}
            users={userRole.users}
            roleFilter={userRole.roleFilter}
            onRoleFilterChange={userRole.setRoleFilter}
            roles={userRole.roles}
            className="flex-1"
          />

          <Select value={kindFilter} onValueChange={setKindFilter}>
            <SelectTrigger size="sm" aria-label="Filter by salary kind" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-[155px] sm:flex-none">
              <SelectValue placeholder="Kind" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All types</SelectItem>
              {kinds.map((k) => (
                <SelectItem key={k} value={k}>{k}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={methodFilter} onValueChange={setMethodFilter}>
            <SelectTrigger size="sm" aria-label="Filter by payment method" className="h-8 min-w-[125px] max-w-full flex-1 sm:w-[140px] sm:flex-none">
              <SelectValue placeholder="Method" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All methods</SelectItem>
              <SelectItem value="CASH">Cash only</SelectItem>
              <SelectItem value="BANK">Account / Bank</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {loading ? (
        <Loading label="Loading salaries…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : sortedRows.length === 0 ? (
        <Card className="shadow-xs">
          <EmptyState
            title="No salary payments found"
            description="Record monthly staff salaries or advance payments. Payments immediately reflect in Day Closing Cash/Bank Paid."
            action={
              canCreate ? (
                <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}>
                  <Plus /> Add Salary Payment
                </Button>
              ) : null
            }
          />
        </Card>
      ) : (
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <div role="region" tabIndex={0} aria-label="Salary payments" className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <SortableHead label="Payment Date" sortKey="payment_date" sort={sort} onSort={onSort} />
                  <SortableHead label="Staff / Employee" sortKey="employee_name" sort={sort} onSort={onSort} />
                  <SortableHead label="Kind" sortKey="kind" sort={sort} onSort={onSort} />
                  <SortableHead label="Period" sortKey="period" sort={sort} onSort={onSort} />
                  <SortableHead label="Method" sortKey="payment_method" sort={sort} onSort={onSort} />
                  <SortableHead label="Entered / Paid By" sortKey="paid_by" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                  <SortableHead label="Amount Paid" sortKey="amount_paid" sort={sort} onSort={onSort} align="right" />
                  {(canEdit || canVoid) ? <TableHead scope="col" className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
                </TableRow>
              </TableHeader>
            <TableBody>
              {sortedRows.map((row) => (
                <TableRow key={row.id} className={cn(row.voided && "opacity-55")}>
                  <TableCell className="whitespace-nowrap text-sm">{formatDate(row.payment_date)}</TableCell>
                  <TableCell>
                    <div className="max-w-[240px]">
                      <p className="truncate font-medium">{String(row.employee_name ?? "—")}</p>
                      {row.notes ? (
                        <p className="truncate text-xs text-muted-foreground">{String(row.notes)}</p>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge value={String(row.kind ?? "Monthly Salary")} />
                    {row.voided ? <StatusBadge value="voided" className="ml-1.5" /> : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                    {row.period ? formatDate(row.period) : "—"}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={cn(
                        "font-medium",
                        row.payment_method === "Cash"
                          ? "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-400",
                      )}
                    >
                      {String(row.payment_method ?? "Cash")}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {(() => {
                      const enteredBy = resolveRowUser(row);
                      const enteredRole = resolveRowRole(row);
                      return (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs text-muted-foreground">{enteredBy || "—"}</span>
                          {enteredRole ? <RoleBadge role={enteredRole} label={roleLabel(enteredRole)} /> : null}
                        </div>
                      );
                    })()}
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {amount(row.amount_paid)}
                  </TableCell>
                  {(canEdit || canVoid) ? (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        {canEditRecord(user, row, canEdit) ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Edit ${String(row.employee_name ?? "salary")}`}
                            onClick={() => {
                              setEditing(row);
                              setFormOpen(true);
                            }}
                          >
                            <Pencil />
                          </Button>
                        ) : null}
                        {canVoid && !row.voided ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Void ${String(row.employee_name ?? "salary")}`}
                            className="text-destructive hover:text-destructive"
                            onClick={() => setVoidTarget(row)}
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                        {canPermanentDelete ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Delete permanently ${String(row.employee_name ?? "salary")}`}
                            title="Delete permanently"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setPurgeTarget(row)}
                          >
                            <XCircle />
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell colSpan={4} className="font-medium">
                  Active Total ({stats.count})
                </TableCell>
                <TableCell className="text-xs text-muted-foreground" colSpan={2}>
                  Cash: {amount(stats.cash)} · Account: {amount(stats.bank)}
                </TableCell>
                <TableCell className="text-right font-semibold tabular-nums">
                  {amount(stats.total)}
                </TableCell>
                {(canEdit || canVoid) ? <TableCell /> : null}
              </TableRow>
            </TableFooter>
          </Table>
          </div>
        </Card>
      )}

      <ResourceFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        mode={editing ? "edit" : "create"}
        resource="salaries"
        row={editing}
        onSaved={() => {
          toast.success(editing ? "Salary payment updated" : "Salary payment recorded");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title="Void salary payment?"
        description={
          voidTarget
            ? `This marks ${String(voidTarget.employee_name ?? "")}'s ${amount(voidTarget.amount_paid)} payment as voided and excludes it from totals.`
            : undefined
        }
        confirmLabel="Void Payment"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("salaries", voidTarget.id);
          toast.success("Salary payment voided");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(next) => { if (!next) setPurgeTarget(null); }}
        title="Permanently delete salary payment?"
        description={
          purgeTarget
            ? `This permanently removes ${String(purgeTarget.employee_name ?? "")}'s ${amount(purgeTarget.amount_paid)} payment and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail.`
            : undefined
        }
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("salaries", purgeTarget.id);
          notifyRegisterChanged();
          toast.success("Salary payment permanently deleted");
          void load();
        }}
      />
    </div>
  );
}
