"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard, primaryButtonClass } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { completeSso, confirmGoogleLink } from "@/lib/services/api-client";

/** Opened from the "Confirm Google sign-in" email. Linking happens only when the person presses the button. */
function LinkGoogle() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm() {
    setBusy(true); setError(null);
    const r = await confirmGoogleLink(token);
    if (!r.ok) { setBusy(false); return setError(r.error.message); }
    if (!r.value.role) { setBusy(false); return setDone(r.value.message); }
    const viewer = await completeSso();
    if (!viewer.ok) { setBusy(false); return setDone(r.value.message); }
    router.replace(r.value.onboarding ? "/student/onboarding" : viewer.value.role === "staff" ? "/staff" : "/student");
  }

  return (
    <AuthCard title="Use Google sign-in for your account?" description="Someone signed in with the Google account for your address. Confirm only if that was you — your parcels and history stay as they are.">
      {done ? <Alert tone="success" live>{done}</Alert> : (
        <>
          {error && <Alert tone="danger" live className="mb-5">{error}</Alert>}
          <Button type="button" className={primaryButtonClass} disabled={busy || !token} onClick={() => void confirm()}>{busy ? "Connecting…" : "Yes, connect Google sign-in"}</Button>
          <p className="mt-5 text-sm text-[#6F6878]">Not you? Close this page — nothing changes.</p>
        </>
      )}
      <p className="mt-6 text-sm"><Link href="/login" className="font-medium text-auth hover:underline">← Back to sign in</Link></p>
    </AuthCard>
  );
}

export default function LinkGooglePage() { return <Suspense><LinkGoogle /></Suspense>; }
