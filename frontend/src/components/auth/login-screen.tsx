"use client";

import { HERO_STYLE } from "@/components/auth/hero";
import { defaultLocale } from "@/lib/locale";
import { organization, terms, termsDeep } from "@/lib/organization";
import { BrandMark } from "@/components/ui/brand-mark";
import { ArrowLeftIcon, EnvelopeSimpleIcon, EyeIcon, EyeSlashIcon, FingerprintIcon, IdentificationCardIcon, StudentIcon, UserIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { googleStartUrl, login as passwordLogin, ssoConfig, ssoStartUrl } from "@/lib/services/api-client";
import { authMethods, createPasskey, passkeysSupported, requestSignInCode, signInWithPasskey, verifySignInCode, type AuthMethods, type CodeVerified } from "@/lib/services/identity-client";

type Role = "student" | "staff";
type Step = "identify" | "code" | "passkey";

/** Only a same-site path inside the signed-in role's own area is honoured. */
function safeNext(next: string | null, role: Role, fallback: string) {
  const home = role === "staff" ? "/staff" : "/student";
  if (!next || !next.startsWith("/") || next.startsWith("//") || fallback !== home) return fallback;
  return next.startsWith(home) ? next : fallback;
}

const COPY = termsDeep({
  en: {
    welcome: "Sign in", intro: "Access your Mail2Go account.", campus: "Campus parcel services", heroLine: "Your parcels, ready when you are.", heroBody: "Secure parcel access for students and campus staff.", student: "Student", staff: "Staff", signInType: "Choose sign-in type", staffId: "Staff ID", staffIdHint: "As shown on your staff card.", forgot: "Forgot password?", retry: "Retry", showPassword: "Show password", hidePassword: "Hide password", noPasskeys: "Passkeys are not supported in this browser.",
    email: "University email address", emailHint: "",
    continueOtp: "Continue with Email OTP", continuePassword: "Sign in with password", useOtp: "Use email OTP instead", password: "Mail2Go password", passwordHint: "This is separate from your Gmail or university password.", signingIn: "Signing in…", continuePasskey: "Sign in with Passkey", continueGoogle: "Continue with Google", or: "or",
    sending: "Sending…", codeTitle: "Check your email", codeSent: (e: string) => `If your details are eligible, a 6-digit code has been sent to ${e}.`,
    code: "Verification code", verify: "Verify and sign in", verifying: "Verifying…", expiresIn: "Code expires in", expired: "This code has expired. Request a new one.",
    resend: "Resend code", resendIn: (s: number) => `Resend code in ${s}s`, change: "Change email",
    passkeyTitle: "Make your next login faster with Face ID or Touch ID.", passkeyBody: "Add a passkey on this device. Your fingerprint or face never leaves your device — Mail2Go only stores a public key.",
    passkeySetUp: "Set up Face ID or Touch ID", passkeySkip: "Not now", passkeyBusy: "Waiting for your device…",
    help: "",
    unavailable: "Sign-in is unavailable.",
    accessRequested: "Your access request has been sent. An administrator will review it, then you can sign in.",
    googleLinkSent: "You already have a Mail2Go account. We've emailed a link to your registered address — open it to connect Google sign-in.",
  },
  ms: {
    welcome: "Log masuk", intro: "Akses akaun Mail2Go anda.", campus: "Perkhidmatan bungkusan kampus", heroLine: "Bungkusan anda, sedia apabila anda tiba.", heroBody: "Akses bungkusan yang selamat untuk pelajar dan kakitangan kampus.", student: "Pelajar", staff: "Kakitangan", signInType: "Pilih jenis log masuk", staffId: "ID kakitangan", staffIdHint: "Seperti pada kad kakitangan anda.", forgot: "Lupa kata laluan?", retry: "Cuba lagi", showPassword: "Tunjukkan kata laluan", hidePassword: "Sembunyikan kata laluan", noPasskeys: "Pelayar ini tidak menyokong kunci laluan.",
    email: "Alamat e-mel universiti", emailHint: "",
    continueOtp: "Teruskan dengan OTP E-mel", continuePassword: "Log masuk dengan kata laluan", useOtp: "Guna OTP e-mel", password: "Kata laluan Mail2Go", passwordHint: "Ini berasingan daripada kata laluan Gmail atau universiti anda.", signingIn: "Log masuk…", continuePasskey: "Log masuk dengan Kunci Laluan", continueGoogle: "Teruskan dengan Google", or: "atau",
    sending: "Menghantar…", codeTitle: "Semak e-mel anda", codeSent: (e: string) => `Jika butiran anda layak, kod 6 digit telah dihantar ke ${e}.`,
    code: "Kod pengesahan", verify: "Sahkan dan log masuk", verifying: "Mengesahkan…", expiresIn: "Kod tamat dalam", expired: "Kod ini telah tamat tempoh. Minta kod baharu.",
    resend: "Hantar semula kod", resendIn: (s: number) => `Hantar semula dalam ${s}s`, change: "Tukar e-mel",
    passkeyTitle: "Log masuk lebih pantas dengan Face ID atau Touch ID.", passkeyBody: "Tambah kunci laluan pada peranti ini. Cap jari atau wajah anda tidak pernah meninggalkan peranti — Mail2Go hanya menyimpan kunci awam.",
    passkeySetUp: "Sediakan Face ID atau Touch ID", passkeySkip: "Bukan sekarang", passkeyBusy: "Menunggu peranti anda…",
    help: "",
    unavailable: "Log masuk tidak tersedia.",
    accessRequested: "Permintaan akses anda telah dihantar. Pentadbir akan menyemaknya, kemudian anda boleh log masuk.",
    googleLinkSent: "Anda sudah mempunyai akaun Mail2Go. Kami telah menghantar pautan ke e-mel berdaftar anda — bukanya untuk menyambungkan log masuk Google.",
  },
});

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const deviceName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "This device";
};

