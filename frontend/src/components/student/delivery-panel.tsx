"use client";

import { terms } from "@/lib/organization";
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { deliveryDetails, myClaims, submitClaim, type DeliveryDetails, type MyClaim } from "@/lib/services/delivery-client";

type Locale = "en" | "ms";
const T = {
  en: {
    title: "My delivery details", refLabel: "My delivery reference", copyRef: "Copy reference", copyAddress: "Copy full address", copied: "Copied",
    addressLabel: "Your delivery address", hint: terms("Add your Mail2Go reference to your delivery address for faster parcel processing."),
    short: "If the name field is too short, put the reference at the start of the first address line instead.",
    notRequired: "Optional — parcels without it are still received.", noCentre: terms("Your campus collection-centre address isn't available yet. Ask your parcel centre."),
    claimTitle: "Claim my parcel", claimIntro: "Waiting for a parcel that arrived without your name or reference? Tell us its tracking number and where your order record is from. Staff check it before anything is assigned to you.",
    tracking: "Courier tracking number", courier: "Courier (optional)", source: "Your shipment record", ref: "Order or shipment reference", note: "What the record shows (optional)",
    notePh: terms("e.g. order page shows this tracking number, my name and the campus address"), choose: "Choose…", submit: "Submit claim", sending: "Sending…",
    sources: { online_store_order: "Online store order (Shopee, Lazada, TikTok Shop…)", courier_app: "Courier app", courier_email: "Courier or store email" },
    myClaims: "My claims", ending: "Tracking ending", status: { invited: "Confirmation requested", pending: "Being checked", more_info: "More information needed", approved: "Approved", rejected: "Not approved" },
    noPhoto: terms("Don't upload photos of your student ID — it isn't needed."),
  },
  ms: {
    title: "Butiran penghantaran saya", refLabel: "Rujukan penghantaran saya", copyRef: "Salin rujukan", copyAddress: "Salin alamat penuh", copied: "Disalin",
    addressLabel: "Alamat penghantaran anda", hint: terms("Tambah rujukan Mail2Go anda pada alamat penghantaran untuk pemprosesan bungkusan yang lebih pantas."),
    short: "Jika ruang nama terlalu pendek, letakkan rujukan di awal baris alamat pertama.",
    notRequired: "Pilihan — bungkusan tanpanya tetap diterima.", noCentre: terms("Alamat pusat kutipan kampus anda belum tersedia. Tanya pusat bungkusan anda."),
    claimTitle: "Tuntut bungkusan saya", claimIntro: "Menunggu bungkusan yang tiba tanpa nama atau rujukan anda? Beri nombor penjejakan dan sumber rekod pesanan anda. Kakitangan menyemaknya sebelum apa-apa diserahkan kepada anda.",
    tracking: "Nombor penjejakan kurier", courier: "Kurier (pilihan)", source: "Rekod penghantaran anda", ref: "Rujukan pesanan atau penghantaran", note: "Apa yang ditunjukkan rekod (pilihan)",
    notePh: terms("cth. halaman pesanan menunjukkan nombor penjejakan ini, nama saya dan alamat kampus"), choose: "Pilih…", submit: "Hantar tuntutan", sending: "Menghantar…",
    sources: { online_store_order: "Pesanan kedai dalam talian (Shopee, Lazada, TikTok Shop…)", courier_app: "Aplikasi kurier", courier_email: "E-mel kurier atau kedai" },
    myClaims: "Tuntutan saya", ending: "Penjejakan berakhir", status: { invited: "Pengesahan diminta", pending: "Sedang disemak", more_info: "Maklumat tambahan diperlukan", approved: "Diluluskan", rejected: "Tidak diluluskan" },
    noPhoto: terms("Jangan muat naik gambar kad pelajar — ia tidak diperlukan."),
  },
} as const;

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    // Older mobile browsers: fall back to a selected textarea.
    const ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand("copy"); ta.remove(); return ok;
  }
}

function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" onClick={async () => { if (await copy(text)) { setCopied(true); window.setTimeout(() => setCopied(false), 2000); } }}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm font-semibold text-brand-2 hover:bg-bg focus-visible:outline-2 focus-visible:outline-brand-2">
      {copied ? <CheckIcon className="size-4" aria-hidden /> : <CopyIcon className="size-4" aria-hidden />}
      <span aria-live="polite">{copied ? done : label}</span>
    </button>
  );
}

export const addressText = (d: DeliveryDetails, centre: DeliveryDetails["centres"][number]) => `${d.name} (${d.reference})\n${centre.name}\n${centre.address}`;

