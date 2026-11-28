import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight, CheckCircle2, Contact, Eye, Loader2, MoreHorizontal, Network,
  Pencil, Plus, RefreshCw, Router, Search, Trash2, TriangleAlert, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, ApiError, messageFor, newIdempotencyKey } from "@/lib/api";
import { formatDate, money, num, todayISO } from "@/lib/format";
import type { OutstandingRow, Row } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { QuickPaymentDialog } from "@/components/LedgerDialogs";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const ALL = "__all__";

export function Customers() {
  const { can, meta } = useAuth();
  const canView = can("customers", "view");
  const canCreate = can("customers", "create");
  const canEdit = can("customers", "edit");
  const canDelete = can("customers", "delete");
  const canLedgerCreate = can("ledger", "create");

  const [rows, setRows] = useState<Row[]>([]);
  const [balances, setBalances] = useState<OutstandingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [segment, setSegment] = useState("all");
  const [includeVoided, setIncludeVoided] = useState(false);

  const [servicePortFilter, setServicePortFilter] = useState(ALL);
  const [oltTypeFilter, setOltTypeFilter] = useState(ALL);
  const [oltPortFilter, setOltPortFilter] = useState(ALL);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editRow, setEditRow] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);
  const [migrateTarget, setMigrateTarget] = useState<Row | null>(null);
  const [payCustomerId, setPayCustomerId] = useState<string | undefined>(undefined);
  const [payOpen, setPayOpen] = useState(false);

  const load = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    setError(null);
    try {
      const [custs, out] = await Promise.all([
        api.list("customers", { include_voided: includeVoided ? true : undefined }),
        api.outstanding().catch(() => ({ rows: [] as OutstandingRow[], total: 0 })),
      ]);
      setRows(custs);
      setBalances(out.rows);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [canView, includeVoided]);

  useEffect(() => { void load(); }, [load]);

  const balanceMap = useMemo(() => new Map(balances.map((b) => [b.customer_id, b])), [balances]);

  const stats = useMemo(() => {
    const active = rows.filter((r) => !r.voided);
    const totalAgreed = active.reduce((acc, r) => acc + num(r.agreed_bill_amount), 0);
    const customUplift = active.reduce((acc, r) => {
      const list = num(r.package_list_price);
      const agreed = num(r.agreed_bill_amount);
      return acc + (list > 0 && agreed > list ? agreed - list : 0);
    }, 0);
    const byServicePort: Record<string, number> = {};
    const byOlt: Record<string, number> = {};
    for (const r of active) {
      const sp = String(r.service_port || "Unassigned");
      byServicePort[sp] = (byServicePort[sp] ?? 0) + 1;
      const ot = String(r.olt_type || "Unassigned");
      byOlt[ot] = (byOlt[ot] ?? 0) + 1;
    }
    return {
      total: active.length,
      existing: active.filter((r) => (r.customer_kind || "Existing") === "Existing").length,
      newCount: active.filter((r) => r.customer_kind === "New").length,
      shifted: active.filter((r) => r.customer_kind === "Shifted").length,
      totalAgreed,
      customUplift,
      byServicePort,
      byOlt,
    };
  }, [rows]);

  const visibleCollective = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (segment !== "all" && String(r.customer_kind || "Existing") !== segment) return false;
      if (!q) return true;
      const text = [
        r.code, r.name, r.phone, r.address, r.package_speed, r.router_model, r.service_port, r.olt_type, r.notes,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [rows, segment, search]);

  const visiblePorts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => !r.voided).filter((r) => {
      if (servicePortFilter !== ALL && String(r.service_port || "Unassigned") !== servicePortFilter) return false;
      if (oltTypeFilter !== ALL && String(r.olt_type || "Unassigned") !== oltTypeFilter) return false;
      if (oltPortFilter !== ALL && String(r.olt_port || "Unassigned") !== oltPortFilter) return false;
      if (!q) return true;
      const text = [
        r.code, r.name, r.phone, r.package_speed, r.router_model, r.service_port, r.olt_type, r.olt_port,
      ].map((v) => String(v ?? "")).join(" ").toLowerCase();
      return text.includes(q);
    });
  }, [rows, servicePortFilter, oltTypeFilter, oltPortFilter, search]);

  if (!canView) return <Forbidden section="Customers" />;

  const customerKinds = meta?.customer_kinds ?? ["Existing", "New", "Shifted"];
  const servicePorts = meta?.service_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"];
  const oltTypes = meta?.olt_types ?? ["Unassigned", "GPON", "EPON"];
  const oltPorts = meta?.olt_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3"];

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
  async function confirmVoid() {
    if (!voidTarget) return;
    await api.voidRow("customers", voidTarget.id);
    toast.success("Customer voided.");
    setVoidTarget(null);
    await load();
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Customers"
        badge={`${stats.total} active`}
        description="Collective customer directory, billing dates, package rates, and OLT / service port assignments."
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh">
              <RefreshCw />
            </Button>
            {canCreate ? <Button onClick={openCreate}><Plus /> Add customer</Button> : null}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <KpiCard
          label="Active Customers"
          value={String(stats.total)}
          icon={Contact}
          loading={loading}
          hint={`Existing ${stats.existing} · New ${stats.newCount} · Shifted ${stats.shifted}`}
        />
        <KpiCard
          label="Monthly Agreed Billing"
          value={money(stats.totalAgreed)}
          icon={Wallet}
          tone="positive"
          loading={loading}
          hint={stats.customUplift > 0 ? `Includes +${money(stats.customUplift)} dedicated uplift` : "Standard agreed billing"}
        />
        <KpiCard
          label="GPON / EPON Split"
          value={`${stats.byOlt.GPON ?? 0} GPON · ${stats.byOlt.EPON ?? 0} EPON`}
          icon={Network}
          tone="info"
          loading={loading}
          hint={`${stats.byOlt.Unassigned ?? 0} unassigned OLT`}
        />
        <KpiCard
          label="Service Ports (1–4)"
          value={`${stats.total - (stats.byServicePort.Unassigned ?? 0)} Assigned`}
          icon={Router}
          tone="info"
          loading={loading}
          hint={`P1:${stats.byServicePort["Port 1"] ?? 0} · P2:${stats.byServicePort["Port 2"] ?? 0} · P3:${stats.byServicePort["Port 3"] ?? 0} · P4:${stats.byServicePort["Port 4"] ?? 0}`}
        />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger value="all">All Customers ({rows.filter((r) => !r.voided).length})</TabsTrigger>
            <TabsTrigger value="ports">Ports &amp; OLT / Router</TabsTrigger>
          </TabsList>

          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, name, phone, address, router…"
              className="pl-9"
              aria-label="Search customers"
            />
          </div>
        </div>

        <TabsContent value="all" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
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

          <Card className="gap-0 overflow-hidden py-0 shadow-xs">
            {loading ? (
              <Loading />
            ) : error ? (
              <ErrorState message={error} onRetry={() => void load()} />
            ) : visibleCollective.length === 0 ? (
              <EmptyState
                title={search || segment !== "all" ? "No matching customers" : "No customers yet"}
                description={search || segment !== "all" ? "Try clearing your search or filter." : "Add your first customer to start billing."}
                action={canCreate && !search && segment === "all" ? <Button size="sm" onClick={openCreate}><Plus /> Add customer</Button> : undefined}
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Customer ID</TableHead>
                      <TableHead>Client Name &amp; Phone</TableHead>
                      <TableHead className="hidden md:table-cell">Address</TableHead>
                      <TableHead>Package</TableHead>
                      <TableHead className="hidden md:table-cell">Installed</TableHead>
                      <TableHead className="hidden md:table-cell">Agreed Billing</TableHead>
                      <TableHead className="hidden sm:table-cell">Due Date</TableHead>
                      <TableHead className="text-right">Agreed Bill</TableHead>
                      <TableHead className="text-right">Pending</TableHead>
                      <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleCollective.map((r) => {
                      const bal = balanceMap.get(r.id);
                      const listPrice = num(r.package_list_price);
                      const agreed = num(r.agreed_bill_amount);
                      const uplift = listPrice > 0 && agreed > listPrice ? agreed - listPrice : 0;
                      const pendingAmt = bal?.outstanding ?? 0;

                      return (
                        <TableRow key={r.id} className={cn(Boolean(r.voided) && "opacity-55")}>
                          <TableCell className="align-top">
                            <span className="block font-medium">{String(r.code ?? "")}</span>
                            <StatusBadge value={String(r.customer_kind || "Existing")} className="mt-1 text-[11px]" />
                          </TableCell>
                          <TableCell className="align-top">
                            <span className="block font-medium">{String(r.name ?? "")}</span>
                            <span className="block text-xs text-muted-foreground">{String(r.phone || "—")}</span>
                            <span className="mt-0.5 block text-xs text-muted-foreground md:hidden">{String(r.address || "")}</span>
                          </TableCell>
                          <TableCell className="hidden max-w-[24ch] truncate align-top text-sm text-muted-foreground md:table-cell" title={String(r.address ?? "")}>
                            {String(r.address || "—")}
                          </TableCell>
                          <TableCell className="align-top">
                            <span className="block font-medium">{String(r.package_speed || "—")}</span>
                            {uplift > 0 ? (
                              <Badge variant="outline" className="mt-1 border-emerald-500/25 bg-emerald-500/10 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                +{money(uplift)} dedicated
                              </Badge>
                            ) : listPrice > 0 ? (
                              <span className="block text-xs text-muted-foreground">List {money(listPrice)}</span>
                            ) : null}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap align-top text-sm md:table-cell">
                            {formatDate(r.installation_date)}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap align-top text-sm md:table-cell">
                            {formatDate(r.agreed_billing_date)}
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap align-top text-sm sm:table-cell">
                            {formatDate(r.due_date)}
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
                          <TableCell className="text-right align-top">
                            {!r.voided && (canEdit || canDelete || canLedgerCreate) ? (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon-sm" aria-label="Customer actions"><MoreHorizontal /></Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {canEdit ? <DropdownMenuItem onClick={() => openEdit(r)}><Pencil /> Edit customer</DropdownMenuItem> : null}
                                  {canEdit && canLedgerCreate ? (
                                    <DropdownMenuItem onClick={() => setMigrateTarget(r)}><ArrowUpRight /> Migrate package</DropdownMenuItem>
                                  ) : null}
                                  {canLedgerCreate ? (
                                    <DropdownMenuItem onClick={() => { setPayCustomerId(r.id); setPayOpen(true); }}>
                                      <Wallet /> Receive payment
                                    </DropdownMenuItem>
                                  ) : null}
                                  {canDelete ? (
                                    <DropdownMenuItem variant="destructive" onClick={() => setVoidTarget(r)}><Trash2 /> Void</DropdownMenuItem>
                                  ) : null}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            ) : null}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="ports" className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {servicePorts.filter((p) => p !== "Unassigned").map((port) => {
              const count = stats.byServicePort[port] ?? 0;
              const active = servicePortFilter === port;
              return (
                <Button
                  key={port} size="sm" variant={active ? "secondary" : "outline"} className="h-8"
                  onClick={() => setServicePortFilter(active ? ALL : port)}
                >
                  Service {port}: <span className="ml-1 font-semibold">{count}</span>
                </Button>
              );
            })}
            {oltTypes.filter((t) => t !== "Unassigned").map((olt) => {
              const count = stats.byOlt[olt] ?? 0;
              const active = oltTypeFilter === olt;
              return (
                <Button
                  key={olt} size="sm" variant={active ? "secondary" : "outline"} className="h-8"
                  onClick={() => setOltTypeFilter(active ? ALL : olt)}
                >
                  {olt}: <span className="ml-1 font-semibold">{count}</span>
                </Button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={servicePortFilter} onValueChange={setServicePortFilter}>
              <SelectTrigger className="h-8 w-44"><SelectValue placeholder="Service port" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All Service Ports</SelectItem>
                {servicePorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={oltTypeFilter} onValueChange={setOltTypeFilter}>
              <SelectTrigger className="h-8 w-40"><SelectValue placeholder="GPON / EPON" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All Service Types</SelectItem>
                {oltTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={oltPortFilter} onValueChange={setOltPortFilter}>
              <SelectTrigger className="h-8 w-40"><SelectValue placeholder="OLT port" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All OLT Ports (1–3)</SelectItem>
                {oltPorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
              </SelectContent>
            </Select>
            {(servicePortFilter !== ALL || oltTypeFilter !== ALL || oltPortFilter !== ALL) ? (
              <Button variant="ghost" size="sm" className="h-8" onClick={() => { setServicePortFilter(ALL); setOltTypeFilter(ALL); setOltPortFilter(ALL); }}>
                Reset filters
              </Button>
            ) : null}
          </div>

          <Card className="gap-0 overflow-hidden py-0 shadow-xs">
            {loading ? (
              <Loading />
            ) : visiblePorts.length === 0 ? (
              <EmptyState title="No matching port assignments" description="Try adjusting the port or OLT filters." />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Customer ID</TableHead>
                      <TableHead>Client Name &amp; Phone</TableHead>
                      <TableHead>Package</TableHead>
                      <TableHead>Service Port (1–4)</TableHead>
                      <TableHead>Client Router</TableHead>
                      <TableHead>Service On (GPON / EPON)</TableHead>
                      <TableHead>OLT Port (1–3)</TableHead>
                      {canEdit ? <TableHead className="w-px"><span className="sr-only">Actions</span></TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visiblePorts.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-medium">{String(r.code ?? "")}</TableCell>
                        <TableCell>
                          <span className="block font-medium">{String(r.name ?? "")}</span>
                          <span className="block text-xs text-muted-foreground">{String(r.phone || "—")}</span>
                        </TableCell>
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
          </Card>
        </TabsContent>
      </Tabs>

      {(canCreate || canEdit) ? (
        <CustomerDialog
          open={formOpen}
          onOpenChange={setFormOpen}
          mode={formMode}
          row={editRow}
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
    </div>
  );
}

function CustomerDialog({
  open,
  onOpenChange,
  mode,
  row,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  row: Row | null;
  onSaved: () => void;
}) {
  const { meta } = useAuth();
  const customerKinds = meta?.customer_kinds ?? ["Existing", "New", "Shifted"];
  const servicePorts = meta?.service_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"];
  const oltTypes = meta?.olt_types ?? ["Unassigned", "GPON", "EPON"];
  const oltPorts = meta?.olt_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3"];
  const followups = meta?.followup_statuses ?? ["Pending", "Contacted", "Promised", "Cleared"];

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [customerKind, setCustomerKind] = useState("Existing");
  const [packageSpeed, setPackageSpeed] = useState("");
  const [packageListPrice, setPackageListPrice] = useState("");
  const [agreedBill, setAgreedBill] = useState("");
  const [installDate, setInstallDate] = useState("");
  const [agreedBillingDate, setAgreedBillingDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [servicePort, setServicePort] = useState("Unassigned");
  const [routerModel, setRouterModel] = useState("");
  const [oltType, setOltType] = useState("Unassigned");
  const [oltPort, setOltPort] = useState("Unassigned");
  const [followup, setFollowup] = useState("Pending");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const keyRef = useRef<string>(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    keyRef.current = newIdempotencyKey();
    setError(null);
    if (mode === "edit" && row) {
      setCode(String(row.code ?? ""));
      setName(String(row.name ?? ""));
      setPhone(String(row.phone ?? ""));
      setAddress(String(row.address ?? ""));
      setCustomerKind(String(row.customer_kind || "Existing"));
      setPackageSpeed(String(row.package_speed ?? ""));
      setPackageListPrice(num(row.package_list_price) > 0 ? String(row.package_list_price) : "");
      setAgreedBill(num(row.agreed_bill_amount) > 0 ? String(row.agreed_bill_amount) : "");
      setInstallDate(String(row.installation_date ?? ""));
      setAgreedBillingDate(String(row.agreed_billing_date ?? ""));
      setDueDate(String(row.due_date ?? ""));
      setServicePort(String(row.service_port || "Unassigned"));
      setRouterModel(String(row.router_model ?? ""));
      setOltType(String(row.olt_type || "Unassigned"));
      setOltPort(String(row.olt_port || "Unassigned"));
      setFollowup(String(row.followup_status || "Pending"));
      setNotes(String(row.notes ?? ""));
    } else {
      const today = todayISO();
      setCode("");
      setName("");
      setPhone("");
      setAddress("");
      setCustomerKind("Existing");
      setPackageSpeed("");
      setPackageListPrice("");
      setAgreedBill("");
      setInstallDate(today);
      setAgreedBillingDate(today);
      setDueDate(today);
      setServicePort("Unassigned");
      setRouterModel("");
      setOltType("Unassigned");
      setOltPort("Unassigned");
      setFollowup("Pending");
      setNotes("");
    }
  }, [open, mode, row]);

  const listNum = num(packageListPrice);
  const agreedNum = num(agreedBill);
  const uplift = listNum > 0 && agreedNum > listNum ? agreedNum - listNum : 0;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim() || !name.trim()) {
      setError("Customer ID and Client Name are required.");
      return;
    }
    setPending(true);
    setError(null);
    const body = {
      code: code.trim(),
      name: name.trim(),
      phone: phone.trim(),
      address: address.trim(),
      customer_kind: customerKind,
      package_speed: packageSpeed.trim(),
      package_list_price: packageListPrice === "" ? 0 : Number(packageListPrice),
      agreed_bill_amount: agreedBill === "" ? 0 : Number(agreedBill),
      installation_date: installDate || null,
      agreed_billing_date: agreedBillingDate || null,
      due_date: dueDate || null,
      service_port: servicePort,
      router_model: routerModel.trim(),
      olt_type: oltType,
      olt_port: oltPort,
      followup_status: followup,
      notes: notes.trim(),
    };

    try {
      if (mode === "create") {
        await api.create("customers", body, keyRef.current);
        toast.success("Customer added.");
      } else if (row) {
        await api.update("customers", row.id, { ...body, version: row.version });
        toast.success("Customer updated.");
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
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Add customer" : `Edit ${String(row?.name ?? "customer")}`}</DialogTitle>
          <DialogDescription>Collective customer profile, package billing, dates, and OLT / service port details.</DialogDescription>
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
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="c-addr">Client Address</Label>
              <Textarea id="c-addr" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
            </div>
          </div>

          <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Package, Billing &amp; Dates</p>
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
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="c-inst">Date of Installation</Label>
                <Input id="c-inst" type="date" value={installDate} onChange={(e) => setInstallDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-abd">Agreed Billing Date</Label>
                <Input id="c-abd" type="date" value={agreedBillingDate} onChange={(e) => setAgreedBillingDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-due">Due Date</Label>
                <Input id="c-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Ports, Router &amp; OLT Assignment</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="c-sp">Service Port (1–4)</Label>
                <Select value={servicePort} onValueChange={setServicePort}>
                  <SelectTrigger id="c-sp" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{servicePorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-router">Router at Client</Label>
                <Input id="c-router" value={routerModel} onChange={(e) => setRouterModel(e.target.value)} placeholder="e.g. Huawei HG8145" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-olt">Service On (GPON / EPON)</Label>
                <Select value={oltType} onValueChange={setOltType}>
                  <SelectTrigger id="c-olt" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{oltTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="c-oltp">OLT Port (1–3)</Label>
                <Select value={oltPort} onValueChange={setOltPort}>
                  <SelectTrigger id="c-oltp" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{oltPorts.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="c-fup">Follow-up Status</Label>
              <Select value={followup} onValueChange={setFollowup}>
                <SelectTrigger id="c-fup" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{followups.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-notes">Notes</Label>
              <Input id="c-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
            </div>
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
        due_date: customer.due_date ?? customer.agreed_billing_date ?? date,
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
