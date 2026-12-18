import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Lock, Sunrise } from "lucide-react";
import { useAuth } from "@/auth/AuthContext";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Link, useRoute } from "@/lib/router";
import type { RegisterStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

export function RegisterStatusBar() {
  const { user, can, settings } = useAuth();
  const path = useRoute();
  const [status, setStatus] = useState<RegisterStatus | null>(null);

  const visible = Boolean(
    user &&
    settings.shift_gate_active &&
    can("reconciliation", "create") &&
    !user.assigned_customers_only &&
    !user.limited_visibility,
  );

  const refresh = useCallback(async () => {
    if (!visible) return;
    try {
      setStatus(await api.registerStatus());
    } catch {
      // Non-fatal header indicator
    }
  }, [visible]);

  useEffect(() => {
    void refresh();
  }, [refresh, path, user?.id]);

  useEffect(() => {
    if (!visible) return;
    const onChanged = () => { void refresh(); };
    window.addEventListener("app:register-changed", onChanged);
    return () => window.removeEventListener("app:register-changed", onChanged);
  }, [visible, refresh]);

  if (!visible || !status || status.shift_gate_active === false) return null;

  if (!status.requires_own_register) {
    // Collector / non-register user: show office day status
    const isOpen = status.office_status === "open";
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap",
          isOpen
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
            : "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300",
        )}
        title={isOpen ? "Office register is open today" : "Office register is not open yet — ask Admin to Start Day"}
      >
        {isOpen ? <CheckCircle2 className="size-3.5 shrink-0" /> : <Lock className="size-3.5 shrink-0" />}
        <span className="hidden sm:inline">{isOpen ? "Office Open" : "Office Closed"}</span>
      </span>
    );
  }

  const openSession = status.open_session;
  const todaySession = status.current_session;
  const today = status.today;
  const isStaleOpen = Boolean(openSession && openSession.date !== today);

  if (isStaleOpen && openSession) {
    return (
      <Link
        to={`/reconciliation?date=${openSession.date}`}
        aria-label={`Previous shift ${formatDate(openSession.date)} still open`}
        title={`Close ${formatDate(openSession.date)} shift first`}
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold whitespace-nowrap text-amber-900 transition-colors hover:bg-amber-500/25 sm:px-2.5 dark:text-amber-200"
      >
        <AlertTriangle className="size-3.5 shrink-0" />
        <span className="hidden sm:inline">Close {formatDate(openSession.date)}</span>
      </Link>
    );
  }

  if (todaySession?.status === "open") {
    return (
      <Link
        to={`/reconciliation?date=${today}`}
        aria-label={`Register open for ${formatDate(today)}`}
        title={`Shift open · ${formatDate(today)}`}
        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold whitespace-nowrap text-emerald-700 transition-colors hover:bg-emerald-500/20 sm:px-2.5 dark:text-emerald-400"
      >
        <CheckCircle2 className="size-3.5 shrink-0" />
        <span className="hidden sm:inline">Shift Open · {formatDate(today)}</span>
      </Link>
    );
  }

  if (todaySession?.status === "closed") {
    return (
      <Link
        to={`/reconciliation?date=${today}`}
        aria-label={`Register closed for ${formatDate(today)}`}
        title={`Day closed · ${formatDate(today)}`}
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2 py-1 text-[11px] font-semibold whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted sm:px-2.5"
      >
        <Lock className="size-3.5 shrink-0" />
        <span className="hidden sm:inline">Day Closed</span>
      </Link>
    );
  }

  return (
    <Link
      to={`/reconciliation?date=${today}`}
      aria-label="Start day to open your register"
      title="Start day to open your register"
      className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold whitespace-nowrap text-amber-900 transition-colors hover:bg-amber-500/25 sm:px-2.5 dark:text-amber-200"
    >
      <Sunrise className="size-3.5 shrink-0" />
      <span className="hidden sm:inline">Start Day</span>
    </Link>
  );
}
