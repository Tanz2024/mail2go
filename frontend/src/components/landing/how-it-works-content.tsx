"use client";

import { terms } from "@/lib/organization";
import Link from "next/link";
import { ArrowRightIcon, ArrowUUpLeftIcon, BellRingingIcon, ClockIcon, IdentificationCardIcon, PackageIcon, PauseCircleIcon, QrCodeIcon, ShieldCheckIcon, UsersIcon } from "@phosphor-icons/react";
import { PublicShell } from "./public-shell";

const COPY = {
  en: {
    eyebrow: "How it works",
    title: terms("Delivered to campus does not mean ready for collection."),
    lead: [terms("Mail2Go's golden rule: a parcel becomes "), "Ready", " only after staff confirm it has been received, registered, sorted and placed in its assigned collection location."],
    lifecycleHeading: "From arrival to collection",
    lifecycle: [
      { status: "Received", who: "Staff", body: terms("Parcel logged with tracking number, courier, size and recipient. Duplicate tracking numbers are blocked. The student sees “Arrived · not ready yet”.") },
      { status: "Processing", who: "Staff", body: terms("Parcel is sorted and placed on a recorded shelf. Student is told: “Please don't visit yet”.") },
      { status: "Ready", who: "Staff confirms", body: "Three checks — recipient, shelf, physically present. Only then is a pickup QR issued and an email generated." },
      { status: "Collected", who: terms("Staff + student"), body: "QR scanned, shelf displayed, ID checked, handover confirmed. The code can never be used again." },
      { status: "On hold", who: "Exception", body: "Wrong recipient, damaged, unmatched or not found on the shelf. Any active QR is paused immediately." },
    ],
    rulesHeading: "Collection rules",
    rules: [
      { title: terms("Bring your student ID"), body: terms("Every handover is checked against the student's ID card.") },
      { title: "Collecting for a friend", body: terms("Allowed with the student's written authorisation and the collector's own ID. Staff record the collector's name.") },
      { title: "Reminders", body: "Parcels still waiting after 7 days get a reminder." },
      { title: "Uncollected parcels", body: terms("Returned to sender after 14 days (configurable per university).") },
    ],
    ctaHeading: "Check a parcel",
    ctaBody: "Enter a tracking number, or sign in to see your parcels and pickup QR.",
    track: "Track a parcel",
    signIn: terms("Student sign in"),
  },
  ms: {
    eyebrow: "Cara ia berfungsi",
    title: terms("Sampai ke kampus tidak bermaksud sedia untuk diambil."),
    lead: [terms("Peraturan utama Mail2Go: bungkusan hanya menjadi "), "Sedia", " selepas kakitangan mengesahkan ia telah diterima, didaftarkan, diasingkan dan diletakkan di lokasi pengambilan yang ditetapkan."],
    lifecycleHeading: "Dari ketibaan hingga pengambilan",
    lifecycle: [
      { status: "Diterima", who: "Kakitangan", body: terms("Bungkusan direkodkan dengan nombor penjejakan, kurier, saiz dan penerima. Nombor penjejakan pendua disekat. Pelajar melihat “Sudah tiba · belum sedia”.") },
      { status: "Diproses", who: "Kakitangan", body: terms("Bungkusan diasingkan dan diletakkan di rak yang direkodkan. Pelajar dimaklumkan: “Sila jangan datang dahulu”.") },
      { status: "Sedia", who: "Disahkan kakitangan", body: "Tiga semakan — penerima, rak, ada secara fizikal. Hanya selepas itu QR pengambilan dikeluarkan dan e-mel dijana." },
      { status: "Telah diambil", who: terms("Kakitangan + pelajar"), body: "QR diimbas, rak dipaparkan, ID disemak, penyerahan disahkan. Kod tidak boleh digunakan lagi." },
      { status: "Ditahan", who: "Pengecualian", body: "Penerima salah, rosak, tidak dipadankan atau tiada di rak. Sebarang QR aktif dijeda serta-merta." },
    ],
    rulesHeading: "Peraturan pengambilan",
    rules: [
      { title: terms("Bawa kad pelajar"), body: terms("Setiap penyerahan disemak dengan kad pengenalan pelajar.") },
      { title: "Mengambil untuk rakan", body: terms("Dibenarkan dengan kebenaran bertulis pelajar dan ID pengambil sendiri. Kakitangan merekodkan nama pengambil.") },
      { title: "Peringatan", body: "Bungkusan yang masih menunggu selepas 7 hari akan menerima peringatan." },
      { title: "Bungkusan tidak diambil", body: terms("Dipulangkan kepada pengirim selepas 14 hari (boleh dikonfigurasi oleh universiti).") },
    ],
    ctaHeading: "Semak bungkusan",
    ctaBody: "Masukkan nombor penjejakan, atau log masuk untuk melihat bungkusan dan QR pengambilan anda.",
    track: "Jejak bungkusan",
    signIn: terms("Log masuk pelajar"),
  },
} as const;

