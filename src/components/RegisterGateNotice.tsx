import { useEffect, useState } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Link } from "@/lib/router";
import type { RegisterStatus } from "@/lib/types";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function RegisterGateNotice({
  date,
  enabled = true,
  onNavigate,
}: {
  date: string;
  enabled?: boolean;
  onNavigate?: () => void;
}) {
  const { settings } = useAuth();
  const [status, setStatus] = useState<RegisterStatus | null>(null);
  const active = enabled && settings.shift_gate_active;

  useEffect(() => {
    if (!active || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setStatus(null);
      return;
    }
    let cancelled = false;
    api.registerStatus(date)
      .then((st) => { if (!cancelled) setStatus(st); })
      .catch(() => { if (!cancelled) setStatus(null); });
    return () => { cancelled = true; };
  }, [date, active]);

  if (!active || !status || status.shift_gate_active === false) return null;

  if (!status.requires_own_register) {
    if (status.office_status === "open") return null;
    return (
      <Alert className="border-amber-500/45 bg-amber-500/12 text-amber-950 dark:text-amber-200">
        {status.office_status === "closed" ? <Lock className="size-4" /> : <AlertTriangle className="size-4" />}
        <AlertDescription className="text-xs">
          Office register for <strong>{formatDate(date)}</strong> is {status.office_status === "closed" ? "closed and locked" : "not open yet"}. Ask Admin to {status.office_status === "closed" ? "reopen it" : "Start Day"} before saving.
        </AlertDescription>
      </Alert>
    );
  }

  const st = status.current_session?.status ?? "not_started";
  if (st === "open") return null;

  return (
    <Alert className="border-amber-500/45 bg-amber-500/12 text-amber-950 dark:text-amber-200">
      {st === "closed" ? <Lock className="size-4" /> : <AlertTriangle className="size-4" />}
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>
          Your register for <strong>{formatDate(date)}</strong> is {st === "closed" ? "closed & locked" : "not open"}. Saving will be blocked until it is open.
        </span>
        <Link
          to={`/reconciliation?date=${date}`}
          onClick={onNavigate}
          className="font-semibold text-primary underline-offset-4 hover:underline"
        >
          {st === "closed" ? "View / Reopen →" : "Start Day →"}
        </Link>
      </AlertDescription>
    </Alert>
  );
}
