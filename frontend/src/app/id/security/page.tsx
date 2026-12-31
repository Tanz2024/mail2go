"use client";

import { terms } from "@/lib/organization";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AuthCard } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { confirmWithPasskey, listPasskeys, listSessions, removePasskey, renamePasskey, revokeOtherSessions, revokeSession, type IdSessionRow, type Passkey } from "@/lib/services/identity-client";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-MY", { dateStyle: "medium", timeStyle: "short" }) : "never");
/** "Chrome on Android", "Safari on iPhone"… from the stored user agent; never shows the raw string. */
function deviceLabel(ua: string | null) {
  if (!ua) return "Unknown device";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${browser} on ${os}`;
}
const method: Record<string, string> = { passkey: "Passkey", email_enrollment: "Email confirmation", email_setup: "Setup link", recovery: "Account recovery" };

/** Passkeys and signed-in devices for the current account. */
export default function IdSecurity() {
  const [keys, setKeys] = useState<Passkey[] | null>(null);
  const [sessions, setSessions] = useState<IdSessionRow[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [k, s] = await Promise.all([listPasskeys(), listSessions()]);
    if (!k.ok) return setError(k.error.message);
    setKeys(k.value); if (s.ok) setSessions(s.value);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load
  useEffect(() => { void load(); }, [load]);

  /** Sensitive changes ask for the passkey again if the last check is too old. */
  async function sensitive(work: () => Promise<{ ok: boolean; error?: { code: string; message: string } }>, done: string) {
    setError(null); setMessage(null);
    let r = await work();
    if (!r.ok && r.error?.code === "REAUTH_REQUIRED") { const c = await confirmWithPasskey(); if (!c.ok) return setError(c.error.message); r = await work(); }
    if (!r.ok) return setError(r.error?.message ?? "Something went wrong.");
    setMessage(done); void load();
  }

  return (
    <AuthCard id title="Security" description="Your passkeys and the devices signed in to your account." footer={<Link href="/" className="font-medium text-auth hover:underline">{terms("← Back to Mail2Go")}</Link>}>
      {message && <Alert tone="success" live className="mb-4">{message}</Alert>}
      {error && <Alert tone="danger" live className="mb-4">{error}</Alert>}
      <section aria-labelledby="pk-h" className="space-y-3">
        <h2 id="pk-h" className="text-lg font-semibold">Passkeys</h2>
        {keys?.length === 1 && <Alert tone="info">Add a passkey on a second device so you can still sign in if you lose this one.</Alert>}
        {keys?.map((k) => (
          <article key={k.id} className="rounded-xl border border-[#DDD8E0] bg-white p-4">
            <p className="font-semibold">{k.name}</p>
            <p className="text-sm text-[#6F6878]">Added {when(k.createdAt)} · last used {when(k.lastUsedAt)}{k.backedUp ? " · synced" : ""}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={() => { const name = window.prompt("New name for this passkey", k.name); if (name) void sensitive(() => renamePasskey(k.id, name), "Passkey renamed."); }}>Rename</Button>
              <Button type="button" variant="secondary" onClick={() => { if (window.confirm(`Remove “${k.name}”? You won't be able to sign in with it again.`)) void sensitive(() => removePasskey(k.id), "Passkey removed."); }}>Remove</Button>
            </div>
          </article>
        ))}
        <Link href="/id/passkey" className="inline-block font-medium text-auth hover:underline">+ Add a passkey</Link>
      </section>
      <section aria-labelledby="s-h" className="mt-8 space-y-3">
        <h2 id="s-h" className="text-lg font-semibold">Signed-in devices</h2>
        {sessions.map((s) => (
          <article key={s.id ?? s.createdAt} className="rounded-xl border border-[#DDD8E0] bg-white p-4">
            <p className="font-semibold">{s.current ? `This device · ${deviceLabel(s.userAgent)}` : deviceLabel(s.userAgent)}</p>
            <p className="text-sm text-[#6F6878]">{s.method ? method[s.method] ?? s.method : terms("Password or university sign-in")} · since {when(s.createdAt)}</p>
            {!s.current && s.id && <Button type="button" variant="secondary" className="mt-3" onClick={() => void sensitive(() => revokeSession(s.id!), "Device signed out.")}>Sign out</Button>}
          </article>
        ))}
        {sessions.length > 1 && <Button type="button" variant="secondary" onClick={() => { if (window.confirm("Sign out every other device?")) void sensitive(() => revokeOtherSessions(), "Other devices signed out."); }}>Sign out all other devices</Button>}
      </section>
    </AuthCard>
  );
}
