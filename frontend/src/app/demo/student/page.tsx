
"use client";
import { BrandMark } from "@/components/ui/brand-mark";
import { defaultLocale } from "@/lib/locale";
import { organization, terms } from "@/lib/organization";
import { closeQuickTour, ReplayTourButton } from "@/components/onboarding/quick-tour";
import { ClaimPanel, DeliveryDetailsPanel } from "@/components/student/delivery-panel";
import { deliveryDetails, type DeliveryDetails } from "@/lib/services/delivery-client";

import {
  Suspense,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import {
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";

import { QRCodeSVG } from "qrcode.react";
import { studentDeadline } from "@/lib/domain/unclaimed";

import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  CheckIcon,
  CopyIcon,
  CaretDownIcon,
  ClockIcon,
  MagnifyingGlassIcon,
  PackageIcon,
  QrCodeIcon,
  ShareNetworkIcon,
  SignOutIcon,
  XIcon,
} from "@phosphor-icons/react";

import {
  useCurrentStudent,
  useCurrentStudentId,
  useData,
  useStudentParcels,
  useViewer,
} from "@/lib/demo/hooks";

import { useDemoStore } from "@/lib/demo/store";
import {
  effectiveProxyStatus,
  isCredentialExpired,
  qrPayload,
} from "@/lib/domain/engine";
import { normaliseTracking } from "@/lib/domain/format";
import { lookupStudentTracking, type RecoveryResult } from "@/lib/services/delivery-client";
import { when } from "@/lib/time";
import { toast } from "@/components/demo/toast";
import { logout } from "@/lib/services/api-client";
import { services } from "@/lib/services";

import type { Parcel, PickupCredential, ProxyRequest } from "@/lib/types";

type Locale = "en" | "ms";
type Credential = ReturnType<typeof useData>["credentials"][number];
type SearchMessage = "missing" | "invalid" | null;

// ----------------------------------------
// TRANSLATIONS
// ----------------------------------------

const text = {
  en: {
    heading: "Your parcels",
    active: "active",
    readyCount: "ready",

    ready: "Ready for pickup",
    processing: "Being prepared",
    hold: "Under review",
    collected: "Collected",

    readyHelp:
      terms("Bring your student ID and show your pickup QR at the counter."),
    processingHelp:
      "We'll email you when it's ready. No need to visit yet.",
    holdHelp:
      "The parcel centre is checking this delivery.",
    collectedHelp:
      "This parcel has already been collected.",
    returned: "Returned to sender",
    returnedHelp:
      "This parcel wasn't collected within the holding period and was returned to the sender. Contact the parcel centre if you have questions.",
    collectBy: "Collect by",
    collectByHelp: "open days left",
    noPhone:
      terms("Can't show this QR? Read the pickup code above to staff. No phone with you? Bring your student ID card and ask at the counter — this may need a supervisor."),

    showQr: "Show pickup QR",
    updated: "Updated",
    arrived: "Arrived",
    readySince: "Ready since",
    copyTracking: "Copy tracking number",
    activeHeading: "Active",
    historyHeading: "History",
    collectAt: "Collect at",
    centreHours: "Hours",
    exampleData: "Example data",
    qrPrivate: "This QR is only for you. Don't send it to anyone — if someone else is collecting, add them as an authorised collector below.",

    more: "Show all parcels",
    less: "Show fewer",

    noParcels: "No parcels yet",
    noParcelsHelp:
      "Your parcels will appear here when staff register them.",

    searchTitle: "Find a parcel",
    searchPlaceholder: "e.g. MY123456789",
    searchButton: "Find",
    searchInvalid: "Enter a tracking number.",
    searchMissing: "No matching parcel in your account.",
    searchHint:
      "Check the number or ask the parcel centre.",

    updates: "Updates",
    unread: "new",
    markRead: "Mark all as read",
    markReadError: "Couldn't update notifications. Try again.",
    email: "Email sent",

    profile: "Account",
    studentId: terms("Student ID"),
    deliveryReference: terms("Mail2Go reference"),
    copy: "Copy",
    copied: "Copied",
    share: "Share",
    shared: "Shared",
    shareQr: "Share QR",
    enlargeQr: "Open large QR",
    language: "Language",
    signOut: "Sign out",
    signOutError: "Couldn't sign out. Please try again.",

    demoExit: terms("Exited student demo"),
    demoExitBody: "No real account was involved.",

    qrTitle: "Pickup QR",
    qrInstruction:
      terms("Show this code and your student ID at the counter."),
    qrCode: "Pickup code",
    expires: "Valid until",
    expired: "This QR has expired",
    expiredHelp:
      "Get a new code before collecting your parcel.",

    renew: "Get new QR",
    renewing: "Refreshing…",

    qrUnavailable: "Pickup QR unavailable",
    qrUnavailableHelp:
      "No active pickup code is available for this parcel.",

    locationHelp:
      "Check your pickup email for the exact counter.",

    close: "Close",
    loading: "Loading parcels…",
  },

  ms: {
    heading: "Bungkusan anda",
    active: "aktif",
    readyCount: "sedia",

    ready: "Sedia diambil",
    processing: "Sedang disediakan",
    hold: "Dalam semakan",
    collected: "Telah diambil",

    readyHelp:
      terms("Bawa kad pelajar dan tunjukkan QR pengambilan di kaunter."),
    processingHelp:
      "Kami akan e-mel anda apabila sedia. Belum perlu datang.",
    holdHelp:
      "Pusat bungkusan sedang menyemak penghantaran ini.",
    collectedHelp:
      "Bungkusan ini telah diambil.",
    returned: "Dikembalikan kepada pengirim",
    returnedHelp:
      "Bungkusan ini tidak diambil dalam tempoh simpanan dan telah dikembalikan kepada pengirim. Hubungi pusat bungkusan jika ada pertanyaan.",
    collectBy: "Ambil sebelum",
    collectByHelp: "hari operasi lagi",
    noPhone:
      terms("Tidak dapat menunjukkan QR ini? Bacakan kod pengambilan di atas kepada kakitangan. Tiada telefon? Bawa kad pelajar dan tanya di kaunter — ini mungkin memerlukan penyelia."),

    showQr: "Tunjuk QR pengambilan",
    updated: "Dikemas kini",
    arrived: "Tiba",
    readySince: "Sedia sejak",
    copyTracking: "Salin nombor penjejakan",
    activeHeading: "Aktif",
    historyHeading: "Sejarah",
    collectAt: "Ambil di",
    centreHours: "Waktu",
    exampleData: "Data contoh",
    qrPrivate: "QR ini untuk anda sahaja. Jangan hantar kepada sesiapa — jika orang lain akan mengambil, tambah mereka sebagai pengambil yang dibenarkan di bawah.",

    more: "Lihat semua bungkusan",
    less: "Lihat lebih sedikit",

    noParcels: "Belum ada bungkusan",
    noParcelsHelp:
      "Bungkusan dipaparkan selepas petugas mendaftarkannya.",

    searchTitle: "Cari bungkusan",
    searchPlaceholder: "cth. MY123456789",
    searchButton: "Cari",
    searchInvalid: "Masukkan nombor penjejakan.",
    searchMissing:
      "Tiada bungkusan sepadan dalam akaun anda.",
    searchHint:
      "Semak nombor atau hubungi pusat bungkusan.",

    updates: "Kemas kini",
    unread: "baharu",
    markRead: "Tandakan semua sebagai dibaca",
    markReadError: "Kemas kini gagal. Cuba lagi.",
    email: "E-mel dihantar",

    profile: "Akaun",
    studentId: terms("No. pelajar"),
    deliveryReference: terms("Rujukan Mail2Go"),
    copy: "Salin",
    copied: "Disalin",
    share: "Kongsi",
    shared: "Dikongsi",
    shareQr: "Kongsi QR",
    enlargeQr: "Buka QR besar",
    language: "Bahasa",
    signOut: "Log keluar",
    signOutError: "Gagal log keluar. Sila cuba lagi.",

    demoExit: terms("Keluar daripada demo pelajar"),
    demoExitBody: "Tiada akaun sebenar digunakan.",

    qrTitle: "QR pengambilan",
    qrInstruction:
      terms("Tunjukkan kod ini bersama kad pelajar di kaunter."),
    qrCode: "Kod pengambilan",
    expires: "Sah sehingga",
    expired: "Kod QR telah tamat tempoh",
    expiredHelp:
      "Dapatkan kod baharu sebelum mengambil bungkusan.",

    renew: "Dapatkan QR baharu",
    renewing: "Memuat semula…",

    qrUnavailable: "QR tidak tersedia",
    qrUnavailableHelp:
      "Tiada kod pengambilan aktif untuk bungkusan ini.",

    locationHelp:
      "Semak e-mel pengambilan untuk lokasi kaunter yang tepat.",

    close: "Tutup",
    loading: "Memuatkan bungkusan…",
  },
} as const;

const PROXY_STATUS: Record<ProxyRequest["status"], { en: string; ms: string; tone: string }> = {
  pending: { en: "Waiting for staff approval", ms: "Menunggu kelulusan kakitangan", tone: "text-warning bg-warning-bg" },
  approved: { en: "Approved", ms: "Diluluskan", tone: "text-success bg-success-bg" },
  rejected: { en: "Not approved", ms: "Tidak diluluskan", tone: "text-danger bg-danger-bg" },
  expired: { en: "Expired", ms: "Tamat tempoh", tone: "text-meta bg-bg" },
  cancelled: { en: "Cancelled", ms: "Dibatalkan", tone: "text-meta bg-bg" },
  used: { en: "Collected", ms: "Telah diambil", tone: "text-meta bg-bg" },
};

/**
 * "Let someone else collect": request form plus the live status of every request
 * (from the auto-refreshing snapshot, so staff decisions appear without reloading).
 */
function ProxyRequestPanel({ parcels, locale }: { parcels: Parcel[]; locale: Locale }) {
  const data = useData();
  const studentId = useCurrentStudentId();
  const ms = locale === "ms";
  const requests = data.proxyRequests.filter((r) => r.studentId === studentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const now = new Date();
  const hasActive = (parcelId: string) => requests.some((r) => r.parcelId === parcelId && ["pending", "approved"].includes(effectiveProxyStatus(r, now)));
  const eligible = parcels.filter((p) => p.status === "ready" && !hasActive(p.id));
  const [parcelId, setParcelId] = useState("");
  const selected = eligible.find((p) => p.id === parcelId)?.id ?? eligible[0]?.id ?? "";
  const [name, setName] = useState("");
  const [identityDetails, setIdentityDetails] = useState("");
  const [expiry, setExpiry] = useState(() => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  if (!eligible.length && !requests.length) return null;
  const tracking = (id: string) => data.parcels.find((p) => p.id === id)?.trackingNumber ?? "—";
  const fmt = (iso: string) => new Date(iso).toLocaleString(ms ? "ms-MY" : "en-MY", { dateStyle: "medium", timeStyle: "short" });

  async function submit() {
    setBusy(true);
    const result = await services.proxy.request({ parcelId: selected, proxyName: name, identityDetails, expiresAt: new Date(expiry).toISOString() });
    setBusy(false);
    if (result.ok) {
      setName("");
      setIdentityDetails("");
    }
    setMessage(result.ok ? { ok: true, text: ms ? "Permintaan dihantar untuk kelulusan kakitangan." : "Request sent for staff approval." } : { ok: false, text: result.error.message });
  }

  async function cancel(id: string) {
    setBusy(true);
    const result = await services.proxy.cancel(id);
    setBusy(false);
    setConfirmCancel(null);
    setMessage(result.ok ? { ok: true, text: ms ? "Kebenaran dibatalkan." : "Permission cancelled." } : { ok: false, text: result.error.message });
  }

  const field = "mt-1 h-11 w-full rounded-md border border-line bg-surface px-3 text-sm focus-visible:outline-2 focus-visible:outline-brand-2";
  return <section className="mt-8 border-t border-line pt-6" aria-labelledby="proxy-heading">
    <button type="button" onClick={() => setFormOpen((open) => !open)} aria-expanded={formOpen} aria-controls="proxy-request-form" className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl px-1 text-left hover:bg-bg focus-visible:outline-2 focus-visible:outline-brand-2">
      <span>
        <span id="proxy-heading" className="block text-[16px] font-semibold">{ms ? "Benarkan orang lain mengambil" : "Let someone else collect"}</span>
        <span className="mt-0.5 block text-sm text-meta">{ms ? "Minta kelulusan kakitangan" : "Request staff approval"}</span>
      </span>
      <CaretDownIcon size={19} className={`shrink-0 text-meta transition-transform ${formOpen ? "rotate-180" : ""}`} aria-hidden="true" />
    </button>

    {requests.length > 0 && <ul className="mt-4 divide-y divide-line border-y border-line" aria-label={ms ? "Permintaan anda" : "Your requests"}>
      {requests.map((r) => {
        const status = effectiveProxyStatus(r, now);
        const label = PROXY_STATUS[status];
        return <li key={r.id} className="py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[14px] font-medium [overflow-wrap:anywhere]">{r.proxyName} <span className="font-normal text-meta">· <span className="font-mono">{tracking(r.parcelId)}</span></span></p>
              <p className="text-[12px] text-meta">{status === "used" && r.usedAt ? `${ms ? "Diambil" : "Collected"} ${fmt(r.usedAt)}` : `${ms ? "Sah sehingga" : "Valid until"} ${fmt(r.expiresAt)}`}</p>
            </div>
            <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${label.tone}`}>{ms ? label.ms : label.en}</span>
          </div>
          {status === "approved" && r.authorizationCode && <div className="mt-2 rounded-md bg-bg px-3 py-2">
            <p className="text-[12px] text-meta">{ms ? "Kod kelulusan — kongsi hanya dengan" : "Approval code — share only with"} {r.proxyName}</p>
            <p className="font-mono text-[18px] font-semibold tracking-[0.06em] text-ink">{r.authorizationCode}</p>
          </div>}
          {status === "rejected" && r.rejectionReason && <p className="mt-2 text-[13px] text-[#8A2E3B]">{ms ? "Sebab" : "Reason"}: {r.rejectionReason}</p>}
          {(status === "pending" || status === "approved") && (confirmCancel === r.id
            ? <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]" role="group" aria-label={ms ? "Sahkan pembatalan" : "Confirm cancellation"}>
                <span>{ms ? "Batalkan kebenaran ini?" : "Cancel this permission?"}</span>
                <button type="button" disabled={busy} onClick={() => cancel(r.id)} className="min-h-11 rounded-md bg-[#8A2E3B] px-3 font-medium text-white disabled:opacity-50">{ms ? "Ya, batalkan" : "Yes, cancel"}</button>
                <button type="button" onClick={() => setConfirmCancel(null)} className="min-h-11 rounded-md border border-line px-3">{ms ? "Kekalkan" : "Keep"}</button>
              </div>
            : <button type="button" onClick={() => setConfirmCancel(r.id)} className="mt-1 min-h-11 text-[13px] font-medium text-[#8A2E3B] underline-offset-2 hover:underline">{ms ? "Batalkan kebenaran" : "Cancel permission"}</button>)}
        </li>;
      })}
    </ul>}

    {eligible.length > 0 && formOpen && <form id="proxy-request-form" className="mt-4" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void submit(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[13px] font-medium">{ms ? "Pilih bungkusan" : "Select your parcel"}<select value={selected} onChange={(e) => setParcelId(e.target.value)} className={field}>{eligible.map((p) => <option key={p.id} value={p.id}>{p.trackingNumber}</option>)}</select></label>
        <label className="text-[13px] font-medium">{ms ? "Nama orang yang mengambil" : "Name of person collecting"}<input value={name} onChange={(e) => setName(e.target.value)} className={field} autoComplete="off" required /></label>
        <label className="text-[13px] font-medium">{ms ? "Butiran identiti (pilihan)" : "Collector identity details (optional)"}<input value={identityDetails} onChange={(e) => setIdentityDetails(e.target.value)} className={field} autoComplete="off" /></label>
        <label className="text-[13px] font-medium">{ms ? "Kebenaran sah sehingga" : "Permission valid until"}<input type="datetime-local" value={expiry} onChange={(e) => setExpiry(e.target.value)} className={field} /></label>
      </div>
      <button type="submit" disabled={!name.trim() || busy} className={`${primary} mt-4`}>{busy ? (ms ? "Menghantar…" : "Sending…") : ms ? "Minta kelulusan" : "Request approval"}</button>
    </form>}
    {message && <p role="status" className={`mt-2 text-sm ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</p>}
  </section>;
}

// ----------------------------------------
// SHARED STYLE
// ----------------------------------------

const primary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-md " +
  "bg-brand-2 px-4 text-sm font-medium text-white " +
  "transition-colors duration-150 hover:bg-brand " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 " +
  "focus-visible:outline-brand-2 " +
  "disabled:cursor-wait disabled:opacity-60";

function parcelStatus(parcel: Parcel, locale: Locale) {
  const t = text[locale];

  if (parcel.status === "ready") {
    return {
      label: t.ready,
      help: t.readyHelp,
      color: "text-success",
      dot: "bg-success",
    };
  }

  if (parcel.status === "collected") {
    return {
      label: t.collected,
      help: t.collectedHelp,
      color: "text-muted",
      dot: "bg-[#9C96A1]",
    };
  }

  if (parcel.status === "returned") {
    return {
      label: t.returned,
      help: t.returnedHelp,
      color: "text-muted",
      dot: "bg-[#9C96A1]",
    };
  }

  if (parcel.status === "on_hold") {
    return {
      label: t.hold,
      help: t.holdHelp,
      color: "text-warning",
      dot: "bg-[#BE913E]",
    };
  }

  return {
    label: t.processing,
    help: t.processingHelp,
    color: "text-[#67537A]",
    dot: "bg-[#806796]",
  };
}

/** Collect-by date from the centre's policy (local calendar, closures excluded). */
function CollectBy({ parcel, locale, centred }: { parcel: Parcel; locale: Locale; centred?: boolean }) {
  const data = useData();
  const t = text[locale];
  const d = studentDeadline(data, parcel);
  if (!d) return null;
  const date = new Date(d.deadline).toLocaleDateString(locale === "ms" ? "ms-MY" : "en-MY", { timeZone: organization().timeZone, weekday: "short", day: "numeric", month: "short" });
  return (
    <p className={`mt-2 text-sm leading-6 text-ink ${centred ? "text-center" : ""}`} data-testid="collect-by">
      <span className="font-medium">{t.collectBy}: {date}</span> <span className="text-meta">({d.openDaysLeft} {t.collectByHelp})</span>
    </p>
  );
}

// ----------------------------------------
// PARCEL LIST ITEM
// ----------------------------------------

function ParcelItem({
  parcel,
  locale,
  expanded,
  focused,
  onToggle,
  onPickup,
}: {
  parcel: Parcel;
  locale: Locale;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
  onPickup: () => void;
}) {
  const t = text[locale];
  const status = parcelStatus(parcel, locale);

  return (
    <li
      id={`parcel-${parcel.id}`}
      className={`
        scroll-mt-28
        border-b border-line
        last:border-b-0
        ${focused ? "bg-bg" : ""}
      `}
    >
      <div className="flex min-h-[80px] items-center gap-3 py-4 sm:gap-5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={`details-${parcel.id}`}
          onClick={onToggle}
          className="
            group grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3
            text-left outline-offset-[-2px]
            focus-visible:outline-2
            focus-visible:outline-brand-2
            sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:gap-x-5
          "
        >
          <span
            className={`
              row-span-2 size-2 shrink-0 rounded-full sm:row-span-1
              ${status.dot}
            `}
            aria-hidden="true"
          />

          <span className="min-w-0">
            <span
              className="
                block [overflow-wrap:anywhere]
                text-[15px] font-medium
                tracking-[-0.01em]
                text-ink
                sm:text-[16px]
              "
            >
              {parcel.trackingNumber}
            </span>

            <span className="mt-1 block text-sm leading-6 text-meta">
              {parcel.courier}
            </span>
          </span>

          {/* One status label: under the tracking number on phones, beside it on wider screens. */}
          <span className={`col-start-2 row-start-2 text-sm font-medium leading-5 sm:col-start-3 sm:row-start-1 sm:text-right ${status.color}`}>
            {status.label}
          </span>

          <CaretDownIcon
            size={16}
            className={`
              col-start-3 row-span-2 row-start-1 shrink-0 text-meta
              transition-transform duration-200
              motion-reduce:transition-none
              sm:col-start-4 sm:row-span-1
              ${expanded ? "rotate-180" : ""}
            `}
            aria-hidden="true"
          />
        </button>

        {parcel.status === "ready" && (
          <button
            type="button"
            onClick={onPickup}
            aria-label={t.showQr}
            className={`${primary} shrink-0 px-3 text-sm sm:px-4`}
          >
            <QrCodeIcon size={17} aria-hidden="true" />
            <span className="hidden sm:inline">{t.showQr}</span>
            <span className="sm:hidden">QR</span>
          </button>
        )}
      </div>

      {expanded && (
        <div
          id={`details-${parcel.id}`}
          className="pb-6 pl-5 pr-2 sm:pl-7"
        >
          <p
            className="
              max-w-[540px]
              text-sm leading-6
              text-muted
              sm:text-[14px]
            "
          >
            {status.help}
          </p>

          <CollectBy parcel={parcel} locale={locale} />

          <p className="mt-2 text-sm leading-6 text-meta">
            {t.arrived} · {when(parcel.receivedAt)}
            {parcel.readyAt && parcel.status === "ready" && <> <span aria-hidden="true">·</span> {t.readySince} {when(parcel.readyAt)}</>}
            {parcel.status !== "ready" && parcel.updatedAt && parcel.updatedAt !== parcel.receivedAt && <> <span aria-hidden="true">·</span> {t.updated} {when(parcel.updatedAt)}</>}
          </p>
          <div className="mt-2">
            <CopyValueButton value={parcel.trackingNumber} label={t.copyTracking} done={t.copied} />
          </div>
        </div>
      )}
    </li>
  );
}

// ----------------------------------------
// UPDATES
// ----------------------------------------

// ----------------------------------------
// PICKUP QR MODAL
// ----------------------------------------

async function copyToClipboard(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "true");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    return copied;
  }
}

function CopyValueButton({ value, label, done }: { value: string; label: string; done: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyToClipboard(value)) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        }
      }}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-bg px-3.5 text-[13px] font-semibold text-brand-2 shadow-[0_1px_2px_rgba(6,69,143,0.08)] transition-colors hover:border-line hover:bg-bg focus-visible:outline-2 focus-visible:outline-brand-2 active:scale-[0.98]"
      aria-label={`${label}: ${value}`}
    >
      {copied ? <CheckIcon size={15} weight="bold" aria-hidden="true" /> : <CopyIcon size={15} aria-hidden="true" />}
      <span aria-live="polite">{copied ? done : label}</span>
    </button>
  );
}

