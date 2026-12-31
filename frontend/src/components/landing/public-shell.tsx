"use client";

import { defaultMalay } from "@/lib/locale";
import { useEffect, useState } from "react";
import { LandingHeader } from "./landing-header";
import { LandingFooter } from "./landing-footer";

const KEY = "unimail-locale";

/** Shared frame for public pages: the landing header (with EN/BM) and footer. */
export function PublicShell({ children }: { children: (bm: boolean) => React.ReactNode }) {
  const [bm, setBm] = useState(defaultMalay);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the saved language after hydration
      if (saved === "ms" || saved === "en") setBm(saved === "ms");
    } catch {
      /* storage unavailable */
    }
  }, []);
  const change = (next: boolean) => {
    setBm(next);
    try {
      localStorage.setItem(KEY, next ? "ms" : "en");
      window.dispatchEvent(new Event("mail2go-language-change"));
    } catch {
      /* storage unavailable */
    }
  };
  return (
    <div lang={bm ? "ms" : "en"} className="flex min-h-dvh flex-col bg-[#FCFBFA] font-sans text-[#282330] antialiased">
      <LandingHeader bm={bm} onLanguageChange={change} />
      <main id="main-content" className="flex-1">{children(bm)}</main>
      <LandingFooter bm={bm} />
    </div>
  );
}
