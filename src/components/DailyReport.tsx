import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { amount, formatDate, formatMonth, todayISO } from "@/lib/format";
import type { DailyCashFlow } from "@/lib/types";

export function DailyReport({ days, month }: { days: DailyCashFlow[]; month: string }) {
  const [expanded, setExpanded] = useState(false);
  const today = todayISO();
  const income = days.reduce((total, d) => total + Math.round(d.income * 100), 0);
  const expenses = days.reduce((total, d) => total + Math.round(d.expenses * 100), 0);
  const visible = expanded ? days : days.filter((d) => d.date === today || d.income || d.expenses);
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 py-3">
        <div>
          <CardTitle>Daily income &amp; expenses</CardTitle>
          <CardDescription>Receipts less operating expenses in Rs. Salary payments are separate.</CardDescription>
        </div>
        <Button variant="outline" size="sm" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide empty days" : "Show all days"}
        </Button>
      </CardHeader>
      <div className="max-h-80 overflow-auto">
        <Table aria-label="Daily income and expenses">
          <TableHeader className="bg-muted">
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead className="text-right">Income</TableHead>
              <TableHead className="text-right">Expenses</TableHead>
              <TableHead className="text-right">Net</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="tabular-nums">
            {visible.length === 0 && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No entries this month</TableCell></TableRow>}
            {visible.slice().reverse().map((d) => (
              <TableRow key={d.date} className={d.date === today ? "bg-primary/5 font-medium" : ""}>
                <TableCell>{formatDate(d.date)}{d.date === today && " · Today"}</TableCell>
                <TableCell className="text-right">{amount(d.income)}</TableCell>
                <TableCell className="text-right">{amount(d.expenses)}</TableCell>
                <TableCell className={`text-right font-semibold ${d.net < 0 ? "text-destructive" : ""}`}>{amount(d.net)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter className="tabular-nums">
            <TableRow>
              <TableCell>{formatMonth(month)}</TableCell>
              <TableCell className="text-right">{amount(income / 100)}</TableCell>
              <TableCell className="text-right">{amount(expenses / 100)}</TableCell>
              <TableCell className="text-right">{amount((income - expenses) / 100)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </Card>
  );
}
