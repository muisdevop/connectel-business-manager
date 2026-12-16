import { useEffect, useState } from "react";
import { api, ApiError, messageFor } from "@/lib/api";
import type { Dashboard } from "@/lib/types";

export function useLiveDashboard(month: string, allowed: boolean) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!allowed) return;
    let controller: AbortController | undefined;
    let timer: number;
    setError(null);
    setData(null);

    async function load(signal: AbortSignal, since?: number) {
      try {
        const next = await api.dashboard(month, since, signal);
        if (signal.aborted) return;
        setData(next);
        setError(null);
        // Reconnect after each write or heartbeat. Never overlap requests.
        timer = window.setTimeout(() => load(signal, next.revision), 250);
      } catch (err) {
        if (signal.aborted) return;
        setError(messageFor(err));
        if (err instanceof ApiError && [401, 403].includes(err.status)) {
          setData(null);
          return;
        }
        timer = window.setTimeout(() => load(signal), 3000);
      }
    }

    function stop() {
      controller?.abort();
      window.clearTimeout(timer);
    }
    function restart() {
      stop();
      if (document.hidden) return;
      controller = new AbortController();
      void load(controller.signal);
    }
    restart();
    document.addEventListener("visibilitychange", restart);
    window.addEventListener("online", restart);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("online", restart);
    };
  }, [month, allowed, attempt]);

  const current = data?.month === month ? data : null;
  return { data: current, loading: !current && !error, error, retry: () => setAttempt((n) => n + 1) };
}
