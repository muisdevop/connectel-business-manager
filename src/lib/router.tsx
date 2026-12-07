// Minimal hash router (no dependency). Hash routing is robust under SPA hosting
// because every route resolves to index.html without server rewrites.

import { useEffect, useState, type AnchorHTMLAttributes } from "react";

export function currentFullHash(): string {
  return window.location.hash.replace(/^#/, "") || "/";
}

export function currentPath(): string {
  const full = currentFullHash();
  const idx = full.indexOf("?");
  return (idx === -1 ? full : full.slice(0, idx)) || "/";
}

export function currentSearch(): URLSearchParams {
  const full = currentFullHash();
  const idx = full.indexOf("?");
  return new URLSearchParams(idx === -1 ? "" : full.slice(idx + 1));
}

export function navigate(path: string): void {
  if (currentFullHash() === path) {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = path;
  }
}

export function useRoute(): string {
  const [path, setPath] = useState(currentPath);
  useEffect(() => {
    const onChange = () => setPath(currentPath());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return path;
}

export function useRouteSearch(): URLSearchParams {
  const [qs, setQs] = useState(() => currentSearch().toString());
  useEffect(() => {
    const onChange = () => setQs(currentSearch().toString());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return new URLSearchParams(qs);
}

interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
}

export function Link({ to, onClick, ...props }: LinkProps) {
  return (
    <a
      href={`#${to}`}
      onClick={(event) => {
        onClick?.(event);
      }}
      {...props}
    />
  );
}