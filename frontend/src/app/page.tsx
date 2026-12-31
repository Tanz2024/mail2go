
"use client";

import { organization, termsDeep } from "@/lib/organization";
import { defaultMalay } from "@/lib/locale";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import {
  ArrowRightIcon,
  CaretDownIcon,
  CheckCircleIcon,
  ClockIcon,
  EnvelopeSimpleIcon,
  InfoIcon,
  MapPinIcon,
  PackageIcon,
  QrCodeIcon,
  SpinnerGapIcon,
} from "@phosphor-icons/react";

import { ApiError, lookupTracking } from "@/lib/services/api-client";
import { LandingHeader } from "@/components/landing/landing-header";
import { LandingFooter } from "@/components/landing/landing-footer";

type LookupState = "idle" | "loading" | "invalid" | "not-found" | "error";
type PublicResult = { trackingNumber: string; status: "processing" | "ready" | "collected" | "verification" } | null;

// One consistent responsive container for every section.
const container =
  "um-container";

const messages = termsDeep({
  en: {
    title: "Track your parcel.",
    subtitle: "See if it's ready for pickup{place}.",

    label: "Tracking number",
    placeholder: "e.g. 1234567890",
    action: "Check status",
    checking: "Checking...",
    inputError:
      "Enter your tracking number (at least 4 characters).",
    lookupError:
      "We couldn't check that number right now. Please try again.",
    notFound: "That tracking number has not been registered by the parcel centre yet.",
    readyTitle: "Ready for pickup",
    readyBody: "Your parcel is ready for collection.",
    processingTitle: "Your parcel isn't ready yet.",
    verification: "Ownership verification required",
    verificationHelp: "This parcel is registered, but the parcel centre has not confirmed its owner yet.",
    collectedTitle: "This parcel has already been collected.",
    signInQr: "Sign in to view pickup QR",
    statusLabels: { processing: "Processing", ready: "Ready for pickup", collected: "Collected" },

    reminder:
      "Delivered? Wait for your pickup email before coming.",

    stepsHeading: "How it works",
    steps: [
      "Parcel arrives",
      "We email you",
      "Show QR & collect",
    ],

    campusLabel: "Campus",
    campusName: "Your parcel centre",
    pickupNote:
      "Pickup counter details will be confirmed by campus staff.",
    hours: "Check the confirmed collection hours in your pickup email before visiting.",
    supportFallback: "If the problem continues, keep your tracking number and speak to parcel centre staff.",

    help: "Need help?",
    faqs: [
      {
        q: "Courier says delivered?",
        a: "Wait until UniMail confirms the parcel is ready for pickup.",
      },
      {
        q: "Tracking number not found?",
        a: "The campus may not have registered it yet. Check again later or ask staff.",
      },
      {
        q: "What should I bring?",
        a: "Your student ID and pickup QR code.",
      },
    ],
  },

  bm: {
    title: "Jejak bungkusan anda.",
    subtitle:
      "Semak sama ada bungkusan sedia diambil{place}.",

    label: "Nombor penjejakan",
    placeholder: "cth. 1234567890",
    action: "Semak status",
    checking: "Menyemak...",
    inputError:
      "Masukkan nombor penjejakan (sekurang-kurangnya 4 aksara).",
    lookupError:
      "Status tidak dapat disemak sekarang. Sila cuba lagi.",
    notFound: "Nombor penjejakan itu belum didaftarkan oleh pusat bungkusan.",
    readyTitle: "Sedia untuk diambil",
    readyBody: "Bungkusan anda sedia untuk diambil.",
    processingTitle: "Bungkusan anda belum sedia.",
    verification: "Pengesahan pemilikan diperlukan",
    verificationHelp: "Bungkusan ini telah didaftarkan, tetapi pusat bungkusan belum mengesahkan pemiliknya.",
    collectedTitle: "Bungkusan ini telah dikutip.",
    signInQr: "Log masuk untuk melihat QR pengambilan",
    statusLabels: { processing: "Dalam proses", ready: "Sedia untuk diambil", collected: "Telah dikutip" },

    reminder:
      "Dah sampai? Tunggu e-mel pengambilan sebelum datang.",

    stepsHeading: "Cara pengambilan",
    steps: [
      "Bungkusan tiba",
      "Kami e-mel anda",
      "Tunjuk QR & ambil",
    ],

    campusLabel: "Kampus",
    campusName: "Pusat bungkusan anda",
    pickupNote:
      "Lokasi kaunter pengambilan akan disahkan oleh petugas kampus.",
    hours: "Semak waktu pengambilan yang disahkan dalam e-mel sebelum datang.",
    supportFallback: "Jika masalah berterusan, simpan nombor penjejakan dan hubungi petugas pusat bungkusan.",

    help: "Perlukan bantuan?",
    faqs: [
      {
        q: "Kurier kata sudah dihantar?",
        a: "Tunggu sehingga UniMail mengesahkan bungkusan sedia diambil.",
      },
      {
        q: "Nombor penjejakan tidak ditemui?",
        a: "Kampus mungkin belum mendaftarkannya. Semak kemudian atau hubungi petugas.",
      },
      {
        q: "Apa yang perlu dibawa?",
        a: "Kad pelajar dan kod QR pengambilan.",
      },
    ],
  },
});

