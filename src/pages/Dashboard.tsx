import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownRight, ArrowUpRight, Banknote, ChevronLeft, ChevronRight, Coins,
  Contact, Network, Receipt, TrendingUp, Users, Wallet,
} from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { currentMonth, formatDate, formatMonth, money, shiftMonth } from "@/lib/format";
import type { Dashboard as DashboardData } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Link } from "@/lib/router";

export function Dashboard() {
  const { can } = useAuth();
  const allowed = can("dashboard", "view");
  const [month, setMonth] = useState(currentMonth());
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      setData(await api.dashboard(month));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [month, allowed]);

  useEffect(() => { void load(); }, [load]);

  if (!allowed) return <Forbidden section="Dashboard" />;

  const migrationImpact = data?.migration_impact ?? 0;
  const migrationTone = migrationImpact >= 0 ? "positive" : "negative";
  const pendingsByDue = data?.pendings_by_due ?? [];
  const migrations = data?.migrations ?? [];
  const customSales = data?.custom_sales ?? [];
  const collectors = data?.received_by_collector ?? [];
  const counts = data?.customer_counts;
  const ports = data?.port_summary;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Dashboard"
        description={`ConnecTEL ISP billing, receivings & recovery overview for ${formatMonth(month)}.`}
        actions={
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon-sm" onClick={() => setMonth((m) => shiftMonth(m, -1))} aria-label="Previous month">
              <ChevronLeft />
            </Button>
            <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-8 w-[10.5rem] text-sm" aria-label="Reporting month" />
            <Button variant="outline" size="icon-sm" onClick={() => setMonth((m) => shiftMonth(m, 1))} aria-label="Next month">
              <ChevronRight />
            </Button>
            <Button variant="ghost" size="sm" className="h-8" onClick={() => setMonth(currentMonth())}>Today</Button>
          </div>
        }
      />

      {error ? (
        <Card><ErrorState message={error} onRetry={() => void load()} /></Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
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
              label="Cash Received (MTD)"
              value={money(data?.cash_received_mtd)}
              icon={Banknote}
              tone="positive"
              loading={loading}
              hint="Cash collections"
            />
            <KpiCard
              label="Account / Bank (MTD)"
              value={money(data?.bank_received_mtd)}
              icon={Coins}
              tone="positive"
              loading={loading}
              hint="Bank / account transfers"
            />
            <KpiCard
              label="Billed (Ledger MTD)"
              value={money(data?.billed_mtd)}
              icon={TrendingUp}
              loading={loading}
              hint={`Ledger collected: ${money(data?.collected_mtd)}`}
            />
            <KpiCard
              label="Active Customers"
              value={String(counts?.total ?? 0)}
              icon={Contact}
              loading={loading}
              hint={`Existing ${counts?.existing ?? 0} · New ${counts?.new ?? 0} · Shifted ${counts?.shifted ?? 0}`}
            />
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
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">Pendings (Date by Date)</CardTitle>
                    <CardDescription>
                      Customers with payable / remaining bills grouped by agreed due date.
                    </CardDescription>
                  </div>
                  <div className="flex gap-2 text-xs">
                    {can("income", "view") ? <Link to="/income" className="text-primary underline-offset-4 hover:underline">Income</Link> : null}
                    {can("ledger", "view") ? <Link to="/ledger" className="text-primary underline-offset-4 hover:underline">Ledger</Link> : null}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {loading ? <Loading className="py-6" /> : pendingsByDue.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No pending dues across customers.</p>
                ) : pendingsByDue.slice(0, 10).map((group) => (
                  <div key={group.label} className="rounded-md border px-3 py-2.5">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{group.due_date ? formatDate(group.due_date) : group.label}</span>
                      <span className="font-semibold tabular-nums text-amber-600 dark:text-amber-400">{money(group.total)}</span>
                    </div>
                    <div className="space-y-1">
                      {group.rows.slice(0, 5).map((row) => (
                        <div key={row.customer_id} className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <span className="min-w-0 truncate">
                            <span className="font-medium text-foreground">{row.name}</span>
                            {row.package_speed ? ` · ${row.package_speed}` : ""}
                            {row.customer_kind && row.customer_kind !== "Existing" ? ` (${row.customer_kind})` : ""}
                          </span>
                          <span className="shrink-0 font-medium tabular-nums text-foreground">{money(row.outstanding)}</span>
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

            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">Package Migrations — {formatMonth(month)}</CardTitle>
                    <CardDescription>
                      Monthly recovery increase or decrease from customer package upgrades &amp; downgrades.
                    </CardDescription>
                  </div>
                  <Badge variant="outline" className={migrationImpact < 0 ? "text-destructive border-destructive/30" : "text-emerald-600 border-emerald-500/30"}>
                    {migrationImpact >= 0 ? "Net Increase" : "Net Decrease"}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {loading ? <Loading className="py-6" /> : migrations.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No package migrations recorded in {formatMonth(month)}.</p>
                ) : (
                  <>
                    {migrations.map((row) => (
                      <div key={row.id} className="flex items-start justify-between gap-2 border-b py-2 text-sm last:border-0">
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {row.customer_name || row.customer_code || "Customer"}{" "}
                            <span className="font-normal text-muted-foreground">
                              ({row.package_from || "?"} → {row.package_to || "?"})
                            </span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatDate(row.date)}{row.notes ? ` · ${row.notes}` : ""}
                          </p>
                        </div>
                        <span className={`shrink-0 font-medium tabular-nums ${(row.amount_impact ?? 0) < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
                          {(row.amount_impact ?? 0) > 0 ? "+" : ""}{money(row.amount_impact)}
                        </span>
                      </div>
                    ))}
                    <div className="flex items-center justify-between border-t pt-2.5 text-sm font-medium">
                      <span className="text-muted-foreground">Net Monthly Recovery Change</span>
                      <span className={migrationImpact < 0 ? "text-destructive tabular-nums" : "text-emerald-600 dark:text-emerald-400 tabular-nums"}>
                        {migrationImpact > 0 ? "+" : ""}{money(migrationImpact)}
                      </span>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">Dedicated / Random Sales (Above Package Rate)</CardTitle>
                    <CardDescription>
                      Customers sold above standard package price — extra monthly revenue gained.
                    </CardDescription>
                  </div>
                  {can("customers", "view") ? (
                    <Link to="/customers" className="text-xs text-primary underline-offset-4 hover:underline">Customers</Link>
                  ) : null}
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {loading ? <Loading className="py-6" /> : customSales.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No dedicated / custom above-package rates configured yet.</p>
                ) : (
                  <>
                    {customSales.map((row) => (
                      <div key={row.customer_id} className="flex items-center justify-between gap-2 border-b py-2 text-sm last:border-0">
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {row.name} <span className="text-xs font-normal text-muted-foreground">({row.code})</span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {row.package_speed || "Custom"} · List {money(row.package_list_price)} → Sold {money(row.agreed_bill_amount)}
                          </p>
                        </div>
                        <span className="shrink-0 font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                          +{money(row.uplift)}
                        </span>
                      </div>
                    ))}
                    <div className="flex items-center justify-between border-t pt-2.5 text-sm font-medium">
                      <span className="text-muted-foreground">Total Random / Dedicated Uplift</span>
                      <span className="tabular-nums text-emerald-600 dark:text-emerald-400">+{money(data?.custom_sale_uplift)}</span>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Collections by Receiver &amp; Network Ports</CardTitle>
                <CardDescription>
                  Who collected payments in {formatMonth(month)} (Cash vs Account) &amp; active port distribution.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {loading ? <Loading className="py-6" /> : (
                  <>
                    <div className="space-y-2">
                      <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                        <Users className="size-3.5" /> Received By ({formatMonth(month)})
                      </p>
                      {collectors.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No receipts recorded in {formatMonth(month)}.</p>
                      ) : collectors.map((c) => (
                        <div key={c.name} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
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

                    <div className="space-y-2 border-t pt-3">
                      <div className="flex items-center justify-between">
                        <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                          <Network className="size-3.5" /> Service Ports &amp; OLT
                        </p>
                        {can("customers", "view") ? (
                          <Link to="/customers" className="text-xs text-primary underline-offset-4 hover:underline">Ports &amp; Router tab</Link>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {Object.entries(ports?.service_ports ?? {}).map(([port, count]) => (
                          <Badge key={port} variant="outline" className="font-normal">
                            {port}: <span className="ml-1 font-semibold">{count}</span>
                          </Badge>
                        ))}
                        {Object.entries(ports?.olt_types ?? {}).map(([olt, count]) => (
                          <Badge key={`olt-${olt}`} variant="secondary" className="font-normal">
                            {olt}: <span className="ml-1 font-semibold">{count}</span>
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
