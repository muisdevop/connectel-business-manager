import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Check, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Shield,
  Trash2, TriangleAlert, UserCheck, Users as UsersIcon, UserX,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError, messageFor } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { MODULE_LABELS, roleLabel, ROLE_DESCRIPTIONS, summarizePermissions, summarizeProtectionFlags } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type { Action, Module, Permissions, PublicUser, Role, Row } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge } from "@/components/StatusBadge";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const USERNAME_RE = /^[a-z][a-z0-9_]{2,31}$/;
const ACTIONS: Action[] = ["view", "create", "edit", "delete"];

function emptyPermissions(): Permissions {
  const out = {} as Permissions;
  for (const m of MODULE_LABELS) out[m.module] = [];
  return out;
}

function clonePermissions(src?: Permissions): Permissions {
  const out = emptyPermissions();
  if (!src) return out;
  for (const m of MODULE_LABELS) {
    out[m.module] = [...(src[m.module] ?? [])];
  }
  return out;
}

export function Users() {
  const { user: current, can, refresh } = useAuth();
  const allowed = can("users", "view");
  const canCreate = can("users", "create");
  const canEdit = can("users", "edit");
  const canDelete = can("users", "delete");
  const canEmployeesView = can("employees", "view");

  const [users, setUsers] = useState<PublicUser[]>([]);
  const [employees, setEmployees] = useState<Row[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [templates, setTemplates] = useState<Record<string, Permissions>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<"create" | "edit">("create");
  const [target, setTarget] = useState<PublicUser | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<PublicUser | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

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
      const [data, emps] = await Promise.all([
        api.listUsers(),
        canEmployeesView ? api.list("employees").catch(() => [] as Row[]) : Promise.resolve([] as Row[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setUsers(data.users);
      setEmployees(emps.filter((e) => !e.voided));
      setRoles(data.roles);
      setTemplates(data.templates ?? {});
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
  }, [allowed, canEmployeesView]);

  useEffect(() => { void load(); }, [load]);

  const employeeNameById = useMemo(
    () => new Map(employees.map((e) => [e.id, String(e.name ?? "")])),
    [employees],
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (statusFilter === "active" && !u.is_active) return false;
      if (statusFilter === "inactive" && u.is_active) return false;
      if (!q) return true;
      const empName = u.employee_id ? (employeeNameById.get(u.employee_id) ?? "") : "";
      return [u.username, u.display_name, u.role, roleLabel(u.role), empName]
        .some((v) => String(v ?? "").toLowerCase().includes(q));
    });
  }, [users, search, roleFilter, statusFilter, employeeNameById]);

  const { sort, onSort, rows: sortedUsers } = useSort(filteredUsers, {
    username: (u) => u.display_name || u.username,
    role: (u) => roleLabel(u.role),
    access: (u) => summarizePermissions(u.permissions, u.edit_own_only),
    status: (u) => (u.is_active ? 1 : 0),
    created_at: (u) => u.created_at,
  });

  if (!allowed) return <Forbidden section="User Management" />;

  function openCreate() {
    setTarget(null);
    setDialogMode("create");
    setDialogOpen(true);
  }
  function openEdit(u: PublicUser) {
    setTarget(u);
    setDialogMode("edit");
    setDialogOpen(true);
  }
  async function confirmDeactivate() {
    if (!deactivateTarget) return;
    await api.deactivateUser(deactivateTarget.id);
    toast.success(`${deactivateTarget.display_name || deactivateTarget.username} deactivated.`);
    setDeactivateTarget(null);
    await load();
  }
  async function reactivate(u: PublicUser) {
    try {
      await api.updateUser(u.id, { version: u.version, is_active: true });
      toast.success(`${u.display_name || u.username} reactivated.`);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.code === "write_conflict") { toast.error(messageFor(err)); await load(); }
      else toast.error(messageFor(err));
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Users & Permissions (RBAC)"
        description="Assign per-user module & action permissions (View, Create, Edit, Delete) or load from presets. Changes enforce directly on API and UI."
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}><RefreshCw className={refreshing ? "animate-spin" : undefined} /></Button>
            {canCreate ? <Button onClick={openCreate}><Plus /> Add user</Button> : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-52 sm:max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search username, name, role, employee…"
            aria-label="Search users"
            className="h-8 w-full pl-8 text-sm"
          />
        </div>
        <Select value={roleFilter} onValueChange={setRoleFilter}>
          <SelectTrigger size="sm" aria-label="Filter by role" className="h-8 min-w-[130px] max-w-full flex-1 sm:w-44 sm:flex-none">
            <SelectValue placeholder="All roles" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All roles</SelectItem>
            {roles.map((r) => (
              <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger size="sm" aria-label="Filter by status" className="h-8 min-w-[120px] max-w-full flex-1 sm:w-36 sm:flex-none">
            <SelectValue placeholder="All statuses" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-xs">
        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : sortedUsers.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {users.length === 0 ? "No users yet." : "No matching users."}
          </p>
        ) : (
          <div role="region" tabIndex={0} aria-label="Users table" className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow className="hover:bg-transparent">
                  <SortableHead label="User" sortKey="username" sort={sort} onSort={onSort} />
                  <SortableHead label="Preset / Label" sortKey="role" sort={sort} onSort={onSort} />
                  <SortableHead label="Effective Permissions" sortKey="access" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortableHead label="Status" sortKey="status" sort={sort} onSort={onSort} />
                  <SortableHead label="Created" sortKey="created_at" sort={sort} onSort={onSort} className="hidden lg:table-cell" />
                  {canEdit || canDelete ? <TableHead scope="col" className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedUsers.map((u) => {
                  const self = u.id === current?.id;
                  const empName = u.employee_id ? employeeNameById.get(u.employee_id) : "";
                  const protectionTags = summarizeProtectionFlags(u);
                  return (
                    <TableRow key={u.id} className={cn(!u.is_active && "opacity-60")}>
                      <TableCell>
                        <span className="block font-medium">{u.display_name || u.username}{self ? <span className="ml-1.5 text-xs text-muted-foreground">(you)</span> : null}</span>
                        <span className="block text-xs text-muted-foreground">@{u.username}</span>
                      </TableCell>
                      <TableCell>
                        <RoleBadge role={u.role} label={roleLabel(u.role)} />
                        {empName ? (
                          <div className="mt-1">
                            <Badge variant="outline" className="gap-1 text-[11px] font-normal">
                              <UsersIcon className="size-3 text-muted-foreground" />
                              {empName}
                            </Badge>
                          </div>
                        ) : u.assigned_customers_only ? (
                          <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">No employee linked (0 visible)</p>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                        <span className="block">{summarizePermissions(u.permissions, u.edit_own_only)}</span>
                        {protectionTags.length > 0 ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {protectionTags.map((tag) => (
                              <Badge key={tag} variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">{tag}</Badge>
                            ))}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={cn("font-medium", u.is_active
                          ? "border-emerald-500/20 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                          : "border-border bg-secondary text-secondary-foreground")}>
                          {u.is_active ? "Active" : "Inactive"}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell">{formatDate(u.created_at)}</TableCell>
                      {canEdit || canDelete ? (
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.username}`}><MoreHorizontal /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {canEdit ? <DropdownMenuItem onClick={() => openEdit(u)}><Pencil /> Edit user &amp; permissions</DropdownMenuItem> : null}
                              {canDelete && u.is_active && !self ? (
                                <DropdownMenuItem variant="destructive" onClick={() => setDeactivateTarget(u)}><UserX /> Deactivate</DropdownMenuItem>
                              ) : null}
                              {canEdit && !u.is_active && roles.includes(u.role) ? (
                                <DropdownMenuItem onClick={() => void reactivate(u)}><UserCheck /> Reactivate</DropdownMenuItem>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {roles.map((r) => (
          <div key={r} className="rounded-lg border bg-card p-3">
            <div className="flex items-center gap-2">
              <Shield className="size-4 text-muted-foreground" />
              <span className="text-sm font-medium">{roleLabel(r)}</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{ROLE_DESCRIPTIONS[r as Role]}</p>
          </div>
        ))}
      </div>

      {canCreate || canEdit ? (
        <UserDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          mode={dialogMode}
          target={target}
          roles={roles}
          templates={templates}
          employees={employees}
          currentUserId={current?.id ?? ""}
          onSaved={async () => {
            await load();
            await refresh();
          }}
          onStale={() => void load()}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        onOpenChange={(open) => { if (!open) setDeactivateTarget(null); }}
        title={`Deactivate ${deactivateTarget?.display_name || deactivateTarget?.username}?`}
        description="They will no longer be able to sign in. Their past entries and audit references are kept. You can reactivate them later."
        confirmLabel="Deactivate"
        destructive
        onConfirm={confirmDeactivate}
      />

      {canDelete ? (
        <Card className="border-destructive/30">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2 text-base text-destructive">
                  <TriangleAlert className="size-4" />
                  Clean / Fresh Database
                  <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-xs font-normal text-amber-700 dark:text-amber-400">
                    Temp feature
                  </Badge>
                </CardTitle>
                <CardDescription>
                  Permanently clears all customers, ledger entries, income, and demo/test records so you can start with a fresh database. User accounts are kept.
                </CardDescription>
              </div>
              <Button variant="destructive" onClick={() => setClearOpen(true)}>
                <Trash2 /> Clear All Data
              </Button>
            </div>
          </CardHeader>
        </Card>
      ) : null}

      {canDelete ? (
        <ClearDatabaseDialog open={clearOpen} onOpenChange={setClearOpen} />
      ) : null}
    </div>
  );
}

function ClearDatabaseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [phrase, setPhrase] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPhrase("");
    setError(null);
  }, [open]);

  async function handleConfirm(e: FormEvent) {
    e.preventDefault();
    if (phrase.trim() !== "CLEAR") {
      setError('Type "CLEAR" in all caps to confirm.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await api.clearAllData();
      const totalRemoved = Object.values(res.cleared ?? {}).reduce((a, n) => a + n, 0);
      toast.success(`Database cleared (${totalRemoved} records removed). User accounts preserved.`);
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
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <TriangleAlert className="size-5" /> Clear Everything (Fresh Database)
          </DialogTitle>
          <DialogDescription>
            This permanently deletes every customer, ledger entry, income record, and register row. User accounts and passwords stay intact.
          </DialogDescription>
        </DialogHeader>

        {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}

        <form className="space-y-4" onSubmit={(e) => void handleConfirm(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="clear-phrase">Type <span className="font-mono font-semibold">CLEAR</span> to confirm</Label>
            <Input
              id="clear-phrase" value={phrase} autoComplete="off" placeholder="CLEAR"
              onChange={(e) => setPhrase(e.target.value)} disabled={pending}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={pending || phrase.trim() !== "CLEAR"}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Permanently Clear Data
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UserDialog({
  open, onOpenChange, mode, target, roles, templates, employees, currentUserId, onSaved, onStale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  target: PublicUser | null;
  roles: string[];
  templates: Record<string, Permissions>;
  employees: Row[];
  currentUserId: string;
  onSaved: () => void;
  onStale: () => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<string>("cashier");
  const [perms, setPerms] = useState<Permissions>(emptyPermissions);
  const [employeeId, setEmployeeId] = useState<string>("__none__");
  const [assignedCustomersOnly, setAssignedCustomersOnly] = useState(false);
  const [limitedVisibility, setLimitedVisibility] = useState(false);
  const [maskPhone, setMaskPhone] = useState(false);
  const [editOwnOnly, setEditOwnOnly] = useState(false);
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const self = mode === "edit" && target?.id === currentUserId;
  const activeEmployees = employees.filter((e) => e.is_active !== false || e.id === employeeId);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setBanner(null);
    setPassword("");
    if (mode === "edit" && target) {
      setUsername(target.username);
      setDisplayName(target.display_name ?? "");
      setRole(target.role);
      setPerms(clonePermissions(target.permissions));
      setEmployeeId(target.employee_id || "__none__");
      setAssignedCustomersOnly(Boolean(target.assigned_customers_only));
      setLimitedVisibility(Boolean(target.limited_visibility));
      setMaskPhone(Boolean(target.mask_phone));
      setEditOwnOnly(Boolean(target.edit_own_only));
    } else {
      const def = roles.includes("cashier") ? "cashier" : roles[0] ?? "cashier";
      setUsername("");
      setDisplayName("");
      setRole(def);
      setPerms(clonePermissions(templates[def]));
      setEmployeeId("__none__");
      setAssignedCustomersOnly(false);
      setLimitedVisibility(false);
      setMaskPhone(false);
      setEditOwnOnly(def === "cashier");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, target?.id]);

  function applyPreset(nextRole: string) {
    setRole(nextRole);
    setErrors((p) => ({ ...p, role: "" }));
    if (templates[nextRole]) {
      setPerms(clonePermissions(templates[nextRole]));
      setEditOwnOnly(nextRole === "cashier");
      setAssignedCustomersOnly(false);
      setLimitedVisibility(false);
      setMaskPhone(false);
    }
  }

  function togglePerm(mod: Module, action: Action) {
    if (self && mod === "users" && (action === "view" || action === "edit")) return;
    setPerms((prev) => {
      const curr = new Set(prev[mod] ?? []);
      if (curr.has(action)) {
        curr.delete(action);
        // Removing view removes dependent write actions for clarity
        if (action === "view") {
          curr.delete("create");
          curr.delete("edit");
          curr.delete("delete");
        }
      } else {
        curr.add(action);
        if (action !== "view") curr.add("view");
      }
      return { ...prev, [mod]: ACTIONS.filter((a) => curr.has(a)) };
    });
  }

  function setModuleLevel(mod: Module, level: "none" | "view" | "edit" | "all") {
    if (self && mod === "users" && (level === "none" || level === "view")) return;
    const nextActs: Action[] =
      level === "none" ? [] : level === "view" ? ["view"] : level === "edit" ? ["view", "create", "edit"] : [...ACTIONS];
    setPerms((prev) => ({ ...prev, [mod]: nextActs }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (mode === "create") {
      const name = username.trim().toLowerCase();
      if (!USERNAME_RE.test(name)) next.username = "3–32 chars: lowercase letters, digits, underscore; start with a letter.";
      if (password.length < 12) next.password = "At least 12 characters.";
      if (!roles.includes(role)) next.role = "Choose a preset or custom.";
    } else {
      if (password && password.length < 12) {
        next.password = "At least 12 characters (or leave blank to keep current).";
      }
      if (!self && !roles.includes(role)) {
        next.role = "Select Admin, Cashier, or Custom before saving.";
      }
    }
    if ([...displayName.trim()].length > 120) next.display_name = "Keep it under 120 characters.";
    if (Object.keys(next).length) { setErrors(next); return; }

    setPending(true);
    setBanner(null);
    try {
      if (mode === "create") {
        await api.createUser({
          username: username.trim().toLowerCase(),
          password,
          role,
          display_name: displayName.trim() || undefined,
          permissions: perms,
          edit_own_only: editOwnOnly,
          employee_id: employeeId === "__none__" ? null : employeeId,
          assigned_customers_only: assignedCustomersOnly,
          limited_visibility: limitedVisibility,
          mask_phone: maskPhone,
        });
        toast.success("User created with configured permissions & data protection.");
      } else if (target) {
        const body: {
          version: number;
          role?: string;
          display_name?: string;
          password?: string;
          permissions?: Permissions;
          edit_own_only?: boolean;
          employee_id?: string | null;
          assigned_customers_only?: boolean;
          limited_visibility?: boolean;
          mask_phone?: boolean;
        } = {
          version: target.version,
          display_name: displayName.trim(),
          permissions: perms,
          edit_own_only: editOwnOnly,
          employee_id: employeeId === "__none__" ? null : employeeId,
          assigned_customers_only: assignedCustomersOnly,
          limited_visibility: limitedVisibility,
          mask_phone: maskPhone,
        };
        if (!self) body.role = role;
        if (password) body.password = password;
        await api.updateUser(target.id, body);
        toast.success("User, permissions & protection rules updated.");
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.field) setErrors((p) => ({ ...p, [err.field!]: messageFor(err) }));
      if (err instanceof ApiError && err.code === "write_conflict") {
        toast.error(messageFor(err));
        onStale();
        onOpenChange(false);
        return;
      }
      if (err instanceof ApiError && err.code === "username_taken") setErrors((p) => ({ ...p, username: messageFor(err) }));
      setBanner(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Add user & configure permissions" : `Edit ${target?.username ?? "user"}`}</DialogTitle>
          <DialogDescription>
            Select a role to set financial visibility and load its defaults. Adjusting individual permissions keeps that role.
          </DialogDescription>
        </DialogHeader>

        {banner ? <Alert variant="destructive"><AlertDescription>{banner}</AlertDescription></Alert> : null}
        {mode === "edit" && target && !self && !roles.includes(target.role) ? (
          <Alert className="border-amber-500/45 bg-amber-500/12 text-amber-950 dark:text-amber-200">
            <TriangleAlert className="size-4" />
            <AlertDescription className="text-xs">
              This account currently uses a retired role ({roleLabel(target.role)}). Choose <strong>Admin / Owner</strong>, <strong>Cashier / Entry</strong>, or <strong>Custom Permissions</strong> below and save before reactivating.
            </AlertDescription>
          </Alert>
        ) : null}

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="grid gap-4 sm:grid-cols-2">
            {mode === "create" ? (
              <div className="space-y-1.5">
                <Label htmlFor="u-username">Username<span className="text-destructive">*</span></Label>
                <Input id="u-username" value={username} autoComplete="off" aria-invalid={Boolean(errors.username)}
                  onChange={(e) => { setUsername(e.target.value); setErrors((p) => ({ ...p, username: "" })); }} />
                {errors.username ? <p className="text-xs text-destructive">{errors.username}</p> : <p className="text-xs text-muted-foreground">Lowercase letters, digits, underscore.</p>}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="u-display">Display name</Label>
              <Input id="u-display" value={displayName} aria-invalid={Boolean(errors.display_name)}
                onChange={(e) => { setDisplayName(e.target.value); setErrors((p) => ({ ...p, display_name: "" })); }} />
              {errors.display_name ? <p className="text-xs text-destructive">{errors.display_name}</p> : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="u-role">Financial role and permission preset</Label>
              <Select value={roles.includes(role) ? role : ""} onValueChange={applyPreset} disabled={self}>
                <SelectTrigger id="u-role" className="w-full" aria-invalid={Boolean(errors.role)}>
                  <SelectValue placeholder={role ? `Reassign from ${roleLabel(role)}…` : "Select role…"} />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((r) => <SelectItem key={r} value={r}>{roleLabel(r)}</SelectItem>)}
                </SelectContent>
              </Select>
              {errors.role ? <p className="text-xs text-destructive">{errors.role}</p> : self ? <p className="text-xs text-muted-foreground">Cannot change your own role.</p> : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="u-password">{mode === "create" ? <>Password<span className="text-destructive">*</span></> : "Reset password"}</Label>
              <Input id="u-password" type="password" value={password} autoComplete="new-password" aria-invalid={Boolean(errors.password)}
                placeholder={mode === "edit" ? "Leave blank to keep current" : "At least 12 characters"}
                onChange={(e) => { setPassword(e.target.value); setErrors((p) => ({ ...p, password: "" })); }} />
              {errors.password ? <p className="text-xs text-destructive">{errors.password}</p> : null}
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="u-employee">Linked Employee (Optional Customer Scope)</Label>
              <Select value={employeeId} onValueChange={(v) => { setEmployeeId(v); setErrors((p) => ({ ...p, employee_id: "" })); }}>
                <SelectTrigger id="u-employee" className="w-full" aria-invalid={Boolean(errors.employee_id)}>
                  <SelectValue placeholder="None (company-wide staff)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None (unlinked account)</SelectItem>
                  {activeEmployees.map((emp) => (
                    <SelectItem key={emp.id} value={emp.id}>
                      {String(emp.name)}{emp.role_title ? ` — ${String(emp.role_title)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.employee_id ? <p className="text-xs text-destructive">{errors.employee_id}</p> : (
                <p className="text-xs text-muted-foreground">
                  Links this login to customers assigned to that employee in Employees / Customers.
                </p>
              )}
            </div>
          </div>

          <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                <Shield className="size-3.5 text-primary" /> Data Protection &amp; Collection Scope (Server-Enforced)
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className={cn("flex cursor-pointer items-start gap-2.5 rounded-md border bg-background/70 px-3 py-2 text-sm", self && "opacity-60")}>
                <Checkbox
                  checked={assignedCustomersOnly}
                  disabled={self}
                  onCheckedChange={(v) => setAssignedCustomersOnly(Boolean(v))}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium">Assigned customers only</p>
                  <p className="text-xs text-muted-foreground">Limits customers and the ledger to the linked employee. Financial reports also respect the role hierarchy.</p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border bg-background/70 px-3 py-2 text-sm">
                <Checkbox
                  checked={limitedVisibility}
                  onCheckedChange={(v) => setLimitedVisibility(Boolean(v))}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium">Limited data visibility</p>
                  <p className="text-xs text-muted-foreground">Hides router/OLT/ports, distributor tags, install dates, wire/router costs &amp; notes.</p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border bg-background/70 px-3 py-2 text-sm">
                <Checkbox
                  checked={maskPhone}
                  onCheckedChange={(v) => setMaskPhone(Boolean(v))}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium">Mask phone numbers</p>
                  <p className="text-xs text-muted-foreground">Masks customer phone numbers to last 4 digits (e.g. ********0001).</p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border bg-background/70 px-3 py-2 text-sm">
                <Checkbox
                  checked={editOwnOnly}
                  onCheckedChange={(v) => setEditOwnOnly(Boolean(v))}
                  className="mt-0.5"
                />
                <div>
                  <p className="font-medium">Edit own entries only</p>
                  <p className="text-xs text-muted-foreground">Prevents editing records entered by other staff.</p>
                </div>
              </label>
            </div>

            {assignedCustomersOnly && employeeId === "__none__" ? (
              <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                Note: &ldquo;Assigned customers only&rdquo; is enabled without a Linked Employee — this account will fail closed (0 customers visible) until linked.
              </p>
            ) : null}
          </div>

          <div className="space-y-2 rounded-lg border">
            <div className="flex items-center justify-between border-b bg-muted/35 px-3 py-2">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Module Permissions Matrix</span>
              <span className="text-xs text-muted-foreground">{summarizePermissions(perms, editOwnOnly)}</span>
            </div>
            <div className="max-h-72 overflow-y-auto">
              <Table>
                <TableHeader className="bg-muted/25">
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Module</TableHead>
                    <TableHead className="text-center">View</TableHead>
                    <TableHead className="text-center">Create</TableHead>
                    <TableHead className="text-center">Edit</TableHead>
                    <TableHead className="text-center">Delete / Void</TableHead>
                    <TableHead className="text-right">Quick</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {MODULE_LABELS.map(({ module: mod, label }) => {
                    const acts = perms[mod] ?? [];
                    const lockSelfUsers = self && mod === "users";
                    return (
                      <TableRow key={mod}>
                        <TableCell className="py-1.5 text-sm font-medium">{label}</TableCell>
                        {ACTIONS.map((action) => {
                          const disabled = lockSelfUsers && (action === "view" || action === "edit");
                          return (
                            <TableCell key={action} className="py-1.5 text-center">
                              <Checkbox
                                checked={acts.includes(action)}
                                disabled={disabled}
                                aria-label={`${label} ${action}`}
                                onCheckedChange={() => togglePerm(mod, action)}
                              />
                            </TableCell>
                          );
                        })}
                        <TableCell className="py-1.5 text-right">
                          <div className="inline-flex gap-1">
                            <Button type="button" variant="ghost" size="xs" disabled={lockSelfUsers} onClick={() => setModuleLevel(mod, "none")}>None</Button>
                            <Button type="button" variant="ghost" size="xs" disabled={lockSelfUsers} onClick={() => setModuleLevel(mod, "edit")}>Edit</Button>
                            <Button type="button" variant="ghost" size="xs" onClick={() => setModuleLevel(mod, "all")}>
                              {acts.length === 4 ? <Check className="size-3 text-primary" /> : "All"}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {mode === "create" ? "Create user" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
