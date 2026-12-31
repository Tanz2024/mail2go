"use client";

import { defaultLocale } from "@/lib/locale";
import { terms } from "@/lib/organization";
import { QuestionIcon, XIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";

type Role = "student" | "staff";

/**
 * Each step names a stable `data-tour` target on a real, visible control. A step whose target is
 * missing, hidden or off-screen is shown as a plain card — never a spotlight over the whole page.
 */
const copy = {
  en: {
    staff: { title: terms("Welcome to Mail2Go"), intro: "A quick tour of the parcel workflow.", steps: [["Register parcels", terms("Add the tracking number and match the parcel to a student."), "/staff/register", "register"], ["Process and store", "Choose a shelf, then mark the parcel ready only after it is physically stored.", "/staff/parcels", "parcels"], ["Hand over safely", terms("Scan the student's pickup QR, verify their identity, and confirm collection."), "/staff/scan", "scan"]] },
    student: { title: terms("Welcome to Mail2Go"), intro: "Here are the essentials for managing your parcels.", steps: [["Track your parcels", "See when staff register, process and prepare your parcel.", "/student", "parcels"], ["Use your pickup QR", "When your parcel is ready, open its QR code at the parcel centre.", "/student", "pickup"], ["Need help?", "Contact your parcel centre if something does not look right.", "/contact", "help"]] },
    next: "Next", back: "Back", skip: "Skip tour", done: terms("Start using Mail2Go"), progress: "Step", close: "Close tour", replay: "Replay tour",
  },
  ms: {
    staff: { title: terms("Selamat datang ke Mail2Go"), intro: "Lawatan ringkas tentang aliran kerja bungkusan.", steps: [["Daftar bungkusan", terms("Masukkan nombor penjejakan dan padankan bungkusan dengan pelajar."), "/staff/register", "register"], ["Proses dan simpan", "Pilih rak, kemudian tandakan sedia selepas bungkusan disimpan.", "/staff/parcels", "parcels"], ["Serah dengan selamat", terms("Imbas QR pelajar, sahkan identiti dan sahkan pengambilan."), "/staff/scan", "scan"]] },
    student: { title: terms("Selamat datang ke Mail2Go"), intro: "Perkara penting untuk mengurus bungkusan anda.", steps: [["Jejak bungkusan", "Lihat apabila kakitangan mendaftarkan dan menyediakan bungkusan anda.", "/student", "parcels"], ["Gunakan QR pengambilan", "Apabila sedia, buka kod QR di pusat bungkusan.", "/student", "pickup"], ["Perlukan bantuan?", "Hubungi pusat bungkusan jika ada perkara yang tidak betul.", "/contact", "help"]] },
    next: "Seterusnya", back: "Kembali", skip: "Langkau lawatan", done: terms("Mula menggunakan Mail2Go"), progress: "Langkah", close: "Tutup lawatan", replay: "Main semula lawatan",
  },
} as const;

const OPEN_EVENT = "mail2go:tour-open";
const CLOSE_EVENT = "mail2go:tour-close";
const storageKey = (role: Role) => `mail2go-tour-${role}`;
const readLocale = (): "en" | "ms" => { try { const saved = window.localStorage.getItem("unimail-locale"); return saved === "en" || saved === "ms" ? saved : defaultLocale(); } catch { return defaultLocale(); } };

/** Opens the tour (e.g. from an account menu's "Replay tour"). */
export const openQuickTour = (role: Role) => window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: role }));
/** Any menu or sheet that opens closes the tour first, so the two never overlap. */
export const closeQuickTour = () => window.dispatchEvent(new Event(CLOSE_EVENT));

/** "Replay tour" for account menus. `onSelect` closes the menu before the tour opens. */
export function ReplayTourButton({ role, onSelect, className, locale }: { role: Role; onSelect?: () => void; className?: string; locale?: "en" | "ms" }) {
  const [saved, setSaved] = useState<"en" | "ms">(defaultLocale);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- saved language is known only after hydration
  useEffect(() => { if (!locale) setSaved(readLocale()); }, [locale]);
  return (
    <button type="button" onClick={() => { onSelect?.(); window.setTimeout(() => openQuickTour(role), 0); }} className={className}>
      <QuestionIcon className="size-[18px] shrink-0" aria-hidden /> {copy[locale ?? saved].replay}
    </button>
  );
}

const HIDDEN_ON = /\/(login|centre|onboarding)$/;
const GAP = 12, MARGIN = 16, CARD_W = 360;

/** First visible, on-screen element for a target name, or null. */
function findTarget(name: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
    const onScreen = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    // Something covering most of the screen isn't a control worth pointing at.
    if (onScreen && r.width * r.height < innerWidth * innerHeight * 0.4) return el;
  }
  return null;
}

/**
 * Optional, non-modal onboarding card. It opens only through "Replay tour" (compact, no backdrop).
 * Escape closes it; focus moves into it and returns afterwards;
 * it stays inside the viewport and below modal dialogs and sheets (z-45 < z-50).
 */
