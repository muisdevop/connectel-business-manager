import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type ThemePreference } from "@/theme/ThemeContext";
import { cn } from "@/lib/utils";

const MODES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export function ThemeToggle({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={cn(
        "inline-flex items-center rounded-lg border bg-muted/60 p-0.5 text-muted-foreground",
        className,
      )}
    >
      {MODES.map((m) => {
        const Icon = m.icon;
        const active = theme === m.value;
        return (
          <button
            key={m.value}
            type="button"
            onClick={() => setTheme(m.value)}
            aria-pressed={active}
            title={`${m.label} mode`}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-all",
              active
                ? "bg-background text-foreground shadow-xs"
                : "hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
            {!compact ? <span className="hidden sm:inline">{m.label}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
