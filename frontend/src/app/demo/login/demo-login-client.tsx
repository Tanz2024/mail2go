"use client";

import { defaultLocale } from "@/lib/locale";
import { HERO_STYLE } from "@/components/auth/hero";
import { termsDeep } from "@/lib/organization";
import { BrandMark } from "@/components/ui/brand-mark";
import { useSearchParams, useRouter } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { EyeIcon, EyeSlashIcon, IdentificationCardIcon, StudentIcon } from "@phosphor-icons/react";
import { login, logout } from "@/lib/services/api-client";
import { demoDashboardPath, type DemoRole } from "./demo-role";

function DemoLoginForm() {
  const params = useSearchParams();
  const router = useRouter();
  const role: DemoRole = params.get("role") === "staff" ? "staff" : "student";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState<"en" | "ms">(defaultLocale);

  useEffect(() => {
    const applySavedLanguage = () => {
      try {
        const fromUrl = new URLSearchParams(window.location.search).get("lang");
        const saved = fromUrl === "en" || fromUrl === "ms" ? fromUrl : window.localStorage.getItem("unimail-locale");
        if (saved === "en" || saved === "ms") setLanguage(saved);
        if (fromUrl === "en" || fromUrl === "ms") window.localStorage.setItem("unimail-locale", fromUrl);
      } catch { /* storage may be unavailable */ }
    };
    applySavedLanguage();
    window.addEventListener("storage", applySavedLanguage);
    window.addEventListener("mail2go-language-change", applySavedLanguage);
    return () => {
      window.removeEventListener("storage", applySavedLanguage);
      window.removeEventListener("mail2go-language-change", applySavedLanguage);
    };
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    // Demo passwords are operator-issued tokens without meaningful leading or
    // trailing whitespace. Normalising copied mobile input avoids invisible
    // whitespace from password managers while leaving production auth alone.
    const result = await login(email.trim(), password.trim());
    if (!result.ok) { setBusy(false); return setError(result.error.message); }
    if (result.value.viewer.role !== role) {
      await logout();
      setBusy(false);
      return setError("This demo account is not valid for this view.");
    }
    // The demo deployment uses the same API-backed application routes as
    // production; only its API proxy/database differ. The /demo/* pages are
    // the browser-only simulator and must never receive authenticated users.
    router.replace(demoDashboardPath(role));
  }

  const copy = termsDeep(language === "ms" ? {
    title: role === "staff" ? "Log masuk kakitangan" : "Log masuk pelajar",
    intro: "Log masuk ke akaun Mail2Go anda.", email: "Alamat e-mel", password: "Kata laluan Mail2Go",
    submit: busy ? "Sedang log masuk…" : "Log masuk", demo: "Demo Mail2Go", tagline: "Lihat perjalanan bungkusan dari log masuk hingga pengambilan.",
    language: "Bahasa", show: "Tunjukkan kata laluan", hide: "Sembunyikan kata laluan", invalid: "Akaun demo ini tidak sah untuk paparan ini.",
  } : {
    title: role === "staff" ? "Staff sign in" : "Student sign in",
    intro: "Sign in to your Mail2Go account.", email: "Email address", password: "Mail2Go password",
    submit: busy ? "Signing in…" : "Sign in", demo: "Mail2Go demo", tagline: "See the parcel journey from sign-in to pickup.",
    language: "Language", show: "Show password", hide: "Hide password", invalid: "This demo account is not valid for this view.",
  });

  return <main className="min-h-dvh bg-[#F5F5F7] text-[#1D1D1F] lg:grid lg:grid-cols-[minmax(360px,0.88fr)_minmax(520px,1.12fr)]">
    <section className="relative hidden min-h-dvh overflow-hidden bg-brand-2 lg:flex lg:flex-col lg:justify-between lg:p-14" style={HERO_STYLE}>
      <div className="absolute inset-0 bg-[#0B315B]/35" />
      <div className="relative z-10 text-2xl font-bold tracking-[-0.06em] text-white"><BrandMark /></div>
      <div className="relative z-10 max-w-md text-white">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-white/70">{copy.demo}</p>
        <h2 className="mt-4 text-4xl font-semibold leading-tight tracking-[-0.05em]">{copy.tagline}</h2>
      </div>
    </section>
    <section className="flex min-h-dvh items-start justify-center px-5 py-8 sm:px-10 sm:py-14 lg:items-center lg:px-16">
      <div className="w-full max-w-[430px] rounded-[28px] bg-white px-6 py-8 shadow-[0_20px_60px_rgba(29,29,31,0.08)] sm:px-10 sm:py-11 lg:rounded-none lg:bg-transparent lg:p-0 lg:shadow-none">
        <p className="text-[30px] font-bold tracking-[-0.07em] text-brand"><BrandMark /></p>
        <div className="mt-12">
          <div className="flex items-center gap-3 text-brand">
            {role === "staff" ? <IdentificationCardIcon className="size-7" aria-hidden /> : <StudentIcon className="size-7" aria-hidden />}
            <h1 className="text-[32px] font-semibold tracking-[-0.055em] text-[#1D1D1F]">{copy.title}</h1>
          </div>
          <p className="mt-3 text-[15px] leading-6 text-[#6E6E73]">{copy.intro}</p>
        </div>
        <form className="mt-9 space-y-5" onSubmit={(event) => void submit(event)}>
          <label className="block text-[13px] font-semibold text-[#424245]">{copy.email}
            <input className="mt-2 h-12 w-full rounded-[14px] border border-[#D2D2D7] bg-[#FBFBFD] px-4 text-base outline-none transition focus:border-brand focus:ring-4 focus:ring-brand/10" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label className="block text-[13px] font-semibold text-[#424245]">{copy.password}
            <div className="relative mt-2">
              <input className="h-12 w-full rounded-[14px] border border-[#D2D2D7] bg-[#FBFBFD] px-4 pr-12 text-base outline-none transition focus:border-brand focus:ring-4 focus:ring-brand/10" type={showPassword ? "text" : "password"} autoComplete="current-password" autoCapitalize="none" spellCheck={false} required value={password} onChange={(event) => setPassword(event.target.value)} />
              <button type="button" aria-label={showPassword ? copy.hide : copy.show} onClick={() => setShowPassword((value) => !value)} className="absolute inset-y-0 right-0 grid w-12 place-items-center rounded-r-[14px] text-[#6E6E73] hover:text-brand focus-visible:outline-2 focus-visible:outline-brand">{showPassword ? <EyeSlashIcon className="size-5" aria-hidden /> : <EyeIcon className="size-5" aria-hidden />}</button>
            </div>
          </label>
          {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button className="h-12 w-full rounded-[14px] bg-brand font-semibold text-white shadow-sm transition hover:bg-brand-2 active:bg-brand-active disabled:cursor-wait disabled:opacity-60" disabled={busy}>{copy.submit}</button>
        </form>
      </div>
    </section>
  </main>;
}

export default function DemoLoginClient() { return <Suspense><DemoLoginForm /></Suspense>; }
