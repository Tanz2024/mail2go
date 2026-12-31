import { BrandMark } from "@/components/ui/brand-mark";
import { terms } from "@/lib/organization";
import type { ReactNode } from "react";

/** Single-column account screen (registration, verification, onboarding) in the sign-in screens' visual style. */
export function AuthCard({ title, description, children, footer, id = false }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode; /** Mail2Go ID branding. */ id?: boolean }) {
  return (
    <main id="main-content" className="flex min-h-dvh items-start justify-center bg-[#F7F6F4] px-5 pb-10 pt-8 sm:px-10 sm:pt-14">
      <div className="w-full max-w-[520px]">
        <div className="mb-10">
          <p className="text-3xl font-semibold tracking-[-0.045em] text-brand"><BrandMark />{id && <span className="ml-2 rounded-md bg-brand px-2 py-0.5 align-middle text-base font-semibold tracking-normal text-white">ID</span>}</p>
          {id && <p className="mt-1 text-sm font-medium text-[#6F6878]">{terms("Secure Campus Parcel Access")}</p>}
        </div>
        <h1 className="text-3xl font-semibold tracking-[-0.04em] text-[#17152B] sm:text-4xl">{title}</h1>
        {description && <p className="mt-4 max-w-md text-base leading-7 text-[#6F6878]">{description}</p>}
        <div className="mt-8">{children}</div>
        {footer && <div className="mt-8 border-t border-[#DDD8E0] pt-5 text-center text-sm text-[#6F6878]">{footer}</div>}
      </div>
    </main>
  );
}

export const primaryButtonClass = "h-12 w-full rounded-lg bg-auth hover:bg-auth-2";