export function QuickTour({ role }: { role: Role }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [lang, setLang] = useState<"en" | "ms">(defaultLocale);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const t = copy[lang][role];
  const labels = copy[lang];
  const current = t.steps[step];
  const hidden = HIDDEN_ON.test(pathname);
  useEffect(() => {
    const applySaved = () => setLang(readLocale());
    window.addEventListener("mail2go-language-change", applySaved);
    return () => window.removeEventListener("mail2go-language-change", applySaved);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    try { window.localStorage.setItem(storageKey(role), "seen"); } catch { /* storage unavailable */ }
    const back = returnFocus.current;
    returnFocus.current = null;
    if (back?.isConnected) back.focus();
  }, [role]);

  // Storage is read only after hydration, so server and client first render the same (closed) markup.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first-visit state is known only in the browser
    setLang(readLocale());
    const onOpen = (e: Event) => {
      if ((e as CustomEvent<Role>).detail !== role) return;
      returnFocus.current = document.activeElement as HTMLElement | null;
      setLang(readLocale()); setStep(0); setOpen(true);
    };
    const onClose = () => setOpen(false);
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener(CLOSE_EVENT, onClose);
    return () => { window.removeEventListener(OPEN_EVENT, onOpen); window.removeEventListener(CLOSE_EVENT, onClose); };
  }, [role]);

  // Whenever the tour is closed, by any route, it counts as seen.
  useEffect(() => { if (!open) return () => undefined; return () => { try { window.localStorage.setItem(storageKey(role), "seen"); } catch { /* storage unavailable */ } }; }, [open, role]);

  // Follow the step's target through resize, scroll and route changes.
  useEffect(() => {
    if (!open || hidden) return;
    let frame = 0;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { const el = findTarget(current[3]); setRect(el ? el.getBoundingClientRect() : null); }); };
    update();
    const late = window.setTimeout(update, 300);   // live data can render a moment later
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(late); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [open, hidden, current, pathname]);

  // From 640px: beside or below the target, clamped to the viewport. Phones: docked above the bottom bar.
  useLayoutEffect(() => {
    if (!open || !card.current) return;
    const h = card.current.offsetHeight;
    // Placement depends on the card's rendered height, so it is measured here, before paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- layout measurement
    if (innerWidth < 640 || !rect) { setPos(null); return; }
    let top: number, left: number;
    if (rect.right + GAP + CARD_W <= innerWidth - MARGIN && rect.width < innerWidth / 3) { left = rect.right + GAP; top = rect.top; }
    else { left = rect.left; top = rect.bottom + GAP + h <= innerHeight - MARGIN ? rect.bottom + GAP : rect.top - GAP - h; }
    setPos({ top: Math.max(MARGIN, Math.min(top, innerHeight - h - MARGIN)), left: Math.max(MARGIN, Math.min(left, innerWidth - CARD_W - MARGIN)) });
  }, [open, rect, step, lang]);

  useEffect(() => { if (open) heading.current?.focus({ preventScroll: true }); }, [open, step]);

  // Escape closes the tour — unless a modal dialog is on top; that one handles its own Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]')) close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  if (!open || hidden) return null;
  const last = step === t.steps.length - 1;
  const button = "min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-2";
  return <>
    {/* A light ring on the control being explained: no dark backdrop, nothing blocked. */}
    {rect && <div aria-hidden="true" data-tour-ring className="pointer-events-none fixed z-[45] rounded-xl ring-2 ring-brand-2 ring-offset-2 ring-offset-surface motion-safe:transition-all motion-safe:duration-200" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />}
    <div ref={card} role="dialog" aria-modal="false" aria-labelledby="quick-tour-title" aria-describedby="quick-tour-body"
      className={cn("fixed z-[45] flex max-h-[min(60dvh,420px)] flex-col overflow-y-auto overscroll-contain rounded-2xl border border-line bg-surface p-5 text-ink shadow-[0_12px_32px_rgba(23,21,43,0.16)] motion-safe:animate-[fade_160ms_ease-out]",
        pos ? "w-[360px]" : cn("inset-x-3 mx-auto max-w-md sm:inset-x-auto sm:right-6 sm:w-[360px]", role === "staff" ? "bottom-[calc(72px+env(safe-area-inset-bottom))] lg:bottom-6" : "bottom-[max(12px,env(safe-area-inset-bottom))] sm:bottom-6"))}
      style={pos ?? undefined}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-brand-2">{t.title} · {labels.progress} {step + 1}/{t.steps.length}</p>
          <h2 id="quick-tour-title" ref={heading} tabIndex={-1} style={{ outline: "none" }} className="mt-1.5 text-lg font-semibold leading-snug">{current[0]}</h2>
        </div>
        <button type="button" onClick={close} aria-label={labels.close} className="-mr-2 -mt-1 grid size-11 shrink-0 place-items-center rounded-full text-muted hover:bg-bg hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-2"><XIcon className="size-[18px]" aria-hidden /></button>
      </div>
      <p id="quick-tour-body" className="mt-1.5 text-sm leading-6 text-muted">{step === 0 && <span className="block">{t.intro}</span>}{current[1]}</p>
      <div className="mt-3 flex gap-1.5" aria-hidden="true">{t.steps.map((_, i) => <span key={i} className={cn("h-1 flex-1 rounded-full", i <= step ? "bg-brand-2" : "bg-line")} />)}</div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={step === 0 ? close : () => setStep((n) => n - 1)} className={cn(button, "px-3 font-medium text-muted hover:bg-bg hover:text-ink")}>{step === 0 ? labels.skip : labels.back}</button>
        {last
          ? <Link href={pathname.startsWith("/demo") && current[2] !== "/contact" ? `/demo${current[2]}` : current[2]} onClick={close} className={cn(button, "inline-flex items-center bg-brand-2 text-white hover:bg-brand-2/90")}>{labels.done}</Link>
          : <button type="button" onClick={() => setStep((n) => n + 1)} className={cn(button, "bg-brand-2 text-white hover:bg-brand-2/90")}>{labels.next}</button>}
      </div>
    </div>
  </>;
}
