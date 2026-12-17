import { useMemo, type ReactNode } from "react";
import {
  Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { SortableHead } from "@/components/SortableHead";
import { RoleBadge, StatusBadge } from "@/components/StatusBadge";
import { resolveRowRole, resolveRowUser } from "@/components/TableFilterBar";
import { amount, formatDate, num, qty } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { useSort } from "@/lib/sort";
import type { ColumnConfig } from "@/lib/resources";
import type { Row } from "@/lib/types";
import { cn } from "@/lib/utils";

export type RefMaps = Record<string, Map<string, string>>;

function UserRoleCell({ row, fallback }: { row: Row; fallback?: unknown }) {
  const userName = resolveRowUser(row) || String(fallback ?? "").trim();
  const role = resolveRowRole(row);
  if (!userName && !role) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{userName || "—"}</span>
      {role ? <RoleBadge role={role} label={roleLabel(role)} /> : null}
    </div>
  );
}

function Cell({ column, row, refMaps }: { column: ColumnConfig; row: Row; refMaps?: RefMaps }) {
  const raw = row[column.key];
  switch (column.type) {
    case "money":
      return <span className="tabular-nums">{amount(raw)}</span>;
    case "qty":
      return <span className="tabular-nums">{qty(raw)}</span>;
    case "signed": {
      const n = num(raw);
      return <span className={cn("tabular-nums", n < 0 && "text-destructive")}>{n > 0 ? `+${amount(n)}` : amount(n)}</span>;
    }
    case "date":
      return <span className="whitespace-nowrap">{formatDate(raw)}</span>;
    case "badge":
      return <StatusBadge value={String(raw ?? "")} />;
    case "ref": {
      const label = column.refResource ? refMaps?.[column.refResource]?.get(String(raw ?? "")) : undefined;
      return <span>{label ?? "—"}</span>;
    }
    case "by":
      return <UserRoleCell row={row} fallback={raw} />;
    default: {
      const text = raw === null || raw === undefined || raw === "" ? "" : String(raw);
      return text ? <span className="block max-w-[28ch] truncate">{text}</span> : <span className="text-muted-foreground">—</span>;
    }
  }
}

export function DataTable({
  columns,
  rows,
  refMaps,
  actions,
  footer,
  rowClassName,
  ariaLabel = "Data table",
  showUserRole = false,
}: {
  columns: ColumnConfig[];
  rows: Row[];
  refMaps?: RefMaps;
  actions?: (row: Row) => ReactNode;
  footer?: ReactNode;
  rowClassName?: (row: Row) => string;
  ariaLabel?: string;
  showUserRole?: boolean;
}) {
  const effectiveColumns = useMemo<ColumnConfig[]>(() => {
    if (!showUserRole || columns.some((c) => c.type === "by")) return columns;
    return [
      ...columns,
      { key: "created_by_name", label: "Entered by", type: "by", hideOnMobile: true },
    ];
  }, [columns, showUserRole]);

  const getters = useMemo(
    () =>
      Object.fromEntries(
        effectiveColumns.map((col) => [
          col.key,
          (row: Row) => {
            if (col.type === "ref" && col.refResource) {
              return refMaps?.[col.refResource]?.get(String(row[col.key] ?? "")) ?? "";
            }
            if (col.type === "by") {
              const u = resolveRowUser(row) || String(row[col.key] ?? "");
              const role = resolveRowRole(row);
              return role ? `${u} ${roleLabel(role)}` : u;
            }
            return row[col.key];
          },
        ]),
      ),
    [effectiveColumns, refMaps],
  );

  const { sort, onSort, rows: sorted } = useSort(rows, getters);

  return (
    <div role="region" tabIndex={0} aria-label={ariaLabel} className="overflow-x-auto">
      <Table>
        <TableHeader className="bg-muted/40">
          <TableRow className="hover:bg-transparent">
            {effectiveColumns.map((column) => (
              <SortableHead
                key={column.key}
                label={column.label}
                sortKey={column.key}
                sort={sort}
                onSort={onSort}
                align={column.align}
                className={cn(column.hideOnMobile && "hidden md:table-cell")}
              />
            ))}
            {actions ? <TableHead scope="col" className="w-px text-right"><span className="sr-only">Actions</span></TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={row.id} className={cn(row.voided && "opacity-55", rowClassName?.(row))}>
              {effectiveColumns.map((column) => (
                <TableCell
                  key={column.key}
                  className={cn(column.align === "right" && "text-right", column.hideOnMobile && "hidden md:table-cell")}
                >
                  <Cell column={column} row={row} refMaps={refMaps} />
                </TableCell>
              ))}
              {actions ? <TableCell className="text-right">{actions(row)}</TableCell> : null}
            </TableRow>
          ))}
        </TableBody>
        {footer ? <TableFooter>{footer}</TableFooter> : null}
      </Table>
    </div>
  );
}
