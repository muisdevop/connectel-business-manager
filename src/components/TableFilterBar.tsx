import { useCallback, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { roleLabel } from "@/lib/roles";
import { collator } from "@/lib/sort";
import { cn } from "@/lib/utils";

export const ALL_FILTER = "__all__";

const USER_FALLBACK_KEYS = [
  "created_by_name",
  "created_by_username",
  "received_by",
  "approved_by",
  "paid_by",
  "checked_by",
] as const;

export function resolveRowUser(row: Record<string, unknown>): string {
  for (const key of USER_FALLBACK_KEYS) {
    const val = row[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

export function resolveRowRole(row: Record<string, unknown>): string {
  const val = row.created_by_role;
  return typeof val === "string" ? val.trim() : "";
}

export interface UseUserRoleFilterOptions<T> {
  userResolver?: (row: T) => string;
  roleResolver?: (row: T) => string;
}

export function useUserRoleFilter<T>(
  rows: T[],
  options?: UseUserRoleFilterOptions<T>,
) {
  const [userFilter, setUserFilter] = useState(ALL_FILTER);
  const [roleFilter, setRoleFilter] = useState(ALL_FILTER);

  const userResolver = options?.userResolver;
  const roleResolver = options?.roleResolver;

  const getUser = useCallback(
    (row: T) => {
      const value = userResolver
        ? userResolver(row)
        : resolveRowUser(row as Record<string, unknown>);
      return value.trim();
    },
    [userResolver],
  );

  const getRole = useCallback(
    (row: T) => {
      const value = roleResolver
        ? roleResolver(row)
        : resolveRowRole(row as Record<string, unknown>);
      return value.trim();
    },
    [roleResolver],
  );

  const users = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      const u = getUser(row);
      if (u) set.add(u);
    }
    return Array.from(set).sort((a, b) => collator.compare(a, b));
  }, [rows, getUser]);

  const roles = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      const r = getRole(row);
      if (r) set.add(r);
    }
    return Array.from(set).sort((a, b) => collator.compare(roleLabel(a), roleLabel(b)));
  }, [rows, getRole]);

  const matches = useCallback(
    (row: T) => {
      if (userFilter !== ALL_FILTER && getUser(row) !== userFilter) return false;
      if (roleFilter !== ALL_FILTER && getRole(row) !== roleFilter) return false;
      return true;
    },
    [userFilter, roleFilter, getUser, getRole],
  );

  const filtered = useMemo(
    () => (userFilter === ALL_FILTER && roleFilter === ALL_FILTER ? rows : rows.filter(matches)),
    [rows, userFilter, roleFilter, matches],
  );

  const reset = useCallback(() => {
    setUserFilter(ALL_FILTER);
    setRoleFilter(ALL_FILTER);
  }, []);

  return {
    userFilter,
    setUserFilter,
    roleFilter,
    setRoleFilter,
    users,
    roles,
    filtered,
    matches,
    hasActiveFilter: userFilter !== ALL_FILTER || roleFilter !== ALL_FILTER,
    reset,
    getUser,
    getRole,
  };
}

export interface UserRoleFilterControlsProps {
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  searchLabel?: string;
  userFilter?: string;
  onUserFilterChange?: (value: string) => void;
  users?: string[];
  userAriaLabel?: string;
  userAllLabel?: string;
  showUserFilter?: boolean;
  roleFilter?: string;
  onRoleFilterChange?: (value: string) => void;
  roles?: string[];
  roleAriaLabel?: string;
  roleAllLabel?: string;
  showRoleFilter?: boolean;
  className?: string;
}

export function UserRoleFilterControls({
  search,
  onSearchChange,
  searchPlaceholder = "Search…",
  searchLabel = "Search table",
  userFilter = ALL_FILTER,
  onUserFilterChange,
  users = [],
  userAriaLabel = "Filter by user",
  userAllLabel = "All users",
  showUserFilter = true,
  roleFilter = ALL_FILTER,
  onRoleFilterChange,
  roles = [],
  roleAriaLabel = "Filter by role",
  roleAllLabel = "All roles",
  showRoleFilter = true,
  className,
}: UserRoleFilterControlsProps) {
  const userOptions = useMemo(() => {
    if (userFilter !== ALL_FILTER && !users.includes(userFilter)) {
      return [userFilter, ...users];
    }
    return users;
  }, [users, userFilter]);

  const roleOptions = useMemo(() => {
    if (roleFilter !== ALL_FILTER && !roles.includes(roleFilter)) {
      return [roleFilter, ...roles];
    }
    return roles;
  }, [roles, roleFilter]);

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
      {onSearchChange !== undefined ? (
        <div className="relative min-w-0 flex-1 basis-44 sm:w-52 sm:flex-initial">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={search ?? ""}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchLabel}
            className="h-8 w-full pl-8 text-sm"
          />
        </div>
      ) : null}

      {showUserFilter && onUserFilterChange ? (
        <Select value={userFilter} onValueChange={onUserFilterChange}>
          <SelectTrigger
            size="sm"
            aria-label={userAriaLabel}
            className="h-8 min-w-[128px] max-w-full flex-1 sm:w-40 sm:flex-none"
          >
            <SelectValue placeholder={userAllLabel} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_FILTER}>{userAllLabel}</SelectItem>
            {userOptions.map((u) => (
              <SelectItem key={u} value={u}>
                {u}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      {showRoleFilter && onRoleFilterChange ? (
        <Select value={roleFilter} onValueChange={onRoleFilterChange}>
          <SelectTrigger
            size="sm"
            aria-label={roleAriaLabel}
            className="h-8 min-w-[128px] max-w-full flex-1 sm:w-40 sm:flex-none"
          >
            <SelectValue placeholder={roleAllLabel} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_FILTER}>{roleAllLabel}</SelectItem>
            {roleOptions.map((r) => (
              <SelectItem key={r} value={r}>
                {roleLabel(r)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
