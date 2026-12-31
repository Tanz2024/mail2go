import { BrandMark } from "@/components/ui/brand-mark";
import { terms } from "@/lib/organization";
import Link from "next/link";

type LandingFooterProps = { bm: boolean; contactHref?: string; privacyHref?: string; accessibilityHref?: string };

export function LandingFooter({ bm, contactHref, privacyHref, accessibilityHref }: LandingFooterProps) {
  const links = [
    { href: "/about", label: bm ? "Tentang" : "About" },
    { href: contactHref ?? "/contact", label: bm ? "Hubungi kami" : "Contact" },
    { href: "/faq", label: bm ? "Soalan Lazim" : "FAQ" },
    { href: privacyHref ?? "/privacy", label: bm ? "Privasi" : "Privacy" },
    { href: "/terms", label: bm ? "Terma" : "Terms" },
    accessibilityHref && { href: accessibilityHref, label: bm ? "Kebolehcapaian" : "Accessibility" },
  ].filter(Boolean) as { href: string; label: string }[];

  return <footer className="w-full border-t border-[#EAE6EB] bg-[#FCFBFA]">
    <div className="mx-auto w-full max-w-6xl px-5 sm:px-8 lg:px-10">
      <div className="flex flex-col gap-5 py-6 sm:flex-row sm:items-start sm:justify-between sm:py-8">
        <div>
          <Link href="/" aria-label={terms("Mail2Go home")} className="inline-block rounded-sm text-[20px] font-medium tracking-[-0.04em] text-brand focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"><BrandMark /></Link>
          <p className="mt-2 max-w-[310px] text-[13px] leading-[1.75] text-meta">{bm ? terms("Penjejakan dan pengambilan bungkusan kampus.") : terms("Campus parcel tracking and collection.")}</p>
        </div>
        {links.length > 0 && <nav aria-label={bm ? "Pautan maklumat" : "Information links"} className="flex flex-wrap gap-x-5 gap-y-2 sm:justify-end">{links.map((link) => <Link key={link.href} href={link.href} className="text-[12px] text-meta transition-colors hover:text-[#1B217E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1B217E]">{link.label}</Link>)}</nav>}
      </div>
      <div className="border-t border-[#EAE6EB] py-5 text-[12px] leading-[1.7] text-meta"><span>© {new Date().getFullYear()}{terms(" Mail2Go")}</span></div>
    </div>
  </footer>;
}
