import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import type { SortDir, SortState } from "@/lib/sort";
import { cn } from "@/lib/utils";

export function SortableHead({
  label,
  sortKey,
  sort,
  onSort,
  defaultDir = "asc",
  align = "left",
  className,
}: {
  label: string;
  sortKey: string;
  sort: SortState | null;
  onSort: (key: string, defaultDir?: SortDir) => void;
  defaultDir?: SortDir;
  align?: "left" | "right";
  className?: string;
}) {
  const active = sort?.key === sortKey;
  const dir = active ? sort?.dir : null;

  return (
    <TableHead
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}
      className={cn(align === "right" && "text-right", className)}
    >
      <button
        type="button"
        aria-description="Sortable"
        onClick={() => onSort(sortKey, defaultDir)}
        className={cn(
          "inline-flex min-h-6 items-center gap-1 rounded-sm font-medium transition-colors select-none hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
          align === "right" && "flex-row-reverse",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <span>{label}</span>
        {active ? (
          dir === "asc" ? (
            <ArrowUp aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          ) : (
            <ArrowDown aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          )
        ) : (
          <ArrowUpDown aria-hidden="true" className="size-3 shrink-0 opacity-45" />
        )}
      </button>
    </TableHead>
  );
}
