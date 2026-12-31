"use client";

import { terms } from "@/lib/organization";
import { DotsThreeIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDemoStore } from "@/lib/demo/store";
import { cn } from "@/lib/cn";
import type { Role } from "@/lib/types";

/**
 * Demo-only strip shown on /demo routes (never on the real /staff app).
 * Deliberately quiet: on phones every control sits behind one "Demo options"
 * button so the product header stays in charge.
 */

export function RoleSwitcher({ onDone }: { onDone?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const setRole = useDemoStore((s) => s.setRole);
  const active: Role | null = pathname.startsWith("/demo/staff") ? "staff" : pathname.startsWith("/demo/student") ? "student" : null;

  const go = (role: Role) => {
    setRole(role);
    onDone?.();
    router.push(role === "student" ? "/demo/student" : "/demo/staff");
  };

  return (
    <div role="group" aria-label="Demo role (demo only)" className="flex rounded-md border border-line bg-surface p-0.5">
      {([["student", terms("Student")], ["staff", "Staff"]] as const).map(([r, label]) => (
        <button
          key={r}
          type="button"
          onClick={() => go(r)}
          aria-pressed={active === r}
          className={cn("min-h-8 flex-1 rounded px-3 text-xs font-semibold transition-colors", active === r ? "bg-ink text-surface" : "text-muted hover:text-ink")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function DemoBar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (pathname.startsWith("/demo/login")) return null;

  return (
    <div className="sticky top-0 z-40 border-b border-line/60 bg-bg/85 text-ink backdrop-blur-xl">
      <div className="mx-auto flex h-11 max-w-6xl items-center gap-2 px-3 sm:px-5">
        <Link href="/" className="rounded-sm text-xs font-semibold text-muted">{terms("Mail2Go product demo")}</Link>

        {/* Tablet and desktop: compact inline controls */}
        <div className="ml-auto hidden items-center gap-1.5 sm:flex">
          <RoleSwitcher />
        </div>

        {/* Phones: one secondary menu */}
        <div ref={menu} className="relative ml-auto sm:hidden">
          <button type="button" aria-expanded={open} aria-controls="demo-menu" onClick={() => setOpen((v) => !v)} className="flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-bg">
            Demo options <DotsThreeIcon className="size-4" aria-hidden />
          </button>
          {open && (
            <div id="demo-menu" className="absolute right-0 top-10 w-60 space-y-2 rounded-lg border border-line bg-surface p-3 shadow-lg">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">View as</p>
              <RoleSwitcher onDone={() => setOpen(false)} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
