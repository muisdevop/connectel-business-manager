import { useMemo, useState } from "react";
import { BarChart3, PieChart as PieChartIcon, TrendingDown, TrendingUp } from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis,
} from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Loading } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate, formatMonth, money } from "@/lib/format";
import { Link } from "@/lib/router";
import type { CategoryBreakdown, DailyCashFlow } from "@/lib/types";
import { cn } from "@/lib/utils";

const INCOME_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "#10b981",
  "var(--chart-4)",
  "#06b6d4",
  "#84cc16",
  "#6366f1",
  "#14b8a6",
];

const EXPENSE_COLORS = [
  "var(--chart-5)",
  "var(--chart-3)",
  "#f97316",
  "#a855f7",
  "#ef4444",
  "#ec4899",
  "#eab308",
  "#64748b",
];

const COMPACT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const compactNum = (v: number) => COMPACT.format(v);
const shortLabel = (s: string, max = 14) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const DAILY_CONFIG: ChartConfig = {
  income: { label: "Income", color: "var(--chart-1)" },
  expenses: { label: "Expenses", color: "var(--chart-5)" },
};

const BREAKDOWN_CONFIG: ChartConfig = {
  total: { label: "Amount", color: "var(--chart-1)" },
};

type ChartMode = "donut" | "bar";

interface SliceItem extends CategoryBreakdown {
  color: string;
}

function groupForChart(items: CategoryBreakdown[], palette: string[], otherLabel: string): SliceItem[] {
  if (items.length <= 7) {
    return items.map((item, i) => ({ ...item, color: palette[i % palette.length] }));
  }
  const top = items.slice(0, 7).map((item, i) => ({ ...item, color: palette[i % palette.length] }));
  const rest = items.slice(7);
  const tail = rest.reduce(
    (acc, r) => ({
      cash: acc.cash + r.cash,
      bank: acc.bank + r.bank,
      total: acc.total + r.total,
      count: acc.count + r.count,
      share: acc.share + r.share,
    }),
    { cash: 0, bank: 0, total: 0, count: 0, share: 0 },
  );
  return [
    ...top,
    {
      name: `${otherLabel} (${rest.length})`,
      cash: Math.round(tail.cash * 100) / 100,
      bank: Math.round(tail.bank * 100) / 100,
      total: Math.round(tail.total * 100) / 100,
      count: tail.count,
      share: Math.round(tail.share * 100) / 100,
      color: "#94a3b8",
    },
  ];
}

function CategoryTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: SliceItem }> }) {
  if (!active || !payload?.length) return null;
  const item = payload[0].payload;
  return (
    <div className="min-w-[11rem] space-y-1 rounded-lg border border-border/70 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="flex items-center gap-1.5 font-semibold">
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
        <span className="truncate">{item.name}</span>
      </div>
      <div className="flex items-baseline justify-between gap-3 tabular-nums">
        <span className="text-muted-foreground">Total</span>
        <span className="font-semibold">{money(item.total)} ({item.share}%)</span>
      </div>
      <div className="flex items-baseline justify-between gap-3 text-[11px] tabular-nums text-muted-foreground">
        <span>Cash {money(item.cash)}</span>
        <span>Bank {money(item.bank)}</span>
      </div>
      <p className="text-[11px] text-muted-foreground tabular-nums">
        {item.count} {item.count === 1 ? "entry" : "entries"}
      </p>
    </div>
  );
}

function DailyTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: DailyCashFlow }> }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="min-w-[11.5rem] space-y-1 rounded-lg border border-border/70 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-semibold">{formatDate(d.date)}</p>
      <div className="flex items-center justify-between gap-3 tabular-nums">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <span className="size-2 rounded-xs bg-[var(--chart-1)]" /> Income
        </span>
        <span className="font-medium text-emerald-600 dark:text-emerald-400">{money(d.income)}</span>
      </div>
      <div className="flex items-center justify-between gap-3 tabular-nums">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <span className="size-2 rounded-xs bg-[var(--chart-5)]" /> Expenses
        </span>
        <span className="font-medium text-rose-600 dark:text-rose-400">{money(d.expenses)}</span>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1 tabular-nums">
        <span className="text-muted-foreground">Net</span>
        <span className={cn("font-semibold", d.net >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>
          {d.net > 0 ? "+" : ""}{money(d.net)}
        </span>
      </div>
    </div>
  );
}

