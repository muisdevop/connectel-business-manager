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
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn(align === "right" && "text-right", className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey, defaultDir)}
        className={cn(
          "inline-flex items-center gap-1 font-medium transition-colors select-none hover:text-foreground",
          align === "right" && "flex-row-reverse",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <span>{label}</span>
        {active ? (
          dir === "asc" ? <ArrowUp className="size-3.5 text-primary" /> : <ArrowDown className="size-3.5 text-primary" />
        ) : (
          <ArrowUpDown className="size-3 opacity-45" />
        )}
      </button>
    </TableHead>
  );
}