const stepIcons = [
  PackageIcon,
  EnvelopeSimpleIcon,
  QrCodeIcon,
] as const;

export default function Landing() {
  const router = useRouter();

  const [bm, setBm] = useState(defaultMalay);
  const [tracking, setTracking] = useState("");
  const [lookupState, setLookupState] =
    useState<LookupState>("idle");
  const [publicResult, setPublicResult] = useState<PublicResult>(null);

  const t = bm ? messages.bm : messages.en;
  const org = organization();
  const place = org.name ? `${bm ? " di " : " at "}${org.name}` : "";
  const loading = lookupState === "loading";

  useEffect(() => {
    try {
      // Restore the language before navigating to the login screen.
      const saved = window.localStorage.getItem("unimail-locale");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore saved language after hydration
      if (saved === "ms" || saved === "en") setBm(saved === "ms");
    } catch {
      /* storage unavailable */
    }
  }, []);

  function changeLanguage(next: boolean) {
    setBm(next);
    try {
      window.localStorage.setItem("unimail-locale", next ? "ms" : "en");
      window.dispatchEvent(new Event("mail2go-language-change"));
    } catch {
      /* storage unavailable */
    }
  }

  const hasError =
    lookupState === "invalid" ||
    lookupState === "not-found" ||
    lookupState === "error";

  async function checkParcel(
    event: FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (loading) return;

    const number = tracking.trim().toUpperCase();

    if (number.length < 4) {
      // Keep the initial/empty state quiet. The disabled action already
      // communicates that a complete tracking number is required.
      setLookupState(number.length === 0 ? "idle" : "invalid");
      return;
    }

    setLookupState("loading");

    try {
      // This checks campus collection readiness,
      // not the courier's live delivery location.
      const result = await lookupTracking(number);
      const status = result.ownerVerified === false ? "verification" : result.status === "ready" || result.status === "collected" ? result.status : "processing";
      setLookupState("idle");
      setPublicResult({ trackingNumber: result.trackingNumber, status });
    } catch (error) {
      setLookupState(error instanceof ApiError && error.status === 404 ? "not-found" : "error");
    }
  }

  return (
    <div
      lang={bm ? "ms" : "en"}
      className="
        flex min-h-dvh flex-col
        bg-[#FCFBFA]
        font-sans text-[#282330]
        antialiased
      "
    >
      <LandingHeader
        bm={bm}
        onLanguageChange={changeLanguage}
      />

      <main id="main-content" className="flex-1">

        {/* MAIN TRACKING SECTION */}
        <section
          aria-labelledby="landing-title"
          className="bg-[#FCFBFA]"
        >
          <div
            className={`${container} py-14 sm:py-20 lg:py-24`}
          >
            <div className="max-w-[760px]">

              <h1
                id="landing-title"
                className="um-display max-w-[680px]"
              >
                {t.title}
              </h1>

              <p
                className="um-lead mt-4 max-w-[530px]"
              >
                {t.subtitle.replace("{place}", place)}
              </p>

              {/* TRACKING FORM */}
              <form
                onSubmit={checkParcel}
                aria-busy={loading}
                className="mt-9 max-w-[700px] sm:mt-10"
              >
                <label
                  htmlFor="landing-tracking"
                  className="
                    mb-2 block text-[13px]
                    font-medium text-[#433A49]
                  "
                >
                  {t.label}
                </label>

                <div
                  className="
                    grid grid-cols-1 gap-3
                    sm:grid-cols-[minmax(0,1fr)_174px]
                    sm:items-start
                  "
                >
                  <input
                    id="landing-tracking"
                    name="tracking"
                    type="text"
                    inputMode="text"
                    value={tracking}
                    onChange={(event) => {
                      setTracking(event.target.value);
                      setLookupState("idle");
                      setPublicResult(null);
                    }}
                    placeholder={t.placeholder}
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="search"
                    maxLength={80}
                    disabled={loading}
                    aria-invalid={hasError}
                    aria-describedby={
                      hasError
                        ? "tracking-error"
                        : undefined
                    }
                    className="
                      h-[52px] w-full min-w-0
                      rounded-lg
                      border border-[#D8D1DB]
                      bg-white px-4
                      text-[15px] text-[#282330]
                      outline-none
                      transition-[border-color,box-shadow]
                      duration-150
                      placeholder:text-meta
                      hover:border-[#A89BAB]
                      focus:border-[#493451]
                      focus:ring-[3px]
                      focus:ring-[#493451]/10
                      disabled:opacity-70
                      aria-[invalid=true]:border-[#B64040]
                    "
                  />

                  <button
                    type="submit"
                    disabled={loading || tracking.trim().length < 4}
                    className="
                      group inline-flex h-[52px]
                      w-full items-center
                      justify-center gap-3
                      rounded-lg
                      border border-action
                      bg-action px-5
                      text-[14px] font-medium
                      tracking-[-0.01em]
                      text-white
                      transition-[background-color,border-color,box-shadow]
                      duration-150
                      hover:border-action-2
                      hover:bg-action-2
                      hover:shadow-[0_3px_12px_rgba(79,58,93,0.18)]
                      focus-visible:outline-2
                      focus-visible:outline-offset-2
                      focus-visible:outline-action
                      disabled:cursor-not-allowed
                      disabled:opacity-50
                    "
                  >
                    <span>
                      {loading ? t.checking : t.action}
                    </span>

                    {loading ? (
                      <SpinnerGapIcon
                        size={17}
                        className="
                          animate-spin
                          motion-reduce:animate-none
                        "
                        aria-hidden="true"
                      />
                    ) : (
                      <ArrowRightIcon
                        size={17}
                        weight="regular"
                        className="
                          transition-transform duration-150
                          group-hover:translate-x-0.5
                          motion-reduce:transform-none
                        "
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </div>

                {hasError && (
                  <p
                    id="tracking-error"
                    role="alert"
                    className="
                      mt-3 text-[13px]
                      leading-relaxed text-[#A63535]
                    "
                  >
                    {lookupState === "invalid" ? t.inputError : lookupState === "not-found" ? t.notFound : t.lookupError}
                  </p>
                )}
              </form>

              {publicResult && !hasError && (
                <div className="mt-5 w-full max-w-[640px] rounded-xl border border-[#EDE9EF] bg-white p-4 sm:p-5" aria-live="polite">
                  <p className={`inline-flex items-center gap-1.5 text-base font-medium ${publicResult.status === "ready" ? "text-[#3F057E]" : publicResult.status === "collected" ? "text-meta" : "text-[#8A6500]"}`}>{publicResult.status === "ready" ? <CheckCircleIcon size={17} weight="fill" aria-hidden="true" /> : publicResult.status === "collected" ? <CheckCircleIcon size={17} weight="regular" aria-hidden="true" /> : <ClockIcon size={17} weight="regular" aria-hidden="true" />}{publicResult.status === "verification" ? t.verification : t.statusLabels[publicResult.status]}</p>
                  <p className="mt-3 break-all font-mono text-[13px] leading-5 text-meta">{publicResult.trackingNumber}</p>
                  <p className="mt-2 text-[14px] leading-6 text-meta">{publicResult.status === "ready" ? t.readyBody : publicResult.status === "collected" ? t.collectedTitle : publicResult.status === "verification" ? t.verificationHelp : t.reminder}</p>
                  {publicResult.status === "verification" && <button type="button" onClick={() => router.push(`/student/login?next=${encodeURIComponent(`/student?tracking=${publicResult.trackingNumber}&claim=1`)}`)} className="mt-4 inline-flex h-11 w-full items-center justify-center rounded-lg bg-action px-4 text-sm font-medium text-white hover:bg-action-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action sm:w-auto">Verify ownership online <ArrowRightIcon size={17} className="ml-2" aria-hidden="true" /></button>}
                  {publicResult.status === "ready" && <button type="button" onClick={() => router.push(`/student/login?next=${encodeURIComponent(`/student?tracking=${publicResult.trackingNumber}&qr=1`)}`)} className="mt-4 inline-flex h-11 w-full items-center justify-center rounded-lg bg-action px-4 text-sm font-medium text-white hover:bg-action-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action sm:w-auto">{t.signInQr}<ArrowRightIcon size={17} className="ml-2" aria-hidden="true" /></button>}
                </div>
              )}

              {/* COLLECTION REMINDER */}
              {!publicResult && <div
                className="
                  mt-7 flex items-start
                  gap-2.5 text-meta
                "
              >
                <InfoIcon
                  size={17}
                  className="
                    mt-0.5 shrink-0
                    text-[#795F88]
                  "
                  aria-hidden="true"
                />

                <p
                  className="
                    max-w-[580px]
                    text-[13px] leading-[1.65]
                  "
                >
                  {t.reminder}
                </p>
              </div>}

            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section
          aria-labelledby="steps-heading"
          className="
            border-y border-[#EBE6EC]
            bg-white
          "
        >
          <div
            className={`${container} py-10 sm:py-12 lg:py-14`}
          >
            <h2
              id="steps-heading"
              className="um-h2"
            >
              {t.stepsHeading}
            </h2>

            <ol
              className="
                mt-6 grid grid-cols-1 gap-0
                sm:grid-cols-3 sm:gap-7
                lg:gap-10
              "
            >
              {t.steps.map((step, index) => {
                const Icon = stepIcons[index];

                return (
                  <li
                    key={index}
                    className="
                      flex min-w-0
                      items-center gap-4
                      border-t border-[#E8E3E9]
                      py-4
                      sm:flex-col sm:items-start
                      sm:gap-3.5 sm:pt-5 sm:pb-0
                    "
                  >
                    <div
                      className="
                        flex shrink-0
                        items-center gap-3
                        text-[#765786]
                      "
                    >
                      <span
                        className="
                          text-[11px] font-medium
                          tabular-nums text-meta
                        "
                      >
                        0{index + 1}
                      </span>

                      <Icon
                        size={21}
                        weight="regular"
                        aria-hidden="true"
                      />
                    </div>

                    <p
                      className="
                        min-w-0 text-[14px]
                        font-medium leading-[1.55]
                        text-[#403747]
                      "
                    >
                      {step}
                    </p>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {/* CAMPUS LOCATION AND HELP */}
        <section className="bg-[#FCFBFA]">
          <div
            className={`
              ${container}
              grid grid-cols-1 gap-0 py-5
              md:grid-cols-2 md:gap-12 md:py-9
              lg:gap-16
            `}
          >
            {/* VERIFIED CAMPUS LOCATION */}
            <div
              id="collection-info"
              className="
                flex scroll-mt-24
                items-start gap-3.5 py-5
              "
            >
              <MapPinIcon
                size={20}
                className="
                  mt-0.5 shrink-0
                  text-[#765786]
                "
                aria-hidden="true"
              />

              <div>
                <p
                  className="
                    mb-1 text-[12px]
                    text-meta
                  "
                >
                  {t.campusLabel}
                </p>

                <h2
                  className="
                    text-[14px] font-medium
                    text-[#37303F]
                  "
                >
                  {org.name || t.campusName}
                </h2>

                {org.address && (
                <p
                  className="
                    mt-1 text-[13px]
                    leading-relaxed
                    text-meta
                  "
                >
                  {org.address}
                </p>
                )}

                <p
                  className="
                    mt-1.5 text-[12px]
                    leading-relaxed
                    text-meta
                  "
                >
                  {t.pickupNote}
                </p>
                <p className="mt-2 text-[12px] leading-relaxed text-meta">{t.hours}</p>
              </div>
            </div>

            {/* COLLAPSIBLE HELP */}
            <details
              id="faq"
              className="
                group scroll-mt-24
                border-t border-[#E9E4EA]
                py-5 md:border-t-0
              "
            >
              <summary
                className="
                  flex min-h-11 cursor-pointer
                  list-none items-center
                  justify-between gap-3
                  text-[14px] font-medium
                  text-[#493D51]
                  focus-visible:outline-2
                  focus-visible:outline-offset-4
                  focus-visible:outline-[#674879]
                  [&::-webkit-details-marker]:hidden
                "
              >
                <span
                  className="
                    flex items-center gap-3
                  "
                >
                  <EnvelopeSimpleIcon
                    size={20}
                    className="text-[#765786]"
                    aria-hidden="true"
                  />
                  {t.help}
                </span>

                <CaretDownIcon
                  size={16}
                  className="
                    shrink-0 text-meta
                    transition-transform duration-150
                    group-open:rotate-180
                    motion-reduce:transition-none
                  "
                  aria-hidden="true"
                />
              </summary>

              <div className="space-y-4 pb-2 pt-3">
                {t.faqs.map((faq, index) => (
                  <div key={index}>
                    <h3
                      className="
                        text-[13px] font-medium
                        text-[#403548]
                      "
                    >
                      {faq.q}
                    </h3>

                    <p
                      className="
                        mt-1 text-[13px]
                        leading-[1.65]
                        text-meta
                      "
                    >
                      {faq.a}
                    </p>
                  </div>
                ))}
                <p className="border-t border-[#E9E4EA] pt-4 text-[12px] leading-relaxed text-meta">{t.supportFallback}</p>
              </div>
            </details>

          </div>
        </section>
      </main>

      <LandingFooter bm={bm} />
    </div>
  );
}
