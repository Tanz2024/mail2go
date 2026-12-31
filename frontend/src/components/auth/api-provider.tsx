"use client";

import { terms } from "@/lib/organization";
import { ArrowClockwiseIcon, ClockIcon, SignInIcon, WifiSlashIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Toaster } from "@/components/demo/toast";
import { Button, ButtonLink } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";
import { useDemoStore } from "@/lib/demo/store";
import { getSession, logout, onAuthFailure, sessionExpired, type AuthFailure } from "@/lib/services/api-client";
import { refreshNow, startLiveSync, useLiveSync } from "@/lib/services/live-sync";
import { setServiceMode } from "@/lib/services/mode";
import type { Role } from "@/lib/types";

/** Students get a calm 30 s cadence; the staff counter keeps its previous 15 s. */
const POLL_MS = { student: 30_000, staff: 15_000 } as const;

type Phase = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string } | { kind: "signed_out"; reason: AuthFailure | "WRONG_ROLE" };

/**
 * Gate for the production routes: requires a session for `role`, switches
 * `services` to the API, loads the server snapshot and keeps it fresh.
 */
export function ApiProvider({ role, children }: { role: Role; children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  const load = useCallback(async () => {
    const session = getSession();
    if (!session) return setPhase({ kind: "signed_out", reason: "UNAUTHORIZED" });
    if (sessionExpired(session)) return setPhase({ kind: "signed_out", reason: "SESSION_EXPIRED" });
    if (session.viewer.role !== role) return setPhase({ kind: "signed_out", reason: "WRONG_ROLE" });
    setPhase({ kind: "loading" });
    // Shares the live-sync request, so a double-mounted provider (React StrictMode) fetches once.
    if (await refreshNow()) setPhase({ kind: "ready" });
    // Auth failures are routed through onAuthFailure.
    else if (getSession()) setPhase({ kind: "error", message: useLiveSync.getState().error ?? "Something went wrong." });
  }, [role]);

  useEffect(() => {
    setServiceMode("api");
    const off = onAuthFailure((reason) => setPhase({ kind: "signed_out", reason }));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void load();
    return () => {
      off();
      useDemoStore.getState().clearRemote();
      setServiceMode("mock");
    };
  }, [load]);

  useEffect(() => {
    if (phase.kind !== "ready") return;
    // Single refresh loop (visibility-, network- and multi-tab-aware). Stops when signed out or unmounted.
    const stopSync = startLiveSync(POLL_MS[role]);
    // Show the expiry screen at the moment the session lapses, not on the next click.
    const expiresAt = getSession()?.viewer.expiresAt;
    const expiry = expiresAt ? window.setTimeout(() => setPhase({ kind: "signed_out", reason: "SESSION_EXPIRED" }), Math.max(0, Date.parse(expiresAt) - Date.now())) : undefined;
    return () => {
      stopSync();
      window.clearTimeout(expiry);
    };
  }, [phase.kind, role]);

  useEffect(() => {
    if (phase.kind === "signed_out" && (phase.reason === "UNAUTHORIZED" || phase.reason === "WRONG_ROLE")) router.replace(`/${role}/login?next=${encodeURIComponent(pathname)}`);
  }, [phase, pathname, role, router]);

  return (
    <>
      <Toaster />
      {phase.kind === "ready" ? children : <StatusScreen phase={phase} role={role} next={pathname} onRetry={() => load()} />}
    </>
  );
}

function StatusScreen({ phase, role, next, onRetry }: { phase: Phase; role: Role; next: string; onRetry: () => void }) {
  const [switching, setSwitching] = useState(false);
  const router = useRouter();
  const loginHref = `/${role}/login?next=${encodeURIComponent(next)}`;
  if (phase.kind === "loading" || (phase.kind === "signed_out" && phase.reason === "UNAUTHORIZED")) {
    return (
      <div className="mx-auto max-w-2xl space-y-3 p-5" aria-busy="true" aria-label="Loading">
        <div className="h-8 w-48 animate-pulse rounded-lg bg-line" />
        <div className="h-44 animate-pulse rounded-2xl bg-line/70" />
        <div className="h-20 animate-pulse rounded-2xl bg-line/60" />
      </div>
    );
  }
  const content =
    phase.kind === "error"
      ? { icon: WifiSlashIcon, title: terms("We couldn't load Mail2Go"), body: phase.message, action: <Button onClick={onRetry}><ArrowClockwiseIcon className="size-4" aria-hidden /> Try again</Button> }
      : phase.kind === "signed_out" && phase.reason === "SESSION_EXPIRED"
        ? { icon: ClockIcon, title: "Your session has expired", body: "For your security you've been signed out. Sign in again to continue where you left off.", action: <ButtonLink href={loginHref}><SignInIcon className="size-4" aria-hidden /> Sign in again</ButtonLink> }
        : { icon: SignInIcon, title: role === "staff" ? "Staff access only" : terms("Student access only"), body: `You're signed in with a ${role === "staff" ? "student" : "staff"} account. Sign out securely, then sign in with a ${role} account to open this page.`, action: <Button type="button" disabled={switching} onClick={() => { setSwitching(true); void logout().finally(() => router.replace(loginHref)); }}>{switching ? "Signing out…" : "Switch account"}</Button> };
  const Icon = content.icon;
  return (
    <main id="main-content" className="grid min-h-dvh place-items-center bg-bg px-4">
      <section role="alert" className="w-full max-w-sm rounded-3xl border border-line bg-surface p-6 text-center shadow-card">
        <Logo className="mx-auto" />
        <span className="mx-auto mt-5 grid size-12 place-items-center rounded-2xl bg-bg text-brand-2"><Icon className="size-6" aria-hidden /></span>
        <h1 className="mt-3 text-xl font-semibold">{content.title}</h1>
        <p className="mt-1 text-sm text-muted">{content.body}</p>
        <div className="mt-5 flex justify-center">{content.action}</div>
      </section>
    </main>
  );
}