/** "My delivery details" — the signed-in student's own reference and the real centre address. */
export function DeliveryDetailsPanel({ locale }: { locale: Locale }) {
  const t = T[locale];
  const [d, setD] = useState<DeliveryDetails | null>(null);
  useEffect(() => { void deliveryDetails().then((r) => { if (r.ok) setD(r.value); }); }, []);
  if (!d) return null;
  return (
    <section aria-labelledby="delivery-heading" className="mt-8 rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <h2 id="delivery-heading" className="text-[16px] font-semibold text-ink">{t.title}</h2>
      <p className="mt-1 text-sm leading-6 text-muted">{t.hint} {t.notRequired}</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted">{t.refLabel}</p>
          <p className="font-mono text-xl font-semibold tracking-wider text-ink [overflow-wrap:anywhere]" data-testid="delivery-reference">{d.reference}</p>
        </div>
        <CopyButton text={d.reference} label={t.copyRef} done={t.copied} />
      </div>
      {d.centres.length ? d.centres.map((c) => (
        <div key={c.id} className="mt-4 border-t border-line pt-4">
          <p className="text-xs font-medium text-muted">{t.addressLabel}</p>
          <p className="mt-1 whitespace-pre-line text-sm leading-6 text-ink [overflow-wrap:anywhere]" data-testid="delivery-address">{addressText(d, c)}</p>
          <div className="mt-3"><CopyButton text={addressText(d, c)} label={t.copyAddress} done={t.copied} /></div>
        </div>
      )) : <p className="mt-4 text-sm text-muted">{t.noCentre}</p>}
      <p className="mt-3 text-xs leading-5 text-muted">{t.short}</p>
    </section>
  );
}

/** "Claim my parcel": no list of unidentified parcels is ever shown; staff verify every claim. */
export function ClaimPanel({ locale, open = false, initialTracking = "", onClose }: { locale: Locale; open?: boolean; initialTracking?: string; onClose?: () => void }) {
  const t = T[locale];
  const [claims, setClaims] = useState<MyClaim[]>([]);
  const [form, setForm] = useState({ trackingNumber: initialTracking, courier: "", evidenceType: "", evidenceReference: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => void myClaims().then((r) => { if (r.ok) setClaims(r.value); });
  useEffect(load, []);
  useEffect(() => {
    if (initialTracking) {
      // This synchronizes an externally selected tracking number into the form.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setForm((current) => ({ ...current, trackingNumber: initialTracking }));
    }
  }, [initialTracking]);
  const ready = form.trackingNumber.trim().length >= 6 && !!form.evidenceType && form.evidenceReference.trim().length >= 4;
  const field = "h-11 w-full rounded-lg border border-line bg-surface px-3 text-[15px] focus:border-brand-2 focus:outline-none focus:ring-2 focus:ring-brand-2/15";
  if (!open && !claims.length) return null;
  return (
    <section aria-labelledby="claim-heading" className="mt-6 rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="claim-heading" className="text-[16px] font-semibold text-ink">{t.claimTitle}</h2>
          <p className="mt-1 text-sm leading-6 text-muted">{t.claimIntro}</p>
        </div>
        {open && onClose && <button type="button" onClick={onClose} className="min-h-11 shrink-0 rounded-md px-2 text-sm font-medium text-muted hover:bg-bg hover:text-ink">{locale === "ms" ? "Tutup" : "Close"}</button>}
      </div>
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={async (e) => {
        e.preventDefault(); if (!ready || busy) return;
        setBusy(true); setMsg(null);
        const r = await submitClaim({ trackingNumber: form.trackingNumber.trim(), courier: form.courier.trim() || undefined, evidenceType: form.evidenceType, evidenceReference: form.evidenceReference.trim(), note: form.note.trim() || undefined });
        setBusy(false);
        setMsg(r.ok ? { ok: true, text: r.value.message } : { ok: false, text: r.error.message });
        if (r.ok) { setForm({ trackingNumber: "", courier: "", evidenceType: "", evidenceReference: "", note: "" }); load(); }
      }}>
        <label className="space-y-1 text-sm font-medium text-ink">{t.tracking}<input className={`${field} font-mono uppercase`} value={form.trackingNumber} onChange={(e) => setForm({ ...form, trackingNumber: e.target.value })} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={60} /></label>
        <label className="space-y-1 text-sm font-medium text-ink">{t.courier}<input className={field} value={form.courier} onChange={(e) => setForm({ ...form, courier: e.target.value })} maxLength={60} /></label>
        <label className="space-y-1 text-sm font-medium text-ink">{t.source}<select className={field} value={form.evidenceType} onChange={(e) => setForm({ ...form, evidenceType: e.target.value })}><option value="">{t.choose}</option>{Object.entries(t.sources).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="space-y-1 text-sm font-medium text-ink">{t.ref}<input className={field} value={form.evidenceReference} onChange={(e) => setForm({ ...form, evidenceReference: e.target.value })} autoComplete="off" maxLength={80} /></label>
        <label className="space-y-1 text-sm font-medium text-ink sm:col-span-2">{t.note}<textarea className={`${field} h-20 py-2`} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder={t.notePh} maxLength={500} /></label>
        <p className="text-xs text-muted sm:col-span-2">{t.noPhoto}</p>
        {msg && <p role="status" className={`text-sm sm:col-span-2 ${msg.ok ? "text-success" : "text-danger"}`}>{msg.text}</p>}
        <button type="submit" disabled={!ready || busy} className="min-h-11 rounded-lg bg-brand-2 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2 sm:justify-self-start">{busy ? t.sending : t.submit}</button>
      </form>
      {claims.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="text-sm font-semibold text-ink">{t.myClaims}</h3>
          <ul className="mt-2 divide-y divide-line">
            {claims.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm" data-testid="my-claim">
                <span className="text-muted">{t.ending} <span className="font-mono text-ink">{c.trackingLast4}</span></span>
                <span className="font-medium text-ink">{t.status[c.status]}</span>
                {c.decisionNote && <span className="w-full text-muted [overflow-wrap:anywhere]">{c.decisionNote}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
