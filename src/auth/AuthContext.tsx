// Application auth state. The session lives in an HttpOnly cookie; this context
// only holds the resolved user + the server's permission matrix. UI gates use
// can(module, action) so client and server never disagree.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { navigate } from "@/lib/router";
import type { Action, Meta, Module, Permissions, SystemSettings, User } from "@/lib/types";

type Status = "loading" | "authed" | "anon";

interface AuthValue {
  status: Status;
  user: User | null;
  permissions: Permissions | null;
  meta: Meta | null;
  settings: SystemSettings;
  can: (module: Module, action: Action) => boolean;
  login: (username: string, password: string) => Promise<Permissions | null>;
  logout: () => Promise<void>;
  refresh: () => Promise<Permissions | null>;
}

const AuthContext = createContext<AuthValue | null>(null);

const EMPTY_META: Meta = {
  payment_methods: [], income_types: [], expense_categories: [], stock_tx_types: [],
  ledger_entry_types: [], charge_kinds: [], customer_kinds: [], recharge_statuses: [],
  service_ports: [], olt_types: [], olt_ports: [], olt_ports_by_type: {}, distributors: [], salary_kinds: [],
};

const DEFAULT_SETTINGS: SystemSettings = {
  allow_permanent_delete: false,
  shift_gate_paused: false,
  shift_gate_paused_until: null,
  shift_gate_active: true,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<Permissions | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);

  const loadSession = useCallback(async (): Promise<Permissions | null> => {
    try {
      const me = await api.me();
      setUser(me.user);
      setPermissions(me.permissions);
      setSettings(me.settings ?? DEFAULT_SETTINGS);
      setStatus("authed");
      try {
        setMeta(await api.meta());
      } catch {
        setMeta(EMPTY_META);
      }
      return me.permissions;
    } catch {
      setUser(null);
      setPermissions(null);
      setSettings(DEFAULT_SETTINGS);
      setStatus("anon");
      return null;
    }
  }, []);

  useEffect(() => {
    void loadSession();
    const onUnauthorized = () => {
      setUser(null);
      setPermissions(null);
      setSettings(DEFAULT_SETTINGS);
      setStatus("anon");
    };
    window.addEventListener("app:unauthorized", onUnauthorized);
    return () => window.removeEventListener("app:unauthorized", onUnauthorized);
  }, [loadSession]);

  const login = useCallback(async (username: string, password: string): Promise<Permissions | null> => {
    await api.login(username, password);
    return await loadSession();
  }, [loadSession]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setUser(null);
      setPermissions(null);
      setSettings(DEFAULT_SETTINGS);
      setStatus("anon");
      navigate("/", { replace: true });
    }
  }, []);

  const can = useCallback(
    (module: Module, action: Action) => Boolean(permissions?.[module]?.includes(action)),
    [permissions],
  );

  const value = useMemo<AuthValue>(
    () => ({ status, user, permissions, meta, settings, can, login, logout, refresh: loadSession }),
    [status, user, permissions, meta, settings, can, login, logout, loadSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}