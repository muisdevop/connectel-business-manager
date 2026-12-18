import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export const DEFAULT_PAGE_SIZES = [10, 25, 50, 100] as const;
export const CUSTOMERS_PAGE_SIZE_KEY = "connectel:customers_page_size";

function readStoredPageSize(storageKey: string | undefined, fallback: number, allowed: readonly number[]): number {
  if (!storageKey || typeof window === "undefined") return fallback;
  try {
    const raw = Number(window.localStorage.getItem(storageKey));
    if (Number.isFinite(raw) && allowed.includes(raw)) return raw;
  } catch {
    // Ignore storage access errors (private mode / restricted environments).
  }
  return fallback;
}

export function usePageSize(
  storageKey?: string,
  defaultSize = 25,
  allowed: readonly number[] = DEFAULT_PAGE_SIZES,
): [number, (next: number) => void] {
  const [pageSize, setPageSizeState] = useState<number>(() =>
    readStoredPageSize(storageKey, defaultSize, allowed),
  );

  const setPageSize = useCallback((next: number) => {
    if (!Number.isFinite(next) || !allowed.includes(next)) return;
    setPageSizeState(next);
    if (storageKey && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(storageKey, String(next));
      } catch {
        // Ignore storage write errors.
      }
    }
  }, [storageKey, allowed]);

  return [pageSize, setPageSize];
}

export function usePagination<T>(
  rows: T[],
  {
    pageSize,
    resetKey,
  }: {
    pageSize: number;
    resetKey?: string;
  },
) {
  const [page, setPageState] = useState(1);
  const prevResetRef = useRef(resetKey);
  const prevSizeRef = useRef(pageSize);

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // Reset only when filters/search/sort/pageSize change — NOT on background data reloads.
  useEffect(() => {
    if (prevResetRef.current !== resetKey || prevSizeRef.current !== pageSize) {
      prevResetRef.current = resetKey;
      prevSizeRef.current = pageSize;
      setPageState(1);
    }
  }, [resetKey, pageSize]);

  // Clamp if rows shrink (e.g. deleting the last item on the last page).
  useEffect(() => {
    if (page > totalPages) {
      setPageState(totalPages);
    }
  }, [page, totalPages]);

  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (safePage - 1) * pageSize;

  const pageRows = useMemo(
    () => rows.slice(startIndex, startIndex + pageSize),
    [rows, startIndex, pageSize],
  );

  const setPage = useCallback((next: number) => {
    const clamped = Math.min(Math.max(1, Math.trunc(next)), totalPages);
    setPageState(clamped);
  }, [totalPages]);

  return {
    page: safePage,
    setPage,
    pageSize,
    total,
    totalPages,
    start: total === 0 ? 0 : startIndex + 1,
    end: Math.min(startIndex + pageRows.length, total),
    pageRows,
  };
}

export type PageToken = number | "ellipsis";

export function buildPageTokens(page: number, totalPages: number): PageToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (page <= 3) {
    return [1, 2, 3, 4, "ellipsis", totalPages];
  }
  if (page >= totalPages - 2) {
    return [1, "ellipsis", totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, "ellipsis", page - 1, page, page + 1, "ellipsis", totalPages];
}
