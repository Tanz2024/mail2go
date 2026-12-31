"use client";

import { HERO_STYLE } from "@/components/auth/hero";
import { BrandMark } from "@/components/ui/brand-mark";
import { defaultMalay } from "@/lib/locale";
import { termsDeep } from "@/lib/organization";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { authMethods } from "@/lib/services/identity-client";
import { confirmPasswordReset, requestPasswordReset } from "@/lib/services/api-client";

/** Forgot password, reset password, or first-time activation (`activate`) of a provisioned local Mail2Go account. */
export function PasswordResetScreen({ confirm = false, activate = false }: { confirm?: boolean; activate?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = params.get("token") ?? "";
  const [busy, setBusy] = useState(false);
  const [bm, setBm] = useState(defaultMalay);
  const isStaff = pathname.startsWith("/staff");
  // An activation link is the same for students and staff, so it returns to the shared sign-in choice.
  const loginPath = activate ? "/login" : isStaff ? "/staff/login" : "/student/login";

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("unimail-locale");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore saved language after hydration
      if (saved === "ms" || saved === "en") setBm(saved === "ms");
    } catch { /* storage unavailable */ }
  }, []);

  // Where passwords are switched off there is nothing to reset: go to the sign-in people use.
  useEffect(() => {
    void authMethods().then((r) => { if (r.ok && !r.value.legacyPassword) router.replace("/login"); });
  }, [router]);

  useEffect(() => {
    document.documentElement.lang = bm ? "ms" : "en";
  }, [bm]);

  const copy = termsDeep(bm ? {
    title: activate ? "Aktifkan akaun Mail2Go anda" : confirm ? "Tetapkan kata laluan baharu" : "Lupa kata laluan?",
    description: activate ? "Cipta kata laluan Mail2Go untuk melengkapkan pengaktifan." : confirm ? "Pilih kata laluan baharu untuk akaun anda." : "Masukkan e-mel universiti untuk menerima pautan set semula.",
    email: "E-mel universiti", password: activate ? "Cipta kata laluan Mail2Go" : "Kata laluan baharu", submit: activate ? "Aktifkan akaun" : confirm ? "Kemas kini kata laluan" : "Hantar pautan",
    separate: "Ini kata laluan Mail2Go sahaja, berasingan daripada kata laluan universiti atau Outlook anda. Jangan masukkan kata laluan universiti di sini.", minimum: "Sekurang-kurangnya 8 aksara.", signIn: "Log masuk",
    wait: "Sila tunggu…", back: "Kembali ke log masuk", help: "Perlukan bantuan? Hubungi pusat bungkusan.", heroTitle: "Akses semula akaun anda", heroBody: "Pemulihan akaun yang ringkas dan selamat untuk pelajar dan kakitangan.", missing: "Pautan ini tidak lengkap. Buka pautan terus daripada e-mel anda, atau minta pautan baharu.",
  } : {
    title: activate ? "Activate your Mail2Go account" : confirm ? "Set a new password" : "Forgot password?",
    description: activate ? "Create a Mail2Go password to finish activating your account." : confirm ? "Choose a new password for your account." : "Enter your university email to receive a secure reset link.",
    email: "University email", password: activate ? "Create a Mail2Go password" : "New password", submit: activate ? "Activate account" : confirm ? "Update password" : "Send reset link",
    separate: "This is a Mail2Go password only, separate from your university or Outlook password. Do not enter your university password here.", minimum: "At least 8 characters.", signIn: "Sign in",
    wait: "Please wait…", back: "Back to sign in", help: "Need help? Contact the parcel centre.", heroTitle: "Get back into your account", heroBody: "Simple, secure account recovery for students and parcel-centre staff.", missing: "This link is incomplete. Open it straight from your email, or ask for a new one.",
  });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(null); setMessage(null);
    const result = confirm ? await confirmPasswordReset(token, password) : await requestPasswordReset(email.trim());
    setBusy(false);
    if (!result.ok) return setError(result.error.message);
    setMessage(result.value.message);
  }

  return <main id="main-content" className="min-h-dvh bg-[#F7F6F4] lg:grid lg:grid-cols-[minmax(0,0.9fr)_minmax(480px,1.1fr)]">
    <section className="relative hidden min-h-dvh overflow-hidden bg-[#27223A] lg:flex lg:flex-col lg:justify-between lg:p-14 xl:p-20" style={HERO_STYLE}>
      <div className="absolute inset-0 bg-gradient-to-t from-[#071D38]/85 via-[#0B315B]/20 to-[#071D38]/10" aria-hidden="true" />
      <div className="relative max-w-xl">
        <p className="text-3xl font-semibold tracking-[-0.045em] text-white"><BrandMark inverted /></p>
        <div className="mt-10 h-px w-12 bg-[#D2B15A]" />
        <h2 className="mt-6 max-w-lg text-[clamp(2.5rem,4.2vw,4.25rem)] font-medium leading-[1.04] tracking-[-0.055em] text-white">{copy.heroTitle}</h2>
        <p className="mt-6 max-w-md text-lg leading-8 text-white/85">{copy.heroBody}</p>
      </div>
    </section>
    <section className="flex min-h-dvh items-start justify-center px-5 pb-8 pt-8 sm:px-10 sm:pt-10 lg:items-center lg:px-16 lg:py-8 xl:px-24">
      <div className="w-full max-w-[520px]">
        <p className="mb-10 text-3xl font-semibold tracking-[-0.045em] text-brand lg:mb-14"><BrandMark /></p>
        <h1 className="text-3xl font-semibold tracking-[-0.04em] text-[#17152B] sm:text-4xl">{copy.title}</h1>
        <p className="mt-4 max-w-md text-base leading-7 text-[#6F6878]">{copy.description}</p>
        <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
          {!confirm && <Field label={copy.email} htmlFor="email"><Input id="email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} aria-invalid={!!error} /></Field>}
          {confirm && <Field label={copy.password} htmlFor="password" hint={copy.minimum}><Input id="password" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} aria-invalid={!!error} /></Field>}
          {confirm && <Alert tone="info">{copy.separate}</Alert>}
          {confirm && !token && <Alert tone="danger">{copy.missing}</Alert>}
          {error && <Alert tone="danger" live>{error}</Alert>}
          {message && <Alert tone="success" live>{message}{confirm && <> <Link href={loginPath} className="font-semibold underline">{copy.signIn}</Link></>}</Alert>}
          <Button type="submit" className="h-12 w-full rounded-lg bg-auth hover:bg-auth-2" disabled={busy || (confirm && !token) || !!(confirm && message) || (!confirm && !email) || (confirm && password.length < 8)}>{busy ? copy.wait : copy.submit}</Button>
        </form>
        <p className="mt-7 text-center text-sm text-[#6F6878]"><Link href={loginPath} className="font-medium text-auth hover:underline">← {copy.back}</Link></p>
        <p className="mt-8 border-t border-[#DDD8E0] pt-5 text-center text-sm text-[#6F6878]">{copy.help}</p>
      </div>
    </section>
  </main>;
}
