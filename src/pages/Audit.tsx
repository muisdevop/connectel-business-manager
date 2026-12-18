import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronRight, History, RefreshCw } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { roleLabel } from "@/lib/roles";
import type { AuditEvent, AuditReport } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { EmptyState, ErrorState, Forbidden, Loading } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const modules: Record<string, string> = {
  income: "Income", expenses: "Expenses", cashbook: "Cashbook", ledger: "Customer ledger",
  salaries: "Salaries", stock: "Stock", customers: "Customers", items: "Items", employees: "Employees",
  salary_liabilities: "Salary liabilities", daily_salary_accrual: "Salary accruals", daily_reconciliation: "Registers & shifts",
  accounts: "Cash & bank accounts", register_transfers: "Handovers & transfers", journal_entries: "General journal",
  users: "Users", sessions: "Sign-ins", settings: "Settings", administration: "Administration",
};
const actions: Record<string, string> = {
  approved: "Approved", accepted: "Accepted", rejected: "Rejected", created: "Created", updated: "Updated", voided: "Voided", deleted: "Deleted", restored: "Restored", assigned: "Assignment changed",
  opened: "Opened", closed: "Closed", reopened: "Reopened", reversed: "Reversed",
  deactivated: "Deactivated", reactivated: "Reactivated", login: "Signed in", login_failed: "Sign-in failed", logout: "Signed out",
  seeded: "Imported", cleared: "Cleared",
};
const auditRoles: Record<string, string> = {
  admin: roleLabel("admin"),
  cashier: roleLabel("cashier"),
  custom: roleLabel("custom"),
  unauthenticated: "Unauthenticated",
};
const time = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "medium",
});
const initial = { q: "", resource: "", action: "", actor_role: "", from: "", to: "", offset: 0, limit: 50 };

export function Audit() {
  const { can, user } = useAuth();
  const allowed = can("audit", "view") && !user?.assigned_customers_only;
  const [report, setReport] = useState<AuditReport | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const loadedRef = useRef(false);
  const [filters, setFilters] = useState(initial);
  const change = (next: Partial<typeof initial>) => setFilters((old) => ({ ...old, offset: 0, ...next }));
  const refresh = () => setFilters({ ...filters });
  const { from, to, limit, offset } = filters;
  const invalid = Boolean(from && to && from > to);

  useEffect(() => {
    if (!allowed || invalid) return;
    const controller = new AbortController();
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setError("");
    } else {
      setRefreshing(true);
    }
    const timer = window.setTimeout(async () => {
      try {
        const data = await api.audit(filters, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
        if (!controller.signal.aborted) {
          loadedRef.current = true;
          setReport(data);
          setError("");
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg = messageFor(err);
          if (isInitial) setError(msg);
          else toast.error(msg);
        }
      } finally {
        if (!controller.signal.aborted) setRefreshing(false);
      }
    }, filters.q ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [allowed, filters, invalid]);

  if (!allowed) return <Forbidden section="Audit Trail" />;
  return (
    <div className="space-y-5">
      <PageHeader title="Audit Trail" description="Changes within your access level, newest first. Times are in Pakistan Standard Time."
        actions={<Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}><RefreshCw className={refreshing ? "animate-spin" : undefined} /> Refresh</Button>} />
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-9 min-w-0 flex-1 basis-48" aria-label="Search audit history" placeholder="Search username, entry or record ID"
          value={filters.q} onChange={(e) => change({ q: e.target.value })} />
        {(["resource", "action", "actor_role"] as const).map((key) => {
          const items = key === "resource" ? modules : key === "action" ? actions : auditRoles;
          const title = key === "resource" ? "All modules" : key === "action" ? "All actions" : "All roles";
          const ariaLabel = key === "actor_role" ? "Filter by role" : title;
          return (
            <Select key={key} value={filters[key] || "all"} onValueChange={(v) => change({ [key]: v === "all" ? "" : v })}>
              <SelectTrigger className="min-w-[130px] max-w-full flex-1 sm:w-44 sm:flex-none" aria-label={ariaLabel}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{title}</SelectItem>
                {Object.entries(items).map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
          );
        })}
        <Button variant="ghost" size="sm" onClick={() => setFilters(initial)}>Reset</Button>
      </div>
      <DateRangeFilter from={from} to={to} onChange={(f, t) => change({ from: f, to: t })} />
      <Card className="gap-0 overflow-hidden py-0">
        {invalid ? <ErrorState message="Choose an end date on or after the start date." />
          : error ? <ErrorState message={error} onRetry={refresh} />
          : !report ? <Loading />
          : report.rows.length === 0 ? <EmptyState title="No matching events" description="New changes will appear here as your team works." icon={<History />} />
          : <ul className="divide-y">{report.rows.map((event) => <AuditRow key={event.id} event={event} />)}</ul>}
      </Card>
      {report && !invalid && report.total > 0 && (
        <div className="flex items-center justify-between text-sm">
          <span>{offset + 1}–{offset + report.rows.length} of {report.total} events</span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={!offset} onClick={() => change({ offset: offset - limit })}>Previous</Button>
            <Button size="sm" variant="outline" disabled={offset + limit >= report.total} onClick={() => change({ offset: offset + limit })}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function display(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

function AuditRow({ event }: { event: AuditEvent }) {
  const changes = Object.entries(event.changes);
  return (
    <li>
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-muted/50">
          <ChevronRight className="size-4 shrink-0 group-open:rotate-90" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={event.action === "voided" || event.action === "deleted" || event.action === "cleared" || event.action === "login_failed" ? "destructive" : "secondary"}>{actions[event.action] ?? event.action}</Badge>
              <span className="font-medium">{modules[event.resource] ?? event.resource}</span>
              <span className="truncate text-muted-foreground">{event.label}</span>
            </div>
            <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
              <span>{event.actor}{event.action !== "login_failed" && " · " + roleLabel(event.actor_role)}</span>
              <time dateTime={event.at}>{time.format(new Date(event.at))}</time>
            </div>
          </div>
        </summary>
        <div className="space-y-2 border-t bg-muted/20 px-4 py-3 text-xs">
          <p className="break-all text-muted-foreground">Record {event.record_id}{event.version ? " · Version " + event.version : ""}</p>
          {changes.length > 0 && (
            <div className="grid grid-cols-[1fr_1fr_1fr] gap-2 break-words">
              <strong>Field</strong><strong>Before</strong><strong>After</strong>
              {changes.map(([key, values]) => (
                <div key={key} className="contents">
                  <span className="capitalize">{key.replaceAll("_", " ")}</span>
                  <span className="min-w-0 whitespace-pre-wrap text-muted-foreground">{display(values.before)}</span>
                  <span className="min-w-0 whitespace-pre-wrap font-medium">{display(values.after)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}
