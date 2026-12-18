import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Banknote, Landmark, Pencil, Plus, Tag, Trash2, TrendingDown, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { KpiCard } from "@/components/KpiCard";
import { CashierReviews } from "@/components/CashierReviews";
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

export function Expenses() {
  const { user, can, meta, settings } = useAuth();
  const allowed = can("expenses", "view");
  const canCreate = can("expenses", "create");
  const canEdit = can("expenses", "edit");
  const canVoid = can("expenses", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);

  const [rows, setRows] = useState<Row[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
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
      const list = await api.list("expenses", {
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
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [allowed, from, to, canVoid, showVoided]);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = useMemo(() => {
    const set = new Set<string>(meta?.expense_categories ?? []);
    for (const r of rows) {
      if (r.category) set.add(String(r.category));
    }
    return Array.from(set);
  }, [meta?.expense_categories, rows]);

  const userRole = useUserRoleFilter(rows);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((r) => {
      if (mine && r.created_by !== user?.id) return false;
      if (categoryFilter !== "ALL" && String(r.category ?? "") !== categoryFilter) return false;
      if (methodFilter === "CASH" && r.payment_method !== "Cash") return false;
      if (methodFilter === "BANK" && r.payment_method === "Cash") return false;
      if (!q) return true;
      const role = resolveRowRole(r);
      return [
        r.description, r.category, r.voucher_ref, r.payment_method, r.approved_by,
        r.created_by_name, r.created_by_username, role, role ? roleLabel(role) : "", r.notes,
      ]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [userRole.filtered, mine, user?.id, search, categoryFilter, methodFilter]);

  const stats = useMemo(() => {
    const active = filtered.filter((r) => !r.voided);
    let total = 0;
    let cash = 0;
    let bank = 0;
    const byCategory = new Map<string, number>();

    for (const r of active) {
      const amt = num(r.amount);
      total += amt;
      if (r.payment_method === "Cash") cash += amt;
      else bank += amt;
      const cat = String(r.category || "Uncategorized");
      byCategory.set(cat, (byCategory.get(cat) ?? 0) + amt);
    }

    let topCategory = "—";
    let topCategoryTotal = 0;
    for (const [cat, sum] of byCategory.entries()) {
      if (sum > topCategoryTotal) {
        topCategory = cat;
        topCategoryTotal = sum;
      }
    }

    return { count: active.length, total, cash, bank, topCategory, topCategoryTotal };
  }, [filtered]);

  const { sort, onSort, rows: sortedRows } = useSort(filtered, {
    date: (r) => r.date,
    description: (r) => r.description,
    category: (r) => r.category,
    payment_method: (r) => r.payment_method,
    voucher_ref: (r) => r.voucher_ref,
    approved_by: (r) => {
      const u = resolveRowUser(r);
      const role = resolveRowRole(r);
      return role ? `${u} ${roleLabel(role)}` : u;
    },
    amount: (r) => num(r.amount),
  });

  if (!allowed) return <Forbidden section="expenses" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Expenses"
        description="Track office, network, fuel, utility, and operational expenses across Cash and Account payments."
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
              <Plus /> Add Expense
            </Button>
          ) : null
        }
      />
      <CashierReviews onChange={() => void load()} resource="expenses" revision={rows} onEdit={(row) => { setEditing(row); setFormOpen(true); }} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Total Expenses"
          value={amount(stats.total)}
          icon={TrendingDown}
          tone="negative"
          loading={loading}
          hint={`${stats.count} ${stats.count === 1 ? "entry" : "entries"} in view`}
        />
        <KpiCard
          label="Cash Expenses"
          value={amount(stats.cash)}
          icon={Banknote}
          tone="warning"
          loading={loading}
          hint="Paid from Cash Drawer"
        />
        <KpiCard
          label="Account / Bank Paid"
          value={amount(stats.bank)}
          icon={Landmark}
          tone="info"
          loading={loading}
          hint="Bank Transfer & digital"
        />
        <KpiCard
          label="Top Category"
          value={stats.topCategory}
          icon={Tag}
          tone="default"
          loading={loading}
          hint={stats.topCategoryTotal > 0 ? `${amount(stats.topCategoryTotal)} spent` : "No expense entries yet"}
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
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant={mine ? "secondary" : "outline"} aria-pressed={mine} onClick={() => setMine(!mine)}>My entries</Button>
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <UserRoleFilterControls
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search description, voucher, user, role…"
            searchLabel="Search expenses"
            userFilter={userRole.userFilter}
            onUserFilterChange={userRole.setUserFilter}
            users={userRole.users}
            roleFilter={userRole.roleFilter}
            onRoleFilterChange={userRole.setRoleFilter}
            roles={userRole.roles}
            className="flex-1"
          />

          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger size="sm" aria-label="Filter by category" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-[155px] sm:flex-none">
              <SelectValue placeholder="Category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All categories</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c} value={c}>{c}</SelectItem>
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
        <Loading label="Loading expenses…" />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : sortedRows.length === 0 ? (
        <Card className="shadow-xs">
          <EmptyState
            title="No expenses found"
            description="Record operational costs, cable/router purchases, rent, fuel, or utility bills."
            action={
              canCreate ? (
                <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}>
                  <Plus /> Add Expense
                </Button>
              ) : null
            }
          />
        </Card>
      ) : (
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <div role="region" tabIndex={0} aria-label="Expenses" className="overflow-x-auto">
            <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <SortableHead label="Date" sortKey="date" sort={sort} onSort={onSort} />
                <SortableHead label="Description" sortKey="description" sort={sort} onSort={onSort} />
                <SortableHead label="Category" sortKey="category" sort={sort} onSort={onSort} />
                <SortableHead label="Method" sortKey="payment_method" sort={sort} onSort={onSort} />
                <SortableHead label="Voucher Ref" sortKey="voucher_ref" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                <SortableHead label="Entered By" sortKey="approved_by" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                <SortableHead label="Amount" sortKey="amount" sort={sort} onSort={onSort} align="right" />
                {(canEdit || canVoid) ? <TableHead className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sortedRows.map((row) => (
                <TableRow key={row.id} className={cn(row.voided && "opacity-55")}>
                  <TableCell className="whitespace-nowrap text-sm">{formatDate(row.date)}</TableCell>
                  <TableCell>
                    <div className="max-w-[280px]">
                      <p className="truncate font-medium">{String(row.description ?? "—")}</p>
                      {row.notes ? (
                        <p className="truncate text-xs text-muted-foreground">{String(row.notes)}</p>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {row.category ? (
                      <Badge variant="outline" className="font-normal">
                        {String(row.category)}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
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
                    {row.voided ? <StatusBadge value="voided" className="ml-1.5" /> : null}
                  </TableCell>
                  <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                    {row.voucher_ref ? String(row.voucher_ref) : "—"}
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
                    {amount(row.amount)}
                  </TableCell>
                  {(canEdit || canVoid) ? (
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        {canEditRecord(user, row, canEdit) ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Edit ${String(row.description ?? "expense")}`}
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
                            aria-label={`Void ${String(row.description ?? "expense")}`}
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
                            aria-label={`Delete permanently ${String(row.description ?? "expense")}`}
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
                <TableCell className="hidden text-xs text-muted-foreground md:table-cell" colSpan={2}>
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
        resource="expenses"
        row={editing}
        onSaved={() => {
          toast.success(editing ? "Expense updated" : "Expense recorded");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title="Void expense entry?"
        description={
          voidTarget
            ? `This marks "${String(voidTarget.description ?? "")}" (${amount(voidTarget.amount)}) as voided and excludes it from totals and Daily Closing calculations.`
            : undefined
        }
        confirmLabel="Void Expense"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("expenses", voidTarget.id);
          toast.success("Expense voided");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(next) => { if (!next) setPurgeTarget(null); }}
        title="Permanently delete expense entry?"
        description={
          purgeTarget
            ? `This permanently removes "${String(purgeTarget.description ?? "")}" (${amount(purgeTarget.amount)}) and its journal entries. This cannot be undone; a snapshot is kept in the Audit Trail.`
            : undefined
        }
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("expenses", purgeTarget.id);
          notifyRegisterChanged();
          toast.success("Expense permanently deleted");
          void load();
        }}
      />
    </div>
  );
}
