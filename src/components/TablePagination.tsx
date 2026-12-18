import { useId, type RefObject } from "react";
import { ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import { buildPageTokens, DEFAULT_PAGE_SIZES } from "@/lib/pagination";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const STICKY_HEADER_OFFSET = 72;

export function TablePagination({
  page,
  totalPages,
  pageSize,
  total,
  start,
  end,
  itemLabel = "items",
  ariaLabel = "Table pages",
  pageSizes = DEFAULT_PAGE_SIZES,
  onPageChange,
  onPageSizeChange,
  scrollTargetRef,
  className,
}: {
  page: number;
  totalPages: number;
  pageSize: number;
  total: number;
  start: number;
  end: number;
  itemLabel?: string;
  ariaLabel?: string;
  pageSizes?: readonly number[];
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  scrollTargetRef?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const sizeId = useId();

  if (total === 0) return null;

  const tokens = buildPageTokens(page, totalPages);

  function goTo(next: number) {
    if (next === page || next < 1 || next > totalPages) return;
    onPageChange(next);
    const el = scrollTargetRef?.current;
    if (el) {
      const top = el.getBoundingClientRect().top;
      if (top < STICKY_HEADER_OFFSET) {
        window.scrollTo({
          top: Math.max(0, window.scrollY + top - STICKY_HEADER_OFFSET),
          behavior: "instant",
        });
      }
    }
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground",
        className,
      )}
    >
      <span className="tabular-nums">
        Showing <span className="font-medium text-foreground">{start}–{end}</span> of{" "}
        <span className="font-medium text-foreground">{total}</span> {itemLabel}
      </span>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <Label htmlFor={sizeId} className="text-xs font-normal whitespace-nowrap text-muted-foreground">
            Per page
          </Label>
          <Select value={String(pageSize)} onValueChange={(v) => onPageSizeChange(Number(v))}>
            <SelectTrigger id={sizeId} className="h-8 w-[4.5rem] bg-background text-xs tabular-nums">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {pageSizes.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <nav aria-label={ariaLabel} className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 min-w-8 gap-1 px-2 text-xs"
            disabled={page <= 1}
            onClick={() => goTo(page - 1)}
            aria-label="Previous page"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Previous</span>
          </Button>

          <span className="px-1.5 text-xs font-medium text-foreground tabular-nums sm:hidden">
            {page} / {totalPages}
          </span>

          <div className="hidden items-center gap-1 sm:flex">
            {tokens.map((token, idx) =>
              token === "ellipsis" ? (
                <span
                  key={`e-${idx}`}
                  aria-hidden="true"
                  className="flex size-8 items-center justify-center text-muted-foreground"
                >
                  <MoreHorizontal className="size-3.5" />
                </span>
              ) : (
                <Button
                  key={token}
                  type="button"
                  variant={token === page ? "secondary" : "ghost"}
                  size="sm"
                  className={cn(
                    "h-8 min-w-8 px-2 text-xs tabular-nums",
                    token === page && "font-semibold text-foreground",
                  )}
                  aria-label={`Page ${token}`}
                  aria-current={token === page ? "page" : undefined}
                  onClick={() => goTo(token)}
                >
                  {token}
                </Button>
              ),
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 min-w-8 gap-1 px-2 text-xs"
            disabled={page >= totalPages}
            onClick={() => goTo(page + 1)}
            aria-label="Next page"
          >
            <span className="hidden sm:inline">Next</span>
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
        </nav>
      </div>
    </div>
  );
}
