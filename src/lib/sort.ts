import { useMemo, useState } from "react";

export type SortDir = "asc" | "desc";

export interface SortState {
  key: string;
  dir: SortDir;
}

const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;
export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

function comparePrimitive(a: unknown, b: unknown): number {
  const emptyA = isEmpty(a);
  const emptyB = isEmpty(b);
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;

  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }

  const aIsNum = typeof a === "number" || (typeof a === "string" && NUMERIC_RE.test(a.trim()));
  const bIsNum = typeof b === "number" || (typeof b === "string" && NUMERIC_RE.test(b.trim()));
  if (aIsNum && bIsNum) {
    return Number(a) - Number(b);
  }

  return collator.compare(String(a), String(b));
}

export function toggleSort(prev: SortState | null, key: string, defaultDir: SortDir = "asc"): SortState | null {
  if (!prev || prev.key !== key) return { key, dir: defaultDir };
  if (prev.dir === defaultDir) return { key, dir: defaultDir === "asc" ? "desc" : "asc" };
  return null;
}

export function sortRows<T>(
  rows: T[],
  sort: SortState | null,
  getters?: Record<string, (row: T) => unknown>,
): T[] {
  if (!sort) return rows;
  const get = getters?.[sort.key] ?? ((row: T) => (row as Record<string, unknown>)[sort.key]);
  const factor = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = get(a);
    const vb = get(b);
    const emptyA = isEmpty(va);
    const emptyB = isEmpty(vb);
    if (emptyA && emptyB) return 0;
    if (emptyA) return 1;
    if (emptyB) return -1;
    return comparePrimitive(va, vb) * factor;
  });
}

export function useSort<T>(
  rows: T[],
  getters?: Record<string, (row: T) => unknown>,
  initialSort: SortState | null = null,
) {
  const [sort, setSort] = useState<SortState | null>(initialSort);
  const onSort = (key: string, defaultDir?: SortDir) => setSort((prev) => toggleSort(prev, key, defaultDir));
  const sorted = useMemo(() => sortRows(rows, sort, getters), [rows, sort, getters]);
  return { sort, setSort, onSort, rows: sorted };
}
