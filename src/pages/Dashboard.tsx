import { useState } from "react";
import {
  ArrowDownRight, ArrowUpRight, Banknote, ChevronLeft, ChevronRight, Coins,
  Contact, Cpu, Network, Receipt, Router, TrendingUp, Users, Wallet,
} from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { CashierReviews, CashierTotals } from "@/components/CashierReviews";
import { DailyReport } from "@/components/DailyReport";
import { useLiveDashboard } from "@/lib/useLiveDashboard";
import { currentMonth, formatDate, formatMonth, money, shiftMonth, todayISO } from "@/lib/format";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { StatusBadge } from "@/components/StatusBadge";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Link } from "@/lib/router";

function dueBadge(dueDate: string | null) {
  if (!dueDate) return null;
  const today = todayISO();
  if (dueDate < today) return <StatusBadge value="Overdue" className="text-[10px]" />;
  if (dueDate === today) return <StatusBadge value="Due today" className="text-[10px]" />;
  return null;
}

export function Dashboard() {
  const { can, user } = useAuth();
  const allowed = can("dashboard", "view");
  const [month, setMonth] = useState(currentMonth());
  const { data, loading, error, retry } = useLiveDashboard(month, allowed);
  const detailed = data && !data.limited;

  if (!allowed) return <Forbidden section="Dashboard" />;

  const migrationImpact = data?.migration_impact ?? 0;
  const migrationTone = migrationImpact >= 0 ? "positive" : "negative";
  const pendingsByDue = data?.pendings_by_due ?? [];
  const migrations = data?.migrations ?? [];
  const customSales = data?.custom_sales ?? [];
  const collectors = data?.received_by_collector ?? [];
  const counts = data?.customer_counts;
  const ports = data?.port_summary;
  const portTotals = ports?.port_totals;
  const servicePortStats = ports?.service_port_stats ?? [];
  const oltTypeStats = (ports?.olt_type_stats ?? []).filter(
    (g) => g.olt_type !== "Unassigned" || g.active_count > 0 || g.inactive_count > 0,
  );
  const serviceHint = servicePortStats
    .filter((s) => s.port !== "Unassigned" && s.active_count > 0)
    .slice(0, 4)
    .map((s) => `${s.port}: ${s.active_count}`)
    .join(" · ");
  const customOltsSummary = oltTypeStats
    .filter((g) => !["GPON", "EPON", "Unassigned"].includes(g.olt_type))
    .map((g) => `${g.olt_type}: ${g.active_count}`)
    .join(" · ");

  const cashAmt = data?.cash_received_mtd ?? 0;
  const bankAmt = data?.bank_received_mtd ?? 0;
  const receivedTotal = cashAmt + bankAmt;
  const cashPct = receivedTotal > 0 ? Math.round((cashAmt / receivedTotal) * 100) : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        badge={formatMonth(month)}
        description={user?.assigned_customers_only ? "Live updates for assigned customers and permitted financial entries." : user?.role === "custom" ? "Live updates for your financial entries." : "Live updates for financial entries at your role level and below."}
        actions={
          <div className="flex items-center gap-1.5 rounded-lg border bg-card p-1 shadow-2xs">
            <Button variant="ghost" size="icon-sm" onClick={() => setMonth((m) => shiftMonth(m, -1))} aria-label="Previous month">
              <ChevronLeft />
            </Button>
            <Input
              type="month" value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="h-7 w-[9.5rem] border-0 bg-transparent px-1 text-sm shadow-none focus-visible:ring-0"
              aria-label="Reporting month"
            />
            <Button variant="ghost" size="icon-sm" onClick={() => setMonth((m) => shiftMonth(m, 1))} aria-label="Next month">
              <ChevronRight />
            </Button>
            <Button variant="secondary" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setMonth(currentMonth())}>
              Today
            </Button>
          </div>
        }
      />

      {error ? (
        <Card><ErrorState message={error} onRetry={retry} /></Card>
      ) : (
        <>
          <CashierReviews revision={data} onChange={retry} />
          {data?.cashier_days && <CashierTotals days={data.cashier_days} />}
          {data?.daily && <DailyReport days={data.daily} month={month} />}
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            <KpiCard
              label="Total Received (MTD)"
              value={money(data?.received_mtd)}
              icon={Wallet}
              tone="positive"
              loading={loading}
              hint={`Service ${money(data?.service_income)} · Install/Other ${money(data?.other_income)}`}
            />
            <KpiCard
              label="Total Pending (Payable)"
              value={money(data?.pending_total)}
              icon={Receipt}
              tone={(data?.pending_total ?? 0) > 0 ? "warning" : "positive"}
              loading={loading}
              hint={`${counts?.pending_customers ?? 0} customer(s) with balance`}
            />
            <KpiCard
              label="Billed (Ledger MTD)"
              value={money(data?.billed_mtd)}
              icon={TrendingUp}
              tone="info"
              loading={loading}
              hint={`Ledger collected: ${money(data?.collected_mtd)}`}
            />
            <KpiCard
              label="Active Customers"
              value={String(counts?.total ?? 0)}
              icon={Contact}
              loading={loading}
              hint={`Existing ${counts?.existing ?? 0} · New ${counts?.new ?? 0} · Shifted ${counts?.shifted ?? 0}${(counts?.inactive ?? 0) > 0 ? ` · ${counts?.inactive} inactive` : ""}`}
            />
            <KpiCard
              label="Cash Received (MTD)"
              value={money(cashAmt)}
              icon={Banknote}
              tone="positive"
              loading={loading}
              hint={receivedTotal > 0 ? `${cashPct}% of collections` : "Cash collections"}
            />
            <KpiCard
              label="Account / Bank (MTD)"
              value={money(bankAmt)}
              icon={Coins}
              tone="info"
              loading={loading}
              hint={receivedTotal > 0 ? `${100 - cashPct}% via account / bank` : "Bank / account transfers"}
            />
            {detailed && <>
            <KpiCard
              label="Migration Impact"
              value={`${migrationImpact > 0 ? "+" : ""}${money(migrationImpact)}`}
              icon={migrationImpact >= 0 ? ArrowUpRight : ArrowDownRight}
              tone={migrationTone}
              loading={loading}
              hint={`${data?.migration_upgrade_count ?? 0} up (+${money(data?.migration_upgrade_impact)}) · ${data?.migration_downgrade_count ?? 0} down (${money(data?.migration_downgrade_impact)})`}
            />
            <KpiCard
              label="Dedicated / Random Uplift"
              value={`+${money(data?.custom_sale_uplift)}`}
              icon={TrendingUp}
              tone="positive"
              loading={loading}
              hint={`${customSales.length} customer(s) sold above package price`}
            />
            </>}
          </div>

          {detailed && <>
          {/* Network Infrastructure: Service Ports & Separate GPON / EPON OLT Port Stats */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold tracking-tight">Network &amp; Port Distribution</h2>
                <p className="text-xs text-muted-foreground">
                  Upstream Service Ports and separate GPON / EPON OLT PON port utilization, split load &amp; monthly billing.
                </p>
              </div>
              {can("customers", "view") ? (
                <Link to="/customers?tab=ports" className="text-xs font-medium text-primary underline-offset-4 hover:underline">
                  Open Ports &amp; OLT Matrix →
                </Link>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
              <KpiCard
                label="Service Ports Assigned"
                value={`${portTotals?.service_assigned ?? 0} / ${portTotals?.total_active ?? counts?.total ?? 0}`}
                icon={Router}
                tone="info"
                loading={loading}
                hint={serviceHint || "No service ports assigned yet"}
              />
              <KpiCard
                label="GPON OLT Subscribers"
                value={`${portTotals?.gpon_active ?? ports?.olt_types?.GPON ?? 0} ONTs`}
                icon={Network}
                tone="info"
                loading={loading}
                hint={`${portTotals?.gpon_ports_in_use ?? 0} PON port(s) · ${money(portTotals?.gpon_agreed_bill ?? 0)}/mo`}
              />
              <KpiCard
                label="EPON OLT Subscribers"
                value={`${portTotals?.epon_active ?? ports?.olt_types?.EPON ?? 0} ONUs`}
                icon={Cpu}
                tone="info"
                loading={loading}
                hint={`${portTotals?.epon_ports_in_use ?? 0} PON port(s) · ${money(portTotals?.epon_agreed_bill ?? 0)}/mo`}
              />
              <KpiCard
                label="Port Gaps / Other OLT"
                value={
                  (portTotals?.service_unassigned ?? 0) + (portTotals?.olt_unassigned ?? 0) > 0
                    ? `${portTotals?.service_unassigned ?? 0} Svc · ${portTotals?.olt_unassigned ?? 0} OLT`
                    : "All Assigned"
                }
                icon={Network}
                tone={(portTotals?.service_unassigned ?? 0) + (portTotals?.olt_unassigned ?? 0) > 0 ? "warning" : "positive"}
                loading={loading}
                hint={customOltsSummary || "Customers with Unassigned service or OLT port"}
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              {/* Upstream Service Ports Card */}
              <Card className="gap-0 overflow-hidden py-0">
                <CardHeader className="flex flex-row items-start justify-between gap-2 border-b bg-muted/35 py-3">
                  <div>
                    <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                      <Router className="size-4 text-primary" /> Service Ports
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Active clients per service / BNG port
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className="text-[11px] font-medium">
                    {portTotals?.service_assigned ?? 0} assigned
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-2.5 p-4">
                  {loading ? <Loading className="py-5" /> : servicePortStats.length === 0 ? (
                    <p className="py-5 text-center text-xs text-muted-foreground">No customer service port data yet.</p>
                  ) : servicePortStats.map((sp) => {
                    const totalRef = Math.max(1, portTotals?.total_active ?? 1);
                    const pct = Math.min(100, Math.round((sp.active_count / totalRef) * 100));
                    const targetHref = `/customers?tab=ports&service_port=${encodeURIComponent(sp.port)}`;
                    return (
                      <div key={sp.port} className="space-y-1.5 rounded-lg border border-border/75 bg-muted/15 px-3 py-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {can("customers", "view") ? (
                              <Link to={targetHref} className="font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline">
                                {sp.port}
                              </Link>
                            ) : (
                              <span className="font-semibold">{sp.port}</span>
                            )}
                            {sp.inactive_count > 0 ? (
                              <span className="text-[11px] text-muted-foreground">({sp.inactive_count} inactive)</span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-2 tabular-nums">
                            <span className="font-semibold">{sp.active_count} active</span>
                            <span className="text-muted-foreground">· {money(sp.agreed_bill)}</span>
                          </div>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full transition-all ${sp.port === "Unassigned" ? "bg-amber-500/80" : "bg-primary"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {sp.outstanding > 0 ? (
                          <p className="text-[11px] text-amber-600 tabular-nums dark:text-amber-400">
                            Pending: {money(sp.outstanding)}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </CardContent>
              </Card>

              {/* Separate Card per OLT Type (GPON, EPON, and any custom OLT type) */}
              {oltTypeStats.length === 0 ? (
                <Card className="gap-0 overflow-hidden py-0 lg:col-span-2">
                  <CardHeader className="border-b bg-muted/35 py-3">
                    <CardTitle className="text-sm font-semibold">GPON &amp; EPON OLT Ports</CardTitle>
                    <CardDescription className="text-xs">Separate PON port breakdown per OLT technology</CardDescription>
                  </CardHeader>
                  <CardContent className="p-6 text-center text-xs text-muted-foreground">
                    {loading ? <Loading className="py-4" /> : "Assign customers to GPON or EPON OLT ports to view per-OLT port stats."}
                  </CardContent>
                </Card>
              ) : oltTypeStats.map((grp) => {
                const isGpon = grp.olt_type === "GPON";
                const isEpon = grp.olt_type === "EPON";
                const barTone = isGpon
                  ? "bg-sky-500"
                  : isEpon
                    ? "bg-violet-500"
                    : grp.olt_type === "Unassigned"
                      ? "bg-amber-500/80"
                      : "bg-teal-500";
                return (
                  <Card key={grp.olt_type} className="gap-0 overflow-hidden py-0">
                    <CardHeader className="flex flex-row items-start justify-between gap-2 border-b bg-muted/35 py-3">
                      <div>
                        <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                          <StatusBadge value={grp.olt_type} />
                          <span>{grp.olt_type === "Unassigned" ? "Unassigned OLT" : "OLT Ports"}</span>
                        </CardTitle>
                        <CardDescription className="text-xs">
                          {grp.split_capacity
                            ? `Separate ${grp.olt_type} PON ports · 1:${grp.split_capacity} max split · ${money(grp.agreed_bill)}/mo`
                            : `${money(grp.agreed_bill)} monthly agreed billing`}
                        </CardDescription>
                      </div>
                      <Badge variant="secondary" className="text-[11px] font-medium tabular-nums">
                        {grp.active_count} active
                      </Badge>
                    </CardHeader>
                    <CardContent className="space-y-2.5 p-4">
                      {grp.ports.map((p) => {
                        const denom = p.split_capacity
                          ? Math.max(1, Math.min(p.split_capacity, Math.max(grp.active_count, 8)))
                          : Math.max(1, grp.active_count);
                        const pct = Math.min(100, Math.round((p.active_count / denom) * 100));
                        const targetHref = `/customers?tab=ports&olt_type=${encodeURIComponent(grp.olt_type)}&olt_port=${encodeURIComponent(p.olt_port)}`;
                        return (
                          <div key={`${grp.olt_type}:${p.olt_port}`} className="space-y-1.5 rounded-lg border border-border/75 bg-muted/15 px-3 py-2">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {can("customers", "view") ? (
                                  <Link to={targetHref} className="font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline">
                                    {grp.olt_type === "Unassigned" ? "No OLT Assigned" : `${grp.olt_type} · ${p.olt_port}`}
                                  </Link>
                                ) : (
                                  <span className="font-semibold">
                                    {grp.olt_type === "Unassigned" ? "No OLT Assigned" : `${grp.olt_type} · ${p.olt_port}`}
                                  </span>
                                )}
                                {p.inactive_count > 0 ? (
                                  <span className="text-[11px] text-muted-foreground">({p.inactive_count} inactive)</span>
                                ) : null}
                              </div>
                              <div className="flex shrink-0 items-center gap-2 tabular-nums">
                                <span className="font-semibold">
                                  {p.active_count}
                                  {p.split_capacity && p.olt_port !== "Unassigned" ? (
                                    <span className="font-normal text-muted-foreground">/{p.split_capacity}</span>
                                  ) : " active"}
                                </span>
                                <span className="text-muted-foreground">· {money(p.agreed_bill)}</span>
                              </div>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                              <div className={`h-full rounded-full transition-all ${barTone}`} style={{ width: `${pct}%` }} />
                            </div>
                            {p.outstanding > 0 ? (
                              <p className="text-[11px] text-amber-600 tabular-nums dark:text-amber-400">
                                Pending: {money(p.outstanding)}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>

          </>}
          {/* Primary Operational Panels */}
          <div className="grid gap-5 lg:grid-cols-12">
            <Card className={detailed ? "gap-0 overflow-hidden py-0 lg:col-span-7" : "gap-0 overflow-hidden py-0 lg:col-span-12"}>
              <CardHeader className="flex flex-row items-start justify-between gap-2 border-b bg-muted/35 py-3.5">
                <div>
                  <CardTitle className="text-base">Pendings (Date by Date)</CardTitle>
                  <CardDescription>
                    Customers with payable / remaining bills grouped by agreed billing date.
                  </CardDescription>
                </div>
                <div className="flex shrink-0 gap-2 text-xs font-medium">
                  {can("income", "view") ? <Link to="/income" className="text-primary underline-offset-4 hover:underline">Income</Link> : null}
                  {can("ledger", "view") ? <Link to="/ledger" className="text-primary underline-offset-4 hover:underline">Ledger</Link> : null}
                </div>
              </CardHeader>
              <CardContent className="space-y-2.5 p-4">
                {loading ? <Loading className="py-6" /> : pendingsByDue.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">No pending dues across customers.</p>
                ) : pendingsByDue.slice(0, 10).map((group) => (
                  <div key={group.label} className="rounded-lg border border-border/80 bg-muted/20 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">{group.due_date ? formatDate(group.due_date) : "No Billing Date"}</span>
                        {dueBadge(group.due_date)}
                      </div>
                      <span className="font-semibold tabular-nums text-amber-600 dark:text-amber-400">{money(group.total)}</span>
                    </div>
                    <div className="space-y-1.5 border-t border-border/60 pt-2">
                      {group.rows.slice(0, 5).map((row) => (
                        <div key={row.customer_id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-muted-foreground">
                            <Link to={`/customers/${row.customer_id}`} className="font-medium text-foreground underline-offset-4 hover:text-primary hover:underline">
                              {row.name}
                            </Link>
                            {row.package_speed ? ` · ${row.package_speed}` : ""}
                            {row.customer_kind && row.customer_kind !== "Existing" ? ` (${row.customer_kind})` : ""}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums text-foreground">{money(row.outstanding)}</span>
                        </div>
                      ))}
                      {group.rows.length > 5 ? (
                        <p className="text-xs text-muted-foreground">+{group.rows.length - 5} more on this date</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {detailed && <Card className="gap-0 overflow-hidden py-0 lg:col-span-5">
              <CardHeader className="flex flex-row items-start justify-between gap-2 border-b bg-muted/35 py-3.5">
                <div>
                  <CardTitle className="text-base">Package Migrations — {formatMonth(month)}</CardTitle>
                  <CardDescription>
                    Monthly recovery change from upgrades &amp; downgrades.
                  </CardDescription>
                </div>
                <Badge
                  variant="outline"
                  className={migrationImpact < 0
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"}
                >
                  {migrationImpact >= 0 ? "Net Increase" : "Net Decrease"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-2 p-4">
                {loading ? <Loading className="py-6" /> : migrations.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">No package migrations recorded in {formatMonth(month)}.</p>
                ) : (
                  <>
                    <div className="divide-y divide-border/70">
                      {migrations.map((row) => (
                        <div key={row.id} className="flex items-start justify-between gap-2 py-2.5 text-sm first:pt-0">
                          <div className="min-w-0">
                            <p className="truncate font-medium">
                              <Link to={`/customers/${row.customer_id}`} className="underline-offset-4 hover:text-primary hover:underline">
                                {row.customer_name || row.customer_code || "Customer"}
                              </Link>{" "}
                              <span className="font-normal text-muted-foreground">
                                ({row.package_from || "?"} → {row.package_to || "?"})
                              </span>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {formatDate(row.date)}{row.notes ? ` · ${row.notes}` : ""}
                            </p>
                          </div>
                          <span className={`shrink-0 font-semibold tabular-nums ${(row.amount_impact ?? 0) < 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                            {(row.amount_impact ?? 0) > 0 ? "+" : ""}{money(row.amount_impact)}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2 text-sm font-medium">
                      <span className="text-muted-foreground">Net Monthly Recovery Change</span>
                      <span className={migrationImpact < 0 ? "text-rose-600 dark:text-rose-400 tabular-nums" : "text-emerald-600 dark:text-emerald-400 tabular-nums"}>
                        {migrationImpact > 0 ? "+" : ""}{money(migrationImpact)}
                      </span>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>}
          </div>

          {detailed && <>
          {/* Secondary Analytics Row */}
          <div className="grid gap-5 lg:grid-cols-2">
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex flex-row items-start justify-between gap-2 border-b bg-muted/35 py-3.5">
                <div>
                  <CardTitle className="text-base">Dedicated / Random Sales (Above Package Rate)</CardTitle>
                  <CardDescription>
                    Customers sold above standard package price — extra monthly revenue gained.
                  </CardDescription>
                </div>
                {can("customers", "view") ? (
                  <Link to="/customers" className="text-xs font-medium text-primary underline-offset-4 hover:underline">Customers</Link>
                ) : null}
              </CardHeader>
              <CardContent className="space-y-2 p-4">
                {loading ? <Loading className="py-6" /> : customSales.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">No dedicated / custom above-package rates configured yet.</p>
                ) : (
                  <>
                    <div className="divide-y divide-border/70">
                      {customSales.map((row) => (
                        <div key={row.customer_id} className="flex items-center justify-between gap-2 py-2.5 text-sm first:pt-0">
                          <div className="min-w-0">
                            <p className="truncate font-medium">
                              <Link to={`/customers/${row.customer_id}`} className="underline-offset-4 hover:text-primary hover:underline">
                                {row.name}
                              </Link>{" "}
                              <span className="text-xs font-normal text-muted-foreground">({row.code})</span>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {row.package_speed || "Custom"} · List {money(row.package_list_price)} → Sold {money(row.agreed_bill_amount)}
                            </p>
                          </div>
                          <span className="shrink-0 font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                            +{money(row.uplift)}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2 text-sm font-medium">
                      <span className="text-muted-foreground">Total Random / Dedicated Uplift</span>
                      <span className="tabular-nums text-emerald-600 dark:text-emerald-400">+{money(data?.custom_sale_uplift)}</span>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="border-b bg-muted/35 py-3.5">
                <CardTitle className="text-base">Collections by Method &amp; Receiver</CardTitle>
                <CardDescription>
                  Cash vs Account breakdown &amp; collector totals in {formatMonth(month)}.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 p-4">
                {loading ? <Loading className="py-6" /> : (
                  <>
                    {receivedTotal > 0 ? (
                      <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3">
                        <div className="flex justify-between text-xs font-medium">
                          <span className="text-emerald-600 dark:text-emerald-400">Cash {cashPct}% ({money(cashAmt)})</span>
                          <span className="text-sky-600 dark:text-sky-400">Account {100 - cashPct}% ({money(bankAmt)})</span>
                        </div>
                        <div className="flex h-2 overflow-hidden rounded-full bg-muted">
                          <div className="bg-emerald-500 transition-all" style={{ width: `${cashPct}%` }} />
                          <div className="bg-sky-500 transition-all" style={{ width: `${100 - cashPct}%` }} />
                        </div>
                      </div>
                    ) : null}

                    <div className="space-y-2">
                      <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        <Users className="size-3.5" /> Received By ({formatMonth(month)})
                      </p>
                      {collectors.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No receipts recorded in {formatMonth(month)}.</p>
                      ) : collectors.map((c) => (
                        <div key={c.name} className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/15 px-3 py-2 text-sm">
                          <div className="min-w-0">
                            <p className="truncate font-medium">{c.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {c.count} receipt(s) · Cash {money(c.cash)} · Account {money(c.bank)}
                            </p>
                          </div>
                          <span className="shrink-0 font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{money(c.total)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
          </>}
        </>
      )}
    </div>
  );
}
