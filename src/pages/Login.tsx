import { useState, type FormEvent } from "react";
import { BookOpen, Eye, EyeOff, Loader2, Lock, Network, Signal, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { messageFor } from "@/lib/api";
import { navigate } from "@/lib/router";
import { firstAccessibleRoute } from "@/lib/resources";
import { APP_VERSION } from "@/lib/version";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

const HIGHLIGHTS = [
  { icon: Network, title: "Customers & OLT Ports", desc: "Collective registry, Service Ports 1–4, GPON/EPON & router tracking." },
  { icon: BookOpen, title: "Customer Ledger", desc: "Old monthly billing, New wire/router installs, Shifted work details & collectors." },
  { icon: TrendingUp, title: "Auto-Synced Income", desc: "Real-time Cash vs Account collections, date-by-date pendings & migration impact." },
];

export function Login() {
  const { login } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError("Enter your username and password.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const permissions = await login(username.trim(), password);
      toast.success("Signed in.");
      navigate(firstAccessibleRoute(permissions));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="relative flex min-h-dvh flex-col bg-background lg:grid lg:grid-cols-12">
      <div className="absolute top-4 right-4 z-10">
        <ThemeToggle />
      </div>

      {/* Left Brand / ISP Overview Column */}
      <section className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-gradient-to-br from-teal-950 via-slate-950 to-slate-900 p-10 text-slate-100 lg:col-span-5 lg:flex">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,rgba(45,212,191,0.16),transparent_48%),radial-gradient(circle_at_85%_80%,rgba(56,189,248,0.12),transparent_45%)]" />
        <div className="relative flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-teal-400 text-slate-950 shadow-sm">
            <Signal className="size-5" />
          </span>
          <div>
            <p className="text-base font-bold tracking-tight">ConnecTEL</p>
            <p className="text-xs text-teal-200/80">Business Manager · v{APP_VERSION}</p>
          </div>
        </div>

        <div className="relative space-y-6">
          <div className="space-y-2">
            <span className="inline-flex items-center rounded-full border border-teal-400/25 bg-teal-400/10 px-2.5 py-0.5 text-xs font-medium text-teal-300">
              ISP Operations Console
            </span>
            <h2 className="text-3xl font-semibold tracking-tight text-white">
              Clear billing, ports &amp; daily recoveries in one place.
            </h2>
            <p className="text-sm leading-relaxed text-slate-300">
              Manage monthly customers, new wire &amp; router installations, shifts, GPON/EPON ports, and Cash/Account collections seamlessly.
            </p>
          </div>

          <div className="space-y-3">
            {HIGHLIGHTS.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-3.5 backdrop-blur-xs">
                  <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-teal-400/15 text-teal-300">
                    <Icon className="size-4" />
                  </span>
                  <div>
                    <p className="text-sm font-medium text-white">{item.title}</p>
                    <p className="text-xs text-slate-300/85">{item.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <p className="relative text-xs text-slate-400">
          ConnecTEL Operations Suite · Role-based access &amp; audit trail
        </p>
      </section>

      {/* Right Sign-in Column */}
      <section className="flex flex-1 items-center justify-center p-4 sm:p-8 lg:col-span-7">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex flex-col items-center gap-3 text-center lg:hidden">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-600 to-cyan-600 text-white shadow-sm dark:from-teal-400 dark:to-cyan-400 dark:text-slate-950">
              <Signal className="size-6" />
            </span>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">ConnecTEL</h1>
              <p className="text-sm text-muted-foreground">Business Manager</p>
            </div>
          </div>

          <div className="hidden space-y-1 lg:block">
            <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
            <p className="text-sm text-muted-foreground">Sign in to ConnecTEL Business Manager.</p>
          </div>

          <Card className="border-border/80 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="text-lg">Sign in</CardTitle>
              <CardDescription>Use the account your administrator created for you.</CardDescription>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={handleSubmit}>
                {error ? (
                  <Alert variant="destructive">
                    <Lock />
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="username">Username</Label>
                  <Input
                    id="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
                    value={username} onChange={(e) => setUsername(e.target.value)} placeholder="e.g. admin"
                    disabled={pending} autoFocus
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input
                      id="password" type={show ? "text" : "password"} autoComplete="current-password"
                      value={password} onChange={(e) => setPassword(e.target.value)} className="pr-10"
                      disabled={pending}
                    />
                    <button
                      type="button" onClick={() => setShow((s) => !s)}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                      aria-label={show ? "Hide password" : "Show password"} tabIndex={-1}
                    >
                      {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </div>
                <Button type="submit" className="w-full" disabled={pending}>
                  {pending ? <Loader2 className="animate-spin" /> : null}
                  Sign in
                </Button>
              </form>
            </CardContent>
          </Card>

          <p className="text-center text-xs text-muted-foreground">
            Accounts are managed by your administrator. There is no self-service sign-up. · v{APP_VERSION}
          </p>
        </div>
      </section>
    </main>
  );
}
