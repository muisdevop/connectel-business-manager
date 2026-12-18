// Minimal History API SPA router (no dependency). Uses clean paths (/customers,
// /ledger) with popstate + custom navigate events, and transparently migrates
// legacy hash URLs (/#/customers -> /customers) so old bookmarks keep working.

import { useMemo, useSyncExternalStore, type AnchorHTMLAttributes } from "react";

const NAV_EVENT = "app:navigate";

function normalizeTarget(raw: string): string {
  const input = (raw || "/").trim();
  const stripped = input.startsWith("#") ? input.slice(1) : input;
  const withSlash = stripped.startsWith("/") ? stripped : `/${stripped}`;
  const qIdx = withSlash.indexOf("?");
  const rawPath = qIdx === -1 ? withSlash : withSlash.slice(0, qIdx);
  const search = qIdx === -1 ? "" : withSlash.slice(qIdx);
  const cleanPath = rawPath.replace(/\/+$/, "") || "/";
  return `${cleanPath}${search}`;
}

function migrateLegacyHash(): boolean {
  if (typeof window === "undefined") return false;
  if (window.location.pathname === "/" && window.location.hash.startsWith("#/")) {
    const next = normalizeTarget(window.location.hash.slice(1));
    window.history.replaceState(null, "", next);
    return true;
  }
  return false;
}

migrateLegacyHash();

function getSnapshot(): string {
  if (typeof window === "undefined") return "/";
  const cleanPath = window.location.pathname.replace(/\/+$/, "") || "/";
  return `${cleanPath}${window.location.search}`;
}

function subscribe(listener: () => void): () => void {
  const onHash = () => {
    if (migrateLegacyHash()) listener();
  };
  window.addEventListener("popstate", listener);
  window.addEventListener(NAV_EVENT, listener);
  window.addEventListener("hashchange", onHash);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(NAV_EVENT, listener);
    window.removeEventListener("hashchange", onHash);
  };
}

export function currentPath(): string {
  const full = getSnapshot();
  const idx = full.indexOf("?");
  return (idx === -1 ? full : full.slice(0, idx)) || "/";
}

export function currentSearch(): URLSearchParams {
  const full = getSnapshot();
  const idx = full.indexOf("?");
  return new URLSearchParams(idx === -1 ? "" : full.slice(idx + 1));
}

export function navigate(path: string, options?: { replace?: boolean }): void {
  const next = normalizeTarget(path);
  const current = getSnapshot();
  if (next !== current || window.location.hash) {
    if (options?.replace) {
      window.history.replaceState(null, "", next);
    } else {
      window.history.pushState(null, "", next);
    }
  }
  window.dispatchEvent(new Event(NAV_EVENT));
}

export function useRoute(): string {
  const full = useSyncExternalStore(subscribe, getSnapshot, () => "/");
  const idx = full.indexOf("?");
  return (idx === -1 ? full : full.slice(0, idx)) || "/";
}

export function useRouteSearch(): URLSearchParams {
  const full = useSyncExternalStore(subscribe, getSnapshot, () => "/");
  const idx = full.indexOf("?");
  const qs = idx === -1 ? "" : full.slice(idx + 1);
  return useMemo(() => new URLSearchParams(qs), [qs]);
}

interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
  replace?: boolean;
}

export function Link({ to, replace, onClick, target, download, ...props }: LinkProps) {
  const href = normalizeTarget(to);
  return (
    <a
      href={href}
      target={target}
      download={download}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.altKey ||
          event.ctrlKey ||
          event.shiftKey ||
          (target && target !== "_self") ||
          download != null
        ) {
          return;
        }
        event.preventDefault();
        navigate(href, { replace });
      }}
      {...props}
    />
  );
}
