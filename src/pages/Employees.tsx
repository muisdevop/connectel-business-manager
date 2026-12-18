import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Banknote, CheckSquare, Eye, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw,
  Search, Trash2, TriangleAlert, UserCheck, Users as UsersIcon, UserX, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { KpiCard } from "@/components/KpiCard";
import { PageHeader } from "@/components/PageHeader";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import {
  resolveRowRole, resolveRowUser, UserRoleFilterControls, useUserRoleFilter,
} from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, messageFor, newIdempotencyKey } from "@/lib/api";
import { amount, formatDate, money, num, todayISO } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type { Row } from "@/lib/types";
import { cn } from "@/lib/utils";

export function Employees() {
  const { can, user, settings } = useAuth();
  const allowed = can("employees", "view");
  const canCreate = can("employees", "create");
  const canEdit = can("employees", "edit");
  const canDelete = can("employees", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);
  const canViewCustomers = can("customers", "view");
  const canAssignCustomers = can("customers", "edit") && !user?.assigned_customers_only;

  const [rows, setRows] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [showVoided, setShowVoided] = useState(false);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<"create" | "edit">("create");
  const [editing, setEditing] = useState<Row | null>(null);
  const [assignTarget, setAssignTarget] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Row | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    const seq = ++loadSeqRef.current;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const [empList, custList] = await Promise.all([
        api.list("employees", { include_voided: canDelete && showVoided ? true : undefined }),
        canViewCustomers ? api.list("customers").catch(() => [] as Row[]) : Promise.resolve([] as Row[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setRows(empList);
      setCustomers(custList.filter((c) => !c.voided));
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      const msg = messageFor(err);
      if (isInitial) setError(msg);
      else toast.error(msg);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [allowed, canDelete, showVoided, canViewCustomers]);

  useEffect(() => { void load(); }, [load]);

  const assignedCountByEmp = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of customers) {
      const empId = String(c.assigned_employee_id ?? "");
      if (empId) map.set(empId, (map.get(empId) ?? 0) + 1);
    }
    return map;
  }, [customers]);

  const employeeNameById = useMemo(
    () => new Map(rows.filter((r) => !r.voided).map((r) => [r.id, String(r.name ?? "")])),
    [rows],
  );

  const stats = useMemo(() => {
    const valid = rows.filter((r) => !r.voided);
    const active = valid.filter((r) => r.is_active !== false);
    const inactive = valid.length - active.length;
    const payroll = active.reduce((acc, r) => acc + num(r.monthly_salary), 0);
    return { total: valid.length, active: active.length, inactive, payroll };
  }, [rows]);

  const userRole = useUserRoleFilter(rows);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return userRole.filtered.filter((r) => {
      const isAct = r.is_active !== false;
      if (statusFilter === "active" && !isAct) return false;
      if (statusFilter === "inactive" && isAct) return false;
      if (!q) return true;
      const role = resolveRowRole(r);
      return [
        r.code, r.name, r.role_title, r.phone, r.notes,
        r.created_by_name, r.created_by_username, role, role ? roleLabel(role) : "",
      ]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [userRole.filtered, search, statusFilter]);

  const { sort, onSort, rows: sortedRows } = useSort(filtered, {
    code: (r) => r.code,
    name: (r) => r.name,
    role_title: (r) => r.role_title,
    phone: (r) => r.phone,
    assigned_count: (r) => assignedCountByEmp.get(r.id) ?? 0,
    joining_date: (r) => r.joining_date,
    entered_by: (r) => {
      const u = resolveRowUser(r);
      const role = resolveRowRole(r);
      return role ? `${u} ${roleLabel(role)}` : u;
    },
    monthly_salary: (r) => num(r.monthly_salary),
    is_active: (r) => (r.is_active !== false ? 1 : 0),
  });

  if (!allowed) return <Forbidden section="Employees" />;

  async function toggleActive(row: Row) {
    if (!canEdit) return;
    try {
      const next = row.is_active === false;
      await api.update("employees", row.id, { version: row.version, is_active: next });
      toast.success(`${String(row.name)} marked ${next ? "Active" : "Inactive"}.`);
      void load();
    } catch (err) {
      toast.error(messageFor(err));
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Employees"
        description="Manage ConnecTEL field technicians, linemen, office staff, designations, and agreed monthly salaries."
        badge={`${stats.active} active`}
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}>
              <RefreshCw className={refreshing ? "animate-spin" : undefined} />
            </Button>
            {canCreate ? (
              <Button size="sm" onClick={() => { setEditing(null); setDialogMode("create"); setDialogOpen(true); }}>
                <Plus /> Add employee
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <KpiCard label="Total Staff" value={String(stats.total)} icon={UsersIcon} loading={loading} hint="All staff records" />
        <KpiCard label="Active Staff" value={String(stats.active)} icon={UserCheck} tone="positive" loading={loading} hint="Currently working" />
        <KpiCard label="Inactive Staff" value={String(stats.inactive)} icon={UserX} tone={stats.inactive > 0 ? "warning" : "default"} loading={loading} hint="Paused / former" />
        <KpiCard label="Monthly Payroll Rate" value={money(stats.payroll)} icon={Banknote} tone="info" loading={loading} hint="Active staff agreed sum" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger size="sm" aria-label="Filter by status" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-[150px] sm:flex-none"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="active">Active Only</SelectItem>
              <SelectItem value="inactive">Inactive Only</SelectItem>
            </SelectContent>
          </Select>
          <UserRoleFilterControls
            userFilter={userRole.userFilter}
            onUserFilterChange={userRole.setUserFilter}
            users={userRole.users}
            roleFilter={userRole.roleFilter}
            onRoleFilterChange={userRole.setRoleFilter}
            roles={userRole.roles}
          />
          {canDelete ? (
            <Button
              variant={showVoided ? "secondary" : "outline"}
              size="sm"
              className="h-8"
              onClick={() => setShowVoided((v) => !v)}
              aria-pressed={showVoided}
            >
              <Eye /> {showVoided ? "Hide voided" : "Show voided"}
            </Button>
          ) : null}
        </div>

        <div className="relative w-full sm:max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, ID, role, phone, user…"
            aria-label="Search employees"
            className="h-8 pl-9 text-sm"
          />
        </div>
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        {loading ? (
          <Loading label="Loading employees…" />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : sortedRows.length === 0 ? (
          <EmptyState
            title="No employees found"
            description="Add staff members here so they can be linked to monthly Salary payments."
            action={canCreate ? (
              <Button size="sm" onClick={() => { setEditing(null); setDialogMode("create"); setDialogOpen(true); }}>
                <Plus /> Add employee
              </Button>
            ) : undefined}
          />
        ) : (
          <div role="region" tabIndex={0} aria-label="Employees" className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <SortableHead label="ID" sortKey="code" sort={sort} onSort={onSort} />
                  <SortableHead label="Employee Name" sortKey="name" sort={sort} onSort={onSort} />
                  <SortableHead label="Designation" sortKey="role_title" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortableHead label="Phone" sortKey="phone" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortableHead label="Customers" sortKey="assigned_count" sort={sort} onSort={onSort} />
                  <SortableHead label="Joined" sortKey="joining_date" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                  <SortableHead label="Entered By" sortKey="entered_by" sort={sort} onSort={onSort} className="hidden xl:table-cell" />
                  <SortableHead label="Status" sortKey="is_active" sort={sort} onSort={onSort} />
                  <SortableHead label="Salary (Rs)" sortKey="monthly_salary" sort={sort} onSort={onSort} align="right" />
                  {(canEdit || canDelete || canAssignCustomers) ? <TableHead scope="col" className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedRows.map((row) => {
                  const isAct = row.is_active !== false;
                  const assignedCount = assignedCountByEmp.get(row.id) ?? 0;
                  return (
                    <TableRow key={row.id} className={cn((row.voided || !isAct) && "opacity-65")}>
                      <TableCell className="font-mono text-xs font-medium">{String(row.code || "—")}</TableCell>
                      <TableCell>
                        <p className="font-medium">{String(row.name ?? "—")}</p>
                        {row.notes ? <p className="max-w-[26ch] truncate text-xs text-muted-foreground">{String(row.notes)}</p> : null}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {row.role_title ? <Badge variant="outline" className="font-normal">{String(row.role_title)}</Badge> : <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                        {row.phone ? String(row.phone) : "—"}
                      </TableCell>
                      <TableCell>
                        {canAssignCustomers && !row.voided ? (
                          <Button
                            type="button"
                            size="xs"
                            variant={assignedCount > 0 ? "secondary" : "outline"}
                            className="h-6 gap-1 text-xs"
                            onClick={() => setAssignTarget(row)}
                          >
                            <CheckSquare className="size-3" />
                            {assignedCount} {assignedCount === 1 ? "customer" : "customers"}
                          </Button>
                        ) : (
                          <Badge variant="outline" className="font-normal tabular-nums">{assignedCount}</Badge>
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-sm lg:table-cell">
                        {formatDate(row.joining_date)}
                      </TableCell>
                      <TableCell className="hidden xl:table-cell">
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
                      <TableCell>
                        <StatusBadge value={isAct ? "Active" : "Inactive"} />
                        {row.voided ? <StatusBadge value="voided" className="ml-1.5" /> : null}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {num(row.monthly_salary) > 0 ? amount(row.monthly_salary) : "—"}
                      </TableCell>
                      {(canEdit || canDelete || canAssignCustomers) ? (
                        <TableCell className="text-right">
                          {(!row.voided || canPermanentDelete) ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${String(row.name)}`}>
                                  <MoreHorizontal />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {!row.voided && canAssignCustomers ? (
                                  <DropdownMenuItem onClick={() => setAssignTarget(row)}>
                                    <CheckSquare /> Assign customers ({assignedCount})
                                  </DropdownMenuItem>
                                ) : null}
                                {!row.voided && canEdit && row.monthly_salary !== null ? (
                                  <DropdownMenuItem onClick={() => { setEditing(row); setDialogMode("edit"); setDialogOpen(true); }}>
                                    <Pencil /> Edit employee
                                  </DropdownMenuItem>
                                ) : null}
                                {!row.voided && canEdit && row.monthly_salary !== null ? (
                                  <DropdownMenuItem onClick={() => void toggleActive(row)}>
                                    {isAct ? <UserX /> : <UserCheck />}
                                    {isAct ? "Mark Inactive" : "Mark Active"}
                                  </DropdownMenuItem>
                                ) : null}
                                {!row.voided && canDelete && row.monthly_salary !== null ? (
                                  <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="destructive" onClick={() => setVoidTarget(row)}>
                                      <Trash2 /> Void
                                    </DropdownMenuItem>
                                  </>
                                ) : null}
                                {canPermanentDelete ? (
                                  <>
                                    {!row.voided && !(canDelete && row.monthly_salary !== null) ? <DropdownMenuSeparator /> : null}
                                    <DropdownMenuItem variant="destructive" onClick={() => setPurgeTarget(row)}>
                                      <XCircle /> Delete permanently
                                    </DropdownMenuItem>
                                  </>
                                ) : null}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : null}
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={8} className="font-medium">Showing {sortedRows.length} staff</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {amount(sortedRows.filter((r) => !r.voided).reduce((a, r) => a + num(r.monthly_salary), 0))}
                  </TableCell>
                  {(canEdit || canDelete || canAssignCustomers) ? <TableCell /> : null}
                </TableRow>
              </TableFooter>
            </Table>
          </div>
        )}
      </Card>

      {(canCreate || canEdit) ? (
        <EmployeeDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          mode={dialogMode}
          row={editing}
          onSaved={() => void load()}
        />
      ) : null}

      {canAssignCustomers && assignTarget ? (
        <AssignCustomersDialog
          open={Boolean(assignTarget)}
          onOpenChange={(next) => { if (!next) setAssignTarget(null); }}
          employee={assignTarget}
          customers={customers}
          employeeNameById={employeeNameById}
          onSaved={() => void load()}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title={`Void employee ${String(voidTarget?.name ?? "")}?`}
        description="Voiding hides this staff member from active lists while keeping past salary records intact."
        confirmLabel="Void Employee"
        destructive
        onConfirm={async () => {
          if (!voidTarget) return;
          await api.voidRow("employees", voidTarget.id);
          toast.success("Employee voided.");
          void load();
        }}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(next) => { if (!next) setPurgeTarget(null); }}
        title={`Permanently delete employee ${String(purgeTarget?.name ?? "")}?`}
        description="This permanently removes this staff record. Employees linked to salaries, customers, or a user account cannot be deleted. A snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("employees", purgeTarget.id);
          toast.success("Employee permanently deleted.");
          void load();
        }}
      />
    </div>
  );
}

function EmployeeDialog({
  open, onOpenChange, mode, row, onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  row: Row | null;
  onSaved: () => void;
}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [monthlySalary, setMonthlySalary] = useState("");
  const [joiningDate, setJoiningDate] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);
    if (mode === "edit" && row) {
      setCode(String(row.code ?? ""));
      setName(String(row.name ?? ""));
      setRoleTitle(String(row.role_title ?? ""));
      setPhone(String(row.phone ?? ""));
      setMonthlySalary(num(row.monthly_salary) > 0 ? String(row.monthly_salary) : "");
      setJoiningDate(String(row.joining_date ?? ""));
      setIsActive(row.is_active !== false);
      setNotes(String(row.notes ?? ""));
    } else {
      setCode("");
      setName("");
      setRoleTitle("");
      setPhone("");
      setMonthlySalary("");
      setJoiningDate(todayISO());
      setIsActive(true);
      setNotes("");
    }
  }, [open, mode, row]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError("Employee name is required."); return; }
    setPending(true);
    setError(null);
    const body = {
      code: code.trim(),
      name: name.trim(),
      role_title: roleTitle.trim(),
      phone: phone.trim(),
      monthly_salary: monthlySalary === "" ? 0 : Number(monthlySalary),
      joining_date: joiningDate || null,
      is_active: isActive,
      notes: notes.trim(),
    };
    try {
      if (mode === "create") {
        await api.create("employees", body, keyRef.current);
        toast.success("Employee added.");
      } else if (row) {
        await api.update("employees", row.id, { ...body, version: row.version });
        toast.success("Employee updated.");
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Add Employee" : `Edit ${String(row?.name ?? "Employee")}`}</DialogTitle>
          <DialogDescription>Staff member profile, role, agreed monthly salary, and active status.</DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}

        <form className="grid gap-3.5 sm:grid-cols-2" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="emp-code">Employee ID</Label>
            <Input id="emp-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. E-002" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="emp-name">Full Name<span className="text-destructive">*</span></Label>
            <Input id="emp-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="emp-role">Designation / Role</Label>
            <Input id="emp-role" value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)} placeholder="e.g. Fiber Lineman" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="emp-phone">Phone Number</Label>
            <Input id="emp-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03xx-xxxxxxx" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="emp-salary">Monthly Salary (Rs)</Label>
            <Input id="emp-salary" type="number" min="0" step="0.01" value={monthlySalary} onChange={(e) => setMonthlySalary(e.target.value)} placeholder="0" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="emp-join">Joining Date</Label>
            <Input id="emp-join" type="date" value={joiningDate} onChange={(e) => setJoiningDate(e.target.value)} />
          </div>
          <label className="flex cursor-pointer items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm sm:col-span-2">
            <Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(Boolean(v))} />
            Active Employee (currently employed)
          </label>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="emp-notes">Notes</Label>
            <Textarea id="emp-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {mode === "create" ? "Add Employee" : "Save Changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AssignCustomersDialog({
  open,
  onOpenChange,
  employee,
  customers,
  employeeNameById,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employee: Row;
  customers: Row[];
  employeeNameById: Map<string, string>;
  onSaved: () => void;
}) {
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "assigned" | "unassigned">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setFilterMode("all");
    setError(null);
    setSelected(new Set(customers.filter((c) => c.assigned_employee_id === employee.id).map((c) => c.id)));
  }, [open, employee.id, customers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      const assignedHere = c.assigned_employee_id === employee.id;
      const unassigned = !c.assigned_employee_id;
      if (filterMode === "assigned" && !assignedHere && !selected.has(c.id)) return false;
      if (filterMode === "unassigned" && !unassigned) return false;
      if (!q) return true;
      return [c.code, c.name, c.address, c.package_speed, c.distributor]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [customers, employee.id, filterMode, search, selected]);

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const c of filtered) next.add(c.id);
      return next;
    });
  }

  function clearVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const c of filtered) next.delete(c.id);
      return next;
    });
  }

  async function save() {
    setPending(true);
    setError(null);
    try {
      const res = await api.assignCustomers({
        employee_id: employee.id,
        customer_ids: Array.from(selected),
        replace: true,
      });
      toast.success(`Assigned ${res.customer_ids.length} customers to ${String(employee.name)}.`);
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="flex max-h-[88vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Assign Customers to {String(employee.name)}</DialogTitle>
          <DialogDescription>
            Choose which customers this employee is responsible for. When linked to a user account with “Assigned customers only” enabled, they will only see the selected customers.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer ID, name, address, package…"
              className="pl-9"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <Select value={filterMode} onValueChange={(v) => setFilterMode(v as "all" | "assigned" | "unassigned")}>
              <SelectTrigger size="sm" className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Customers</SelectItem>
                <SelectItem value="assigned">Selected Only</SelectItem>
                <SelectItem value="unassigned">Unassigned Only</SelectItem>
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" size="sm" onClick={selectAllVisible}>Select visible</Button>
            <Button type="button" variant="ghost" size="sm" onClick={clearVisible}>Clear</Button>
          </div>
        </div>

        <div className="min-h-[220px] flex-1 overflow-y-auto rounded-md border">
          {filtered.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No matching customers found.</p>
          ) : (
            <div className="divide-y">
              {filtered.map((c) => {
                const checked = selected.has(c.id);
                const otherEmpId = c.assigned_employee_id && c.assigned_employee_id !== employee.id
                  ? String(c.assigned_employee_id)
                  : "";
                const otherEmpName = otherEmpId ? employeeNameById.get(otherEmpId) : "";
                return (
                  <label
                    key={c.id}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-muted/40",
                      checked && "bg-primary/5",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Checkbox checked={checked} onCheckedChange={() => toggleOne(c.id)} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs text-muted-foreground">{String(c.code || "—")}</span>
                          <span className="truncate font-medium">{String(c.name || "—")}</span>
                          {c.is_active === false ? <StatusBadge value="Inactive" className="text-[10px]" /> : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {String(c.package_speed || "No package")} · Bill {amount(c.agreed_bill_amount)}
                          {c.address ? ` · ${String(c.address)}` : ""}
                        </p>
                      </div>
                    </div>
                    {otherEmpName ? (
                      <Badge variant="outline" className="shrink-0 text-[11px] font-normal text-amber-600 dark:text-amber-400">
                        Currently: {otherEmpName}
                      </Badge>
                    ) : null}
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <DialogFooter className="items-center justify-between gap-2 sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {selected.size} of {customers.length} customers assigned to {String(employee.name)}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={() => void save()} disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Save Assignments ({selected.size})
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
