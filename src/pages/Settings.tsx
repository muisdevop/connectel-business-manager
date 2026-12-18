import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, CalendarOff, Loader2, RefreshCw, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, Forbidden, Loading } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api, messageFor, notifyRegisterChanged } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { SystemSettings } from "@/lib/types";

export function Settings() {
  const { user, refresh } = useAuth();
  const isAdmin = user?.role === "admin";

  const [saved, setSaved] = useState<SystemSettings | null>(null);
  const [allowDelete, setAllowDelete] = useState(false);
  const [pauseShifts, setPauseShifts] = useState(false);
  const [pauseUntil, setPauseUntil] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const loadedRef = useRef(false);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    const isInitial = !loadedRef.current;
    if (isInitial) {
      setLoading(true);
      setError(null);
    } else {
      setRefreshing(true);
    }
    try {
      const data = await api.getSystemSettings();
      loadedRef.current = true;
      setSaved(data);
      setAllowDelete(data.allow_permanent_delete);
      setPauseShifts(data.shift_gate_paused);
      setPauseUntil(data.shift_gate_paused_until ?? "");
      setError(null);
    } catch (err) {
      const msg = messageFor(err);
      if (isInitial) setError(msg);
      else toast.error(msg);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!isAdmin) return <Forbidden section="Settings" />;

  const expired = Boolean(saved?.shift_gate_paused && saved?.shift_gate_active);
  const dirty = Boolean(
    saved && (
      allowDelete !== saved.allow_permanent_delete ||
      pauseShifts !== saved.shift_gate_paused ||
      (pauseShifts ? (pauseUntil || null) : null) !== (saved.shift_gate_paused ? saved.shift_gate_paused_until : null)
    ),
  );

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaveError(null);
    setSaving(true);
    try {
      const next = await api.updateSystemSettings({
        allow_permanent_delete: allowDelete,
        shift_gate_paused: pauseShifts,
        shift_gate_paused_until: pauseShifts && pauseUntil ? pauseUntil : null,
      });
      setSaved(next);
      setAllowDelete(next.allow_permanent_delete);
      setPauseShifts(next.shift_gate_paused);
      setPauseUntil(next.shift_gate_paused_until ?? "");
      await refresh();
      notifyRegisterChanged();
      toast.success("Settings saved.");
    } catch (err) {
      setSaveError(messageFor(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings"
        description="System-wide controls for entry removal and daily Start / Close Day shift requirements."
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading || refreshing || saving}>
            <RefreshCw className={loading || refreshing ? "animate-spin" : undefined} /> Refresh
          </Button>
        }
      />

      {error ? (
        <Card><ErrorState message={error} onRetry={() => void load()} /></Card>
      ) : loading && !saved ? (
        <Loading label="Loading settings…" />
      ) : (
        <form className="max-w-3xl space-y-5" onSubmit={(e) => void handleSubmit(e)}>
          {saveError ? (
            <Alert variant="destructive" role="alert">
              <AlertTriangle className="size-4" />
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          ) : null}

          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                    <Trash2 className="size-4" />
                  </span>
                  <div className="space-y-1">
                    <CardTitle className="text-base">Entry Removal (Permanent Delete)</CardTitle>
                    <CardDescription>
                      Allow Admin to permanently remove entries instead of only marking them voided.
                    </CardDescription>
                  </div>
                </div>
                <Badge variant={saved?.allow_permanent_delete ? "destructive" : "secondary"}>
                  {saved?.allow_permanent_delete ? "Enabled" : "Off"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/20 p-3.5">
                <div className="space-y-1">
                  <Label htmlFor="setting-allow-delete" className="cursor-pointer text-sm font-medium">
                    Allow Admin to permanently delete entries
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Off by default. When enabled, Admin sees a <strong>Delete permanently</strong> option alongside Void on both active and already-voided rows. Removing an entry also deletes its linked income/ledger payment mirror and journal entries while preserving a snapshot in the Audit Trail. Master records (customers, employees, items, accounts) with linked entries and default system accounts stay protected.
                  </p>
                </div>
                <Switch
                  id="setting-allow-delete"
                  checked={allowDelete}
                  onCheckedChange={setAllowDelete}
                  className="mt-0.5"
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-400">
                    <CalendarOff className="size-4" />
                  </span>
                  <div className="space-y-1">
                    <CardTitle className="text-base">Start / Close Day Requirement</CardTitle>
                    <CardDescription>
                      Temporarily pause the shift-open lock while keeping Registers &amp; Shifts accessible.
                    </CardDescription>
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className={
                    saved && !saved.shift_gate_active
                      ? "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300"
                      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  }
                >
                  {saved && !saved.shift_gate_active
                    ? saved.shift_gate_paused_until
                      ? `Paused through ${formatDate(saved.shift_gate_paused_until)}`
                      : "Paused"
                    : "Active"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {expired ? (
                <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-950 dark:text-amber-200">
                  <AlertTriangle className="size-4" />
                  <AlertDescription className="text-xs">
                    The previous pause window ({saved?.shift_gate_paused_until ? `through ${formatDate(saved.shift_gate_paused_until)}` : "expired"}) has ended, so Start / Close Day is active again. Pick a later date, clear the date, or switch it off and save.
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/20 p-3.5">
                <div className="space-y-1">
                  <Label htmlFor="setting-pause-shifts" className="cursor-pointer text-sm font-medium">
                    Temporarily pause Start / Close Day
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    While paused, Admin and Cashier can post, edit, void, and submit or accept handovers without opening or closing a daily shift. The header shift pill and warning banners are hidden; you can still open Registers &amp; Shifts anytime to review balances or close shifts manually.
                  </p>
                </div>
                <Switch
                  id="setting-pause-shifts"
                  checked={pauseShifts}
                  onCheckedChange={setPauseShifts}
                  className="mt-0.5"
                />
              </div>

              {pauseShifts ? (
                <div className="space-y-1.5 rounded-lg border p-3.5">
                  <Label htmlFor="setting-pause-until">Pause through date (optional)</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="setting-pause-until"
                      type="date"
                      value={pauseUntil}
                      onChange={(e) => setPauseUntil(e.target.value)}
                      className="w-full sm:w-52"
                    />
                    {pauseUntil ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => setPauseUntil("")}>
                        <X className="size-3.5" /> Clear date
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Leave blank to stay paused until turned off. Resumes automatically the next day (Pakistan time).
                  </p>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-3">
            {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
            <Button type="submit" disabled={saving || !dirty}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              Save Settings
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
