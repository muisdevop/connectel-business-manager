import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight, CalendarClock, CheckCircle2, Contact, Eye, Loader2, MoreHorizontal,
  Network, Pencil, Plus, RefreshCw, Router, Search, Settings2, Tag, Trash2,
  TriangleAlert, UserCheck, Users as UsersIcon, UserX, Wallet, XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError, messageFor, newIdempotencyKey } from "@/lib/api";
import {
  CNIC_ERROR_MESSAGE, isMaskedCnic, isValidPakCnic, saveCustomerCnicImages,
  type CnicImagesPayload,
} from "@/lib/cnic";
import { formatDate, money, num, todayISO } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { Link, useRouteSearch } from "@/lib/router";
import { CUSTOMERS_PAGE_SIZE_KEY, usePageSize, usePagination } from "@/lib/pagination";
import { useSort } from "@/lib/sort";
import type { OutstandingRow, Row } from "@/lib/types";
import { CnicAttachmentBadges, CnicFields } from "@/components/CnicFields";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { QuickPaymentDialog } from "@/components/LedgerDialogs";
import { CustomizeCustomerOptionsDialog } from "@/components/PortCustomizeDialog";
import { deriveRechargeTiming, RechargeBadge, RechargeDialog } from "@/components/RechargeDialogs";
import { SortableHead } from "@/components/SortableHead";
import { StatusBadge } from "@/components/StatusBadge";
import { TablePagination } from "@/components/TablePagination";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const CUSTOM = "__custom__";