function ShareValueButton({ value, label, done }: { value: string; label: string; done: string }) {
  const [shared, setShared] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (!navigator.share) return;
        try {
          await navigator.share({ title: terms("Mail2Go reference"), text: value });
          setShared(true);
          window.setTimeout(() => setShared(false), 1800);
        } catch { /* cancelled by the user */ }
      }}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] font-semibold text-muted transition-colors hover:bg-bg focus-visible:outline-2 focus-visible:outline-brand-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
      disabled={typeof navigator !== "undefined" && !navigator.share}
      aria-label={`${label}: ${value}`}
    >
      <ShareNetworkIcon size={15} aria-hidden="true" />
      <span aria-live="polite">{shared ? done : label}</span>
    </button>
  );
}

function PickupModal({
  parcel,
  credential,
  locale,
  expired,
  busy,
  onClose,
  onRefresh,
}: {
  parcel: Parcel;
  credential: Credential;
  locale: Locale;
  expired: boolean;
  busy: boolean;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const t = text[locale];
  const [largeQr, setLargeQr] = useState(false);
  const centre = useData().centres.find((c) => c.id === parcel.collectionCentreId);
  // Signed-out demo: centre names and hours are illustrative, never real information.
  const demo = !useViewer();

  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const closeLatest = useRef(onClose);

  useEffect(() => {
    closeLatest.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const before =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const oldOverflow = document.body.style.overflow;

    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeLatest.current();
        return;
      }

      if (event.key !== "Tab" || !dialogRef.current) return;

      const controls = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
      );

      if (!controls.length) return;

      const first = controls[0];
      const last = controls[controls.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === last
      ) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = oldOverflow;
      before?.focus();
    };
  }, []);

  return (
    <div
      className="
        fixed inset-0 z-50
        flex items-end justify-center
        bg-[#17141D]/65
        sm:items-center sm:p-5
      "
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pickup-heading"
        className="
          max-h-[95dvh] w-full max-w-[430px]
          overflow-y-auto
          rounded-t-2xl bg-surface
          px-5 pb-[max(24px,env(safe-area-inset-bottom))]
          pt-5 shadow-2xl
          sm:rounded-2xl sm:p-7
        "
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="pickup-heading"
              className="
                text-[22px] font-medium
                tracking-[-0.03em]
                text-ink
              "
            >
              {t.qrTitle}
            </h2>

            <p className="mt-1 break-all text-[12px] text-meta">
              {parcel.trackingNumber}
            </p>
          </div>

          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="
              grid size-11 shrink-0
              place-items-center rounded-md
              text-muted
              hover:bg-bg
              focus-visible:outline-2
              focus-visible:outline-brand-2
            "
          >
            <XIcon size={20} aria-hidden="true" />
          </button>
        </div>

        {expired ? (
          <div className="py-11 text-center" role="status">
            <ClockIcon
              size={27}
              className="mx-auto text-warning"
              aria-hidden="true"
            />

            <p className="mt-3 text-[17px] font-medium text-ink">
              {t.expired}
            </p>

            <p className="mt-2 text-[13px] leading-6 text-meta">
              {t.expiredHelp}
            </p>

            <button
              type="button"
              disabled={busy}
              onClick={onRefresh}
              className={`${primary} mt-5 w-full`}
            >
              <ArrowClockwiseIcon
                size={17}
                className={
                  busy
                    ? "animate-spin motion-reduce:animate-none"
                    : ""
                }
                aria-hidden="true"
              />

              {busy ? t.renewing : t.renew}
            </button>
          </div>
        ) : (
          <div className="py-5 text-center">
            <button type="button" onClick={() => setLargeQr(true)} aria-label={t.enlargeQr} className="mx-auto block w-fit border border-line bg-surface p-3 transition-transform hover:scale-[1.02] focus-visible:outline-2 focus-visible:outline-brand-2 active:scale-[0.98]">
              <QRCodeSVG
                data-mail2go-pickup-qr="true"
                value={qrPayload(credential.code)}
                level="M"
                size={218}
                fgColor="#231F29"
                className="h-auto w-[min(218px,65vw)]"
                title={`${t.qrTitle}: ${parcel.trackingNumber}`}
              />
            </button>

            <p className="mt-5 text-sm leading-6 text-meta">
              {t.qrCode}
            </p>

            <p
              className="
                mt-1 break-all font-mono
                text-[20px] font-medium
                tracking-[0.06em]
                text-ink
              "
            >
              {credential.code}
            </p>

            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <CopyValueButton value={credential.code} label={t.copy} done={t.copied} />
              <ShareValueButton value={qrPayload(credential.code)} label={t.shareQr} done={t.shared} />
            </div>


            {credential.expiresAt && (
              <p className="mt-2 text-sm leading-6 text-meta">
                {t.expires}:{" "}
                {new Date(credential.expiresAt).toLocaleString(
                  locale === "ms" ? "ms-MY" : "en-MY",
                  {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }
                )}
              </p>
            )}

            <p className="mt-4 text-sm leading-6 text-ink">
              {locale === "ms" ? terms("Tunjukkan QR dan kad pelajar di kaunter.") : terms("Show your QR and student ID at the counter.")}
            </p>

            <CollectBy parcel={parcel} locale={locale} centred />

            {centre && (
              <p className="mt-2 text-[13px] leading-5 text-meta">
                {demo && <span className="mr-1.5 inline-flex rounded-full border border-accent/50 bg-accent/15 px-2 py-0.5 align-middle text-[12px] font-semibold text-warning">{t.exampleData}</span>}
                {t.collectAt} {centre.name}{centre.hours ? ` · ${t.centreHours}: ${centre.hours}` : ""}
              </p>
            )}

            <p className="mt-3 text-[13px] leading-5 text-meta">{t.noPhone}</p>
            <p className="mx-auto mt-4 max-w-[340px] rounded-lg bg-bg px-3 py-2 text-[12px] leading-5 text-muted">{t.qrPrivate}</p>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="
            mt-2 min-h-11 w-full
            rounded-md border border-line
            text-[13px] font-medium
            text-muted
            hover:bg-bg
            focus-visible:outline-2
            focus-visible:outline-brand-2
          "
        >
          {t.close}
        </button>
      </section>
      {largeQr && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#17141D]/90 p-5" role="dialog" aria-modal="true" aria-label={t.qrTitle} onClick={() => setLargeQr(false)}>
          <button type="button" className="relative rounded-2xl bg-surface p-5 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <QRCodeSVG value={qrPayload(credential.code)} level="M" size={Math.min(360, typeof window === "undefined" ? 360 : window.innerWidth - 56)} fgColor="#231F29" title={t.qrTitle} />
            <span className="sr-only">{t.qrTitle}</span>
          </button>
          <button type="button" onClick={() => setLargeQr(false)} aria-label={t.close} className="absolute right-4 top-4 grid size-11 place-items-center rounded-full bg-surface/15 text-2xl text-white">×</button>
        </div>
      )}
    </div>
  );
}

// ----------------------------------------
// MAIN STUDENT VIEW
// ----------------------------------------

// Phones get a bottom sheet portalled to <body>; wider screens keep the anchored dropdown.
const NARROW = "(max-width: 639px)";
const matchesNarrow = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(NARROW).matches;
const subscribeNarrow = (cb: () => void) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia(NARROW);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};
const useNarrow = () => useSyncExternalStore(subscribeNarrow, matchesNarrow, () => false);