/**
 * The one sign-in for students and staff: university email (+ staff ID for staff) → six-digit code →
 * signed in. First-time accounts are set up by the server from the eligibility registry; there is no
 * separate sign-up, password or reset flow. Passkeys and Google appear only when the server offers them.
 */
export function LoginScreen({ role: preferredRole }: { role?: Role }) {
  const router = useRouter();
  const params = useSearchParams();
  const activeRole: Role = preferredRole ?? (params.get("role") === "staff" ? "staff" : "student");
  const [lang, setLang] = useState<"en" | "ms">(defaultLocale);
  const t = COPY[lang];
  const [methods, setMethods] = useState<AuthMethods | null>(null);
  const [methodsError, setMethodsError] = useState<string | null>(null);
  const [ssoLabel, setSsoLabel] = useState(() => terms("university account"));
  const [supported, setSupported] = useState(true);
  const [step, setStep] = useState<Step>("identify");
  const [staffId, setStaffId] = useState("");
  const [needStaffId, setNeedStaffId] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<null | "otp" | "password" | "verify" | "passkey" | "enrol">(null);
  const [passwordMode, setPasswordMode] = useState(true);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(() => params.get("error"));
  const [verified, setVerified] = useState<CodeVerified | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const loadMethods = useCallback(async () => {
    setMethodsError(null);
    const r = await authMethods();
    if (r.ok) {
      setMethods(r.value);
      // OTP is the primary production sign-in whenever the server offers it;
      // legacy passwords remain an explicit fallback only when enabled.
      if (r.value.otp) setPasswordMode(false);
    }
    else setMethodsError(r.error.message || "Authentication services are unavailable.");
  }, []);
  useEffect(() => {
    // Capability detection is an external request; its result updates UI state asynchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMethods();
    ssoConfig().then((s) => setSsoLabel(s.label), () => undefined);
    const applySavedLanguage = () => {
      try {
        const saved = window.localStorage.getItem("unimail-locale");
        if (saved === "ms" || saved === "en") setLang(saved);
      } catch { /* storage unavailable */ }
    };
    applySavedLanguage();
    window.addEventListener("mail2go-language-change", applySavedLanguage);
    window.addEventListener("storage", applySavedLanguage);
    setSupported(passkeysSupported());
    return () => {
      window.removeEventListener("mail2go-language-change", applySavedLanguage);
      window.removeEventListener("storage", applySavedLanguage);
    };
  }, [loadMethods]);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  useEffect(() => { if (step === "code") codeRef.current?.focus(); }, [step]);

  const normalizedEmail = email.trim().toLowerCase();
  const wait = (until: number) => Math.max(0, Math.ceil((until - now) / 1000));
  const blocked = wait(blockedUntil);
  const nextParam = params.get("next");

  const finish = useCallback((r: CodeVerified) => {
    router.replace(r.needsCentre || r.onboarding ? r.next : safeNext(nextParam, r.role, r.next));
  }, [router, nextParam]);

  const retryAfter = (e: unknown) => (e as { retryAfterSeconds?: number }).retryAfterSeconds;
  // Staff also give their staff ID with an email code. The server asks for it on other tabs when an address needs it.
  const showStaffId = !passwordMode && (needStaffId || (normalizedEmail.includes("@") && (activeRole === "staff" || organization().staffDomains.includes(normalizedEmail.split("@")[1]))));

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    setBusy("otp"); setError(null);
    const r = await requestSignInCode(normalizedEmail, showStaffId && staffId.trim() ? staffId.trim() : undefined, activeRole);
    setBusy(null);
    if (!r.ok) {
      if ((r.error as { field?: string }).field === "identityNumber") setNeedStaffId(true);
      const retry = retryAfter(r.error);
      if (retry) setBlockedUntil(Date.now() + retry * 1000);
      return setError(r.error.message);
    }
    setChallengeId(r.value.challengeId);
    setExpiresAt(Date.now() + r.value.expiresInSeconds * 1000);
    setResendAt(Date.now() + r.value.resendAfterSeconds * 1000);
    setCode(""); setStep("code");
  }

  async function signInWithPassword(event: React.FormEvent) {
    event.preventDefault();
    setBusy("password"); setError(null);
    const r = await passwordLogin(normalizedEmail, password, activeRole);
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    router.replace(safeNext(nextParam, r.value.viewer.role, r.value.viewer.role === "staff" ? "/staff" : "/student"));
  }

  async function verify(value = code) {
    if (value.length !== 6 || busy) return;
    setBusy("verify"); setError(null);
    const r = await verifySignInCode(challengeId, value);
    setBusy(null);
    if (!r.ok) {
      const retry = retryAfter(r.error);
      if (retry) setBlockedUntil(Date.now() + retry * 1000);
      setCode("");
      codeRef.current?.focus();
      return setError(r.error.message);
    }
    // Staff must choose an approved collection centre before any optional
    // first-sign-in passkey prompt; otherwise the prompt hides the required
    // operational setup page. Students can be offered passkey enrollment
    // immediately after their OTP session is established.
    if (r.value.offerPasskey && supported && r.value.role === "student" && !r.value.needsCentre) { setVerified(r.value); return setStep("passkey"); }
    finish(r.value);
  }

  async function passkeySignIn() {
    setBusy("passkey"); setError(null);
    const r = await signInWithPasskey();
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    router.replace(safeNext(nextParam, r.value, r.value === "staff" ? "/staff" : "/student"));
  }

  async function enrolPasskey() {
    if (!verified) return;
    setBusy("enrol"); setError(null);
    const r = await createPasskey(deviceName());
    setBusy(null);
    if (!r.ok) return setError(r.error.message);
    finish(verified);
  }

  const onCodeChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (digits.length === 6) void verify(digits);   // pasted or autofilled codes submit themselves
  };

  const expiresIn = wait(expiresAt), resendIn = wait(resendAt);
  const providerNext = nextParam ?? (activeRole === "staff" ? "/staff" : "/student");
  const primary = "h-12 w-full rounded-xl bg-brand hover:bg-brand-2 active:bg-brand-active";

  return <main id="main-content" className="min-h-dvh bg-[#F5F1F7] lg:grid lg:grid-cols-[minmax(360px,0.82fr)_minmax(560px,1.18fr)]">
    <section className="relative hidden min-h-dvh overflow-hidden bg-[#0F2E55] lg:flex lg:flex-col lg:justify-between lg:p-14 xl:p-20" style={HERO_STYLE}>
      <div className="absolute inset-0 bg-gradient-to-t from-[#071D38]/85 via-[#0B315B]/20 to-[#071D38]/10" />
      <div className="relative z-10 max-w-xl">
        <h2 className="max-w-lg text-[clamp(2.5rem,3.8vw,4.3rem)] font-semibold leading-[1.02] tracking-[-0.055em] text-white">{t.heroLine}</h2>
        <div className="mt-7 h-px w-16 bg-brand" aria-hidden />
        <p className="mt-5 max-w-sm text-base leading-7 text-white/80">{t.heroBody}</p>
      </div>
    </section>
    <section className="flex min-h-dvh items-start justify-center bg-[#F8FBFF] px-[18px] py-7 sm:px-12 sm:py-12 lg:items-center lg:bg-white lg:px-20 lg:py-16 xl:px-28">
      <div className="w-full max-w-[460px]">
        <div className="mb-9 sm:mb-10">
          <p className="text-[27px] font-bold leading-none tracking-[-0.06em] text-brand"><BrandMark /></p>
          <nav aria-label={t.signInType} className="mt-8 grid grid-cols-2 gap-1.5 rounded-[17px] bg-[#F3EEF6] p-1 sm:mt-7 sm:gap-2 sm:rounded-2xl">
            <Link href="/student/login" aria-current={activeRole !== "staff" ? "page" : undefined}
              className={`flex min-h-12 items-center justify-center gap-2 rounded-[13px] px-2 text-[14px] font-semibold transition sm:rounded-xl sm:px-3 sm:text-sm ${activeRole !== "staff" ? "bg-white text-action shadow-[0_1px_3px_rgba(40,25,50,0.12)]" : "text-meta hover:text-action"}`}>
              {organization().memberTerm === "student" ? <StudentIcon className="size-5" aria-hidden /> : <UserIcon className="size-5" aria-hidden />} {t.student}
            </Link>
            <Link href="/staff/login" aria-current={activeRole === "staff" ? "page" : undefined}
              className={`flex min-h-12 items-center justify-center gap-2 rounded-[13px] px-2 text-[14px] font-semibold transition sm:rounded-xl sm:px-3 sm:text-sm ${activeRole === "staff" ? "bg-white text-action shadow-[0_1px_3px_rgba(40,25,50,0.12)]" : "text-meta hover:text-action"}`}>
              <IdentificationCardIcon className="size-5" aria-hidden /> {t.staff}
            </Link>
          </nav>
        </div>

        {step === "identify" && <>
          <h1 className="text-[32px] font-semibold leading-[1.08] tracking-[-0.06em] text-[#17152B] sm:text-4xl">{t.welcome}</h1>
          <p className="mt-3 text-[15px] leading-6 text-[#6F6878]">{t.intro}</p>
          {params.get("notice") === "access_requested" && <Alert tone="info" live className="mt-6">{t.accessRequested}</Alert>}
          {params.get("notice") === "google_link_sent" && <Alert tone="info" live className="mt-6">{t.googleLinkSent}</Alert>}
          {methodsError && <div className="mt-6 space-y-3"><Alert tone="danger" live>{methodsError}</Alert><Button type="button" variant="secondary" className="h-10 w-full rounded-xl" onClick={() => void loadMethods()}>{t.retry}</Button></div>}
          {methods && !methods.otp && !methods.legacyPassword && !methods.passkeys && !methods.google && !methods.sso && <Alert tone="info" className="mt-6">{t.unavailable}</Alert>}
          <form onSubmit={(e) => void (passwordMode ? signInWithPassword(e) : sendCode(e))} className="mt-3 space-y-4" noValidate>
            <Field label={t.email} htmlFor="email" hint={t.emailHint}>
              <Input id="email" type="email" inputMode="email" autoComplete="username webauthn" autoCapitalize="none" spellCheck={false} placeholder={organization().emailExample} value={email} onChange={(e) => { setEmail(e.target.value); setNeedStaffId(false); }} aria-invalid={!!error} />
            </Field>
            {showStaffId && <Field label={t.staffId} htmlFor="staff-id" hint={t.staffIdHint}>
              <Input id="staff-id" autoComplete="off" autoCapitalize="characters" spellCheck={false} value={staffId} maxLength={20} onChange={(e) => setStaffId(e.target.value)} className="h-12" />
            </Field>}
            {passwordMode && <Field label={t.password} htmlFor="password" hint={t.passwordHint}>
              <div className="relative">
                <Input id="password" type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} className="pr-12" />
                <button type="button" aria-label={showPassword ? t.hidePassword : t.showPassword} onClick={() => setShowPassword((value) => !value)} className="absolute inset-y-0 right-0 grid w-12 place-items-center text-muted hover:text-ink">
                  {showPassword ? <EyeSlashIcon className="size-5" aria-hidden /> : <EyeIcon className="size-5" aria-hidden />}
                </button>
              </div>
            </Field>}
            {error && <Alert tone="danger" live>{error}</Alert>}
            <div className="min-h-12 pt-1">
              <Button type="submit" className={primary} disabled={!!busy || !normalizedEmail || (passwordMode ? !password : methods?.otp !== true || blocked > 0)}>
                <EnvelopeSimpleIcon className="size-4" aria-hidden /> {passwordMode ? (busy === "password" ? t.signingIn : t.continuePassword) : (busy === "otp" ? t.sending : blocked > 0 ? `${t.continueOtp} (${mmss(blocked)})` : t.continueOtp)}
              </Button>
            </div>
          </form>
          {passwordMode && methods?.legacyPassword && <p className="mt-3 text-center text-sm"><Link href={`/${activeRole}/forgot-password`} className="font-semibold text-brand hover:underline">{t.forgot}</Link></p>}
          {methods?.legacyPassword && methods.otp && <button type="button" className="mt-3 w-full text-sm font-semibold text-brand hover:underline" onClick={() => { setPasswordMode((value) => !value); setError(null); }}>
            {passwordMode ? t.useOtp : t.continuePassword}
          </button>}
          {(methods?.passkeys || methods?.google || methods?.sso) && <>
          <div className="my-6 flex items-center gap-3 text-xs uppercase tracking-[0.14em] text-meta" aria-hidden><span className="h-px flex-1 bg-[#E3E8EF]" />{t.or}<span className="h-px flex-1 bg-[#E3E8EF]" /></div>
          <div className="space-y-3">
            {methods?.passkeys && <Button type="button" variant="secondary" className="h-12 w-full rounded-xl" disabled={!!busy || !supported} onClick={() => { if (supported) void passkeySignIn(); }} title={!supported ? t.noPasskeys : undefined}>
              <FingerprintIcon className="size-5" aria-hidden /> {busy === "passkey" ? t.passkeyBusy : t.continuePasskey}
            </Button>}
            {methods?.google && <a href={googleStartUrl(providerNext)} className="flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-[#DDD8E0] bg-white text-sm font-semibold text-[#17152B] shadow-sm transition-colors hover:bg-[#F2EFF5]">
              <svg className="size-5" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
              <span>{t.continueGoogle}</span>
            </a>}
            {methods?.sso && <a href={ssoStartUrl(providerNext)} className="flex h-12 w-full items-center justify-center rounded-xl border border-[#DDD8E0] bg-white text-sm font-semibold text-[#17152B] hover:bg-[#F2EFF5]">{lang === "ms" ? "Log masuk dengan" : "Sign in with your"} {ssoLabel}</a>}
          </div>
          </>}
          {t.help && <p className="mt-8 text-center text-xs leading-5 text-[#6F6878]">{t.help}</p>}
        </>}

        {step === "code" && <>
          <button type="button" onClick={() => { setStep("identify"); setError(null); }} className="mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeftIcon className="size-4" aria-hidden /> {t.change}</button>
          <h1 className="text-[32px] font-semibold tracking-[-0.06em] text-[#17152B] sm:text-4xl">{t.codeTitle}</h1>
          <p className="mt-3 break-words text-[15px] leading-6 text-[#6F6878]" aria-live="polite">{t.codeSent(normalizedEmail)}</p>
          <form onSubmit={(e) => { e.preventDefault(); void verify(); }} className="mt-8 space-y-5" noValidate>
            <Field label={t.code} htmlFor="otp">
              <Input ref={codeRef} id="otp" name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} enterKeyHint="go" value={code} onChange={(e) => onCodeChange(e.target.value)} aria-invalid={!!error} aria-describedby="otp-timer"
                className="h-14 text-center font-mono text-2xl tracking-[0.5em]" />
            </Field>
            <p id="otp-timer" className="text-sm text-[#6F6878]">{expiresIn > 0 ? <>{t.expiresIn} <span className="font-semibold tabular-nums text-[#17152B]">{mmss(expiresIn)}</span></> : t.expired}</p>
            {error && <Alert tone="danger" live>{error}</Alert>}
            <Button type="submit" className={primary} disabled={!!busy || code.length !== 6 || expiresIn === 0 || blocked > 0}>{busy === "verify" ? t.verifying : t.verify}</Button>
            <Button type="button" variant="secondary" className="h-11 w-full rounded-xl" disabled={!!busy || resendIn > 0 || blocked > 0} onClick={() => void sendCode()}>{resendIn > 0 ? t.resendIn(resendIn) : blocked > 0 ? `${t.resend} (${mmss(blocked)})` : t.resend}</Button>
          </form>
        </>}

        {step === "passkey" && verified && <>
          <span className="grid size-14 place-items-center rounded-2xl bg-[#EEF5FC] text-brand"><FingerprintIcon className="size-8" aria-hidden /></span>
          <h1 className="mt-6 text-[28px] font-semibold leading-tight tracking-[-0.05em] text-[#17152B]">{t.passkeyTitle}</h1>
          <p className="mt-3 text-[15px] leading-6 text-[#6F6878]">{t.passkeyBody}</p>
          {error && <Alert tone="danger" live className="mt-5">{error}</Alert>}
          <div className="mt-8 space-y-3">
            <Button type="button" className={primary} disabled={!!busy} onClick={() => void enrolPasskey()}>{busy === "enrol" ? t.passkeyBusy : t.passkeySetUp}</Button>
            <Button type="button" variant="secondary" className="h-11 w-full rounded-xl" disabled={!!busy} onClick={() => finish(verified)}>{t.passkeySkip}</Button>
          </div>
        </>}
      </div>
    </section>
  </main>;
}
