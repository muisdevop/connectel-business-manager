import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight, Banknote, Boxes, ChevronLeft, ChevronRight, Coins, HandCoins,
  Receipt, Scale, TrendingDown, TrendingUp, Wallet,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { currentMonth, formatDate, formatMonth, money, monthEnd, monthStart, shiftMonth } from "@/lib/format";
import type { Dashboard as DashboardData, OutstandingReport, PnlReport, StockReport } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Link } from "@/lib/router";

const chartConfig = { profit: { label: "Profit", color: "var(--chart-2)" } } satisfies ChartConfig;

export function Dashboard() {
  const { can } = useAuth();
  const allowed = can("dashboard", "view");
  const [month, setMonth] = useState(currentMonth());
  const [data, setData] = useState<DashboardData | null>(null);
  const [pnl, setPnl] = useState<PnlReport | null>(null);
  const [outstanding, setOutstanding] = useState<OutstandingReport | null>(null);
  const [stock, setStock] = useState<StockReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    try {
      const dash = await api.dashboard(month);
      setData(dash);
      const [pnlResult, outstandingResult, stockResult] = await Promise.all([
        can("pnl", "view") ? api.pnl(monthStart(month), monthEnd(month), "day").catch(() => null) : Promise.resolve(null),
        can("customers", "view") ? api.outstanding().catch(() => null) : Promise.resolve(null),
        can("stock", "view") ? api.stockSummary().catch(() => null) : Promise.resolve(null),
      ]);
      setPnl(pnlResult);
      setOutstanding(outstandingResult);
      setStock(stockResult);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }, [month, can, allowed]);

  useEffect(() => { void load(); }, [load]);

  if (!allowed) return <Forbidden section="Dashboard" />;

  const topOutstanding = (outstanding?.rows ?? [])
    .filter((r) => r.outstanding > 0)
    .sort((a, b) => b.outstanding - a.outstanding)
    .slice(0, 5);
  const stockAlerts = (stock?.rows ?? []).filter((r) => r.alert !== "OK");
  const profitTone = (data?.monthly_pnl ?? 0) >= 0 ? "positive" : "negative";
  const migrationTone = (data?.migration_impact ?? 0) >= 0 ? "positive" : "negative";
  const pendingsByDue = data?.pendings_by_due ?? outstanding?.by_due ?? [];
  const migrations = data?.migrations ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Dashboard"
        description={`Business overview for ${formatMonth(month)}.`}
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
            <KpiCard label="Received (MTD)" value={money(data?.received_mtd ?? data?.service_income)} icon={Wallet} tone="positive" loading={loading} hint="Income collections this month" />
            <KpiCard label="Pending total" value={money(data?.pending_total ?? data?.customer_outstanding)} icon={Receipt} tone="warning" loading={loading} hint="Customer ledger outstanding" />
            <KpiCard label="Billed (ledger)" value={money(data?.billed_mtd)} icon={TrendingUp} loading={loading} />
            <KpiCard label="Collected (ledger)" value={money(data?.collected_mtd)} icon={Coins} tone="positive" loading={loading} />
            <KpiCard label="Migration impact" value={money(data?.migration_impact)} icon={ArrowUpRight} tone={migrationTone} loading={loading} hint={`${data?.migration_count ?? 0} package change(s) this month`} />
            <KpiCard label="Custom sale uplift" value={money(data?.custom_sale_uplift)} icon={TrendingUp} tone="positive" loading={loading} hint="Agreed bill − package list price" />
            <KpiCard label="Monthly P&L" value={money(data?.monthly_pnl)} icon={Scale} tone={profitTone} loading={loading} hint="Billed + other − opex − salary accrual" />
            <KpiCard label="Operating expenses" value={money(data?.operating_expenses)} icon={TrendingDown} tone="negative" loading={loading} />
            <KpiCard label="Salaries paid" value={money(data?.salaries_paid)} icon={Banknote} loading={loading} />
            <KpiCard label="Salary outstanding" value={money(data?.salary_outstanding)} icon={HandCoins} tone={(data?.salary_outstanding ?? 0) > 0 ? "warning" : "default"} loading={loading} />
            <KpiCard label="Stock below reorder" value={String(data?.stock_below_reorder ?? 0)} icon={Boxes} tone={(data?.stock_below_reorder ?? 0) > 0 ? "warning" : "default"} loading={loading} hint="Items needing attention" />
            <KpiCard label="Other income" value={money(data?.other_income)} icon={Coins} tone="positive" loading={loading} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">Daily profit — {formatMonth(month)}</CardTitle>
                <CardDescription>Billed revenue + other income − operating expenses − salary accrual.</CardDescription>
              </CardHeader>
              <CardContent>
                {loading ? (
                  <Loading label="Loading chart…" className="py-10" />
                ) : pnl && pnl.rows.length > 0 ? (
                  <ChartContainer config={chartConfig} className="aspect-[2/1] w-full">
                    <BarChart data={pnl.rows} margin={{ left: 4, right: 4, top: 8 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="period" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24}
                        tickFormatter={(value: string) => value.slice(8)} />
                      <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(value: number) => `${Math.round(value / 1000)}k`} />
                      <ChartTooltip content={<ChartTooltipContent formatter={(value) => money(value)} labelFormatter={(label) => `Day ${String(label).slice(8)}`} />} />
                      <Bar dataKey="profit" fill="var(--color-profit)" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">No profit &amp; loss data for this month.</p>
                )}
                {pnl ? (
                  <div className="mt-4 grid grid-cols-2 gap-3 border-t pt-4 text-sm sm:grid-cols-5">
                    <Summary label="Billed" value={pnl.totals.billed} />
                    <Summary label="Other" value={pnl.totals.other} />
                    <Summary label="Opex" value={pnl.totals.opex} />
                    <Summary label="Salary" value={pnl.totals.salary} />
                    <Summary label="Profit" value={pnl.totals.profit} strong />
                  </div>
                ) : null}
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Top outstanding</CardTitle>
                  <CardDescription>
                    {can("customers", "view") ? <Link to="/customers" className="underline-offset-4 hover:underline">View all</Link> : "Customers"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {loading ? <Loading className="py-6" /> : topOutstanding.length === 0 ? (
                    <p className="py-4 text-center text-sm text-muted-foreground">No outstanding balances.</p>
                  ) : topOutstanding.map((row) => (
                    <div key={row.customer_id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">{row.name}</span>
                      <span className="shrink-0 font-medium tabular-nums text-amber-600 dark:text-amber-400">{money(row.outstanding)}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Stock alerts</CardTitle>
                  <CardDescription>
                    {can("items", "view") ? <Link to="/items" className="underline-offset-4 hover:underline">View items</Link> : "Inventory"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {loading ? <Loading className="py-6" /> : stockAlerts.length === 0 ? (
                    <p className="py-4 text-center text-sm text-muted-foreground">All stock levels are healthy.</p>
                  ) : stockAlerts.slice(0, 5).map((row) => (
                    <div key={row.item_id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">{row.name}</span>
                      <StatusBadge value={row.alert} />
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Pendings by due date</CardTitle>
                <CardDescription>
                  Customers with payable balance, grouped by agreed due date.{" "}
                  {can("ledger", "view") ? <Link to="/ledger" className="underline-offset-4 hover:underline">Open ledger</Link> : null}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {loading ? <Loading className="py-6" /> : pendingsByDue.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No pending dues.</p>
                ) : pendingsByDue.slice(0, 8).map((group) => (
                  <div key={group.label} className="rounded-md border px-3 py-2">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{group.due_date ? formatDate(group.due_date) : group.label}</span>
                      <span className="tabular-nums text-amber-600 dark:text-amber-400">{money(group.total)}</span>
                    </div>
                    <div className="space-y-1">
                      {group.rows.slice(0, 4).map((row) => (
                        <div key={row.customer_id} className="flex justify-between gap-2 text-xs text-muted-foreground">
                          <span className="truncate">{row.name}{row.package_speed ? ` · ${row.package_speed}` : ""}</span>
                          <span className="shrink-0 tabular-nums">{money(row.outstanding)}</span>
                        </div>
                      ))}
                      {group.rows.length > 4 ? (
                        <p className="text-xs text-muted-foreground">+{group.rows.length - 4} more</p>
                      ) : null}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Package migrations — {formatMonth(month)}</CardTitle>
                <CardDescription>
                  Recovery change from upgrades/downgrades this month. Custom dedicated pricing shows under Custom sale uplift.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {loading ? <Loading className="py-6" /> : migrations.length === 0 ? (
                  <p className="py-4 text-center text-sm text-muted-foreground">No package migrations recorded this month.</p>
                ) : migrations.map((row) => (
                  <div key={row.id} className="flex items-start justify-between gap-2 border-b py-2 text-sm last:border-0">
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {row.package_from || "?"} → {row.package_to || "?"}
                      </p>
                      <p className="text-xs text-muted-foreground">{formatDate(row.date)}{row.notes ? ` · ${row.notes}` : ""}</p>
                    </div>
                    <span className={`shrink-0 tabular-nums font-medium ${(row.amount_impact ?? 0) < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}>
                      {(row.amount_impact ?? 0) > 0 ? "+" : ""}{money(row.amount_impact)}
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function Summary({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={strong ? "font-semibold tabular-nums" : "font-medium tabular-nums"}>{money(value)}</p>
    </div>
  );
}