const LIFECYCLE_ICONS = [PackageIcon, ClockIcon, ShieldCheckIcon, QrCodeIcon, PauseCircleIcon];
const RULE_ICONS = [IdentificationCardIcon, UsersIcon, BellRingingIcon, ArrowUUpLeftIcon];

export function HowItWorksContent() {
  return <PublicShell>{(bm) => <Content t={COPY[bm ? "ms" : "en"]} />}</PublicShell>;
}

function Content({ t }: { t: (typeof COPY)["en"] | (typeof COPY)["ms"] }) {
  return (
    <>
      <section aria-labelledby="how-title">
        <div className="um-container py-14 sm:py-20">
          <p className="um-eyebrow">{t.eyebrow}</p>
          <h1 id="how-title" className="um-display mt-3 max-w-[760px]">{t.title}</h1>
          <p className="um-lead mt-4 max-w-[600px]">
            {t.lead[0]}<strong className="font-semibold text-[#282330]">{t.lead[1]}</strong>{t.lead[2]}
          </p>
        </div>
      </section>

      <section aria-labelledby="lifecycle-heading" className="border-y border-[#EBE6EC] bg-white">
        <div className="um-container py-10 sm:py-12">
          <h2 id="lifecycle-heading" className="um-h2">{t.lifecycleHeading}</h2>
          <ol className="mt-6">
            {t.lifecycle.map((s, i) => {
              const Icon = LIFECYCLE_ICONS[i];
              return (
                <li key={s.status} className="grid grid-cols-[auto_1fr] gap-x-4 border-t border-[#E8E3E9] py-4 sm:grid-cols-[auto_200px_1fr] sm:gap-x-6">
                  <span className="flex items-center gap-3 text-[#765786]">
                    <span className="text-[11px] font-medium tabular-nums text-meta">0{i + 1}</span>
                    <Icon size={21} aria-hidden="true" />
                  </span>
                  <p className="text-[15px] font-medium text-[#30283A]">
                    {s.status} <span className="block text-[13px] font-normal text-meta sm:mt-0.5">{s.who}</span>
                  </p>
                  <p className="col-start-2 mt-1 text-[14px] leading-[1.65] text-[#4A4350] sm:col-start-3 sm:mt-0">{s.body}</p>
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <section aria-labelledby="rules-heading">
        <div className="um-container py-10 sm:py-12">
          <h2 id="rules-heading" className="um-h2">{t.rulesHeading}</h2>
          <ul className="mt-6 grid gap-x-12 sm:grid-cols-2">
            {t.rules.map((r, i) => {
              const Icon = RULE_ICONS[i];
              return (
                <li key={r.title} className="flex gap-3 border-t border-[#E8E3E9] py-4">
                  <Icon size={20} className="mt-0.5 shrink-0 text-[#765786]" aria-hidden="true" />
                  <div>
                    <h3 className="text-[15px] font-medium text-[#30283A]">{r.title}</h3>
                    <p className="mt-1 text-[14px] leading-[1.65] text-[#4A4350]">{r.body}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section aria-labelledby="cta-heading" className="border-t border-[#EBE6EC] bg-white">
        <div className="um-container flex flex-col gap-4 py-10 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 id="cta-heading" className="um-h2">{t.ctaHeading}</h2>
            <p className="mt-1 text-[14px] text-meta">{t.ctaBody}</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href="/" className="um-btn um-btn-primary">
              {t.track} <ArrowRightIcon size={16} aria-hidden="true" />
            </Link>
            <Link href="/student/login" className="um-btn um-btn-secondary">{t.signIn}</Link>
          </div>
        </div>
      </section>
    </>
  );
}
