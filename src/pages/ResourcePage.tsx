import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { money } from "@/lib/format";
import { RESOURCES, refLabel } from "@/lib/resources";
import { canEditRecord, roleLabel } from "@/lib/roles";
import type { Row } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { DataTable, type RefMaps } from "@/components/DataTable";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { ResourceFormDialog } from "@/components/ResourceFormDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  resolveRowRole, resolveRowUser, UserRoleFilterControls, useUserRoleFilter,
} from "@/components/TableFilterBar";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const SUMMARY: Record<string, { key: string; label: string }[]> = {
  income: [{ key: "service_amount", label: "Service" }, { key: "other_amount", label: "Other" }],
  expenses: [{ key: "amount", label: "Total" }],
  ledger: [{ key: "bill_amount", label: "Billed" }, { key: "payment_amount", label: "Collected" }],
  salaries: [{ key: "amount_paid", label: "Paid" }],
  stock: [{ key: "total_purchase", label: "Purchases" }],
  cashbook: [{ key: "cash_received", label: "Cash in" }, { key: "cash_paid", label: "Cash out" }],
};

export function ResourcePage({ resource }: { resource: string }) {
  const config = RESOURCES[resource];
  const { user, can, meta } = useAuth();
  const canView = can(config.module, "view");
  const canCreate = can(config.module, "create");
  const canEdit = can(config.module, "edit");
  const canDelete = can(config.module, "delete");

  const [rows, setRows] = useState<Row[]>([]);
  const [refMaps, setRefMaps] = useState<RefMaps>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedResourceRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const [segment, setSegment] = useState("all");

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editRow, setEditRow] = useState<Row | null>(null);
  const [voidTarget, setVoidTarget] = useState<Row | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    const seq = ++loadSeqRef.current;
    const isInitial = loadedResourceRef.current !== resource;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const data = await api.list(resource, {
        from: from || undefined, to: to || undefined, include_voided: includeVoided ? true : undefined,
      });
      const maps: RefMaps = {};
      for (const column of config.columns) {
        if (column.type === "ref" && column.refResource && !maps[column.refResource]) {
          const refRows = await api.list(column.refResource);
          maps[column.refResource] = new Map(refRows.map((r) => [r.id, refLabel(r)]));
        }
      }
      if (seq !== loadSeqRef.current) return;
      loadedResourceRef.current = resource;
      setRows(data);
      setRefMaps(maps);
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
  }, [resource, from, to, includeVoided, canView, config]);

  useEffect(() => { void load(); }, [load]);
  const userRole = useUserRoleFilter(rows);

  useEffect(() => {
    setSegment("all");
    userRole.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource]);

  const segmentChoices = useMemo(() => {
    if (!config.segmentField || !config.segmentOptions) return [] as string[];
    if (Array.isArray(config.segmentOptions)) return config.segmentOptions;
    return (meta?.[config.segmentOptions] as string[] | undefined) ?? [];
  }, [config, meta]);

  const visible = useMemo(() => {
    let filtered = userRole.filtered;
    if (config.segmentField && segment !== "all") {
      filtered = filtered.filter((row) => String(row[config.segmentField!] ?? "") === segment);
    }
    const q = search.trim().toLowerCase();
    if (!q) return filtered;
    return filtered.filter((row) => {
      const text = config.searchKeys.map((key) => String(row[key] ?? "")).join(" ");
      const refs = config.columns
        .filter((c) => c.type === "ref" && c.refResource)
        .map((c) => refMaps[c.refResource!]?.get(String(row[c.key])) ?? "")
        .join(" ");
      const actor = resolveRowUser(row);
      const role = resolveRowRole(row);
      return `${text} ${refs} ${actor} ${role} ${role ? roleLabel(role) : ""}`.toLowerCase().includes(q);
    });
  }, [userRole.filtered, search, config, refMaps, segment]);

  const totals = useMemo(() => {
    const fields = SUMMARY[resource];
    if (!fields) return null;
    return fields.map((field) => ({
      label: field.label,
      value: visible.reduce((acc, row) => acc + (Number(row[field.key]) || 0), 0),
    }));
  }, [visible, resource]);

  if (!canView) return <Forbidden section={config.label} />;

  const showActions = canEdit || canDelete;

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
    await api.voidRow(resource, voidTarget.id);
    toast.success(`${config.singular} voided.`);
    setVoidTarget(null);
    await load();
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={config.label}
        description={config.description}
        actions={
          <>
            <Button variant="outline" size="icon" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={refreshing}>
              <RefreshCw className={refreshing ? "animate-spin" : undefined} />
            </Button>
            {canCreate ? <Button onClick={openCreate}><Plus /> Add {config.singular}</Button> : null}
          </>
        }
      />

      {segmentChoices.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant={segment === "all" ? "secondary" : "outline"} className="h-8" onClick={() => setSegment("all")}>
            All
          </Button>
          {segmentChoices.map((option) => (
            <Button
              key={option} size="sm" className="h-8"
              variant={segment === option ? "secondary" : "outline"}
              onClick={() => setSegment(option)}
            >
              {option}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <UserRoleFilterControls
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={`Search ${config.label.toLowerCase()}…`}
            searchLabel={`Search ${config.label}`}
            userFilter={userRole.userFilter}
            onUserFilterChange={userRole.setUserFilter}
            users={userRole.users}
            roleFilter={userRole.roleFilter}
            onRoleFilterChange={userRole.setRoleFilter}
            roles={userRole.roles}
            className="flex-1"
          />
          <div className="flex flex-wrap items-center gap-2">
            {config.dateField ? <DateRangeFilter from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} /> : null}
            {canDelete ? (
              <Button
                variant={includeVoided ? "secondary" : "outline"} size="sm" className="h-8"
                onClick={() => setIncludeVoided((v) => !v)} aria-pressed={includeVoided}
              >
                <Eye /> {includeVoided ? "Hide voided" : "Show voided"}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {totals ? (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
          <span className="text-muted-foreground">{visible.length} {visible.length === 1 ? "entry" : "entries"}</span>
          {totals.map((total) => (
            <span key={total.label} className="text-muted-foreground">
              {total.label}: <span className="font-medium text-foreground tabular-nums">{money(total.value)}</span>
            </span>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{visible.length} {visible.length === 1 ? "record" : "records"}</p>
      )}

      <Card className="gap-0 overflow-hidden py-0">
        {loading ? (
          <Loading />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : visible.length === 0 ? (
          <EmptyState
            title={search || from || to || userRole.hasActiveFilter ? "No matching entries" : `No ${config.label.toLowerCase()} yet`}
            description={search || from || to || userRole.hasActiveFilter ? "Try adjusting your search, user/role filter, or date range." : canCreate ? `Add the first ${config.singular} to get started.` : "Entries will appear here once added."}
            action={canCreate && !search && !from && !to && !userRole.hasActiveFilter ? <Button size="sm" onClick={openCreate}><Plus /> Add {config.singular}</Button> : undefined}
          />
        ) : (
          <DataTable
            columns={config.columns}
            rows={visible}
            refMaps={refMaps}
            ariaLabel={config.label}
            showUserRole
            actions={showActions ? (row) => {
              const editable = canEditRecord(user, row, canEdit);
              const voidable = canDelete && !row.voided;
              if (!editable && !voidable) return null;
              return (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="Row actions"><MoreHorizontal /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {editable ? <DropdownMenuItem onClick={() => openEdit(row)}><Pencil /> Edit</DropdownMenuItem> : null}
                    {voidable ? <DropdownMenuItem variant="destructive" onClick={() => setVoidTarget(row)}><Trash2 /> Void</DropdownMenuItem> : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            } : undefined}
          />
        )}
      </Card>

      {canCreate || canEdit ? (
        <ResourceFormDialog
          resource={resource}
          open={formOpen}
          onOpenChange={setFormOpen}
          mode={formMode}
          row={editRow}
          onSaved={() => void load()}
          onStale={() => void load()}
          createDefaults={
            resource === "ledger" && user
              ? { received_by: user.display_name || user.username }
              : undefined
          }
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => { if (!open) setVoidTarget(null); }}
        title={`Void this ${config.singular}?`}
        description="Voiding hides the record from registers and reports but keeps it for the audit trail. This cannot be undone from the UI."
        confirmLabel="Void record"
        destructive
        onConfirm={confirmVoid}
      />
    </div>
  );
}