function BreakdownCard({
  title,
  ariaLabel,
  emptyLabel,
  centerLabel,
  otherLabel,
  linkTo,
  items,
  total,
  palette,
  tone,
  mode,
  loading,
  footnote,
}: {
  title: string;
  ariaLabel: string;
  emptyLabel: string;
  centerLabel: string;
  otherLabel: string;
  linkTo: string;
  items: CategoryBreakdown[];
  total: number;
  palette: string[];
  tone: "income" | "expense";
  mode: ChartMode;
  loading: boolean;
  footnote?: string | null;
}) {
  const coloredItems = useMemo<SliceItem[]>(
    () => items.map((item, i) => ({
      ...item,
      color: items.length <= 7 || i < 7 ? palette[i % palette.length] : "#94a3b8",
    })),
    [items, palette],
  );
  const chartData = useMemo(
    () => groupForChart(items, palette, otherLabel),
    [items, palette, otherLabel],
  );
  const totalCount = useMemo(() => items.reduce((a, r) => a + r.count, 0), [items]);
  const Icon = tone === "income" ? TrendingUp : TrendingDown;
  const barHeight = Math.max(196, chartData.length * 32 + 24);

  return (
    <Card aria-label={ariaLabel} className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 border-b bg-muted/35 py-3.5">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-md",
                tone === "income"
                  ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                  : "bg-rose-500/12 text-rose-600 dark:text-rose-400",
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
            </span>
            <span className="truncate">{title}</span>
          </CardTitle>
          <CardDescription className="mt-0.5 text-xs tabular-nums">
            {items.length} {tone === "income" ? (items.length === 1 ? "type" : "types") : (items.length === 1 ? "category" : "categories")}
            {" · "}
            {totalCount} {totalCount === 1 ? "entry" : "entries"}
            {footnote ? ` · ${footnote}` : ""}
          </CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge
            variant="outline"
            className={cn(
              "font-semibold tabular-nums",
              tone === "income"
                ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                : "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400",
            )}
          >
            {money(total)}
          </Badge>
          <Link to={linkTo} className="text-xs font-medium text-primary underline-offset-4 hover:underline">
            View →
          </Link>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 p-4">
        {loading && items.length === 0 ? (
          <Loading label="Loading breakdown…" className="py-10" />
        ) : items.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{emptyLabel}</p>
        ) : (
          <>
            {mode === "donut" ? (
              <div className="relative mx-auto h-52 w-full max-w-sm" role="img" aria-label={`${title} donut chart`}>
                <ChartContainer config={BREAKDOWN_CONFIG} className="aspect-auto h-full w-full">
                  <PieChart>
                    <ChartTooltip content={<CategoryTooltip />} />
                    <Pie
                      data={chartData}
                      dataKey="total"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={86}
                      paddingAngle={chartData.length > 1 ? 2 : 0}
                      strokeWidth={0}
                      isAnimationActive={false}
                    >
                      {chartData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ChartContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {centerLabel}
                  </span>
                  <span className="max-w-[96px] truncate text-xs font-bold tracking-tight tabular-nums sm:text-sm">
                    {money(total)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="w-full" style={{ height: barHeight }} role="img" aria-label={`${title} bar chart`}>
                <ChartContainer config={BREAKDOWN_CONFIG} className="aspect-auto h-full w-full">
                  <BarChart data={chartData} layout="vertical" margin={{ left: 0, right: 12, top: 4, bottom: 4 }}>
                    <CartesianGrid horizontal={false} strokeDasharray="3 3" />
                    <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={compactNum} />
                    <YAxis
                      type="category"
                      dataKey="name"
                      width={106}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: string) => shortLabel(v, 14)}
                    />
                    <ChartTooltip cursor={{ fill: "var(--muted)", opacity: 0.45 }} content={<CategoryTooltip />} />
                    <Bar dataKey="total" radius={[0, 4, 4, 0]} maxBarSize={24} isAnimationActive={false}>
                      {chartData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ChartContainer>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {coloredItems.map((item) => (
                <div
                  key={item.name}
                  className="min-w-0 space-y-1.5 rounded-lg border border-border/75 bg-muted/15 px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium" title={item.name}>
                      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {item.share}%
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className={cn(
                        "text-sm font-semibold tabular-nums",
                        tone === "income"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400",
                      )}
                    >
                      {money(item.total)}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                      {item.count}× · C {compactNum(item.cash)} / B {compactNum(item.bank)}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${Math.min(100, Math.max(item.share, 2))}%`, backgroundColor: item.color }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function DashboardBreakdown({
  month,
  canIncome,
  canExpenses,
  incomeByType,
  expensesByCategory,
  totalIncome,
  totalExpenses,
  salariesPaid,
  showSalariesNote,
  daily,
  loading,
}: {
  month: string;
  canIncome: boolean;
  canExpenses: boolean;
  incomeByType: CategoryBreakdown[];
  expensesByCategory: CategoryBreakdown[];
  totalIncome: number;
  totalExpenses: number;
  salariesPaid: number;
  showSalariesNote: boolean;
  daily: DailyCashFlow[];
  loading: boolean;
}) {
  const [mode, setMode] = useState<ChartMode>("donut");

  const dailyStats = useMemo(() => {
    let activeDays = 0;
    let peakIn = 0;
    let peakOut = 0;
    for (const d of daily) {
      if (d.income > 0 || d.expenses > 0) activeDays += 1;
      if (d.income > peakIn) peakIn = d.income;
      if (d.expenses > peakOut) peakOut = d.expenses;
    }
    return { activeDays, peakIn, peakOut };
  }, [daily]);

  if (!canIncome && !canExpenses) return null;

  return (
    <section aria-label="Income and expense breakdown" className="min-w-0 space-y-3.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Income &amp; Expense Breakdown</h2>
          <p className="text-xs text-muted-foreground">
            Totals by income type, expense category, and daily trend for {formatMonth(month)}.
          </p>
        </div>
        <div className="inline-flex items-center rounded-lg border bg-card p-0.5 shadow-2xs" role="group" aria-label="Chart display style">
          <Button
            type="button"
            size="sm"
            variant={mode === "donut" ? "secondary" : "ghost"}
            className="h-7 px-2.5 text-xs"
            aria-pressed={mode === "donut"}
            onClick={() => setMode("donut")}
          >
            <PieChartIcon className="size-3.5" /> Donut
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "bar" ? "secondary" : "ghost"}
            className="h-7 px-2.5 text-xs"
            aria-pressed={mode === "bar"}
            onClick={() => setMode("bar")}
          >
            <BarChart3 className="size-3.5" /> Bar
          </Button>
        </div>
      </div>

      <div className={cn("grid min-w-0 gap-4", canIncome && canExpenses && "lg:grid-cols-2")}>
        {canIncome ? (
          <BreakdownCard
            title="Income by Type"
            ariaLabel="Income by type"
            emptyLabel={`No income recorded in ${formatMonth(month)}.`}
            centerLabel="Income"
            otherLabel="Other types"
            linkTo="/income"
            items={incomeByType}
            total={totalIncome}
            palette={INCOME_COLORS}
            tone="income"
            mode={mode}
            loading={loading}
          />
        ) : null}

        {canExpenses ? (
          <BreakdownCard
            title="Expenses by Category"
            ariaLabel="Expenses by category"
            emptyLabel={`No expenses recorded in ${formatMonth(month)}.`}
            centerLabel="Expenses"
            otherLabel="Other categories"
            linkTo="/expenses"
            items={expensesByCategory}
            total={totalExpenses}
            palette={EXPENSE_COLORS}
            tone="expense"
            mode={mode}
            loading={loading}
            footnote={showSalariesNote && salariesPaid > 0 ? `Excl. ${money(salariesPaid)} salaries` : null}
          />
        ) : null}
      </div>

      {canIncome && canExpenses && (
        <Card aria-label="Daily income vs expenses" className="min-w-0 gap-0 overflow-hidden py-0 shadow-xs">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 border-b bg-muted/35 py-3.5">
            <div>
              <CardTitle className="text-base">Daily Income vs Expenses</CardTitle>
              <CardDescription className="text-xs tabular-nums">
                {dailyStats.activeDays > 0
                  ? `${dailyStats.activeDays} active day(s) in ${formatMonth(month)} · Peak in ${money(dailyStats.peakIn)} · Peak out ${money(dailyStats.peakOut)}`
                  : `Day-by-day posted cash flow in ${formatMonth(month)}.`}
              </CardDescription>
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-xs bg-[var(--chart-1)]" /> Income
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-xs bg-[var(--chart-5)]" /> Expenses
              </span>
            </div>
          </CardHeader>
          <CardContent className="p-4">
            {loading && daily.length === 0 ? (
              <Loading label="Loading daily trend…" className="py-10" />
            ) : dailyStats.activeDays === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No daily income or expenses recorded in {formatMonth(month)}.
              </p>
            ) : (
              <div className="h-60 w-full" role="img" aria-label={`Daily income vs expenses chart for ${formatMonth(month)}`}>
                <ChartContainer config={DAILY_CONFIG} className="aspect-auto h-full w-full">
                  <BarChart data={daily} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="date"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={8}
                      minTickGap={16}
                      tickFormatter={(v: string) => v.slice(8, 10)}
                    />
                    <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={compactNum} />
                    <ChartTooltip cursor={{ fill: "var(--muted)", opacity: 0.45 }} content={<DailyTooltip />} />
                    <Bar dataKey="income" fill="var(--chart-1)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
                    <Bar dataKey="expenses" fill="var(--chart-5)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
                  </BarChart>
                </ChartContainer>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
