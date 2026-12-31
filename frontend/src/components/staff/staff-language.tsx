"use client";

import { defaultMalay } from "@/lib/locale";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { formatDistanceToNowStrict, format, isToday, isYesterday } from "date-fns";
import { ms as msLocale } from "date-fns/locale";
import type { StorageLocation } from "@/lib/types";
import { translateStaff } from "@/lib/staff/i18n";
import { cn } from "@/lib/cn";

export type StaffLanguage = "en" | "bm";
type ContextValue = { language: StaffLanguage; setLanguage: (language: StaffLanguage) => void };
const Context = createContext<ContextValue | null>(null);
// Share the language preference with the public pages and login screen.
// Keep accepting the old staff-only key so existing users are not reset.
const KEY = "unimail-locale";
const LEGACY_KEY = "unimail-staff-language";

export function StaffLanguageProvider({ children }: { children: React.ReactNode }) {
  // Start in the organisation's language so server HTML and the first client render match; then apply the saved choice.
  const [language, setLanguageState] = useState<StaffLanguage>(() => (defaultMalay() ? "bm" : "en"));
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(KEY) ?? window.localStorage.getItem(LEGACY_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a saved preference after hydration
      if (saved === "bm" || saved === "ms" || saved === "en") setLanguageState(saved === "en" ? "en" : "bm");
    } catch {
      /* storage unavailable */
    }
  }, []);
  useEffect(() => {
    const applySaved = () => {
      try {
        const saved = window.localStorage.getItem(KEY) ?? window.localStorage.getItem(LEGACY_KEY);
        if (saved === "bm" || saved === "ms" || saved === "en") {
          setLanguageState(saved === "bm" || saved === "ms" ? "bm" : "en");
        }
      } catch {
        /* storage unavailable */
      }
    };
    const onStorage = (event: StorageEvent) => { if (event.key === KEY || event.key === LEGACY_KEY) applySaved(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("mail2go-language-change", applySaved);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("mail2go-language-change", applySaved);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = language === "bm" ? "ms" : "en";
  }, [language]);
  const value = useMemo(
    () => ({
      language,
      setLanguage: (next: StaffLanguage) => {
        setLanguageState(next);
        try {
        window.localStorage.setItem(KEY, next === "bm" ? "ms" : "en");
        window.localStorage.setItem(LEGACY_KEY, next);
        window.dispatchEvent(new Event("mail2go-language-change"));
        } catch {
          /* storage unavailable */
        }
      },
    }),
    [language],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useStaffLanguage() {
  const value = useContext(Context);
  if (!value) throw new Error("useStaffLanguage must be used inside StaffLanguageProvider");
  return value;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Staff translations. English text is the key, so anything not yet in the
 * dictionary still reads correctly in English. Outside the staff area (no
 * provider) everything stays English.
 */
export function useT() {
  const language = useContext(Context)?.language ?? "en";
  const bm = language === "bm";
  const t = useCallback((text: string, vars?: Record<string, string | number>) => translateStaff(text, bm, vars), [bm]);
  const helpers = useMemo(
    () => ({
      bm,
      /** "Rack A · Level 02 · Slot 01" / "Rak A · Aras 02 · Slot 01" */
      location: (l: Pick<StorageLocation, "rack" | "level" | "slot"> & Partial<Pick<StorageLocation, "kind">>) =>
        l.kind === "shared_shelf"
          ? bm ? `Rak ${l.rack} · Aras ${pad(l.level)} · Rak kongsi` : `Rack ${l.rack} · Level ${pad(l.level)} · Shared shelf`
          : bm ? `Rak ${l.rack} · Aras ${pad(l.level)} · Slot ${pad(l.slot)}` : `Rack ${l.rack} · Level ${pad(l.level)} · Slot ${pad(l.slot)}`,
      ago: (iso: string) => (bm ? `${formatDistanceToNowStrict(new Date(iso), { locale: msLocale })} lalu` : `${formatDistanceToNowStrict(new Date(iso))} ago`),
      when: (iso: string) => {
        const d = new Date(iso);
        if (isToday(d)) return `${bm ? "Hari ini" : "Today"}, ${format(d, "h:mm a")}`;
        if (isYesterday(d)) return `${bm ? "Semalam" : "Yesterday"}, ${format(d, "h:mm a")}`;
        return format(d, "d MMM, h:mm a", bm ? { locale: msLocale } : undefined);
      },
    }),
    [bm],
  );
  return { t, ...helpers };
}

/** EN / BM switch used in the sidebar, the phone top bar and the account sheet. */
export function LanguageToggle({ className }: { className?: string }) {
  const { language, setLanguage } = useStaffLanguage();
  return (
    <div role="group" aria-label={language === "bm" ? "Bahasa" : "Language"} className={cn("flex items-center gap-0.5 rounded-lg border border-line bg-bg p-0.5", className)}>
      {(["en", "bm"] as const).map((item) => (
        <button key={item} type="button" aria-pressed={language === item} onClick={() => setLanguage(item)} className={cn("min-h-9 min-w-10 rounded-md px-2 text-xs font-semibold", language === item ? "bg-[#1B217E] text-white" : "text-muted hover:text-ink")}>
          {item.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
