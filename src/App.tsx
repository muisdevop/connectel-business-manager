import { lazy, Suspense, useEffect } from "react";
import { AuthProvider, useAuth } from "@/auth/AuthContext";
import { ThemeProvider } from "@/theme/ThemeContext";
import { useRoute } from "@/lib/router";
import { COMING_SOON_BY_PATH, NAV, firstAccessibleRoute } from "@/lib/resources";
import { AppShell } from "@/components/AppShell";
import { Loading } from "@/components/states";
import { Toaster } from "@/components/ui/sonner";
import { Login } from "@/pages/Login";
import { Dashboard } from "@/pages/Dashboard";
import { Customers } from "@/pages/Customers";
import { CustomerProfile } from "@/pages/CustomerProfile";
import { CustomerLedger } from "@/pages/CustomerLedger";
import { Income } from "@/pages/Income";
import { Expenses } from "@/pages/Expenses";
import { Salaries } from "@/pages/Salaries";
import { Employees } from "@/pages/Employees";
import { Reconciliation } from "@/pages/Reconciliation";
import { Accounts } from "@/pages/Accounts";
import { Transfers } from "@/pages/Transfers";
import { Users } from "@/pages/Users";
import { Settings } from "@/pages/Settings";
import { ComingSoon } from "@/pages/ComingSoon";
import { NotFound } from "@/pages/NotFound";

const Pnl = lazy(() => import("@/pages/Pnl").then(({ Pnl }) => ({ default: Pnl })));
const Audit = lazy(() => import("@/pages/Audit").then(({ Audit }) => ({ default: Audit })));
const Cashbook = lazy(() => import("@/pages/Cashbook").then(({ Cashbook }) => ({ default: Cashbook })));

function Page({ path }: { path: string }) {
  const { permissions, user } = useAuth();
  const resolved = path === "/" ? firstAccessibleRoute(permissions, Boolean(user?.assigned_customers_only)) : path;
  if (resolved in COMING_SOON_BY_PATH) {
    const info = COMING_SOON_BY_PATH[resolved];
    return <ComingSoon title={info.title} description={info.description} />;
  }
  if (resolved.startsWith("/customers/") && resolved.length > "/customers/".length) {
    return <CustomerProfile customerId={resolved.slice("/customers/".length)} />;
  }
  switch (resolved) {
    case "/pnl": return <Suspense fallback={<Loading />}><Pnl /></Suspense>;
    case "/audit": return <Suspense fallback={<Loading />}><Audit /></Suspense>;
    case "/cashbook": return <Suspense fallback={<Loading />}><Cashbook /></Suspense>;
    case "/dashboard": return <Dashboard />;
    case "/customers": return <Customers />;
    case "/ledger": return <CustomerLedger />;
    case "/income": return <Income />;
    case "/expenses": return <Expenses />;
    case "/salaries": return <Salaries />;
    case "/employees": return <Employees />;
    case "/reconciliation":
    case "/registers": return <Reconciliation />;
    case "/accounts": return <Accounts />;
    case "/transfers": return <Transfers />;
    case "/users": return <Users />;
    case "/settings": return <Settings />;
    default: return <NotFound />;
  }
}

function routeTitle(path: string): string {
  if (path.startsWith("/customers/") && path.length > "/customers/".length) return "Customer Profile";
  if (path === "/registers") return "Registers & Shifts";
  if (path in COMING_SOON_BY_PATH) return COMING_SOON_BY_PATH[path].title;
  for (const group of NAV) {
    for (const item of group.items) {
      if (item.path === path) return item.label;
    }
  }
  return "Page Not Found";
}

function Router() {
  const { status, permissions, user } = useAuth();
  const path = useRoute();
  const resolved = path === "/" ? firstAccessibleRoute(permissions, Boolean(user?.assigned_customers_only)) : path;

  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => {
    if (status === "anon") {
      document.title = "Sign in | ConnecTEL Business Manager";
    } else if (status === "authed") {
      document.title = `${routeTitle(resolved)} | ConnecTEL Business Manager`;
    } else {
      document.title = "ConnecTEL Business Manager";
    }
  }, [status, resolved]);

  if (status === "loading") {
    return <div className="flex min-h-dvh items-center justify-center"><Loading label="Starting ConnecTEL…" /></div>;
  }
  if (status === "anon") return <Login />;
  return <AppShell><Page path={path} /></AppShell>;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Router />
        <Toaster richColors position="top-right" closeButton />
      </AuthProvider>
    </ThemeProvider>
  );
}