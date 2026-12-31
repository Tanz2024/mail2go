
"use client";

import { BrandMark } from "@/components/ui/brand-mark";
import { terms } from "@/lib/organization";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  TranslateIcon,
  CheckIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";

type LandingHeaderProps = {
  bm: boolean;
  onLanguageChange: (bm: boolean) => void;
};

export function LandingHeader({
  bm,
  onLanguageChange,
}: LandingHeaderProps) {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    function handleOutsideClick(event: PointerEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("pointerdown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  function selectLanguage(value: boolean) {
    onLanguageChange(value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <header className="relative z-50 w-full border-b border-[#ECEAF0] bg-white">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:h-[72px] sm:px-8 lg:px-10">
        <div className="flex items-center" aria-label={terms("Mail2Go")}>
          <span className="text-[21px] font-semibold tracking-[-0.04em] text-brand"><BrandMark /></span>
        </div>

        <nav className="flex items-center gap-1.5" aria-label={bm ? "Navigasi utama" : "Primary navigation"}>
          <Link
            href="/login"
            aria-label={bm ? "Log masuk" : "Sign in"}
            className="inline-flex h-11 items-center gap-2 rounded-lg px-3 text-[13px] font-medium text-action transition-colors hover:bg-[#F7F4FA] hover:text-action-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
          >
            <UserCircleIcon size={19} weight="regular" aria-hidden="true" />
            <span className="hidden min-[480px]:inline">{bm ? "Log masuk" : "Sign in"}</span>
          </Link>

        {/* Language Dropdown */}
        <div ref={dropdownRef} className="relative">
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            aria-label={
              bm ? "Pilih bahasa" : "Select language"
            }
            aria-haspopup="true"
            aria-expanded={open}
            aria-controls="unimail-language-options"
            className={`
              flex h-11 w-11 items-center justify-center
              rounded-full border transition-all duration-200
              focus-visible:outline-2
              focus-visible:outline-offset-3
              focus-visible:outline-action
              ${
                open
                  ? "border-[#D9D0E5] bg-[#F7F4FA] text-action"
                  : "border-transparent text-[#343049] hover:border-[#E8E3ED] hover:bg-[#F7F6F9]"
              }
            `}
          >
            <TranslateIcon
              size={22}
              weight="regular"
              aria-hidden="true"
            />
          </button>

          {/* Language Menu */}
          {open && (
            <div
              id="unimail-language-options"
              className="
                absolute right-0 top-full z-50 mt-3
                w-[216px] overflow-hidden rounded-xl
                border border-[#E9E6ED] bg-white
                p-2 shadow-[0_12px_40px_rgba(30,24,55,0.09)]
              "
            >
              {/* English */}
              <button
                type="button"
                onClick={() => selectLanguage(false)}
                aria-pressed={!bm}
                lang="en"
                className={`
                  flex min-h-11 w-full items-center
                  justify-between rounded-lg px-3 py-2.5
                  text-left text-[13px] transition-colors
                  focus-visible:outline-2
                  focus-visible:outline-action
                  ${
                    !bm
                      ? "bg-[#F6F3F9] text-action"
                      : "text-[#4F4A5C] hover:bg-[#F8F7FA]"
                  }
                `}
              >
                <span>English</span>

                {!bm && (
                  <CheckIcon
                    size={17}
                    weight="bold"
                    aria-hidden="true"
                  />
                )}
              </button>

              {/* Bahasa Melayu */}
              <button
                type="button"
                onClick={() => selectLanguage(true)}
                aria-pressed={bm}
                lang="ms"
                className={`
                  flex min-h-11 w-full items-center
                  justify-between rounded-lg px-3 py-2.5
                  text-left text-[13px] transition-colors
                  focus-visible:outline-2
                  focus-visible:outline-action
                  ${
                    bm
                      ? "bg-[#F6F3F9] text-action"
                      : "text-[#4F4A5C] hover:bg-[#F8F7FA]"
                  }
                `}
              >
                <span>Bahasa Melayu</span>

                {bm && (
                  <CheckIcon
                    size={17}
                    weight="bold"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          )}
        </div>
        </nav>
      </div>
    </header>
  );
}
