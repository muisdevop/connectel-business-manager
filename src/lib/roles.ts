import type { Module, Permissions, Role, Row, User } from "./types";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin / Owner",
  accountant: "Accountant",
  cashier: "Cashier / Entry",
  collector: "Collector / Field Staff",
  viewer: "Viewer",
  custom: "Custom Permissions",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: "Full module access preset, including user & permission administration.",
  accountant: "Create/edit registers, customers, employees & day closing; view reports.",
  cashier: "View cashier and lower-level entries. Create and edit own income, expenses, ledger and closing entries.",
  collector: "View assigned collections and eligible expenses. View assigned customers with masked phones and record their payments.",
  viewer: "Read-only access. Financial entries are limited to viewer level.",
  custom: "Custom module access. Financial entries are limited to this account.",
};

export const MODULE_LABELS: { module: Module; label: string; group: string }[] = [
  { module: "dashboard", label: "Dashboard", group: "Overview" },
  { module: "customers", label: "Customers", group: "Customers & Billing" },
  { module: "ledger", label: "Customer Ledger", group: "Customers & Billing" },
  { module: "income", label: "Income", group: "Customers & Billing" },
  { module: "expenses", label: "Expenses", group: "Operations & Cash" },
  { module: "salaries", label: "Salaries", group: "Operations & Team" },
  { module: "employees", label: "Employees", group: "Operations & Team" },
  { module: "reconciliation", label: "Day Start & Closing", group: "Operations & Cash" },
  { module: "users", label: "Users & RBAC", group: "Administration" },
  { module: "cashbook", label: "Cashbook (Legacy)", group: "Future / Reports" },
  { module: "stock", label: "Stock", group: "Future / Reports" },
  { module: "items", label: "Items", group: "Future / Reports" },
  { module: "salary_liabilities", label: "Salary Liabilities", group: "Future / Reports" },
  { module: "pnl", label: "Profit & Loss", group: "Future / Reports" },
  { module: "audit", label: "Audit Trail", group: "Future / Reports" },
];

export function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? role;
}

// Permission-driven ownership rule (reads user.edit_own_only rather than hardcoding role names).
export function canEditRecord(user: User | null, row: Row, hasEditPermission: boolean): boolean {
  if (!hasEditPermission || !user || row.voided) return false;
  return user.edit_own_only ? row.created_by === user.id : true;
}

export function summarizeProtectionFlags(
  subject: Pick<User, "assigned_customers_only" | "limited_visibility" | "mask_phone" | "edit_own_only">,
): string[] {
  const tags: string[] = [];
  if (subject.assigned_customers_only) tags.push("Assigned only");
  if (subject.limited_visibility) tags.push("Limited data");
  if (subject.mask_phone) tags.push("Masked phone");
  if (subject.edit_own_only) tags.push("Own edits");
  return tags;
}

export function summarizePermissions(perms: Permissions | undefined, editOwnOnly?: boolean): string {
  if (!perms) return "—";
  const entries = Object.values(perms);
  const viewable = entries.filter((acts) => acts.includes("view")).length;
  const fullAll = entries.every((acts) => acts.length === 4);
  if (fullAll && !editOwnOnly) return "Full access (all modules)";
  const editable = entries.filter((acts) => acts.includes("edit") || acts.includes("create")).length;
  if (editable === 0) return `${viewable} modules · Read-only`;
  return `${viewable} view · ${editable} write${editOwnOnly ? " · Own edits" : ""}`;
}
