import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// Semantic tones for data-driven statuses. Kept subtle so dense tables stay calm.
const TONES: Record<string, string> = {
  // positive / settled
  Cleared: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  OK: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  Promised: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  Contacted: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  // attention
  Pending: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  REORDER: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  Advance: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  // negative / destructive
  "NEGATIVE STOCK": "bg-destructive/12 text-destructive border-destructive/25",
  voided: "bg-destructive/12 text-destructive border-destructive/25",
  // neutral categories
  Active: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  Inactive: "bg-secondary text-muted-foreground border-border",
  "On Time": "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  Late: "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/20",
  Recharge: "bg-teal-500/12 text-teal-700 dark:text-teal-400 border-teal-500/20",
  Invoice: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-400 border-indigo-500/20",
  Payment: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  Existing: "bg-secondary text-secondary-foreground border-border",
  New: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  Shifted: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  GPON: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  EPON: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20",
  Overdue: "bg-destructive/12 text-destructive border-destructive/25",
  "Due today": "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  "Auto · Ledger": "bg-indigo-500/12 text-indigo-700 dark:text-indigo-400 border-indigo-500/20",
  Purchase: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  Issued: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  Returned: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20",
  "Monthly Salary": "bg-secondary text-secondary-foreground border-border",
  created: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  updated: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  // accounting & register lifecycle
  Open: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
  Closed: "bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/25",
  "Not Started": "bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25",
  Accepted: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
  Rejected: "bg-destructive/12 text-destructive border-destructive/25",
  Balanced: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25",
  Short: "bg-destructive/12 text-destructive border-destructive/25",
  Over: "bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25",
  Reversed: "bg-secondary text-muted-foreground border-border",
  cash: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  bank: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  wallet: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20",
  asset: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  liability: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  equity: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20",
  revenue: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  expense: "bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/20",
};

export function StatusBadge({ value, className }: { value: string; className?: string }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  const tone = TONES[value];
  return (
    <Badge variant="outline" className={cn("font-medium", tone ?? "bg-secondary text-secondary-foreground border-border", className)}>
      {value}
    </Badge>
  );
}

const ROLE_TONES: Record<string, string> = {
  admin: "bg-violet-500/12 text-violet-700 dark:text-violet-400 border-violet-500/20",
  accountant: "bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/20",
  cashier: "bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/20",
  collector: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-400 border-indigo-500/20",
  custom: "bg-teal-500/12 text-teal-700 dark:text-teal-400 border-teal-500/20",
  viewer: "bg-secondary text-secondary-foreground border-border",
};

export function RoleBadge({ role, label }: { role: string; label?: string }) {
  return (
    <Badge variant="outline" className={cn("font-medium", ROLE_TONES[role] ?? ROLE_TONES.viewer)}>
      {label ?? role}
    </Badge>
  );
}