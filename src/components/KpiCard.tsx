import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Tone = "default" | "positive" | "negative" | "warning" | "info";

const VALUE_TONE: Record<Tone, string> = {
  default: "text-foreground",
  positive: "text-emerald-600 dark:text-emerald-400",
  negative: "text-rose-600 dark:text-rose-400",
  warning: "text-amber-600 dark:text-amber-400",
  info: "text-sky-600 dark:text-sky-400",
};

const ICON_TONE: Record<Tone, string> = {
  default: "bg-muted text-muted-foreground",
  positive: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400",
  negative: "bg-rose-500/12 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400",
  warning: "bg-amber-500/12 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400",
  info: "bg-sky-500/12 text-sky-600 dark:bg-sky-500/15 dark:text-sky-400",
};

const ACCENT_TOP: Record<Tone, string> = {
  default: "border-t-border",
  positive: "border-t-emerald-500/70",
  negative: "border-t-rose-500/70",
  warning: "border-t-amber-500/70",
  info: "border-t-sky-500/70",
};

export function KpiCard({
  label,
  value,
  icon: Icon,
  tone = "default",
  hint,
  loading,
}: {
  label: string;
  value: string;
  icon: LucideIcon;
  tone?: Tone;
  hint?: string;
  loading?: boolean;
}) {
  return (
    <Card className={cn("gap-2.5 border-t-2 py-4 shadow-xs transition-colors hover:border-border", ACCENT_TOP[tone])}>
      <div className="flex items-center justify-between gap-2 px-4">
        <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">{label}</span>
        <span className={cn("flex size-7.5 shrink-0 items-center justify-center rounded-lg", ICON_TONE[tone])}>
          <Icon className="size-4" />
        </span>
      </div>
      <div className="px-4">
        {loading ? (
          <Skeleton className="h-7 w-24" />
        ) : (
          <p className={cn("text-xl font-semibold tracking-tight tabular-nums sm:text-2xl", VALUE_TONE[tone])}>{value}</p>
        )}
        {hint ? <p className="mt-1 text-xs leading-snug text-muted-foreground">{hint}</p> : null}
      </div>
    </Card>
  );
}
