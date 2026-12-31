"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { ButtonLink } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";
import { completeSso } from "@/lib/services/api-client";

/** Landing page after university SSO. The API has set the HttpOnly session cookie; this page loads the account and routes on. */
export default function SsoCallbackPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const next = params.get("next") ?? "";
    history.replaceState(null, "", window.location.pathname);
    void (async () => {
      const res = await completeSso();
      if (!res.ok) return setError(res.error.message);
      if (res.value.onboarding) return router.replace("/student/onboarding");
      const home = res.value.role === "staff" ? "/staff" : "/student";
      router.replace(next.startsWith(home) ? next : home);
    })();
  }, [router]);

  return (
    <main id="main-content" className="grid min-h-dvh place-items-center bg-bg px-4">
      <section className="w-full max-w-sm rounded-3xl border border-line bg-surface p-6 text-center shadow-card" aria-busy={!error}>
        <Logo className="mx-auto" />
        {error ? (
          <>
            <Alert tone="danger" live className="mt-5 text-left">{error}</Alert>
            <ButtonLink href="/login" className="mt-4">Back to sign in</ButtonLink>
          </>
        ) : (
          <p className="mt-5 text-sm text-muted">Signing you in…</p>
        )}
      </section>
    </main>
  );
}
