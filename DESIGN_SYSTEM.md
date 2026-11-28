# ConnecTEL Design System

A cohesive, dual-theme (**Light** & **Dark**) design system for **ConnecTEL Business Manager** — an ISP operations, customer ledger, port management, and collections console.

## 1. Color Tokens (`src/globals.css`)

All surfaces, ink, borders, and semantic states derive from CSS variables in `src/globals.css` and switch via `.dark` (`@custom-variant dark (&:where(.dark, .dark *));`).

| Token | Light | Dark | Usage |
| --- | --- | --- | --- |
| `--background` | `#f4f7fa` | `#080d17` | Main application canvas |
| `--card` | `#ffffff` | `#0f1726` | Elevated panels, tables, KPI cards |
| `--popover` | `#ffffff` | `#131d31` | Dialogs, dropdown menus, tooltips |
| `--foreground` | `#0f172a` | `#f1f5f9` | Primary headings, numbers, body text |
| `--muted` / `--muted-foreground` | `#eef2f6` / `#475569` | `#172236` / `#94a3b8` | Subtle surface strips, secondary labels |
| `--primary` / `--primary-foreground` | `#0f766e` / `#ffffff` | `#2dd4bf` / `#042f2e` | Brand fiber-teal CTAs, active indicators |
| `--sidebar` / `--sidebar-border` | `#ffffff` / `#e2e8f0` | `#0b1220` / `#1c283d` | Navigation rail |
| `--border` / `--input` | `#e2e8f0` / `#cbd5e1` | `#1e293b` / `#293548` | Hairline borders & input outlines |
| `--destructive` | `#dc2626` | `#f87171` | Void actions, overdue alerts, negative recovery |

### Semantic Tone Tokens
- **Positive / Received / Increase**: `emerald-600` (`dark:emerald-400`), `emerald-500/12` background tint
- **Pending / Attention**: `amber-600` (`dark:amber-400`), `amber-500/12` background tint
- **Negative / Overdue / Decrease**: `rose-600` / `destructive`, `destructive/12` background tint
- **Network / Auto-Synced / OLT**: `sky-600` / `indigo-600` (`dark:sky-400` / `dark:indigo-400`)

## 2. Typography & Numeric Discipline
- **UI Sans**: `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` (zero external font latency; works cleanly in web and future offline desktop builds).
- **Tabular Numbers**: Every currency amount (`Rs ...`), customer count, port total, and ISO/formatted date uses `tabular-nums` so columns align vertically.
- **Scale**:
  - Page title: `text-xl sm:text-2xl font-semibold tracking-tight`
  - Section title: `text-base font-semibold`
  - KPI value: `text-2xl font-semibold tracking-tight tabular-nums`
  - Micro label / table header: `text-[11px] font-semibold uppercase tracking-wider text-muted-foreground`

## 3. Elevation & Layout Grid
- **Shell**: Fixed `256px` (`w-64`) sidebar on `md+` with sticky `56px` (`h-14`) glass topbar (`backdrop-blur-md bg-background/85`) containing the `Light / Dark / System` switcher and user profile menu.
- **Content Container**: `max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-6`.
- **Cards**: `rounded-xl border border-border/80 bg-card shadow-xs`, with zero-padding table containers (`overflow-hidden`) and clean header bands (`bg-muted/35`).
- **Tables**: Sticky/clean muted header rows, horizontal scroll wrapper (`overflow-x-auto`) so critical columns remain accessible at tablet/laptop widths (`md+`).

## 4. Theme Switching
- Managed by [ThemeContext.tsx](file:///d:/gid-accounts/src/theme/ThemeContext.tsx) (`"light" | "dark" | "system"` stored in `localStorage["connectel:theme"]`).
- Pre-paint inline script in [index.html](file:///d:/gid-accounts/index.html) applies `.dark` before React mounts to eliminate theme flash.
