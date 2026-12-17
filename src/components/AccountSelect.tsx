import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";
import type { Row } from "@/lib/types";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function useActiveAccounts(enabled: boolean): Row[] {
  const [accounts, setAccounts] = useState<Row[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api.list("accounts")
      .then((list) => { if (!cancelled) setAccounts(list.filter((a) => !a.voided && a.is_active !== false)); })
      .catch(() => { if (!cancelled) setAccounts([]); });
    return () => { cancelled = true; };
  }, [enabled]);
  return accounts;
}

export function AccountSelect({
  id,
  label = "Account",
  paymentMethod,
  value,
  onChange,
  accounts: providedAccounts,
}: {
  id: string;
  label?: string;
  paymentMethod: string;
  value: string;
  onChange: (next: string) => void;
  accounts?: Row[];
}) {
  const { user, can } = useAuth();
  const isCash = (paymentMethod || "Cash") === "Cash";
  const isAdmin = user?.role === "admin";
  const isAccountant = user?.role === "accountant";
  const shouldPick = Boolean(can("reconciliation", "view") && (isAdmin || (isAccountant && !isCash)));
  const fetched = useActiveAccounts(shouldPick && !providedAccounts);
  const allAccounts = providedAccounts ?? fetched;

  const matching = useMemo(
    () => allAccounts.filter((a) => !a.voided && a.is_active !== false && (isCash ? a.account_type === "cash" : a.account_type !== "cash")),
    [allAccounts, isCash],
  );

  useEffect(() => {
    if (!shouldPick || matching.length === 0) return;
    if (value && matching.some((a) => a.id === value)) return;
    const preferred = isCash
      ? matching.find((a) => a.code === "CASH-OFFICE") ?? matching[0]
      : matching.find((a) => a.code === "BANK-MAIN") ?? matching[0];
    if (preferred && preferred.id !== value) onChange(preferred.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldPick, isCash, matching.length]);

  if (!shouldPick) {
    const caption = isAccountant && isCash
      ? "Posts to your personal Accountant Cash Register."
      : user?.role === "cashier"
        ? "Posts to your personal Cashier drawer (hand over at day close)."
        : user?.role === "collector"
          ? "Posts to your Collector Clearing account until settled."
          : "Posts to default register.";
    return (
      <div className="space-y-1">
        <Label className="text-muted-foreground">{label}</Label>
        <p className="rounded-md border border-dashed bg-muted/25 px-3 py-2 text-xs text-muted-foreground">{caption}</p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Select account…" /></SelectTrigger>
        <SelectContent>
          {matching.map((a) => (
            <SelectItem key={a.id} value={a.id}>{String(a.code)} — {String(a.name)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
