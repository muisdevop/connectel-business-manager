import { useEffect, useState } from "react";
import { Download, RefreshCw, Coins, Scale, TrendingDown, TrendingUp, Banknote } from "lucide-react";
import { Bar, BarChart, Cell, CartesianGrid, XAxis, YAxis } from "recharts";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { currentMonth, formatDate, formatMonth, money, monthEnd, monthStart } from "@/lib/format";
import type { PnlReport } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { ResourcePage } from "@/pages/ResourcePage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { cn } from "@/lib/utils";

const chartConfig = { profit: { label: "Profit", color: "var(--chart-2)" } } satisfies ChartConfig;
type Group = "day" | "month" | "year";

export function Pnl() {
  const { can, user } = useAuth();
  const allowed = can("pnl", "view") && !user?.assigned_customers_only;
  const [from, setFrom] = useState(monthStart(currentMonth()));
  const [to, setTo] = useState(monthEnd(currentMonth()));
  const [group, setGroup] = useState<Group>("day");
  const [report, setReport] = useState<PnlReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [basis, setBasis] = useState<PnlReport["basis"]>("cash");
  const [tab, setTab] = useState("report");
  const [refresh, setRefresh] = useState(0);
  const cash = basis === "cash";
  const firstLabel = cash ? "Service receipts" : "Invoiced";
  const salaryLabel = cash ? "Salary payments" : "Salary accruals";
  const invalid = !from || !to || from > to;
  useEffect(() => {
    if (!allowed || invalid || tab !== "report") return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setReport(null);
    api.pnl(from, to, group, basis, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((next) => { if (!controller.signal.aborted) setReport(next); })
      .catch((err) => { if (!controller.signal.aborted) setError(messageFor(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [allowed, invalid, from, to, group, basis, tab, refresh]);

  if (!allowed) return <Forbidden section="Profit & Loss" />;

  const totals = report?.totals;
  const rows = report?.rows ?? [];
  const reload = () => setRefresh((n) => n + 1);
  const exportCsv = () => {
    if (!report) return;
    const columns = ["Period", firstLabel, "Other income", "Operating expenses", salaryLabel, "Net profit (Rs)"];
    const lines = [...rows, { period: "Total", ...report.totals }].map((r) =>
      [r.period, r.billed, r.other, r.opex, r.salary, r.profit].join(","));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([[columns.join(","), ...lines].join("\r\n")], { type: "text/csv" }));
    link.download = `profit-loss-${basis}-${from}-${to}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Profit & Loss" description="Figures include only entries visible to your account."
        actions={tab === "report" && <>
          <Button variant="outline" size="sm" onClick={reload}><RefreshCw /> Refresh</Button>
          <Button size="sm" disabled={invalid || loading || !report} onClick={exportCsv}><Download /> Export CSV</Button>
        </>} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="report">Report</TabsTrigger>
          <TabsTrigger value="accruals">Daily salary accruals</TabsTrigger>
        </TabsList>

        <TabsContent value="report" className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={basis} onValueChange={(v) => setBasis(v as PnlReport["basis"])}>
              <SelectTrigger aria-label="Accounting basis" className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="cash">Cash basis</SelectItem>
                <SelectItem value="billed">Invoice basis</SelectItem>
              </SelectContent>
            </Select>
            <p className="max-w-2xl text-sm text-muted-foreground">{cash
              ? "All receipts less operating expenses and salary payments, including advances."
              : "Invoices plus manual other income, less operating expenses and daily salary accruals. Ledger receipts are excluded."}</p>
          </div>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <DateRangeFilter from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} allowAll={false} />
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Group by</span>
              <Select value={group} onValueChange={(value) => setGroup(value as Group)}>
                <SelectTrigger aria-label="Group by" className="h-8 w-28"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="day">Day</SelectItem>
                  <SelectItem value="month">Month</SelectItem>
                  <SelectItem value="year">Year</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" className="h-8" onClick={() => { const y = currentMonth().slice(0, 4); setFrom(`${y}-01-01`); setTo(`${y}-12-31`); }}>
                This year
              </Button>
            </div>
          </div>

          {invalid ? <Card><ErrorState message="Choose a valid start and end date." /></Card> : error ? (
            <Card><ErrorState message={error} onRetry={reload} /></Card>
          ) : (
            <>
              {report && report.excluded.length > 0 && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">Partial report. Your permissions exclude {report.excluded.join(", ")}.</p>}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <KpiCard label={firstLabel} value={money(totals?.billed)} icon={TrendingUp} tone="positive" loading={loading} />
                <KpiCard label="Other income" value={money(totals?.other)} icon={Coins} tone="positive" loading={loading} />
                <KpiCard label="Operating expenses" value={money(totals?.opex)} icon={TrendingDown} tone="negative" loading={loading} />
                <KpiCard label={salaryLabel} value={money(totals?.salary)} icon={Banknote} loading={loading} />
                <KpiCard label={(totals?.profit ?? 0) < 0 ? "Net loss" : "Net profit"} value={money(totals?.profit)} icon={Scale} tone={(totals?.profit ?? 0) >= 0 ? "positive" : "negative"} loading={loading} />
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Profit by {group}</CardTitle>
                  <CardDescription>{formatDate(from)} – {formatDate(to)}</CardDescription>
                </CardHeader>
                <CardContent>
                  {loading ? <Loading label="Loading chart…" className="py-10" /> : rows.length === 0 ? (
                    <p className="py-10 text-center text-sm text-muted-foreground">No data in this range.</p>
                  ) : (
                    <ChartContainer config={chartConfig} className="h-64 w-full">
                      <BarChart data={rows} margin={{ left: 4, right: 4, top: 8 }}>
                        <CartesianGrid vertical={false} strokeDasharray="3 3" />
                        <XAxis dataKey="period" tickLine={false} axisLine={false} tickMargin={8} minTickGap={20}
                          tickFormatter={(value: string) => (group === "day" ? formatDate(value).slice(0, 5) : group === "month" ? formatMonth(value) : value)} />
                        <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(value: number) => new Intl.NumberFormat("en", { notation: "compact" }).format(value)} />
                        <ChartTooltip content={<ChartTooltipContent formatter={(value) => money(value)} />} />
                        <Bar dataKey="profit" radius={[3, 3, 0, 0]}>
                          {rows.map((row) => <Cell key={row.period} fill={row.profit < 0 ? "var(--destructive)" : "var(--color-profit)"} />)}
                        </Bar>
                      </BarChart>
                    </ChartContainer>
                  )}
                </CardContent>
              </Card>

              <Card className="gap-0 overflow-hidden py-0">
                {loading ? <Loading /> : rows.length === 0 ? (
                  <p className="py-12 text-center text-sm text-muted-foreground">No data in this range.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead>Period</TableHead>
                        <TableHead className="text-right">{firstLabel} (Rs)</TableHead>
                        <TableHead className="text-right">Other (Rs)</TableHead>
                        <TableHead className="text-right">Opex (Rs)</TableHead>
                        <TableHead className="text-right">{salaryLabel} (Rs)</TableHead>
                        <TableHead className="text-right">Profit (Rs)</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((row) => (
                        <TableRow key={row.period}>
                          <TableCell className="font-medium">{group === "day" ? formatDate(row.period) : group === "month" ? formatMonth(row.period) : row.period}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(row.billed)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(row.other)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(row.opex)}</TableCell>
                          <TableCell className="text-right tabular-nums">{money(row.salary)}</TableCell>
                          <TableCell className={cn("text-right font-medium tabular-nums", row.profit < 0 && "text-destructive")}>{money(row.profit)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                    {totals && <TableFooter>
                      <TableRow>
                        <TableCell>Total</TableCell>
                        {[totals.billed, totals.other, totals.opex, totals.salary, totals.profit].map((value, i) =>
                          <TableCell key={i} className="text-right font-semibold tabular-nums">{money(value)}</TableCell>)}
                      </TableRow>
                    </TableFooter>}
                  </Table>
                )}
              </Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="accruals">
          <ResourcePage resource="daily_salary_accrual" />
        </TabsContent>
      </Tabs>
    </div>
  );
}