"use client";

import { terms } from "@/lib/organization";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthCard, primaryButtonClass } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { getOnboarding, saveOnboarding, type OnboardingState } from "@/lib/services/api-client";

/** First sign-in through the university account: confirm name and choose a campus before parcels are shown. */
export default function StudentOnboardingPage() {
  const router = useRouter();
  const [state, setState] = useState<OnboardingState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [campusId, setCampusId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getOnboarding().then((r) => {
      if (!r.ok) return setLoadError(r.error.message);
      setState(r.value); setName(r.value.displayName); setCampusId(r.value.campusId ?? "");
    });
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(null);
    const r = await saveOnboarding({ displayName: name.trim(), campusId });
    setBusy(false);
    if (!r.ok) return setError(r.error.message);
    router.replace("/student");
  }

  if (loadError) return <AuthCard title="Please sign in again"><Alert tone="danger" live>{loadError}</Alert><a href="/student/login" className="mt-6 inline-block font-medium text-auth hover:underline">Go to sign in</a></AuthCard>;
  if (!state) return <AuthCard title="Setting up your account…"><p className="text-sm text-[#6F6878]" aria-busy="true">One moment.</p></AuthCard>;
  return (
    <AuthCard title={terms("Welcome to Mail2Go")} description="Confirm a few details so parcel-centre staff can match your parcels to you.">
      <form onSubmit={submit} className="space-y-5" noValidate>
        <Field label={terms("University email")} htmlFor="email" hint={terms("Verified by your university sign-in.")}><Input id="email" value={state.email} readOnly aria-readonly="true" /></Field>
        <Field label={terms("Student ID")} htmlFor="student-id" hint={terms("Taken from your verified university account.")}><Input id="student-id" value={state.studentNumber} readOnly aria-readonly="true" /></Field>
        <Field label="Your name" htmlFor="name" hint={terms("As it appears on your student card.")}><Input id="name" autoComplete="name" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={terms("Campus")} htmlFor="campus" hint="Where you collect parcels.">
          <Select id="campus" required value={campusId} onChange={(e) => setCampusId(e.target.value)}>
            <option value="">{terms("Choose your campus")}</option>
            {state.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        {error && <Alert tone="danger" live>{error}</Alert>}
        <Button type="submit" className={primaryButtonClass} disabled={busy || name.trim().length < 2 || !campusId}>{busy ? "Saving…" : "Continue to my parcels"}</Button>
      </form>
    </AuthCard>
  );
}
