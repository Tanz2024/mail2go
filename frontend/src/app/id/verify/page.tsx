"use client";

import { terms } from "@/lib/organization";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard, primaryButtonClass } from "@/components/auth/auth-card";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { completeStaff, completeStudent, previewLink, redeemAccountLink, type LinkPreview } from "@/lib/services/identity-client";

/** Every Mail2Go ID email link lands here: student enrolment, staff application, passkey setup, recovery. */
function Verify() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [campusId, setCampusId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => { void previewLink(token).then((r) => (r.ok ? setPreview(r.value) : setLoadError(r.error.message))); }, [token]);

  async function run(work: () => Promise<{ ok: boolean; error?: { message: string } }>, after: () => void) {
    setBusy(true); setError(null);
    const r = await work();
    setBusy(false);
    if (!r.ok) return setError(r.error?.message ?? "Something went wrong.");
    after();
  }

  if (loadError) return <AuthCard id title="Link not valid"><Alert tone="danger" live>{loadError}</Alert><p className="mt-6 text-sm"><Link href="/id" className="font-medium text-auth hover:underline">{terms("← Back to Mail2Go ID")}</Link></p></AuthCard>;
  if (!preview) return <AuthCard id title="Checking your link…"><p className="text-sm text-[#6F6878]" aria-busy="true">One moment.</p></AuthCard>;
  if (pending) return (
    <AuthCard id title="Request sent — waiting for approval" description="Thanks, your email is confirmed. A centre administrator will review your request. You'll get an email with a link to set up your passkey once you're approved.">
      <Alert tone="info">Confirming your email does not give access by itself. Nothing else is needed from you right now.</Alert>
    </AuthCard>
  );

  if (preview.purpose === "id_student_enrollment") return (
    <AuthCard id title="Your details" description={<>Step 2 of 3 — email confirmed: <strong className="text-[#17152B]">{preview.email}</strong></>}>
      <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); void run(() => completeStudent(token, name.trim(), campusId), () => router.replace("/id/passkey?first=1")); }}>
        <Field label={terms("Student ID")} htmlFor="sid" hint="From your verified email; it can't be changed."><Input id="sid" value={preview.studentNumber ?? ""} readOnly aria-readonly="true" /></Field>
        <Field label="Your name" htmlFor="name" hint={terms("As on your student card, so staff can match parcels.")}><Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={terms("Campus")} htmlFor="campus"><Select id="campus" value={campusId} onChange={(e) => setCampusId(e.target.value)}><option value="">{terms("Choose your campus")}</option>{preview.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        {error && <Alert tone="danger" live>{error}</Alert>}
        <Button type="submit" className={primaryButtonClass} disabled={busy || name.trim().length < 2 || !campusId}>{busy ? "Saving…" : "Continue to passkey"}</Button>
      </form>
    </AuthCard>
  );

  if (preview.purpose === "id_staff_application") return (
    <AuthCard id title="Confirm your request" description={<>Work email confirmed: <strong className="text-[#17152B]">{preview.email}</strong></>}>
      <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); void run(() => completeStaff(token, name.trim()), () => setPending(true)); }}>
        <Field label="Your full name" htmlFor="name"><Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {error && <Alert tone="danger" live>{error}</Alert>}
        <Button type="submit" className={primaryButtonClass} disabled={busy || name.trim().length < 2}>{busy ? "Sending…" : "Send request for approval"}</Button>
      </form>
    </AuthCard>
  );

  const recovery = preview.purpose === "id_recovery";
  return (
    <AuthCard id title={recovery ? "Recover your account" : "Set up your passkey"} description={recovery ? "Continuing signs you in here and signs out every other device. Then add a new passkey." : "Your access is ready. Continue to add the passkey you'll use to sign in."}>
      {error && <Alert tone="danger" live className="mb-5">{error}</Alert>}
      <Button type="button" className={primaryButtonClass} disabled={busy} onClick={() => void run(() => redeemAccountLink(token), () => router.replace("/id/passkey?first=1"))}>{busy ? "Please wait…" : "Continue"}</Button>
    </AuthCard>
  );
}

export default function IdVerifyPage() { return <Suspense><Verify /></Suspense>; }
