import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, RefreshCw, Coins, Scale, Search, TrendingDown, TrendingUp, Banknote } from "lucide-react";
import { Bar, BarChart, Cell, CartesianGrid, XAxis, YAxis } from "recharts";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { currentMonth, formatDate, formatMonth, money, monthEnd, monthStart } from "@/lib/format";
import { useSort } from "@/lib/sort";
import type { PnlReport, PnlRow } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { KpiCard } from "@/components/KpiCard";
import { DateRangeFilter } from "@/components/DateRangeFilter";
import { SortableHead } from "@/components/SortableHead";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { ResourcePage } from "@/pages/ResourcePage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHeader, TableRow } from "@/components/ui/table";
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
  const loadedRef = useRef(false);
  const [periodSearch, setPeriodSearch] = useState("");
  const cash = basis === "cash";
  const firstLabel = cash ? "Service receipts" : "Invoiced";
  const salaryLabel = cash ? "Salary payments" : "Salary accruals";
  const invalid = !from || !to || from > to;
  useEffect(() => {
    if (!allowed || invalid || tab !== "report") return;
    const controller = new AbortController();
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    }
    api.pnl(from, to, group, basis, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((next) => {
        if (!controller.signal.aborted) {
          loadedRef.current = true;
          setReport(next);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          const msg = messageFor(err);
          if (isInitial) setError(msg);
          else toast.error(msg);
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [allowed, invalid, from, to, group, basis, tab, refresh]);

  const rows = useMemo(() => report?.rows ?? [], [report?.rows]);

  const filteredRows = useMemo(() => {
    const q = periodSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const formatted = group === "day" ? formatDate(row.period) : group === "month" ? formatMonth(row.period) : row.period;
      return `${row.period} ${formatted} ${row.billed} ${row.other} ${row.opex} ${row.salary} ${row.profit}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, periodSearch, group]);

  const pnlGetters = useMemo(
    () => ({
      period: (r: PnlRow) => r.period,
      billed: (r: PnlRow) => r.billed,
      other: (r: PnlRow) => r.other,
      opex: (r: PnlRow) => r.opex,
      salary: (r: PnlRow) => r.salary,
      profit: (r: PnlRow) => r.profit,
    }),
    [],
  );

  const { sort, onSort, rows: sortedRows } = useSort(filteredRows, pnlGetters);

  if (!allowed) return <Forbidden section="Profit & Loss" />;

  const totals = report?.totals;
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
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-3">
                  <div>
                    <h2 className="text-sm font-semibold">Period breakdown</h2>
                    <p className="text-xs text-muted-foreground">
                      {sortedRows.length} {sortedRows.length === 1 ? "period" : "periods"}
                      {periodSearch.trim() ? ` matching "${periodSearch.trim()}"` : ""}
                    </p>
                  </div>
                  <div className="relative min-w-0 w-full sm:w-56">
                    <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={periodSearch}
                      onChange={(e) => setPeriodSearch(e.target.value)}
                      placeholder="Filter period or amount…"
                      aria-label="Filter P&L periods"
                      className="h-8 w-full pl-8 text-sm"
                    />
                  </div>
                </div>
                {loading ? <Loading /> : sortedRows.length === 0 ? (
                  <p className="py-12 text-center text-sm text-muted-foreground">
                    {rows.length === 0 ? "No data in this range." : "No periods match your filter."}
                  </p>
                ) : (
                  <div role="region" tabIndex={0} aria-label="Profit and loss breakdown" className="overflow-x-auto">
                    <Table>
                      <TableHeader className="bg-muted/40">
                        <TableRow className="hover:bg-transparent">
                          <SortableHead label="Period" sortKey="period" sort={sort} onSort={onSort} />
                          <SortableHead label={`${firstLabel} (Rs)`} sortKey="billed" sort={sort} onSort={onSort} align="right" />
                          <SortableHead label="Other (Rs)" sortKey="other" sort={sort} onSort={onSort} align="right" />
                          <SortableHead label="Opex (Rs)" sortKey="opex" sort={sort} onSort={onSort} align="right" />
                          <SortableHead label={`${salaryLabel} (Rs)`} sortKey="salary" sort={sort} onSort={onSort} align="right" />
                          <SortableHead label="Profit (Rs)" sortKey="profit" sort={sort} onSort={onSort} align="right" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {sortedRows.map((row) => (
                          <TableRow key={row.period}>
                            <TableCell className="font-medium whitespace-nowrap">{group === "day" ? formatDate(row.period) : group === "month" ? formatMonth(row.period) : row.period}</TableCell>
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
                  </div>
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