export function Customers() {
  const { user, can, meta, settings } = useAuth();
  const canView = can("customers", "view");
  const canCreate = can("customers", "create");
  const canEdit = can("customers", "edit");
  const canDelete = can("customers", "delete");
  const canPermanentDelete = Boolean(user?.role === "admin" && settings.allow_permanent_delete);
  const canLedgerCreate = can("ledger", "create");
  const canEmployeesView = can("employees", "view");
  const limitedVisibility = Boolean(user?.limited_visibility);
  const scopedOnly = Boolean(user?.assigned_customers_only);
  const showCollectorAdmin = canEmployeesView && !scopedOnly;

  const [rows, setRows] = useState<Row[]>([]);
  const [balances, setBalances] = useState<OutstandingRow[]>([]);
  const [employees, setEmployees] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const loadSeqRef = useRef(0);
  const collectiveCardRef = useRef<HTMLDivElement>(null);
  const portsCardRef = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = usePageSize(CUSTOMERS_PAGE_SIZE_KEY, 25);

  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [segment, setSegment] = useState("all");
  const [activeFilter, setActiveFilter] = useState("all");
  const [distributorFilter, setDistributorFilter] = useState(ALL);
  const [rechargeFilter, setRechargeFilter] = useState(ALL);
  const [collectorFilter, setCollectorFilter] = useState(ALL);
  const [userFilter, setUserFilter] = useState(ALL);
  const [roleFilter, setRoleFilter] = useState(ALL);
  const [includeVoided, setIncludeVoided] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkEmployeeId, setBulkEmployeeId] = useState("__unassigned__");
  const [bulkPending, setBulkPending] = useState(false);

  const [servicePortFilter, setServicePortFilter] = useState(ALL);
  const [oltTypeFilter, setOltTypeFilter] = useState(ALL);
  const [oltPortFilter, setOltPortFilter] = useState(ALL);

  const routeSearch = useRouteSearch();
  const routeSearchKey = routeSearch.toString();
  useEffect(() => {
    const p = new URLSearchParams(routeSearchKey);
    const reqTab = p.get("tab");
    const reqSp = p.get("service_port");
    const reqOlt = p.get("olt_type");
    const reqOp = p.get("olt_port");
    if (reqTab === "ports" && !limitedVisibility) setTab("ports");
    if (reqSp) setServicePortFilter(reqSp);
    if (reqOlt) setOltTypeFilter(reqOlt);
    if (reqOp) setOltPortFilter(reqOp);
  }, [routeSearchKey, limitedVisibility]);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editRow, setEditRow] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<Row | null>(null);
  const [migrateTarget, setMigrateTarget] = useState<Row | null>(null);
  const [rechargeTarget, setRechargeTarget] = useState<Row | null>(null);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [payCustomerId, setPayCustomerId] = useState<string | undefined>(undefined);
  const [payOpen, setPayOpen] = useState(false);

  const load = useCallback(async () => {
    if (!canView) return;
    const seq = ++loadSeqRef.current;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const [custs, out, emps] = await Promise.all([
        api.list("customers", { include_voided: includeVoided ? true : undefined }),
        api.outstanding().catch(() => ({ rows: [] as OutstandingRow[], total: 0 })),
        showCollectorAdmin ? api.list("employees").catch(() => [] as Row[]) : Promise.resolve([] as Row[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      loadedRef.current = true;
      setRows(custs);
      setBalances(out.rows);
      setEmployees(emps.filter((e) => !e.voided));
      setError(null);
      const activeIds = new Set(custs.filter((c) => !c.voided).map((c) => c.id));
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<string>();
        for (const id of prev) if (activeIds.has(id)) next.add(id);
        return next.size === prev.size ? prev : next;
      });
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
  }, [canView, includeVoided, showCollectorAdmin]);

  useEffect(() => { void load(); }, [load]);

  const balanceMap = useMemo(() => new Map(balances.map((b) => [b.customer_id, b])), [balances]);
  const activeEmployees = useMemo(() => employees.filter((e) => e.is_active !== false), [employees]);
  const employeeMap = useMemo(() => new Map(employees.map((e) => [e.id, String(e.name ?? "")])), [employees]);

  const stats = useMemo(() => {
    const valid = rows.filter((r) => !r.voided);
    const activeOnly = valid.filter((r) => r.is_active !== false);
    const inactiveCount = valid.length - activeOnly.length;
    const totalAgreed = activeOnly.reduce((acc, r) => acc + num(r.agreed_bill_amount), 0);
    const customUplift = activeOnly.reduce((acc, r) => {
      const list = num(r.package_list_price);
      const agreed = num(r.agreed_bill_amount);
      return acc + (list > 0 && agreed > list ? agreed - list : 0);
    }, 0);
    const byServicePort: Record<string, number> = {};
    const byOlt: Record<string, number> = {};
    const byOltPort: Record<string, number> = {};
    const byOltPortByType: Record<string, Record<string, number>> = {};
    for (const r of valid) {
      const sp = String(r.service_port || "Unassigned");
      byServicePort[sp] = (byServicePort[sp] ?? 0) + 1;
      const ot = String(r.olt_type || "Unassigned");
      byOlt[ot] = (byOlt[ot] ?? 0) + 1;
      const op = String(r.olt_port || "Unassigned");
      byOltPort[op] = (byOltPort[op] ?? 0) + 1;
      if (!byOltPortByType[ot]) byOltPortByType[ot] = {};
      byOltPortByType[ot][op] = (byOltPortByType[ot][op] ?? 0) + 1;
    }
    return {
      total: activeOnly.length,
      allValid: valid.length,
      inactiveCount,
      existing: activeOnly.filter((r) => (r.customer_kind || "Existing") === "Existing").length,
      newCount: activeOnly.filter((r) => r.customer_kind === "New").length,
      shifted: activeOnly.filter((r) => r.customer_kind === "Shifted").length,
      totalAgreed,
      customUplift,
      byServicePort,
      byOlt,
      byOltPort,
      byOltPortByType,
    };
  }, [rows]);

  const customerKinds = meta?.customer_kinds ?? ["Existing", "New", "Shifted"];
  const servicePorts = useMemo(() => {
    const set = new Set<string>(meta?.service_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"]);
    for (const r of rows) if (r.service_port) set.add(String(r.service_port));
    return Array.from(set);
  }, [meta?.service_ports, rows]);

  const oltTypes = useMemo(() => {
    const set = new Set<string>(meta?.olt_types ?? ["Unassigned", "GPON", "EPON"]);
    for (const r of rows) if (r.olt_type) set.add(String(r.olt_type));
    return Array.from(set);
  }, [meta?.olt_types, rows]);

  const oltPortsForType = useCallback((type: string) => {
    const byType = meta?.olt_ports_by_type;
    if (type !== ALL && type !== "Unassigned" && byType?.[type]) {
      const set = new Set<string>(byType[type]);
      for (const r of rows) {
        if (String(r.olt_type || "Unassigned") === type && r.olt_port) set.add(String(r.olt_port));
      }
      return Array.from(set);
    }
    const set = new Set<string>(meta?.olt_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"]);
    if (byType) {
      for (const list of Object.values(byType)) {
        for (const p of list) set.add(p);
      }
    }
    for (const r of rows) if (r.olt_port) set.add(String(r.olt_port));
    return Array.from(set);
  }, [meta?.olt_ports, meta?.olt_ports_by_type, rows]);

  const oltPorts = useMemo(() => oltPortsForType(oltTypeFilter), [oltPortsForType, oltTypeFilter]);

  const distributors = useMemo(() => {
    const set = new Set<string>(meta?.distributors ?? []);
    for (const r of rows) {
      const d = String(r.distributor ?? "").trim();
      if (d) set.add(d);
    }
    return Array.from(set);
  }, [meta?.distributors, rows]);

  const creatorUsers = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      const u = String(r.created_by_name ?? "").trim();
      if (u) set.add(u);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const creatorRoles = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      const role = String(r.created_by_role ?? "").trim();
      if (role) set.add(role);
    }
    return Array.from(set).sort((a, b) => roleLabel(a).localeCompare(roleLabel(b)));
  }, [rows]);

  const visibleCollective = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (segment !== "all" && String(r.customer_kind || "Existing") !== segment) return false;
      const isAct = r.is_active !== false;
      if (activeFilter === "active" && !isAct) return false;
      if (activeFilter === "inactive" && isAct) return false;
      if (!limitedVisibility && distributorFilter !== ALL && String(r.distributor ?? "") !== distributorFilter) return false;
      if (rechargeFilter !== ALL && String(r.recharge_status || "On Time") !== rechargeFilter) return false;
      if (userFilter !== ALL && String(r.created_by_name ?? "").trim() !== userFilter) return false;
      if (roleFilter !== ALL && String(r.created_by_role ?? "").trim() !== roleFilter) return false;
      if (showCollectorAdmin && collectorFilter !== ALL) {
        const empId = String(r.assigned_employee_id ?? "");
        if (collectorFilter === "__unassigned__" && empId !== "") return false;
        if (collectorFilter !== "__unassigned__" && empId !== collectorFilter) return false;
      }
      if (!q) return true;
      const empName = employeeMap.get(String(r.assigned_employee_id ?? "")) ?? "";
      const roleText = r.created_by_role ? roleLabel(String(r.created_by_role)) : "";
      const text = [
        r.code, r.name, r.phone, r.cnic, r.address, r.distributor, r.package_speed,
        r.router_model, r.service_port, r.olt_type, r.recharge_status, empName,
        r.created_by_name, r.created_by_role, roleText, r.notes,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [rows, segment, activeFilter, limitedVisibility, distributorFilter, rechargeFilter, userFilter, roleFilter, showCollectorAdmin, collectorFilter, employeeMap, search]);

  const collectiveSort = useSort(visibleCollective, {
    code: (r) => r.code,
    name: (r) => r.name,
    cnic: (r) => r.cnic,
    is_active: (r) => (r.is_active !== false ? 1 : 0),
    collector: (r) => employeeMap.get(String(r.assigned_employee_id ?? "")) ?? "",
    distributor: (r) => r.distributor,
    package_speed: (r) => r.package_speed,
    installation_date: (r) => r.installation_date,
    agreed_billing_date: (r) => r.agreed_billing_date,
    recharge_date: (r) => r.recharge_date,
    agreed_bill_amount: (r) => num(r.agreed_bill_amount),
    pending: (r) => balanceMap.get(r.id)?.outstanding ?? 0,
    created_by: (r) => r.created_by_name,
  });

  const visiblePorts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => !r.voided).filter((r) => {
      if (servicePortFilter !== ALL && String(r.service_port || "Unassigned") !== servicePortFilter) return false;
      if (oltTypeFilter !== ALL && String(r.olt_type || "Unassigned") !== oltTypeFilter) return false;
      if (oltPortFilter !== ALL && String(r.olt_port || "Unassigned") !== oltPortFilter) return false;
      if (userFilter !== ALL && String(r.created_by_name ?? "").trim() !== userFilter) return false;
      if (roleFilter !== ALL && String(r.created_by_role ?? "").trim() !== roleFilter) return false;
      if (!q) return true;
      const roleText = r.created_by_role ? roleLabel(String(r.created_by_role)) : "";
      const text = [
        r.code, r.name, r.phone, r.cnic, r.distributor, r.package_speed, r.router_model,
        r.service_port, r.olt_type, r.olt_port, r.created_by_name, r.created_by_role, roleText,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [rows, servicePortFilter, oltTypeFilter, oltPortFilter, userFilter, roleFilter, search]);

  const portsSort = useSort(visiblePorts, {
    code: (r) => r.code,
    name: (r) => r.name,
    cnic: (r) => r.cnic,
    is_active: (r) => (r.is_active !== false ? 1 : 0),
    package_speed: (r) => r.package_speed,
    service_port: (r) => r.service_port,
    router_model: (r) => r.router_model,
    olt_type: (r) => r.olt_type,
    olt_port: (r) => r.olt_port,
  });

  const collectiveResetKey = [
    search, segment, activeFilter, distributorFilter, rechargeFilter,
    collectorFilter, userFilter, roleFilter, includeVoided,
    collectiveSort.sort?.key ?? "", collectiveSort.sort?.dir ?? "",
  ].join("|");
  const collectivePagination = usePagination(collectiveSort.rows, {
    pageSize,
    resetKey: collectiveResetKey,
  });

  const portsResetKey = [
    search, servicePortFilter, oltTypeFilter, oltPortFilter,
    userFilter, roleFilter,
    portsSort.sort?.key ?? "", portsSort.sort?.dir ?? "",
  ].join("|");
  const portsPagination = usePagination(portsSort.rows, {
    pageSize,
    resetKey: portsResetKey,
  });

  if (!canView) return <Forbidden section="Customers" />;

  function openCreate() {
    setEditRow(null);
    setFormMode("create");
    setFormOpen(true);
  }
  function openEdit(row: Row) {
    setEditRow(row);
    setFormMode("edit");
    setFormOpen(true);
  }
  async function toggleActive(row: Row) {
    if (!canEdit) return;
    try {
      const next = row.is_active === false;
      await api.update("customers", row.id, { version: row.version, is_active: next });
      toast.success(`${String(row.name)} marked ${next ? "Active" : "Inactive"}.`);
      await load();
    } catch (err) {
      toast.error(messageFor(err));
    }
  }
  async function confirmVoid() {
    if (!voidTarget) return;
    await api.voidRow("customers", voidTarget.id);
    toast.success("Customer voided.");
    setVoidTarget(null);
    await load();
  }

  async function handleBulkAssign() {
    if (selectedIds.size === 0) return;
    setBulkPending(true);
    try {
      const targetEmp = bulkEmployeeId === "__unassigned__" ? null : bulkEmployeeId;
      await api.assignCustomers({
        employee_id: targetEmp,
        customer_ids: Array.from(selectedIds),
        replace: false,
      });
      toast.success(
        targetEmp
          ? `Assigned ${selectedIds.size} customer(s) to ${employeeMap.get(targetEmp) || "collector"}.`
          : `Unassigned ${selectedIds.size} customer(s).`,
      );
      setSelectedIds(new Set());
      await load();
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setBulkPending(false);
    }
  }

  function toggleRowSelection(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectablePageRows = collectivePagination.pageRows.filter((r) => !r.voided);
  const allPageSelected = selectablePageRows.length > 0 && selectablePageRows.every((r) => selectedIds.has(r.id));
  const somePageSelected = !allPageSelected && selectablePageRows.some((r) => selectedIds.has(r.id));

  function toggleSelectAllPage() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const r of selectablePageRows) next.delete(r.id);
      } else {
        for (const r of selectablePageRows) next.add(r.id);
      }
      return next;
    });
  }

  const assignedPortsSummary = servicePorts
    .filter((p) => p !== "Unassigned" && (stats.byServicePort[p] ?? 0) > 0)
    .slice(0, 4)
    .map((p) => `${p}:${stats.byServicePort[p]}`)
    .join(" · ");

  return (
    <div className="space-y-5">
      <PageHeader
        title="Customers"
        badge={`${stats.total} active${stats.inactiveCount > 0 ? ` · ${stats.inactiveCount} inactive` : ""}`}
        description={
          scopedOnly || limitedVisibility
            ? "Customer directory, monthly billing, recharge dates, and pending balances."
            : "Collective customer profiles, collector assignment, distributor tags, recharge tracking, and custom OLT/service ports."
        }
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}>
              <RefreshCw className={cn(refreshing && "animate-spin")} />
            </Button>
            {canEdit && !limitedVisibility ? (
              <Button variant="outline" onClick={() => setCustomizeOpen(true)}>
                <Settings2 /> Customize Ports &amp; Tags
              </Button>
            ) : null}
            {canCreate && !scopedOnly ? <Button onClick={openCreate}><Plus /> Add customer</Button> : null}
          </>
        }
      />

      <div className={cn("grid grid-cols-2 gap-3.5", !limitedVisibility && "lg:grid-cols-4")}>
        <KpiCard
          label="Active Customers"
          value={String(stats.total)}
          icon={Contact}
          loading={loading}
          hint={`Existing ${stats.existing} · New ${stats.newCount} · Shifted ${stats.shifted}${stats.inactiveCount > 0 ? ` · ${stats.inactiveCount} inactive` : ""}`}
        />
        <KpiCard
          label="Monthly Agreed Billing"
          value={money(stats.totalAgreed)}
          icon={Wallet}
          tone="positive"
          loading={loading}
          hint={!limitedVisibility && stats.customUplift > 0 ? `Includes +${money(stats.customUplift)} dedicated uplift` : "Active customers agreed billing"}
        />
        {!limitedVisibility ? (
          <>
            <KpiCard
              label="GPON / EPON Split"
              value={`${stats.byOlt.GPON ?? 0} GPON · ${stats.byOlt.EPON ?? 0} EPON`}
              icon={Network}
              tone="info"
              loading={loading}
              hint={`${stats.byOlt.Unassigned ?? 0} unassigned OLT`}
            />
            <KpiCard
              label="Service Ports Assigned"
              value={`${stats.allValid - (stats.byServicePort.Unassigned ?? 0)} Assigned`}
              icon={Router}
              tone="info"
              loading={loading}
              hint={assignedPortsSummary || "No ports assigned yet"}
            />
          </>
        ) : null}
      </div>

      <Tabs value={limitedVisibility ? "all" : tab} onValueChange={setTab} className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger value="all">All Customers ({rows.filter((r) => !r.voided).length})</TabsTrigger>
            {!limitedVisibility ? <TabsTrigger value="ports">Ports &amp; OLT / Router</TabsTrigger> : null}
          </TabsList>

          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, name, phone, CNIC, user, port…"
              className="pl-9"
              aria-label="Search customers"
            />
          </div>
        </div>

        <TabsContent value="all" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant={segment === "all" ? "secondary" : "outline"} className="h-8" onClick={() => setSegment("all")}>
                All ({rows.length})
              </Button>
              {customerKinds.map((kind) => (
                <Button
                  key={kind} size="sm" className="h-8"
                  variant={segment === kind ? "secondary" : "outline"}
                  onClick={() => setSegment(kind)}
                >
                  {kind}
                </Button>
              ))}

              <Select value={activeFilter} onValueChange={setActiveFilter}>
                <SelectTrigger className="h-8 w-[125px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Status</SelectItem>
                  <SelectItem value="active">Active Only</SelectItem>
                  <SelectItem value="inactive">Inactive Only</SelectItem>
                </SelectContent>
              </Select>

              {!limitedVisibility ? (
                <Select value={distributorFilter} onValueChange={setDistributorFilter}>
                  <SelectTrigger className="h-8 w-[160px]"><SelectValue placeholder="Distributor" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All Distributors</SelectItem>
                    {distributors.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null}

              {showCollectorAdmin ? (
                <Select value={collectorFilter} onValueChange={setCollectorFilter}>
                  <SelectTrigger className="h-8 w-[170px]"><SelectValue placeholder="Collector" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All Collectors</SelectItem>
                    <SelectItem value="__unassigned__">Unassigned Only</SelectItem>
                    {employees.map((e) => (
                      <SelectItem key={e.id} value={e.id}>{String(e.name)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}

              <Select value={rechargeFilter} onValueChange={setRechargeFilter}>
                <SelectTrigger className="h-8 w-[145px]"><SelectValue placeholder="Recharge" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All Recharge</SelectItem>
                  <SelectItem value="Advance">Advance</SelectItem>
                  <SelectItem value="On Time">On Time</SelectItem>
                  <SelectItem value="Late">Late</SelectItem>
                </SelectContent>
              </Select>

              <Select value={userFilter} onValueChange={setUserFilter}>
                <SelectTrigger className="h-8 w-[150px]" aria-label="Filter by user">
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All users</SelectItem>
                  {creatorUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                </SelectContent>
              </Select>

              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger className="h-8 w-[150px]" aria-label="Filter by role">
                  <SelectValue placeholder="All roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All roles</SelectItem>
                  {creatorRoles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
                </SelectContent>
              </Select>

              {(segment !== "all" || activeFilter !== "all" || distributorFilter !== ALL || rechargeFilter !== ALL || collectorFilter !== ALL || userFilter !== ALL || roleFilter !== ALL) ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8"
                  onClick={() => {
                    setSegment("all");
                    setActiveFilter("all");
                    setDistributorFilter(ALL);
                    setRechargeFilter(ALL);
                    setCollectorFilter(ALL);
                    setUserFilter(ALL);
                    setRoleFilter(ALL);
                  }}
                >
                  Reset filters
                </Button>
              ) : null}
            </div>

            {canDelete ? (
              <Button
                variant={includeVoided ? "secondary" : "outline"} size="sm" className="h-8"
                onClick={() => setIncludeVoided((v) => !v)} aria-pressed={includeVoided}
              >
                <Eye /> {includeVoided ? "Hide voided" : "Show voided"}
              </Button>
            ) : null}
          </div>

          {canEdit && showCollectorAdmin && selectedIds.size > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-sm">
              <span className="font-medium">
                <UsersIcon className="mr-1.5 inline size-4 text-primary" />
                {selectedIds.size} {selectedIds.size === 1 ? "customer" : "customers"} selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={bulkEmployeeId} onValueChange={setBulkEmployeeId}>
                  <SelectTrigger size="sm" className="h-8 w-[195px] bg-background">
                    <SelectValue placeholder="Select employee" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__unassigned__">Unassigned (clear collector)</SelectItem>
                    {activeEmployees.map((e) => (
                      <SelectItem key={e.id} value={e.id}>{String(e.name)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" className="h-8" onClick={() => void handleBulkAssign()} disabled={bulkPending}>
                  {bulkPending ? <Loader2 className="animate-spin" /> : null}
                  Apply Assignment
                </Button>
                <Button size="sm" variant="ghost" className="h-8" onClick={() => setSelectedIds(new Set())} disabled={bulkPending}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}

          <Card ref={collectiveCardRef} className="gap-0 overflow-hidden py-0 shadow-xs">
            {loading ? (
              <Loading />
            ) : error ? (
              <ErrorState message={error} onRetry={() => void load()} />
            ) : collectiveSort.rows.length === 0 ? (
              <EmptyState
                title={search || segment !== "all" || activeFilter !== "all" || distributorFilter !== ALL || rechargeFilter !== ALL || collectorFilter !== ALL || userFilter !== ALL || roleFilter !== ALL ? "No matching customers" : "No customers yet"}
                description={scopedOnly ? "Ask your administrator to assign customers to your linked employee profile." : search || segment !== "all" || activeFilter !== "all" || userFilter !== ALL || roleFilter !== ALL ? "Try clearing your search or filters." : "Add your first customer to start billing."}
                action={canCreate && !scopedOnly && !search && segment === "all" && userFilter === ALL && roleFilter === ALL ? <Button size="sm" onClick={openCreate}><Plus /> Add customer</Button> : undefined}
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      {canEdit && showCollectorAdmin ? (
                        <TableHead className="w-9 pr-0">
                          <Checkbox
                            checked={allPageSelected ? true : somePageSelected ? "indeterminate" : false}
                            onCheckedChange={toggleSelectAllPage}
                            aria-label="Select all customers on this page"
                          />
                        </TableHead>
                      ) : null}
                      <SortableHead label="Customer ID" sortKey="code" sort={collectiveSort.sort} onSort={collectiveSort.onSort} />
                      <SortableHead label="Client Name & Phone" sortKey="name" sort={collectiveSort.sort} onSort={collectiveSort.onSort} />
                      {!limitedVisibility ? (
                        <SortableHead label="CNIC" sortKey="cnic" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden md:table-cell" />
                      ) : null}
                      <SortableHead label="Status" sortKey="is_active" sort={collectiveSort.sort} onSort={collectiveSort.onSort} />
                      {showCollectorAdmin ? (
                        <SortableHead label="Collector" sortKey="collector" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden md:table-cell" />
                      ) : null}
                      {!limitedVisibility ? (
                        <SortableHead label="Distributor" sortKey="distributor" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden lg:table-cell" />
                      ) : null}
                      <SortableHead label="Package" sortKey="package_speed" sort={collectiveSort.sort} onSort={collectiveSort.onSort} />
                      {!limitedVisibility ? (
                        <SortableHead label="Installed" sortKey="installation_date" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden xl:table-cell" />
                      ) : null}
                      <SortableHead label="Agreed Billing" sortKey="agreed_billing_date" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden md:table-cell" />
                      <SortableHead label="Recharge" sortKey="recharge_date" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden sm:table-cell" />
                      <SortableHead label="Agreed Bill" sortKey="agreed_bill_amount" sort={collectiveSort.sort} onSort={collectiveSort.onSort} align="right" />
                      <SortableHead label="Pending" sortKey="pending" sort={collectiveSort.sort} onSort={collectiveSort.onSort} align="right" />
                      <SortableHead label="Entered By" sortKey="created_by" sort={collectiveSort.sort} onSort={collectiveSort.onSort} className="hidden 2xl:table-cell" />
                      <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {collectivePagination.pageRows.map((r) => {
                      const bal = balanceMap.get(r.id);
                      const listPrice = num(r.package_list_price);
                      const agreed = num(r.agreed_bill_amount);
                      const uplift = !limitedVisibility && listPrice > 0 && agreed > listPrice ? agreed - listPrice : 0;
                      const pendingAmt = bal?.outstanding ?? 0;
                      const isAct = r.is_active !== false;
                      const collectorName = employeeMap.get(String(r.assigned_employee_id ?? "")) ?? "";

                      return (
                        <TableRow key={r.id} className={cn((Boolean(r.voided) || !isAct) && "opacity-65")}>
                          {canEdit && showCollectorAdmin ? (
                            <TableCell className="w-9 pr-0 align-top">
                              {!r.voided ? (
                                <Checkbox
                                  checked={selectedIds.has(r.id)}
                                  onCheckedChange={() => toggleRowSelection(r.id)}
                                  aria-label={`Select ${String(r.name ?? r.code)}`}
                                />
                              ) : null}
                            </TableCell>
                          ) : null}
                          <TableCell className="align-top">
                            <Link to={`/customers/${r.id}`} className="block font-medium text-primary underline-offset-4 hover:underline">
                              {String(r.code ?? "")}
                            </Link>
                            <StatusBadge value={String(r.customer_kind || "Existing")} className="mt-1 text-[11px]" />
                          </TableCell>
                          <TableCell className="align-top">
                            <Link to={`/customers/${r.id}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                              {String(r.name ?? "")}
                            </Link>
                            <span className="block font-mono text-xs text-muted-foreground">{String(r.phone || "—")}</span>
                            {!limitedVisibility && (r.cnic || r.has_cnic_front || r.has_cnic_back) ? (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 md:hidden">
                                {r.cnic ? <span className="font-mono text-[11px] text-muted-foreground">{String(r.cnic)}</span> : null}
                                <CnicAttachmentBadges hasFront={Boolean(r.has_cnic_front)} hasBack={Boolean(r.has_cnic_back)} />
                              </div>
                            ) : null}
                            {r.address ? (
                              <span className="mt-0.5 block max-w-[22ch] truncate text-xs text-muted-foreground" title={String(r.address)}>
                                {String(r.address)}
                              </span>
                            ) : null}
                          </TableCell>
                          {!limitedVisibility ? (
                            <TableCell className="hidden align-top whitespace-nowrap md:table-cell">
                              <span className="block font-mono text-xs">{String(r.cnic || "—")}</span>
                              <CnicAttachmentBadges
                                hasFront={Boolean(r.has_cnic_front)}
                                hasBack={Boolean(r.has_cnic_back)}
                                className="mt-1"
                              />
                            </TableCell>
                          ) : null}
                          <TableCell className="align-top">
                            <StatusBadge value={isAct ? "Active" : "Inactive"} className="text-[11px]" />
                            {r.voided ? <StatusBadge value="voided" className="ml-1 text-[11px]" /> : null}
                          </TableCell>
                          {showCollectorAdmin ? (
                            <TableCell className="hidden align-top md:table-cell">
                              {collectorName ? (
                                <Badge variant="secondary" className="font-normal">{collectorName}</Badge>
                              ) : (
                                <span className="text-xs text-muted-foreground">Unassigned</span>
                              )}
                            </TableCell>
                          ) : null}
                          {!limitedVisibility ? (
                            <TableCell className="hidden align-top lg:table-cell">
                              {r.distributor ? (
                                <Badge variant="outline" className="gap-1 font-normal">
                                  <Tag className="size-3 text-muted-foreground" />
                                  {String(r.distributor)}
                                </Badge>
                              ) : <span className="text-xs text-muted-foreground">—</span>}
                            </TableCell>
                          ) : null}
                          <TableCell className="align-top">
                            <span className="block font-medium">{String(r.package_speed || "—")}</span>
                            {uplift > 0 ? (
                              <Badge variant="outline" className="mt-1 border-emerald-500/25 bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                +{money(uplift)} dedicated
                              </Badge>
                            ) : !limitedVisibility && listPrice > 0 ? (
                              <span className="block text-xs text-muted-foreground">List {money(listPrice)}</span>
                            ) : null}
                          </TableCell>
                          {!limitedVisibility ? (
                            <TableCell className="hidden whitespace-nowrap align-top text-sm xl:table-cell">
                              {formatDate(r.installation_date)}
                            </TableCell>
                          ) : null}
                          <TableCell className="hidden whitespace-nowrap align-top text-sm md:table-cell">
                            {formatDate(r.agreed_billing_date)}
                          </TableCell>
                          <TableCell className="hidden align-top sm:table-cell">
                            <RechargeBadge date={r.recharge_date} status={r.recharge_status} days={r.recharge_days} />
                          </TableCell>
                          <TableCell className="text-right align-top font-medium tabular-nums">
                            {money(r.agreed_bill_amount)}
                          </TableCell>
                          <TableCell className="text-right align-top tabular-nums">
                            {pendingAmt > 0 ? (
                              <span className="font-semibold text-amber-600 dark:text-amber-400">{money(pendingAmt)}</span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="size-3.5" /> Clear
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="hidden align-top text-xs 2xl:table-cell">
                            {r.created_by_name ? (
                              <>
                                <span className="block font-medium">{String(r.created_by_name)}</span>
                                {r.created_by_role ? (
                                  <span className="block text-[11px] text-muted-foreground">{roleLabel(String(r.created_by_role))}</span>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right align-top">
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon-sm" aria-label="Customer actions"><MoreHorizontal /></Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem asChild>
                                  <Link to={`/customers/${r.id}`} className="flex cursor-pointer items-center gap-2">
                                    <Contact className="size-4" /> View profile
                                  </Link>
                                </DropdownMenuItem>
                                {!r.voided ? (
                                  <>
                                    {canEdit ? <DropdownMenuItem onClick={() => setRechargeTarget(r)}><CalendarClock /> Record recharge</DropdownMenuItem> : null}
                                    {canLedgerCreate ? (
                                      <DropdownMenuItem onClick={() => { setPayCustomerId(r.id); setPayOpen(true); }}>
                                        <Wallet /> Receive payment
                                      </DropdownMenuItem>
                                    ) : null}
                                    {canEdit ? <DropdownMenuItem onClick={() => openEdit(r)}><Pencil /> Edit customer</DropdownMenuItem> : null}
                                    {canEdit && canLedgerCreate ? (
                                      <DropdownMenuItem onClick={() => setMigrateTarget(r)}><ArrowUpRight /> Migrate package</DropdownMenuItem>
                                    ) : null}
                                    {canEdit ? (
                                      <DropdownMenuItem onClick={() => void toggleActive(r)}>
                                        {isAct ? <UserX /> : <UserCheck />}
                                        {isAct ? "Mark Inactive" : "Mark Active"}
                                      </DropdownMenuItem>
                                    ) : null}
                                    {canDelete ? (
                                      <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem variant="destructive" onClick={() => setVoidTarget(r)}><Trash2 /> Void</DropdownMenuItem>
                                      </>
                                    ) : null}
                                  </>
                                ) : null}
                                {canPermanentDelete ? (
                                  <>
                                    {r.voided || !canDelete ? <DropdownMenuSeparator /> : null}
                                    <DropdownMenuItem variant="destructive" onClick={() => setPurgeTarget(r)}><XCircle /> Delete permanently</DropdownMenuItem>
                                  </>
                                ) : null}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
            {!loading && !error ? (
              <TablePagination
                page={collectivePagination.page}
                totalPages={collectivePagination.totalPages}
                pageSize={pageSize}
                total={collectivePagination.total}
                start={collectivePagination.start}
                end={collectivePagination.end}
                itemLabel="customers"
                ariaLabel="Customer list pages"
                onPageChange={collectivePagination.setPage}
                onPageSizeChange={setPageSize}
                scrollTargetRef={collectiveCardRef}
              />
            ) : null}
          </Card>
        </TabsContent>

        {!limitedVisibility ? (
        <TabsContent value="ports" className="space-y-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-muted-foreground">Service Ports:</span>
                {servicePorts.filter((p) => p !== "Unassigned").map((port) => {
                  const count = stats.byServicePort[port] ?? 0;
                  const active = servicePortFilter === port;
                  return (
                    <Button
                      key={port} size="sm" variant={active ? "secondary" : "outline"} className="h-7 px-2.5 text-xs"
                      onClick={() => setServicePortFilter(active ? ALL : port)}
                    >
                      {port}: <span className="ml-1 font-semibold">{count}</span>
                    </Button>
                  );
                })}
              </div>
              {canEdit ? (
                <Button size="sm" variant="outline" className="h-8" onClick={() => setCustomizeOpen(true)}>
                  <Settings2 /> Customize Ports
                </Button>
              ) : null}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              {oltTypes.filter((t) => t !== "Unassigned").map((olt) => {
                const count = stats.byOlt[olt] ?? 0;
                const oltPortsList = oltPortsForType(olt).filter((p) => p !== "Unassigned");
                const typeCounts = stats.byOltPortByType[olt] ?? {};
                const activeOlt = oltTypeFilter === olt;
                return (
                  <div key={olt} className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/80 bg-muted/20 px-3 py-2">
                    <Button
                      size="sm"
                      variant={activeOlt && oltPortFilter === ALL ? "secondary" : "outline"}
                      className="h-7 px-2.5 text-xs"
                      onClick={() => {
                        if (activeOlt && oltPortFilter === ALL) {
                          setOltTypeFilter(ALL);
                        } else {
                          setOltTypeFilter(olt);
                          setOltPortFilter(ALL);
                        }
                      }}
                    >
                      {olt}: <span className="ml-1 font-semibold">{count}</span>
                    </Button>
                    {oltPortsList.map((op) => {
                      const pCount = typeCounts[op] ?? 0;
                      const isActivePort = oltTypeFilter === olt && oltPortFilter === op;
                      return (
                        <Button
                          key={`${olt}-${op}`}
                          size="sm"
                          variant={isActivePort ? "secondary" : "ghost"}
                          className="h-7 px-2 text-xs"
                          onClick={() => {
                            if (isActivePort) {
                              setOltPortFilter(ALL);
                            } else {
                              setOltTypeFilter(olt);
                              setOltPortFilter(op);
                            }
                          }}
                        >
                          {op} <span className="ml-1 font-semibold tabular-nums">({pCount})</span>
                        </Button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={servicePortFilter} onValueChange={setServicePortFilter}>
              <SelectTrigger className="h-8 w-44"><SelectValue placeholder="Service port" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All Service Ports</SelectItem>
                {servicePorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select
              value={oltTypeFilter}
              onValueChange={(next) => {
                setOltTypeFilter(next);
                if (next !== ALL && !oltPortsForType(next).includes(oltPortFilter)) {
                  setOltPortFilter(ALL);
                }
              }}
            >
              <SelectTrigger className="h-8 w-40"><SelectValue placeholder="OLT Type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All OLT Types</SelectItem>
                {oltTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={oltPortFilter} onValueChange={setOltPortFilter}>
              <SelectTrigger className="h-8 w-44"><SelectValue placeholder="OLT port" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>
                  {oltTypeFilter !== ALL && oltTypeFilter !== "Unassigned" ? `All ${oltTypeFilter} Ports` : "All OLT Ports"}
                </SelectItem>
                {oltPorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={userFilter} onValueChange={setUserFilter}>
              <SelectTrigger className="h-8 w-40" aria-label="Filter by user">
                <SelectValue placeholder="All users" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All users</SelectItem>
                {creatorUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="h-8 w-40" aria-label="Filter by role">
                <SelectValue placeholder="All roles" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All roles</SelectItem>
                {creatorRoles.map((role) => <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>)}
              </SelectContent>
            </Select>
            {(servicePortFilter !== ALL || oltTypeFilter !== ALL || oltPortFilter !== ALL || userFilter !== ALL || roleFilter !== ALL) ? (
              <Button variant="ghost" size="sm" className="h-8" onClick={() => { setServicePortFilter(ALL); setOltTypeFilter(ALL); setOltPortFilter(ALL); setUserFilter(ALL); setRoleFilter(ALL); }}>
                Reset filters
              </Button>
            ) : null}
          </div>

          <Card ref={portsCardRef} className="gap-0 overflow-hidden py-0 shadow-xs">
            {loading ? (
              <Loading />
            ) : portsSort.rows.length === 0 ? (
              <EmptyState title="No matching port assignments" description="Try adjusting the port or OLT filters." />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <SortableHead label="Customer ID" sortKey="code" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="Client Name & Phone" sortKey="name" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="CNIC" sortKey="cnic" sort={portsSort.sort} onSort={portsSort.onSort} className="hidden md:table-cell" />
                      <SortableHead label="Status" sortKey="is_active" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="Package" sortKey="package_speed" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="Service Port" sortKey="service_port" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="Client Router" sortKey="router_model" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="Service On" sortKey="olt_type" sort={portsSort.sort} onSort={portsSort.onSort} />
                      <SortableHead label="OLT Port" sortKey="olt_port" sort={portsSort.sort} onSort={portsSort.onSort} />
                      {canEdit ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {portsPagination.pageRows.map((r) => (
                      <TableRow key={r.id} className={cn(r.is_active === false && "opacity-65")}>
                        <TableCell className="font-medium">
                          <Link to={`/customers/${r.id}`} className="text-primary underline-offset-4 hover:underline">
                            {String(r.code ?? "")}
                          </Link>
                        </TableCell>
                        <TableCell>
                          <Link to={`/customers/${r.id}`} className="block font-medium underline-offset-4 hover:text-primary hover:underline">
                            {String(r.name ?? "")}
                          </Link>
                          <span className="block text-xs text-muted-foreground">{String(r.phone || "—")}</span>
                        </TableCell>
                        <TableCell className="hidden whitespace-nowrap md:table-cell">
                          <span className="block font-mono text-xs">{String(r.cnic || "—")}</span>
                          <CnicAttachmentBadges
                            hasFront={Boolean(r.has_cnic_front)}
                            hasBack={Boolean(r.has_cnic_back)}
                            className="mt-1"
                          />
                        </TableCell>
                        <TableCell><StatusBadge value={r.is_active !== false ? "Active" : "Inactive"} className="text-[11px]" /></TableCell>
                        <TableCell>{String(r.package_speed || "—")}</TableCell>
                        <TableCell><StatusBadge value={String(r.service_port || "Unassigned")} /></TableCell>
                        <TableCell className="font-medium">{String(r.router_model || "—")}</TableCell>
                        <TableCell><StatusBadge value={String(r.olt_type || "Unassigned")} /></TableCell>
                        <TableCell><StatusBadge value={String(r.olt_port || "Unassigned")} /></TableCell>
                        {canEdit ? (
                          <TableCell className="text-right">
                            <Button variant="ghost" size="icon-sm" onClick={() => openEdit(r)} title="Edit port & router" aria-label={`Edit ${String(r.name)}`}>
                              <Pencil />
                            </Button>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {!loading && !error ? (
              <TablePagination
                page={portsPagination.page}
                totalPages={portsPagination.totalPages}
                pageSize={pageSize}
                total={portsPagination.total}
                start={portsPagination.start}
                end={portsPagination.end}
                itemLabel="customers"
                ariaLabel="Port assignment pages"
                onPageChange={portsPagination.setPage}
                onPageSizeChange={setPageSize}
                scrollTargetRef={portsCardRef}
              />
            ) : null}
          </Card>
        </TabsContent>
        ) : null}
      </Tabs>

      {(canCreate || canEdit) ? (
        <CustomerDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          mode={formMode}
          row={editRow}
          employees={employees}
          onSaved={() => void load()}
        />
      ) : null}

      {canEdit ? (
        <CustomizeCustomerOptionsDialog
          open={customizeOpen}
          onOpenChange={setCustomizeOpen}
          onSaved={() => void load()}
        />
      ) : null}

      {rechargeTarget ? (
        <RechargeDialog
          open={Boolean(rechargeTarget)}
          onOpenChange={(o) => { if (!o) setRechargeTarget(null); }}
          customer={rechargeTarget}
          onSaved={() => void load()}
        />
      ) : null}

      {migrateTarget ? (
        <MigratePackageDialog
          open={Boolean(migrateTarget)}
          onOpenChange={(o) => { if (!o) setMigrateTarget(null); }}
          customer={migrateTarget}
          onSaved={() => void load()}
        />
      ) : null}

      {canLedgerCreate ? (
        <QuickPaymentDialog
          open={payOpen}
          onOpenChange={setPayOpen}
          balances={balances}
          preselectedCustomerId={payCustomerId}
          onSaved={() => void load()}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => { if (!open) setVoidTarget(null); }}
        title={`Void customer ${String(voidTarget?.name ?? "")}?`}
        description="Voiding hides the customer from active lists while keeping past ledger history for audit."
        confirmLabel="Void customer"
        destructive
        onConfirm={confirmVoid}
      />

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(open) => { if (!open) setPurgeTarget(null); }}
        title={`Permanently delete customer ${String(purgeTarget?.name ?? "")}?`}
        description="This permanently removes this customer record. Customers who still have ledger or income entries cannot be deleted. A snapshot is kept in the Audit Trail."
        confirmLabel="Delete permanently"
        destructive
        onConfirm={async () => {
          if (!purgeTarget) return;
          await api.deleteRowPermanently("customers", purgeTarget.id);
          toast.success("Customer permanently deleted.");
          setPurgeTarget(null);
          void load();
        }}
      />
    </div>
  );
}

function CustomOptionSelect({
  id,
  label,
  value,
  options,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: string[];
  placeholder: string;
  onChange: (val: string) => void;
}) {
  const inList = options.includes(value);
  const [customMode, setCustomMode] = useState(false);
  const selectVal = customMode || (!inList && value !== "") ? CUSTOM : (value || options[0] || "Unassigned");

  useEffect(() => {
    setCustomMode(!options.includes(value) && value !== "");
  }, [value, options]);

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={selectVal}
        onValueChange={(v) => {
          if (v === CUSTOM) {
            setCustomMode(true);
            onChange("");
          } else {
            setCustomMode(false);
            onChange(v);
          }
        }}
      >
        <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
          <SelectItem value={CUSTOM}>Custom value…</SelectItem>
        </SelectContent>
      </Select>
      {customMode ? (
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          maxLength={80}
          className="mt-1.5"
        />
      ) : null}
    </div>
  );
}

export function CustomerDialog({
  open,
  onOpenChange,
  mode,
  row,
  employees: employeesProp,
  initialCnicOpen = false,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  row: Row | null;
  employees?: Row[];
  initialCnicOpen?: boolean;
  onSaved: () => void;
}) {
  const { user, can, meta } = useAuth();
  const limitedVisibility = Boolean(user?.limited_visibility);
  const canEmployeesView = can("employees", "view") && !user?.assigned_customers_only;
  const customerKinds = meta?.customer_kinds ?? ["Existing", "New", "Shifted"];
  const servicePorts = meta?.service_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"];
  const oltTypes = meta?.olt_types ?? ["Unassigned", "GPON", "EPON"];
  const allOltPorts = meta?.olt_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"];
  const distributors = meta?.distributors ?? ["Direct ConnecTEL"];
  const rechargeStatuses = meta?.recharge_statuses ?? ["On Time", "Advance", "Late"];

  const [fetchedEmployees, setFetchedEmployees] = useState<Row[]>([]);
  useEffect(() => {
    if (!open || employeesProp !== undefined || !canEmployeesView) return;
    api.list("employees").then((rows) => setFetchedEmployees(rows.filter((e) => !e.voided))).catch(() => {});
  }, [open, employeesProp, canEmployeesView]);
  const employees = (employeesProp ?? fetchedEmployees).filter((e) => !e.voided && e.is_active !== false);

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [cnic, setCnic] = useState("");
  const [cnicFront, setCnicFront] = useState("");
  const [cnicBack, setCnicBack] = useState("");
  const [dirtyFront, setDirtyFront] = useState(false);
  const [dirtyBack, setDirtyBack] = useState(false);
  const [loadingCnicImages, setLoadingCnicImages] = useState(false);
  const [openSession, setOpenSession] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [address, setAddress] = useState("");
  const [customerKind, setCustomerKind] = useState("Existing");
  const [isActive, setIsActive] = useState(true);
  const [assignedEmployeeId, setAssignedEmployeeId] = useState("__unassigned__");
  const [distributor, setDistributor] = useState("");
  const [packageSpeed, setPackageSpeed] = useState("");
  const [packageListPrice, setPackageListPrice] = useState("");
  const [agreedBill, setAgreedBill] = useState("");
  const [installDate, setInstallDate] = useState("");
  const [agreedBillingDate, setAgreedBillingDate] = useState("");
  const [rechargeDate, setRechargeDate] = useState("");
  const [rechargeStatus, setRechargeStatus] = useState("On Time");
  const [rechargeDays, setRechargeDays] = useState("0");
  const [servicePort, setServicePort] = useState("Unassigned");
  const [routerModel, setRouterModel] = useState("");
  const [oltType, setOltType] = useState("Unassigned");
  const [oltPort, setOltPort] = useState("Unassigned");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string>(newIdempotencyKey());
  const cnicInputRef = useRef<HTMLInputElement | null>(null);
  const initialCnicRef = useRef<string>("");
  const latestVersionRef = useRef<number | null>(null);
  const dirtyFrontRef = useRef(false);
  const dirtyBackRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    keyRef.current = newIdempotencyKey();
    setOpenSession((n) => n + 1);
    setError(null);
    setSubmitted(false);
    setDirtyFront(false);
    setDirtyBack(false);
    dirtyFrontRef.current = false;
    dirtyBackRef.current = false;
    setLoadingCnicImages(false);

    if (mode === "edit" && row) {
      const existingCnic = String(row.cnic ?? "");
      const existingFront = String(row.cnic_front_image ?? "");
      const existingBack = String(row.cnic_back_image ?? "");
      initialCnicRef.current = existingCnic;
      latestVersionRef.current = row.version;
      setCode(String(row.code ?? ""));
      setName(String(row.name ?? ""));
      setPhone(String(row.phone ?? ""));
      setCnic(existingCnic);
      setCnicFront(existingFront);
      setCnicBack(existingBack);
      setAddress(String(row.address ?? ""));
      setCustomerKind(String(row.customer_kind || "Existing"));
      setIsActive(row.is_active !== false);
      setAssignedEmployeeId(row.assigned_employee_id ? String(row.assigned_employee_id) : "__unassigned__");
      setDistributor(String(row.distributor ?? ""));
      setPackageSpeed(String(row.package_speed ?? ""));
      setPackageListPrice(num(row.package_list_price) > 0 ? String(row.package_list_price) : "");
      setAgreedBill(num(row.agreed_bill_amount) > 0 ? String(row.agreed_bill_amount) : "");
      setInstallDate(String(row.installation_date ?? ""));
      setAgreedBillingDate(String(row.agreed_billing_date ?? ""));
      setRechargeDate(String(row.recharge_date ?? ""));
      setRechargeStatus(String(row.recharge_status || "On Time"));
      setRechargeDays(String(num(row.recharge_days)));
      setServicePort(String(row.service_port || "Unassigned"));
      setRouterModel(String(row.router_model ?? ""));
      setOltType(String(row.olt_type || "Unassigned"));
      setOltPort(String(row.olt_port || "Unassigned"));
      setNotes(String(row.notes ?? ""));

      const needsFetchImages =
        !limitedVisibility &&
        ((Boolean(row.has_cnic_front) && !existingFront) || (Boolean(row.has_cnic_back) && !existingBack));
      if (needsFetchImages) {
        setLoadingCnicImages(true);
        api.get("customers", row.id)
          .then((full) => {
            if (cancelled) return;
            if (!dirtyFrontRef.current) setCnicFront(String(full.cnic_front_image ?? ""));
            if (!dirtyBackRef.current) setCnicBack(String(full.cnic_back_image ?? ""));
            if (typeof full.version === "number") latestVersionRef.current = full.version;
          })
          .catch(() => {
            // Keep existing metadata; user can still upload new images if needed.
          })
          .finally(() => {
            if (!cancelled) setLoadingCnicImages(false);
          });
      }
    } else {
      const today = todayISO();
      initialCnicRef.current = "";
      latestVersionRef.current = null;
      setCode("");
      setName("");
      setPhone("");
      setCnic("");
      setCnicFront("");
      setCnicBack("");
      setAddress("");
      setCustomerKind("Existing");
      setIsActive(true);
      setAssignedEmployeeId("__unassigned__");
      setDistributor("");
      setPackageSpeed("");
      setPackageListPrice("");
      setAgreedBill("");
      setInstallDate(today);
      setAgreedBillingDate(today);
      setRechargeDate(today);
      setRechargeStatus("On Time");
      setRechargeDays("0");
      setServicePort("Unassigned");
      setRouterModel("");
      setOltType("Unassigned");
      setOltPort("Unassigned");
      setNotes("");
    }
    return () => {
      cancelled = true;
    };
  }, [open, mode, row, limitedVisibility]);

  function onRechargeDateChange(next: string) {
    setRechargeDate(next);
    if (next && agreedBillingDate) {
      const derived = deriveRechargeTiming(next, agreedBillingDate);
      setRechargeStatus(derived.status);
      setRechargeDays(String(derived.days));
    }
  }

  const listNum = num(packageListPrice);
  const agreedNum = num(agreedBill);
  const uplift = listNum > 0 && agreedNum > listNum ? agreedNum - listNum : 0;

  const maskedUnchanged = mode === "edit" && isMaskedCnic(initialCnicRef.current) && cnic === initialCnicRef.current;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!code.trim() || !name.trim()) {
      setError("Customer ID and Client Name are required.");
      return;
    }
    if (!limitedVisibility && !maskedUnchanged && !isValidPakCnic(cnic)) {
      setError(CNIC_ERROR_MESSAGE);
      const details = cnicInputRef.current?.closest("details");
      if (details) details.open = true;
      cnicInputRef.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    const body = {
      code: code.trim(),
      name: name.trim(),
      phone: phone.trim(),
      ...(!limitedVisibility && !maskedUnchanged ? { cnic: cnic.trim() } : {}),
      address: address.trim(),
      customer_kind: customerKind,
      is_active: isActive,
      ...(canEmployeesView ? { assigned_employee_id: assignedEmployeeId === "__unassigned__" ? null : assignedEmployeeId } : {}),
      distributor: distributor.trim(),
      package_speed: packageSpeed.trim(),
      package_list_price: packageListPrice === "" ? 0 : Number(packageListPrice),
      agreed_bill_amount: agreedBill === "" ? 0 : Number(agreedBill),
      installation_date: installDate || null,
      agreed_billing_date: agreedBillingDate || null,
      recharge_date: rechargeDate || null,
      recharge_status: rechargeStatus,
      recharge_days: rechargeStatus === "On Time" ? 0 : Math.max(0, Math.trunc(Number(rechargeDays || 0))),
      service_port: servicePort.trim() || "Unassigned",
      router_model: routerModel.trim(),
      olt_type: oltType.trim() || "Unassigned",
      olt_port: oltPort.trim() || "Unassigned",
      notes: notes.trim(),
    };

    try {
      let savedRow: Row | null = null;
      if (mode === "create") {
        const res = await api.create("customers", body, keyRef.current);
        savedRow = res.row;
      } else if (row) {
        savedRow = await api.update("customers", row.id, { ...body, version: latestVersionRef.current ?? row.version });
      }

      if (savedRow && !limitedVisibility && (dirtyFront || dirtyBack)) {
        const imgPayload: CnicImagesPayload = { version: savedRow.version };
        if (dirtyFront) imgPayload.cnic_front_image = cnicFront;
        if (dirtyBack) imgPayload.cnic_back_image = cnicBack;
        try {
          await saveCustomerCnicImages(savedRow.id, imgPayload);
        } catch (imgErr) {
          onSaved();
          toast.error(`Customer saved, but CNIC images failed: ${messageFor(imgErr)}`);
          onOpenChange(false);
          return;
        }
      }

      toast.success(mode === "create" ? "Customer added." : "Customer updated.");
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
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Add customer" : `Edit ${String(row?.name ?? "customer")}`}</DialogTitle>
          <DialogDescription>Customer profile, distributor tag, package billing, recharge timing, and custom OLT/port assignment.</DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <form className="space-y-5" onSubmit={(e) => void handleSubmit(e)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="c-code">Customer ID<span className="text-destructive">*</span></Label>
              <Input id="c-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. C-101" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-kind">Customer Section</Label>
              <Select value={customerKind} onValueChange={setCustomerKind}>
                <SelectTrigger id="c-kind" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {customerKinds.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-name">Client Name<span className="text-destructive">*</span></Label>
              <Input id="c-name" value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-phone">Client Phone Number</Label>
              <Input id="c-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03xx-xxxxxxx" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-dist">Distributor Tag / Label (Custom)</Label>
              <Input
                id="c-dist"
                value={distributor}
                list="distributor-suggestions"
                maxLength={120}
                onChange={(e) => setDistributor(e.target.value)}
                placeholder="e.g. Direct ConnecTEL or Sub-Dealer"
              />
              <datalist id="distributor-suggestions">
                {distributors.map((d) => <option key={d} value={d} />)}
              </datalist>
            </div>
            <div className="flex items-end">
              <label className="flex w-full cursor-pointer items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm">
                <Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(Boolean(v))} />
                Active Customer Connection
              </label>
            </div>
            {canEmployeesView ? (
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="c-collector">Assigned Staff (Employee)</Label>
                <Select value={assignedEmployeeId} onValueChange={setAssignedEmployeeId}>
                  <SelectTrigger id="c-collector" className="w-full"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__unassigned__">Unassigned</SelectItem>
                    {employees.map((emp) => (
                      <SelectItem key={emp.id} value={emp.id}>
                        {String(emp.name)}{emp.role_title ? ` — ${String(emp.role_title)}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="c-addr">Client Address</Label>
              <Textarea id="c-addr" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
            </div>
          </div>

          {!limitedVisibility ? (
            <CnicFields
              key={`${mode}:${row?.id ?? "new"}:${openSession}`}
              cnic={cnic}
              onCnicChange={setCnic}
              frontImage={cnicFront}
              backImage={cnicBack}
              hasFront={Boolean(cnicFront || (mode === "edit" && !dirtyFront && row?.has_cnic_front))}
              hasBack={Boolean(cnicBack || (mode === "edit" && !dirtyBack && row?.has_cnic_back))}
              onFrontImageChange={(val) => {
                setCnicFront(val);
                setDirtyFront(true);
                dirtyFrontRef.current = true;
              }}
              onBackImageChange={(val) => {
                setCnicBack(val);
                setDirtyBack(true);
                dirtyBackRef.current = true;
              }}
              loadingImages={loadingCnicImages}
              limited={limitedVisibility}
              disabled={pending}
              submitted={submitted}
              maskedUnchanged={maskedUnchanged}
              defaultOpen={mode === "edit" && Boolean(initialCnicOpen)}
              cnicInputRef={cnicInputRef}
            />
          ) : null}

          <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Package, Billing &amp; Recharge</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="c-pkg">Bandwidth / Package</Label>
                <Input id="c-pkg" value={packageSpeed} onChange={(e) => setPackageSpeed(e.target.value)} placeholder="e.g. 10 Mbps" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-list">Standard Package Price (Rs)</Label>
                <Input id="c-list" type="number" min="0" step="0.01" value={packageListPrice} onChange={(e) => setPackageListPrice(e.target.value)} placeholder="e.g. 3000" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-agreed">Agreed Bill Amount (Rs)</Label>
                <Input id="c-agreed" type="number" min="0" step="0.01" value={agreedBill} onChange={(e) => setAgreedBill(e.target.value)} placeholder="e.g. 4000" />
              </div>
            </div>
            {uplift > 0 ? (
              <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                Dedicated / Random sale uplift: +{money(uplift)} above standard package rate.
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="c-inst">Date of Installation</Label>
                <Input id="c-inst" type="date" value={installDate} onChange={(e) => setInstallDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-abd">Agreed Billing Date</Label>
                <Input id="c-abd" type="date" value={agreedBillingDate} onChange={(e) => setAgreedBillingDate(e.target.value)} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="c-rdate">Recharge Date</Label>
                <Input id="c-rdate" type="date" value={rechargeDate} onChange={(e) => onRechargeDateChange(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-rstat">Recharge Timing</Label>
                <Select value={rechargeStatus} onValueChange={setRechargeStatus}>
                  <SelectTrigger id="c-rstat" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{rechargeStatuses.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-rdays">{rechargeStatus === "Advance" ? "Advance Days" : rechargeStatus === "Late" ? "Late Days" : "Days Offset"}</Label>
                <Input
                  id="c-rdays" type="number" min="0" max="365"
                  disabled={rechargeStatus === "On Time"}
                  value={rechargeDays}
                  onChange={(e) => setRechargeDays(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Ports, Router &amp; OLT Assignment (Customizable)</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <CustomOptionSelect
                id="c-sp"
                label="Service Port"
                value={servicePort}
                options={servicePorts}
                placeholder="Type custom service port…"
                onChange={setServicePort}
              />
              <div className="space-y-1.5">
                <Label htmlFor="c-router">Router at Client</Label>
                <Input id="c-router" value={routerModel} onChange={(e) => setRouterModel(e.target.value)} placeholder="e.g. Huawei HG8145" />
              </div>
              <CustomOptionSelect
                id="c-olt"
                label="Service On (OLT Type)"
                value={oltType}
                options={oltTypes}
                placeholder="Type custom OLT type…"
                onChange={(nextOlt) => {
                  setOltType(nextOlt);
                  const targetPorts = meta?.olt_ports_by_type?.[nextOlt] ?? allOltPorts;
                  if (oltPort && oltPort !== "Unassigned" && !targetPorts.includes(oltPort)) {
                    setOltPort("Unassigned");
                  }
                }}
              />
              <CustomOptionSelect
                id="c-oltp"
                label={oltType && oltType !== "Unassigned" ? `${oltType} PON / OLT Port` : "OLT Port"}
                value={oltPort}
                options={
                  oltType && oltType !== "Unassigned" && meta?.olt_ports_by_type?.[oltType]
                    ? meta.olt_ports_by_type[oltType]
                    : allOltPorts
                }
                placeholder={`Type custom ${oltType !== "Unassigned" ? oltType : "OLT"} port…`}
                onChange={setOltPort}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="c-notes">Notes</Label>
            <Input id="c-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              {mode === "create" ? "Add customer" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MigratePackageDialog({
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
  const [date, setDate] = useState(todayISO());
  const [newPackage, setNewPackage] = useState("");
  const [newListPrice, setNewListPrice] = useState("");
  const [newAgreedBill, setNewAgreedBill] = useState("");
  const [invoiceNow, setInvoiceNow] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string>(newIdempotencyKey());

  const oldPackage = String(customer.package_speed || "");
  const oldBill = num(customer.agreed_bill_amount);
  const impact = Number(newAgreedBill || 0) - oldBill;

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setDate(todayISO());
    setNewPackage(oldPackage);
    setNewListPrice(num(customer.package_list_price) > 0 ? String(customer.package_list_price) : "");
    setNewAgreedBill(oldBill > 0 ? String(oldBill) : "");
    setInvoiceNow("");
    setNotes("");
    setError(null);
  }, [open, customer, oldPackage, oldBill]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newPackage.trim()) { setError("Enter the new package speed."); return; }
    const nextBill = Number(newAgreedBill);
    if (!Number.isFinite(nextBill) || nextBill < 0) { setError("Enter a valid new agreed bill."); return; }

    setPending(true);
    setError(null);
    try {
      await api.update("customers", customer.id, {
        version: customer.version,
        package_speed: newPackage.trim(),
        package_list_price: newListPrice === "" ? 0 : Number(newListPrice),
        agreed_bill_amount: nextBill,
      });
      await api.create("ledger", {
        date,
        customer_id: customer.id,
        entry_type: "Invoice",
        charge_kind: "Package Migration",
        due_date: customer.agreed_billing_date ?? date,
        bill_amount: invoiceNow === "" ? 0 : Number(invoiceNow),
        payment_amount: 0,
        package_from: oldPackage || "Previous",
        package_to: newPackage.trim(),
        amount_impact: impact,
        notes: notes.trim() || `${oldPackage || "Previous"} → ${newPackage.trim()}`,
      }, keyRef.current);
      toast.success("Package migrated & recovery impact updated.");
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Migrate Package — {String(customer.name)}</DialogTitle>
          <DialogDescription>
            Current: {oldPackage || "—"} at {money(oldBill)}. Updates customer rate &amp; logs monthly recovery impact on Dashboard.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}

        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void handleSubmit(e)}>
          <div className="space-y-1.5">
            <Label htmlFor="mp-date">Migration Date<span className="text-destructive">*</span></Label>
            <Input id="mp-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mp-pkg">New Package Speed<span className="text-destructive">*</span></Label>
            <Input id="mp-pkg" value={newPackage} onChange={(e) => setNewPackage(e.target.value)} placeholder="e.g. 10 Mbps" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mp-list">New List Price (Rs)</Label>
            <Input id="mp-list" type="number" min="0" step="0.01" value={newListPrice} onChange={(e) => setNewListPrice(e.target.value)} placeholder="e.g. 3000" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mp-agreed">New Agreed Bill (Rs)<span className="text-destructive">*</span></Label>
            <Input id="mp-agreed" type="number" min="0" step="0.01" value={newAgreedBill} onChange={(e) => setNewAgreedBill(e.target.value)} required />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
              Monthly recovery impact:{" "}
              <span className={cn("font-semibold tabular-nums", impact < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400")}>
                {impact > 0 ? "+" : ""}{money(impact)}
              </span>{" "}
              ({impact > 0 ? "Increase / Izafa" : impact < 0 ? "Decrease / Kami" : "No change"})
            </div>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="mp-inv">Immediate Upgrade Charge / Difference Invoice (Rs, optional)</Label>
            <Input id="mp-inv" type="number" min="0" step="0.01" value={invoiceNow} onChange={(e) => setInvoiceNow(e.target.value)} placeholder="0 (leave 0 if applies from next cycle)" />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="mp-notes">Notes</Label>
            <Input id="mp-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Client upgraded 4 Mbps to 10 Mbps" />
          </div>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : null}
              Save Migration
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
