import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, LogOut, Menu, Signal } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { Link, navigate, useRoute } from "@/lib/router";
import { NAV, firstAccessibleRoute } from "@/lib/resources";
import { initials } from "@/lib/format";
import { roleLabel } from "@/lib/roles";
import { APP_VERSION } from "@/lib/version";
import { ThemeToggle } from "@/components/ThemeToggle";
import { RegisterStatusBar } from "@/components/RegisterStatusBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function Brand({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-8.5 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-600 to-cyan-600 text-white shadow-xs dark:from-teal-400 dark:to-cyan-400 dark:text-slate-950">
        <Signal className="size-4" />
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-bold tracking-tight">ConnecTEL</span>
        {!compact ? <span className="block text-[11px] font-medium text-muted-foreground">ISP Ops · v{APP_VERSION}</span> : null}
      </span>
    </div>
  );
}

function activeNavLabel(
  path: string,
  permissions: ReturnType<typeof useAuth>["permissions"],
  assignedCustomersOnly = false,
): string {
  const resolved = path === "/" ? firstAccessibleRoute(permissions, assignedCustomersOnly) : path;
  if (resolved.startsWith("/customers/")) return "Customer Profile";
  if (resolved === "/registers") return "Registers & Shifts";
  for (const g of NAV) {
    for (const item of g.items) {
      if (item.path === resolved) return item.label;
    }
  }
  return "ConnecTEL";
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const path = useRoute();
  const { can, permissions, user } = useAuth();
  const scoped = Boolean(user?.assigned_customers_only);
  const active = path === "/" ? firstAccessibleRoute(permissions, scoped) : path;
  const [soonOpen, setSoonOpen] = useState(false);

  return (
    <nav className="flex flex-col gap-5 px-3 py-4">
      {NAV.map((group) => {
        const items = group.items.filter((item) => {
          if (!can(item.module, "view")) return false;
          if (item.roles && (!user || !item.roles.includes(user.role))) return false;
          if (scoped && ["reconciliation", "cashbook", "pnl", "salary_liabilities", "audit", "stock"].includes(item.module)) {
            return false;
          }
          return true;
        });
        if (items.length === 0) return null;
        const isSoonGroup = items.every((item) => item.comingSoon);

        if (isSoonGroup) {
          return (
            <div key={group.label} className="border-t border-sidebar-border/80 pt-3">
              <button
                type="button"
                onClick={() => setSoonOpen((o) => !o)}
                className="flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors hover:text-foreground"
              >
                <span>{group.label} ({items.length})</span>
                {soonOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
              {soonOpen ? (
                <div className="mt-1.5 space-y-0.5">
                  {items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <div
                        key={item.path}
                        aria-disabled="true"
                        title="Coming soon"
                        className="flex cursor-not-allowed items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground/60 select-none"
                      >
                        <Icon className="size-4 shrink-0 text-muted-foreground/50" />
                        <span className="truncate">{item.label}</span>
                        <Badge variant="outline" className="ml-auto border-border/70 px-1.5 py-0 text-[10px] font-normal text-muted-foreground">
                          Soon
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        }

        return (
          <div key={group.label} className="space-y-1">
            <p className="px-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground/85 uppercase">{group.label}</p>
            {items.map((item) => {
              const isActive = active === item.path || (item.path === "/customers" && active.startsWith("/customers/"));
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={onNavigate}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "group relative flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-all",
                    isActive
                      ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-2xs"
                      : "font-medium text-sidebar-foreground/75 hover:bg-muted/70 hover:text-sidebar-foreground",
                  )}
                >
                  {isActive ? (
                    <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-r bg-primary" />
                  ) : null}
                  <Icon className={cn("size-4 shrink-0 transition-colors", isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

function UserTile() {
  const { user, logout } = useAuth();
  if (!user) return null;
  return (
    <div className="border-t border-sidebar-border/80 p-3">
      <div className="flex items-center gap-2.5 rounded-lg bg-muted/45 p-2">
        <span className="flex size-8.5 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground">
          {initials(user.display_name || user.username)}
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-medium">{user.display_name || user.username}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{roleLabel(user.role)}</span>
        </span>
        <Button variant="ghost" size="icon-sm" onClick={() => void logout()} aria-label="Sign out" title="Sign out">
          <LogOut className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  if (!user) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-8 gap-2 rounded-lg border-border/80 bg-card px-2 shadow-2xs">
          <span className="flex size-6 items-center justify-center rounded-md bg-primary text-[11px] font-semibold text-primary-foreground">
            {initials(user.display_name || user.username)}
          </span>
          <span className="hidden max-w-[14ch] truncate text-xs font-medium sm:block">{user.display_name || user.username}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <span className="block truncate text-sm font-medium">{user.display_name || user.username}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">{roleLabel(user.role)} · @{user.username}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void logout()}>
          <LogOut /> Sign out
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="px-2 py-1 text-[11px] text-muted-foreground">
          ConnecTEL v{APP_VERSION}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { permissions, user } = useAuth();
  const scoped = Boolean(user?.assigned_customers_only);
  const path = useRoute();
  const sectionName = activeNavLabel(path, permissions, scoped);

  return (
    <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
      <div className="min-h-dvh bg-background">
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-sidebar-border bg-sidebar md:flex">
          <div className="flex h-14 items-center border-b border-sidebar-border/80 px-4">
            <Link to={firstAccessibleRoute(permissions, scoped)} className="outline-none">
              <Brand />
            </Link>
          </div>
          <div className="flex-1 overflow-y-auto scrollbar-thin">
            <NavLinks />
          </div>
          <UserTile />
        </aside>

        <SheetContent side="left" className="w-72 gap-0 bg-sidebar p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="flex h-14 items-center border-b border-sidebar-border px-4">
            <Brand />
          </div>
          <div className="flex-1 overflow-y-auto scrollbar-thin">
            <NavLinks onNavigate={() => setMobileOpen(false)} />
          </div>
          <UserTile />
        </SheetContent>

        <div className="flex min-h-dvh flex-col md:pl-64">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-1.5 border-b border-border/80 bg-background/85 px-2.5 backdrop-blur-md sm:gap-3 sm:px-6">
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open navigation">
                <Menu />
              </Button>
            </SheetTrigger>
            <button className="md:hidden" onClick={() => navigate(firstAccessibleRoute(permissions))} aria-label="ConnecTEL home">
              <Brand compact />
            </button>
            <div className="hidden items-center gap-2 md:flex">
              <span className="text-xs font-medium text-muted-foreground">ConnecTEL</span>
              <span className="text-xs text-muted-foreground/50">/</span>
              <span className="text-sm font-semibold text-foreground">{sectionName}</span>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
              <RegisterStatusBar />
              <Badge variant="outline" className="hidden border-border/80 bg-card font-mono text-[11px] font-normal text-muted-foreground sm:inline-flex">
                v{APP_VERSION}
              </Badge>
              <ThemeToggle />
              <UserMenu />
            </div>
          </header>
          <main className="mx-auto w-full max-w-7xl flex-1 space-y-6 px-4 py-5 sm:px-6 sm:py-6">{children}</main>
        </div>
      </div>
    </Sheet>
  );
}