function StudentView() {
  const student = useCurrentStudent();
  const studentId = useCurrentStudentId();
  const viewer = useViewer();

  const parcels = useStudentParcels();
  const data = useData();

  const reset = useDemoStore((state) => state.setRole);

  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();

  const home = pathname.startsWith("/student")
    ? "/student"
    : "/demo/student";

  const demo = home === "/demo/student";

  const [locale, setLocale] = useState<Locale>(defaultLocale);
  const [profileOpen, setProfileOpen] = useState(false);
  const [delivery, setDelivery] = useState<DeliveryDetails | null>(null);
  const [page, setPage] = useState(1);

  // undefined = initial state, with the first ready parcel open.
  // null = explicitly collapsed.
  const [expandedId, setExpandedId] = useState<
    string | null | undefined
  >(() => params.get("parcel") ?? undefined);

  const [tracking, setTracking] = useState("");
  const [searchMessage, setSearchMessage] =
    useState<SearchMessage>(null);
  const [searchedId, setSearchedId] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryResult | null>(null);
  const [claimOpen, setClaimOpen] = useState(false);

  const [qrParcelId, setQrParcelId] = useState<string | null>(null);
  const [liveCredential, setLiveCredential] = useState<PickupCredential | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const profileRef = useRef<HTMLDivElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement>(null);
  const profileCloseRef = useRef<HTMLButtonElement>(null);
  const profileScrollY = useRef(0);
  const profileSheetRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const [profileClosing, setProfileClosing] = useState(false);

  useEffect(() => {
    if (!viewer) return;
    let active = true;
    void deliveryDetails().then((result) => {
      if (active && result.ok) setDelivery(result.value);
    });
    return () => { active = false; };
  }, [viewer]);
  // Phone sheet slides out (~200ms) before unmounting; instant with reduced motion or on desktop.
  const closeProfile = useCallback(() => {
    const animate = narrow && typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const finish = () => {
      setProfileClosing(false);
      setProfileOpen(false);
      profileButtonRef.current?.focus();
    };
    if (!animate) return finish();
    setProfileClosing(true);
    window.setTimeout(finish, 200);
  }, [narrow]);

  const t = text[locale];
  // Where this person's parcels wait: their own site, or the first one they can see.
  const homeCampus = data.campuses.find((c) => c.id === student?.campusId) ?? data.campuses[0];
  const homeCentre = data.centres.find((c) => c.campusId === homeCampus?.id) ?? data.centres[0];
  const campusName = homeCampus?.name ?? organization().name;

  // ----------------------------------------
  // TRACKING DEEP LINKS
  // ----------------------------------------

  const trackingParam = normaliseTracking(
    params.get("tracking") ?? ""
  );

  // A shared link opens on its parcel; `claim=1` (from the public tracking page) opens the ownership check.
  useEffect(() => {
    if (!trackingParam) return;
    const syncDeepLink = window.setTimeout(() => {
      setTracking(trackingParam);
      if (params.get("claim") === "1") setClaimOpen(true);
    }, 0);
    return () => window.clearTimeout(syncDeepLink);
  }, [trackingParam, params]);

  const linkedParcel = trackingParam
    ? parcels.find(
        (parcel) =>
          normaliseTracking(parcel.trackingNumber) === trackingParam
      )
    : parcels.find(
        (parcel) => parcel.id === params.get("parcel")
      );

  const focusedId = searchedId ?? linkedParcel?.id ?? null;

  // ----------------------------------------
  // PARCEL ORDER
  // Ready first, then active, then history.
  // ----------------------------------------

  const sorted = useMemo(() => {
    const priority = (parcel: Parcel) =>
      parcel.status === "ready"
        ? 0
        : parcel.status === "on_hold"
          ? 1
          : parcel.status === "collected"
            ? 3
            : 2;

    return [...parcels].sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (Date.parse(b.updatedAt ?? "") || 0) -
          (Date.parse(a.updatedAt ?? "") || 0)
    );
  }, [parcels]);

  const activeCount = sorted.filter(
    (parcel) => parcel.status !== "collected"
  ).length;

  const readyCount = sorted.filter(
    (parcel) => parcel.status === "ready"
  ).length;

  const pageSize = 5;
  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const visible = sorted.slice((page - 1) * pageSize, page * pageSize);

  const featuredId =
    sorted.find((parcel) => parcel.status === "ready")?.id ??
    sorted.find((parcel) => parcel.status !== "collected")?.id ??
    sorted[0]?.id;

  const nextReadyParcel = sorted.find((parcel) => parcel.status === "ready");
  const nextActiveParcel = sorted.find((parcel) => parcel.status !== "collected");

  // ----------------------------------------
  // LANGUAGE PREFERENCE
  // ----------------------------------------

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("unimail-locale");

      if (saved === "ms" || saved === "en") {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setLocale(saved);
      }
    } catch {
      // Storage may be unavailable in restricted browser contexts.
    }
  }, []);

  useEffect(() => {
    const applySaved = () => {
      try {
        const saved = window.localStorage.getItem("unimail-locale");
        if (saved === "ms" || saved === "en") setLocale(saved);
      } catch {
        /* storage unavailable */
      }
    };
    const onStorage = (event: StorageEvent) => { if (event.key === "unimail-locale") applySaved(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("mail2go-language-change", applySaved);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("mail2go-language-change", applySaved);
    };
  }, []);

  // ----------------------------------------
  // QR EXPIRY
  // ----------------------------------------

  useEffect(() => {
    const id = window.setInterval(
      () => setNow(Date.now()),
      15000
    );

    return () => window.clearInterval(id);
  }, []);

  // ----------------------------------------
  // SMOOTH SCROLL TO MATCHING PARCEL
  // ----------------------------------------

  useEffect(() => {
    if (!focusedId) return;

    const index = sorted.findIndex((parcel) => parcel.id === focusedId);

    const frame = window.requestAnimationFrame(() => {
      if (index >= 0) setPage(Math.floor(index / pageSize) + 1);
      document
        .getElementById(`parcel-${focusedId}`)
        ?.scrollIntoView?.({
          behavior: "smooth",
          block: "center",
        });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [focusedId, sorted]);

  useEffect(() => {
    if (params.get("section") === "updates") {
      document.getElementById("updates")?.scrollIntoView({
        behavior: "smooth",
      });
    }
  }, [params]);

  // ----------------------------------------
  // PROFILE MENU
  // ----------------------------------------

  useEffect(() => {
    if (!profileOpen) return;
    closeQuickTour();
    profileCloseRef.current?.focus();

    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (profileRef.current?.contains(target) || profileSheetRef.current?.contains(target)) return;
      closeProfile();
    };

    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeProfile();
    };

    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);

    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [closeProfile, profileOpen]);

  useEffect(() => {
    if (!profileOpen || !narrow) return;
    profileScrollY.current = window.scrollY;
    const previous = {
      overflow: document.body.style.overflow,
      position: document.body.style.position,
      top: document.body.style.top,
      width: document.body.style.width,
    };
    document.body.style.overflow = "hidden";
    document.body.style.position = "fixed";
    document.body.style.top = `-${profileScrollY.current}px`;
    document.body.style.width = "100%";
    return () => {
      document.body.style.overflow = previous.overflow;
      document.body.style.position = previous.position;
      document.body.style.top = previous.top;
      document.body.style.width = previous.width;
      window.scrollTo({ top: profileScrollY.current, behavior: "instant" });
    };
  }, [profileOpen, narrow]);

  function changeLanguage(next: Locale) {
    setLocale(next);

    try {
      window.localStorage.setItem("unimail-locale", next);
      window.dispatchEvent(new Event("mail2go-language-change"));
    } catch {
      // Language still changes for this session.
    }
  }

  // ----------------------------------------
  // QR OWNERSHIP / ACTIVE CREDENTIAL
  // ----------------------------------------

  const linkedQrId =
    params.get("qr") === "1"
      ? (params.get("parcel") ?? linkedParcel?.id)
      : null;

  const selectedQrId = qrParcelId ?? linkedQrId;

  const activeQr = useMemo(() => {
    if (!selectedQrId) return null;

    const parcel = parcels.find(
      (item) =>
        item.id === selectedQrId &&
        item.studentId === studentId &&
        item.status === "ready"
    );

    const credential = liveCredential?.parcelId === selectedQrId ? liveCredential : data.credentials.find(
      (item) =>
        item.parcelId === selectedQrId &&
        !item.revokedAt &&
        !item.redeemedAt
    );

    return parcel && credential
      ? { parcel, credential }
      : null;
  }, [
    selectedQrId,
    parcels,
    studentId,
    data.credentials,
    liveCredential,
  ]);

  const expired =
    !!activeQr &&
    isCredentialExpired(activeQr.credential, new Date(now));

  async function openQr(parcel: Parcel) {
    if (
      parcel.status !== "ready" ||
      parcel.studentId !== studentId
    ) {
      return;
    }

    const credential = data.credentials.find(
      (item) =>
        item.parcelId === parcel.id &&
        !item.revokedAt &&
        !item.redeemedAt
    );

    if (!credential) {
      const refreshed = await services.pickup.refresh(parcel.id);
      if (!refreshed.ok) { toast({ tone: "error", title: t.qrUnavailable, body: t.qrUnavailableHelp }); return; }
      setLiveCredential(refreshed.value.credential);
    }

    setQrParcelId(parcel.id);
  }

  function closeQr() {
    setQrParcelId(null);

    if (params.has("qr")) {
      const next = new URLSearchParams(params.toString());

      next.delete("qr");

      router.replace(
        next.toString()
          ? `${home}?${next.toString()}`
          : home,
        { scroll: false }
      );
    }
  }

  async function refreshQr(parcelId: string) {
    if (refreshing) return;

    setRefreshing(true);

    try {
      const result = await services.pickup.refresh(parcelId);

      if (!result.ok) {
        toast({
          tone: "error",
          title: t.qrUnavailable,
          body: result.error.message,
        });
      }

      setNow(Date.now());
    } catch {
      toast({
        tone: "error",
        title: t.qrUnavailable,
        body: t.qrUnavailableHelp,
      });
    } finally {
      setRefreshing(false);
    }
  }

  // ----------------------------------------
  // FIND PARCEL
  // ----------------------------------------

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    // Read the submitted control as the source of truth. This avoids using a
    // stale controlled-state value when the user submits immediately after
    // typing or when the browser restores the field value.
    const submittedValue = new FormData(event.currentTarget).get("tracking");
    const value = normaliseTracking(
      typeof submittedValue === "string" ? submittedValue : tracking
    );
    setTracking(value);
    setRecovery(null);
    setClaimOpen(false);

    if (value.length < 4) {
      setSearchMessage("invalid");
      setSearchedId(null);
      return;
    }

    // Search only this authenticated student's parcel collection.
    const found = parcels.find(
      (parcel) =>
        normaliseTracking(parcel.trackingNumber) === value
    );

    if (!found) {
      if (!demo) {
        const result = await lookupStudentTracking(value);
        if (result.ok && result.value.state === "unmatched") {
          setRecovery(result.value);
          setSearchMessage(null);
          return;
        }
      }
      setSearchMessage("missing");
      setSearchedId(null);
      return;
    }

    setSearchMessage(null);
    setSearchedId(found.id);
    setExpandedId(found.id);
    setPage(Math.floor(sorted.findIndex((parcel) => parcel.id === found.id) / pageSize) + 1);

    const next = new URLSearchParams(params.toString());

    next.set("tracking", value);
    next.delete("qr");
    next.delete("parcel");

    router.replace(`${home}?${next.toString()}`, {
      scroll: false,
    });
  }

  // ----------------------------------------
  // SIGN OUT
  // ----------------------------------------

  async function signOut() {
    setProfileOpen(false);

    if (viewer) {
      try {
        await logout();
        router.replace("/student/login");
      } catch {
        toast({
          tone: "error",
          title: t.signOutError,
          body: t.signOutError,
        });
      }

      return;
    }

    reset("student");

    toast({
      tone: "success",
      title: t.demoExit,
      body: t.demoExitBody,
    });

    router.push("/");
  }

  const initial =
    student.preferredName?.trim().charAt(0).toUpperCase() ||
    "S";

  const accountPanel = (
    <>
      <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-[#E3DDE6] max-[359px]:mb-0.5 sm:hidden" aria-hidden="true" />
      <div className="flex items-center justify-between gap-3">
        <h2 id="student-account-heading" className="text-[18px] font-semibold tracking-[-0.03em] text-ink">
          {t.profile}
        </h2>
        <button ref={profileCloseRef} type="button" onClick={closeProfile} aria-label={t.close} className="-mr-2 grid size-11 place-items-center rounded-full text-meta hover:bg-info-bg focus-visible:outline-2 focus-visible:outline-brand-2">
          <XIcon size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-4 space-y-1">
        <p className="min-w-0 break-words text-[20px] font-semibold leading-tight tracking-[-0.035em] text-ink">{student.name}</p>
        <p className="min-w-0 break-words [overflow-wrap:anywhere] text-[15px] leading-6 text-muted">{student.email}</p>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-5 text-muted">
          <span>{t.studentId} <span className="font-mono text-muted">{student.studentNumber}</span></span>
          <CopyValueButton value={student.studentNumber} label={t.copy} done={t.copied} />
        </div>
        {delivery?.reference && (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[13px] leading-5 text-muted">
            <span>{t.deliveryReference} <span className="font-mono text-muted">{delivery.reference}</span></span>
            <span className="flex items-center gap-1">
              <CopyValueButton value={delivery.reference} label={t.copy} done={t.copied} />
              <ShareValueButton value={delivery.reference} label={t.share} done={t.shared} />
            </span>
          </div>
        )}
      </div>

      <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
        <span className="text-[13px] text-muted">{t.language}</span>
        <div role="group" aria-label={t.language} className="flex rounded-lg bg-bg p-0.5">
          {(["en", "ms"] as const).map((lang) => (
            <button
              key={lang}
              type="button"
              aria-pressed={locale === lang}
              onClick={() => changeLanguage(lang)}
              className={`min-h-9 min-w-11 rounded-md px-3 text-sm font-semibold transition-colors ${locale === lang ? "bg-surface text-brand-2 shadow-[0_1px_2px_rgba(23,24,47,0.12)]" : "text-meta hover:text-brand-2"}`}
            >
              {lang === "ms" ? "BM" : "EN"}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-5 space-y-1 border-t border-line pt-4">
        <ReplayTourButton role="student" locale={locale} onSelect={() => setProfileOpen(false)} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium text-muted hover:bg-bg focus-visible:outline-2 focus-visible:outline-brand-2" />
        <button type="button" onClick={signOut} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] font-medium text-danger hover:bg-danger-bg focus-visible:outline-2 focus-visible:outline-brand-2">
          <SignOutIcon size={18} aria-hidden="true" />
          {t.signOut}
        </button>
      </div>
    </>
  );

  // ----------------------------------------
  // UI
  // ----------------------------------------

  return (
    <div
      lang={locale}
      className="
        min-h-dvh bg-surface
        font-sans text-ink
        antialiased
      "
    >
      {/* HEADER */}
      <header
        className={`
          sticky z-30
          border-b border-line
          bg-surface/95 backdrop-blur-sm
          ${demo ? "top-11" : "top-0"}
        `}
      >
        <div
          className="
            mx-auto flex h-16 max-w-6xl
            items-center justify-between px-5
            sm:h-[72px] sm:px-8 lg:px-10
          "
        >
          <a
            href={home}
            aria-label={terms("Mail2Go home")}
            className="
              inline-flex min-h-11 items-center rounded-sm text-[21px]
              font-semibold tracking-[-0.045em]
              text-brand-2
              focus-visible:outline-2
              focus-visible:outline-brand-2
            "
          >
            <BrandMark />
          </a>

            <div className="flex items-center gap-1.5 sm:gap-2">
              <div ref={profileRef} className="relative z-40">
            <button
              ref={profileButtonRef}
              type="button"
              onClick={() => {
                setProfileOpen((value) => !value);
              }}
              aria-label={t.profile}
              aria-expanded={profileOpen}
              className="
                grid size-11 place-items-center
                rounded-full
                border border-line
                bg-info-bg
                text-[13px] font-medium
                text-brand-2
                focus-visible:outline-2
                focus-visible:outline-offset-2
                focus-visible:outline-brand-2
              "
            >
              {initial}
            </button>

            {profileOpen && !narrow && (
              <div
                role="dialog"
                aria-modal="false"
                aria-labelledby="student-account-heading"
                className="absolute right-0 top-[52px] z-40 max-h-[min(560px,calc(100dvh-80px))] w-[340px] overflow-y-auto rounded-xl border border-line bg-surface p-5 shadow-[0_12px_32px_rgba(34,26,43,0.12)]"
              >
                {accountPanel}
              </div>
            )}
            {profileOpen && narrow && createPortal(
              // Portalled to <body>: the header's backdrop blur would otherwise become the
              // containing block for position:fixed and pin the "bottom" sheet to the header.
              <div className="fixed inset-0 z-50">
                <div className={`absolute inset-0 bg-[#1D1824]/15 backdrop-blur-[2px] ${profileClosing ? "motion-safe:animate-[fade-out_200ms_ease-in_forwards]" : "motion-safe:animate-[fade_220ms_ease-out]"}`} aria-hidden="true" onClick={closeProfile} />
                <div
                  ref={profileSheetRef}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="student-account-heading"
                  className={`absolute inset-x-0 bottom-0 mx-auto w-full max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-surface px-5 pb-[max(16px,env(safe-area-inset-bottom))] pt-2 max-[359px]:pt-1.5 min-[480px]:max-w-[440px] shadow-[0_-8px_30px_rgba(34,26,43,0.10)] ${profileClosing ? "motion-safe:animate-[sheet-out_200ms_ease-in_forwards]" : "motion-safe:animate-[sheet-in_220ms_cubic-bezier(0.2,0.8,0.2,1)]"}`}
                >
                  {accountPanel}
                </div>
              </div>,
              document.body,
            )}
          </div>
        </div>
        </div>
      </header>

      {/* CONTENT */}
      <main
        id="main-content"
          className="
          mx-auto flex max-w-[860px] flex-col
          px-5 pb-12 pt-6
          sm:px-7 sm:pt-12
          lg:px-8 lg:pt-14
        "
      >
        {/* PARCEL LIST */}
        <section aria-labelledby="parcel-heading" className="order-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
            <div data-tour="parcels">
              <h1
                id="parcel-heading"
                className="
                  text-[clamp(1.75rem,3.8vw,2.125rem)]
                  font-medium tracking-[-0.04em]
                  text-ink
                "
              >
                {t.heading}
              </h1>

              <p className="mt-1.5 text-sm leading-6 text-meta">
                {activeCount} {t.active} · {readyCount} {t.readyCount}
              </p>
            </div>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 sm:flex-col sm:items-end sm:pb-1">
              <p className="text-sm leading-6 text-meta">
                {campusName}
              </p>
            </div>
          </div>

          {nextReadyParcel ? (
            <section
              className="mt-5 rounded-2xl border border-brand-2/30 bg-info-bg p-4 sm:p-5"
              aria-labelledby="next-action-heading"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-2">
                    {locale === "ms" ? "Tindakan seterusnya" : "Next step"}
                  </p>
                  <h2 id="next-action-heading" className="mt-1 text-lg font-semibold text-ink">
                    {locale === "ms" ? "Bungkusan anda sudah sedia" : "Your parcel is ready"}
                  </h2>
                  <p className="mt-1 text-sm leading-6 text-muted">
                    {locale === "ms" ? "Tunjukkan kod QR kepada kakitangan apabila anda tiba." : "Show your pickup QR to staff when you arrive."}
                  </p>
                  <p className="mt-2 font-mono text-sm font-medium text-brand-2">
                    {nextReadyParcel.trackingNumber}
                  </p>
                </div>
                <button type="button" data-tour="pickup" onClick={() => openQr(nextReadyParcel)} className={`${primary} shrink-0 sm:min-w-[150px]`}>
                  {locale === "ms" ? "Tunjuk kod QR" : "Show pickup QR"}
                </button>
              </div>
            </section>
          ) : nextActiveParcel ? (
            <section className="mt-5 rounded-2xl border border-line bg-surface p-4 sm:p-5" aria-labelledby="next-action-heading">
              
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-2">
                {locale === "ms" ? "Status semasa" : "Current status"}
              </p>
              <h2 id="next-action-heading" className="mt-1 text-lg font-semibold text-ink">
                {locale === "ms" ? "Bungkusan sedang disediakan" : "Your parcel is being prepared"}
              </h2>
              <p className="mt-1 text-sm leading-6 text-meta">
                {locale === "ms" ? "Anda belum perlu datang. Kami akan maklumkan apabila ia sedia untuk diambil." : "You do not need to visit yet. We’ll let you know when it is ready for collection."}
              </p>
            </section>
          ) : null}

          <div className="mt-7 border-t border-line">
            {sorted.length ? (
              <>
                {[{ key: "active", label: t.activeHeading, items: visible.filter((parcel) => parcel.status !== "collected") }, { key: "history", label: t.historyHeading, items: visible.filter((parcel) => parcel.status === "collected") }]
                  .filter((group) => group.items.length)
                  .map((group) => (
                    <section key={group.key} aria-labelledby={`group-${group.key}`}>
                      <h2 id={`group-${group.key}`} className="pt-4 text-[12px] font-semibold uppercase tracking-[0.08em] text-meta">{group.label}</h2>
                      <ol>
                        {group.items.map((parcel) => (
                          <ParcelItem
                            key={parcel.id}
                            parcel={parcel}
                            locale={locale}
                            focused={parcel.id === focusedId}
                            expanded={
                              expandedId === parcel.id ||
                              (expandedId === undefined &&
                                (parcel.id === focusedId ||
                                  (parcel.id === featuredId &&
                                    parcel.status === "ready")))
                            }
                            onToggle={() => {
                              const opened =
                                expandedId === parcel.id ||
                                (expandedId === undefined &&
                                  (parcel.id === focusedId ||
                                    (parcel.id === featuredId &&
                                      parcel.status === "ready")));

                              setExpandedId(opened ? null : parcel.id);
                            }}
                            onPickup={() => openQr(parcel)}
                          />
                        ))}
                      </ol>
                    </section>
                  ))}
              </>
            ) : (
              <div className="py-14 text-center">
                <PackageIcon
                  size={26}
                  className="mx-auto text-meta"
                  aria-hidden="true"
                />

                <p className="mt-3 text-[17px] font-medium">
                  {t.noParcels}
                </p>

                <p className="mt-1 text-[13px] text-meta">
                  {t.noParcelsHelp}
                </p>
              </div>
            )}
          </div>

          {pageCount > 1 && (
            <nav className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4" aria-label={locale === "ms" ? "Halaman bungkusan" : "Parcel pages"}>
              <button type="button" disabled={page === 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="min-h-10 rounded-md border border-line px-3 text-sm font-medium text-brand-2 disabled:cursor-not-allowed disabled:opacity-40">
                {locale === "ms" ? "Sebelum" : "Previous"}
              </button>
              <div className="flex items-center gap-1.5" aria-label={locale === "ms" ? "Pilih halaman" : "Choose page"}>
                {Array.from({ length: pageCount }, (_, index) => {
                  const pageNumber = index + 1;
                  return <button key={pageNumber} type="button" aria-label={locale === "ms" ? `Halaman ${pageNumber}` : `Page ${pageNumber}`} aria-current={page === pageNumber ? "page" : undefined} onClick={() => setPage(pageNumber)} className="group grid size-6 place-items-center rounded-full"><span aria-hidden className={`size-2.5 rounded-full transition-colors ${page === pageNumber ? "bg-brand-2" : "bg-[#CBD5E1] group-hover:bg-[#94A3B8]"}`} /></button>;
                })}
              </div>
              <button type="button" disabled={page === pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))} className="min-h-10 rounded-md border border-line px-3 text-sm font-medium text-brand-2 disabled:cursor-not-allowed disabled:opacity-40">
                {locale === "ms" ? "Seterusnya" : "Next"}
              </button>
            </nav>
          )}

          <ProxyRequestPanel parcels={parcels} locale={locale} />
          {viewer && <ClaimPanel locale={locale} open={claimOpen} initialTracking={tracking} onClose={() => setClaimOpen(false)} />}
          {viewer && <DeliveryDetailsPanel locale={locale} />}
        </section>

        {/* TRACKING SEARCH */}
        <section
          aria-labelledby="search-heading"
          className="
            order-2 mt-10 w-full border-b border-line
            pb-8
            pt-8
          "
        >
          <h2
            id="search-heading"
            className="text-[16px] font-medium text-ink"
          >
            {t.searchTitle}
          </h2>

          <form
            onSubmit={search}
            role="search"
            className="
              mt-3 grid grid-cols-1
              gap-2.5
              sm:grid-cols-[minmax(0,1fr)_auto]
            "
          >
            <label
              htmlFor="student-tracking"
              className="sr-only"
            >
              {t.searchTitle}
            </label>

            <div className="relative min-w-0">
              <MagnifyingGlassIcon
                size={17}
                className="
                  pointer-events-none
                  absolute left-3.5 top-1/2
                  -translate-y-1/2
                  text-meta
                "
                aria-hidden="true"
              />

              <input
                id="student-tracking"
                name="tracking"
                value={tracking}
                onChange={(event) => {
                  setTracking(event.target.value);
                  setSearchMessage(null);
                }}
                placeholder={t.searchPlaceholder}
                maxLength={80}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                enterKeyHint="search"
                aria-invalid={searchMessage !== null}
                aria-describedby={
                  searchMessage ? "search-message" : undefined
                }
                className="
                  h-[48px] w-full
                  rounded-md border border-line
                  bg-surface pl-10 pr-3
                  text-[14px] outline-none
                  placeholder:text-meta
                  focus:border-brand-2
                  focus:ring-2 focus:ring-brand-2/10
                  aria-[invalid=true]:border-danger
                "
              />
            </div>

            <button
              type="submit"
              disabled={tracking.trim().length === 0}
              className={`${primary} w-full sm:min-w-[95px] disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {t.searchButton}
              <ArrowRightIcon size={16} aria-hidden="true" />
            </button>
          </form>

          {searchMessage && (
            <div
              id="search-message"
              role="status"
              className="
                mt-3 border-l-2
                border-[#B69B66]
                py-1 pl-3
              "
            >
              <p className="text-[13px] text-muted">
                {searchMessage === "invalid"
                  ? t.searchInvalid
                  : t.searchMissing}
              </p>

              {searchMessage === "missing" && (
                <p className="mt-1 text-[12px] text-meta">
                  {t.searchHint}
                </p>
              )}
            </div>
          )}
          {recovery?.state === "unmatched" && (
            <div className="mt-4 rounded-xl border border-brand-2/25 bg-brand-2/[0.05] p-4" role="status">
              <p className="text-base font-semibold text-ink">Parcel recorded — recipient verification required</p>
              <p className="mt-1 text-sm leading-6 text-meta">{terms("A parcel with this tracking number is recorded at your university parcel centre. We have not confirmed which student owns it, so no collection notification has been issued.")}</p>
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                <button type="button" onClick={() => { setClaimOpen(true); window.setTimeout(() => document.getElementById("claim-heading")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0); }} className={`${primary} w-full`}>{locale === "ms" ? "Sahkan dalam talian" : "Verify parcel online"}</button>
                <button type="button" onClick={() => document.getElementById("delivery-heading")?.scrollIntoView({ behavior: "smooth", block: "start" })} className="min-h-11 rounded-md border border-brand-2/30 bg-surface px-4 text-sm font-medium text-brand-2">{locale === "ms" ? "Sahkan di pusat bungkusan" : "Verify at parcel centre"}</button>
              </div>
              {recovery.centre && <p className="mt-3 text-xs leading-5 text-meta">{recovery.centre.name} · {recovery.centre.address} · {recovery.centre.hours}</p>}
            </div>
          )}
        </section>

      </main>

      <footer className="border-t border-line bg-bg">
        <div className="mx-auto max-w-[860px] px-5 py-8 sm:px-7 lg:px-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-[16px] font-semibold tracking-[-0.04em] text-brand"><BrandMark /></p>
              <p className="mt-1 max-w-[280px] text-sm leading-6 text-meta">
                {locale === "ms" ? terms("Perkhidmatan pengambilan bungkusan kampus.") : terms("Campus parcel collection service.")}
              </p>
            </div>
            <div data-tour="help" className="text-sm leading-6 text-meta sm:text-right">
              <p className="font-medium text-muted">{organization().name || homeCentre?.name}</p>
              <p>{organization().address || homeCentre?.address}</p>
            </div>
          </div>
          <div className="mt-6 flex flex-col gap-2 border-t border-line pt-4 text-sm leading-6 text-meta sm:flex-row sm:items-center sm:justify-between">
            <p>© {new Date().getFullYear()}{terms(" Mail2Go")}</p>
          </div>
        </div>
      </footer>

      {/* PICKUP QR */}
      {activeQr && (
        <PickupModal
          parcel={activeQr.parcel}
          credential={activeQr.credential}
          locale={locale}
          expired={expired}
          busy={refreshing}
          onClose={closeQr}
          onRefresh={() => refreshQr(activeQr.parcel.id)}
        />
      )}
    </div>
  );
}

export default function StudentHome() {
  return (
    <Suspense
      fallback={
        <div
          className="
            mx-auto max-w-[860px]
            px-5 py-12
            text-[14px] text-meta
          "
          aria-busy="true"
        >
          Loading parcels…
        </div>
      }
    >
      <StudentView />
    </Suspense>
  );
}
