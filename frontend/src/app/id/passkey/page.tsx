"use client";

import { terms } from "@/lib/organization";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard, primaryButtonClass } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { completeSso } from "@/lib/services/api-client";
import { createPasskey, passkeysSupported } from "@/lib/services/identity-client";

function guessDevice() {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "This device";
}

function AddPasskey() {
  const first = useSearchParams().get("first") === "1";
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- device name and capability are known only in the browser
  useEffect(() => { setName(guessDevice()); setSupported(passkeysSupported()); }, []);

  async function add() {
    setBusy(true); setError(null);
    const r = await createPasskey(name.trim());
    if (!r.ok) { setBusy(false); return setError(r.error.message); }
    const viewer = await completeSso();
    router.replace(first ? (viewer.ok && viewer.value.role === "staff" ? "/staff" : "/student") : "/id/security");
  }
  return (
    <AuthCard id title={first ? "Add your passkey" : "Add another passkey"} description={first ? "Step 3 of 3 — your device will ask for Face ID, Touch ID, your PIN or a security key. That's what you'll use to sign in from now on." : "Adding a passkey on a second device means you can still sign in if you lose one."}>
      {!supported && <Alert tone="warning" className="mb-5">This browser can&apos;t create passkeys. Try an up-to-date Safari, Chrome, Edge or Firefox.</Alert>}
      <div className="space-y-5">
        <Field label="Name for this passkey" htmlFor="pk-name" hint="So you can recognise it later, e.g. “My iPhone”."><Input id="pk-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
        {error && <Alert tone="danger" live>{error}</Alert>}
        <Button type="button" className={primaryButtonClass} disabled={busy || !supported} onClick={() => void add()}>{busy ? "Waiting for your device…" : "Create passkey"}</Button>
        <p className="text-sm text-[#6F6878]">{terms("Your fingerprint or face never leaves your device. Mail2Go only stores a public key.")}</p>
      </div>
    </AuthCard>
  );
}

export default function IdPasskeyPage() { return <Suspense><AddPasskey /></Suspense>; }
